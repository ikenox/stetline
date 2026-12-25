import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { RegisteredTool } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js';
import { gitCommand } from '@stetline/git';
import { FeedbackLog } from '@stetline/server';
import type { AppServer, ServeOptions, TargetSpec } from '@stetline/server';
import { execFile } from 'node:child_process';
import { finished } from 'node:stream';
import { promisify } from 'node:util';

import type { McpLoader } from './mcp-loader';
import type { ToolSession } from './tool-handlers';

/** What the entry that starts the MCP server decides for it. */
export type McpOptions = {
  readonly version: string;
  /** Where a `stetline_open` without `cwd` looks: the directory the server was started in. */
  readonly cwd: string;
  /** How the app servers serve, as the command line sets it. */
  readonly serve: ServeOptions;
  /** Opens a URL in the user's default browser, for `stetline_open` with `open_browser`. */
  readonly openBrowser: (url: string) => void;
  /**
   * The code of the tools' handling and the app server: imported once, or, for developing Stetline,
   * loaded again when it changes. Closed with the server.
   */
  readonly loader: McpLoader;
};

/**
 * The app server of one target, how it serves and what it shows, kept to start it again: its
 * working tree's root, where it was started from, and the spec it was last opened with.
 */
type App = { server: Promise<AppServer>; serve: ServeOptions; root: string; spec: TargetSpec };

/** The port and token of a server's URL, to start it again at the same URL. */
const addressOf = (url: string): ServeOptions => {
  const { port, pathname } = new URL(url);
  return { port: Number(port), token: pathname.split('/')[1] ?? '' };
};

const sleep = (ms: number) => new Promise((resolveSleep) => setTimeout(resolveSleep, ms));

const git = async (cwd: string, ...args: string[]): Promise<string> => {
  const [command = 'git', ...rest] = gitCommand(args);
  return (await promisify(execFile)(command, rest, { cwd })).stdout.trim();
};

/** The top-level directory of the working tree that contains `cwd`. */
const worktreeRoot = (cwd: string): Promise<string> => git(cwd, 'rev-parse', '--show-toplevel');

/**
 * The full name of the ref a branch name stands for, so that one branch is one app server however
 * it is named (`main`, `heads/main`, `refs/heads/main`); the name itself when it stands for no one
 * ref, which the app server then reports as it opens.
 */
const branchRef = async (root: string, name: string): Promise<string> => {
  if (name.startsWith('-')) {
    return name;
  }
  const ref = await git(root, 'rev-parse', '--verify', '--symbolic-full-name', name).catch(
    () => '',
  );
  return ref === '' ? name : ref;
};

/** Which app server shows a target: one per working tree, and one per branch of a repository. */
const appKey = async (root: string, spec: TargetSpec): Promise<string> => {
  if (spec.target.kind === 'worktree') {
    return `worktree:${root}`;
  }
  const common = await git(root, 'rev-parse', '--path-format=absolute', '--git-common-dir');
  return `branch:${common}:${await branchRef(root, spec.target.name)}`;
};

/**
 * Serves Stetline's tools over MCP on `transport`, with one app server per target (a working tree,
 * or a branch of a repository) that `stetline_open` was asked for, until the transport closes.
 *
 * One MCP server belongs to one agent session, so every app server sends its feedback into the
 * one log, and each serves that log as its feedback feed.
 *
 * This function holds what outlives a reload: the connection, the feedback log, and the app
 * servers with their URLs. The tools' handling and the app server's code come from `loader`; when
 * they change, the tools are registered again (the SDK tells the client that the list changed) and
 * the app servers are started again at the same URLs.
 */
export const serveMcp = async (transport: Transport, options: McpOptions): Promise<void> => {
  const feedback = new FeedbackLog();
  const apps = new Map<string, App>();
  const loader = options.loader;
  /** Whether the transport closed: no app server is started after. */
  let closed = false;

  /**
   * Starts the app server of `root` showing `spec`, which is opened at once so that a target that
   * cannot be shown is reported. Right after an app server is closed, its port may still be taken
   * for a moment; a start at a given port waits for it a little.
   */
  const start = async (root: string, serve: ServeOptions, spec: TargetSpec): Promise<AppServer> => {
    for (let attempt = 0; ; attempt++) {
      try {
        const { startAppServer } = await loader.load();
        const server = await startAppServer({
          cwd: root,
          feedback,
          serve,
          openBrowser: options.openBrowser,
        });
        try {
          await server.open(spec);
        } catch (error) {
          await server.close();
          throw error;
        }
        return server;
      } catch (error) {
        if (serve.port === undefined || attempt >= 20 || !String(error).includes('EADDRINUSE')) {
          throw error;
        }
        await sleep(100);
      }
    }
  };

  const appFor = async (dir: string, asked: TargetSpec): Promise<AppServer> => {
    const root = await worktreeRoot(dir);
    // The session's working tree, by its root, as the target's place names it; none when the
    // session's directory is in no working tree.
    const { home: homeDir, ...rest } = asked;
    const home =
      homeDir === undefined ? undefined : await worktreeRoot(homeDir).catch(() => undefined);
    const spec: TargetSpec = home === undefined ? rest : { ...rest, home };
    const key = await appKey(root, spec);
    const app = apps.get(key);
    if (app !== undefined) {
      const server = await app.server;
      await server.open(spec);
      app.spec = spec;
      return server;
    }
    // The transport may have closed while git was asked: what closes the app servers would miss one
    // added now.
    if (closed) {
      throw new Error('the MCP server is closed');
    }
    const started: App = {
      server: start(root, options.serve, spec),
      serve: options.serve,
      root,
      spec,
    };
    apps.set(key, started);
    try {
      const server = await started.server;
      // Started again after a change, it keeps its URL, so that an open page finds it again.
      started.serve = { ...options.serve, ...addressOf(server.url) };
      return server;
    } catch (error) {
      // A failed start is not kept, so that a later call can try again.
      apps.delete(key);
      throw error;
    }
  };

  const mcp = new McpServer({ name: 'stetline', version: options.version });
  const session: ToolSession = {
    startedIn: options.cwd,
    appFor,
    appStarted: async (dir, asked) => {
      const root = await worktreeRoot(dir);
      return apps.get(await appKey(root, asked))?.server;
    },
    servers: () => [...apps.values()].map((app) => app.server),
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
      [...apps.values()].map(async (app) => {
        const old = app.server;
        app.server = (async () => {
          await (await old.catch(() => undefined))?.close();
          return start(app.root, app.serve, app.spec);
        })();
        await app.server;
      }),
    );
  };
  loader.onChange(() => {
    if (closed) {
      return;
    }
    restarting = restarting.then(restartAll);
  });

  transport.onclose = () => {
    closed = true;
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
 * Serves Stetline's tools over MCP on stdin and stdout. Nothing else may write to stdout, since it
 * carries the protocol.
 *
 * The client is gone when stdin ends. The SDK's transport does not close by itself then, and the
 * app servers would keep the process alive.
 */
export const runMcp = async (options: McpOptions): Promise<void> => {
  const transport = new StdioServerTransport();
  await serveMcp(transport, options);
  finished(process.stdin, { writable: false }, () => void transport.close());
};
