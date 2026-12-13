import { FeedbackQueue } from '@kaiko/server';
import type { KaikoServer, ServeOptions } from '@kaiko/server';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js';
import { execFile } from 'node:child_process';
import { resolve } from 'node:path';
import { promisify } from 'node:util';

import type { AppServerLoader } from './app-server-loader';
import { OPEN, REPLY, TAKE_FEEDBACK } from './tools';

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
   * The app server's code: imported once, or, for developing Kaiko, loaded again when it changes.
   * Closed with the server.
   */
  readonly appServerLoader: AppServerLoader;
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
 */
export const serveMcp = async (transport: Transport, options: McpOptions): Promise<void> => {
  const feedback = new FeedbackQueue();
  const apps = new Map<string, App>();
  const loader = options.appServerLoader;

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

  // When the code changes, every app server is closed and started again with the new code, at the
  // same URL. A server that fails to start stays failed until the next change.
  let restarting: Promise<void> = Promise.resolve();
  const restartAll = async () => {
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

  const mcp = new McpServer({ name: 'kaiko', version: options.version });

  mcp.registerTool(OPEN.name, OPEN.config, async ({ cwd, open_browser: openInBrowser }) => {
    const app = await appFor(resolve(options.cwd, cwd ?? '.'));
    if (openInBrowser === true) {
      options.openBrowser(app.url);
    }
    return { content: [{ type: 'text', text: app.url }] };
  });

  mcp.registerTool(
    TAKE_FEEDBACK.name,
    TAKE_FEEDBACK.config,
    async ({ wait_seconds: waitSeconds }) => {
      const taken = await feedback.waitAndTake((waitSeconds ?? 20) * 1000);
      return {
        content: [{ type: 'text', text: JSON.stringify({ feedback: taken }) }],
        structuredContent: { feedback: taken.map((item) => ({ ...item })) },
      };
    },
  );

  // Comments belong to one working tree; the reply goes to the one whose comment has the ID.
  mcp.registerTool(REPLY.name, REPLY.config, async ({ comment_id: id, body }) => {
    for (const app of apps.values()) {
      const replied = await app.server.then(
        async (server) => server.reply(id, body),
        () => false,
      );
      if (replied) {
        return { content: [{ type: 'text', text: `Replied to comment ${id}.` }] };
      }
    }
    return {
      content: [
        {
          type: 'text',
          text: `There is no comment ${id} in the working trees opened with ${OPEN.name}.`,
        },
      ],
      isError: true,
    };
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
