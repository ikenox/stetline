import { FeedbackQueue } from '@kaiko/server';
import type { KaikoServer, ServeOptions } from '@kaiko/server';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { RegisteredTool } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

import type { CodeLoader } from './code-loader';
import type { ToolSession } from './tool-handlers';

/** What the entry that starts the MCP server decides for it. */
export type McpOptions = {
  readonly version: string;
  /** Where a `kaiko_open` without `cwd` looks: the directory the server was started in. */
  readonly cwd: string;
  /** How the app servers serve, as the command line sets it. */
  readonly serve: ServeOptions;
  /** Opens a URL in the user's default browser, for `kaiko_open` with `open_browser`. */
  readonly openBrowser: (url: string) => void;
  /**
   * The code of the tools' handling and the app server: imported once, or, for developing Kaiko,
   * loaded again when it changes. Closed with the server.
   */
  readonly codeLoader: CodeLoader;
};

/** The app server of one working tree, and how it serves, kept to start it again. */
type App = { server: Promise<KaikoServer>; serve: ServeOptions };

/** The port and token of a server's URL, to start it again at the same URL. */
const addressOf = (url: string): ServeOptions => {
  const { port, pathname } = new URL(url);
  return { port: Number(port), token: pathname.split('/')[1] ?? '' };
};

const sleep = (ms: number) => new Promise((resolveSleep) => setTimeout(resolveSleep, ms));

/** The top-level directory of the working tree that contains `cwd`. */
const worktreeRoot = async (cwd: string): Promise<string> => {
  const { stdout } = await promisify(execFile)('git', ['rev-parse', '--show-toplevel'], { cwd });
  return stdout.trim();
};

/**
 * Serves Kaiko's tools over MCP on `transport`, with one app server per working tree that
 * `kaiko_open` was asked for, until the transport closes.
 *
 * One MCP server belongs to one agent session, so every app server sends its feedback into the
 * one queue that `kaiko_take_feedback` reads.
 *
 * This function holds what outlives a reload: the connection, the queue, and the app servers with
 * their URLs. The tools' handling and the app server's code come from `codeLoader`; when they
 * change, the tools are registered again (the SDK tells the client that the list changed) and the
 * app servers are started again at the same URLs.
 */
export const serveMcp = async (transport: Transport, options: McpOptions): Promise<void> => {
  const feedback = new FeedbackQueue();
  const apps = new Map<string, App>();
  const loader = options.codeLoader;

  /**
   * Starts the app server of `root`. Right after an app server is closed, its port may still be
   * taken for a moment; a start at a given port waits for it a little.
   */
  const start = async (root: string, serve: ServeOptions): Promise<KaikoServer> => {
    for (let attempt = 0; ; attempt++) {
      try {
        const { startServer } = await loader.load();
        return await startServer({ cwd: root, feedback, serve });
      } catch (error) {
        if (serve.port === undefined || attempt >= 20 || !String(error).includes('EADDRINUSE')) {
          throw error;
        }
        await sleep(100);
      }
    }
  };

  const appFor = async (cwd: string): Promise<KaikoServer> => {
    const root = await worktreeRoot(cwd);
    const app = apps.get(root);
    if (app !== undefined) {
      return app.server;
    }
    const started: App = { server: start(root, options.serve), serve: options.serve };
    apps.set(root, started);
    try {
      const server = await started.server;
      // Started again after a change, it keeps its URL, so that an open page finds it again.
      started.serve = { ...options.serve, ...addressOf(server.url) };
      return server;
    } catch (error) {
      // A failed start is not kept, so that a later call can try again.
      apps.delete(root);
      throw error;
    }
  };

  const mcp = new McpServer({ name: 'kaiko', version: options.version });
  const session: ToolSession = {
    startedIn: options.cwd,
    appFor,
    servers: () => [...apps.values()].map((app) => app.server),
    feedback,
    openBrowser: options.openBrowser,
  };
  let tools: readonly RegisteredTool[] = (await loader.load()).registerTools(mcp, session);

  // When the code changes, the tools are registered again with the new code, and every app server
  // is closed and started again with it, at the same URL. A server that fails to start stays
  // failed until the next change.
  let restarting: Promise<void> = Promise.resolve();
  const restartAll = async () => {
    try {
      const { registerTools } = await loader.load();
      for (const tool of tools) {
        tool.remove();
      }
      tools = registerTools(mcp, session);
    } catch {
      // Code that does not load keeps the tools as they were, until the next change.
    }
    await Promise.allSettled(
      [...apps].map(async ([root, app]) => {
        const old = app.server;
        app.server = (async () => {
          await (await old.catch(() => undefined))?.close();
          return start(root, app.serve);
        })();
        await app.server;
      }),
    );
  };
  loader.onChange(() => {
    restarting = restarting.then(restartAll);
  });

  transport.onclose = () => {
    void (async () => {
      await restarting;
      await Promise.allSettled(
        [...apps.values()].map(async (app) => {
          await (await app.server).close();
        }),
      );
      await loader.close();
    })();
  };
  await mcp.connect(transport);
};

/**
 * Serves Kaiko's tools over MCP on stdin and stdout. Nothing else may write to stdout, since it
 * carries the protocol.
 */
export const runMcp = async (options: McpOptions): Promise<void> =>
  serveMcp(new StdioServerTransport(), options);
