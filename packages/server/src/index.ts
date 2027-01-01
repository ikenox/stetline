import { RPCHandler } from '@orpc/server/fetch';
import { DiffCache } from '@stetline/application';
import type { MarkedLines, PullRequests, TargetSpec } from '@stetline/application';
import { GitRepository } from '@stetline/git';
import { GhPullRequests } from '@stetline/github';
import type { GroupCreation, GroupInput, GroupPatch, NoteInput } from '@stetline/review';
import { SqliteReviewStore } from '@stetline/sqlite';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { serve } from 'srvx';
import type { ServerMiddleware } from 'srvx';

import { readFeed } from './feedback-feed';
import { FeedbackLog } from './feedback-log';
import { nodeCommandRunner } from './node-command-runner';
import { createReviewApi } from './review-api';
import type { AgentGrouping } from './review-api';
import { ensureBuilt, serveBuilt } from './web-built';
import type { WebUi } from './web-dev';
import { watchWorkingTree } from './working-tree-watcher';

export type { BundleInfo } from './bundle';
export { findPullRequestTarget } from './pull-request-target';
export type { FromPullRequest } from './pull-request-target';
export { FeedbackLog } from './feedback-log';
export type { Feedback, FeedbackRead } from './feedback-log';
export type { MarkedLines, PullRequest, PullRequests, TargetSpec } from '@stetline/application';
export type { GroupCreation, GroupInput, GroupPatch, NoteInput } from '@stetline/review';
export { formatRun, listRuns } from '@stetline/review';
export type { AgentGrouping } from './review-api';

export type AppServer = {
  /** The Web UI's URL, including the per-launch token. */
  readonly url: string;
  /**
   * The Web UI's URL for a browser embedded in an app, such as the Claude desktop app's browser
   * pane, which opens new tabs inside it: the page opens its links in the default browser
   * (REQ-WEB-LINK).
   */
  readonly embeddedUrl: string;
  /** Feedback sent from the Web UI, for an adapter to read. */
  readonly feedback: FeedbackLog;
  /**
   * The URL of the feed of `feedback`, which an adapter reads it from: the contract of the
   * `stetline_feedback_feed` tool (packages/mcp). Servers that share one log share what it reads.
   */
  readonly feedUrl: string;
  /**
   * Adds the agent's reply to a comment of the target's workspace, and shows it in open Web UIs
   * (REQ-MCP-REPLY). Returns false when there is no comment with the ID.
   */
  reply(commentId: string, body: string): Promise<boolean>;
  /**
   * Puts the agent's grouping of the changes in place of the target's workspace's, resolved
   * against the target as it is now, and shows it in open Web UIs (REQ-MCP-GROUP). Throws an
   * error named `GroupingError` that lists the problems when the diff does not have what it names.
   */
  group(groups: readonly GroupInput[]): Promise<AgentGrouping>;
  /**
   * Adds a group to the grouping of the target's workspace (REQ-MCP-CREATE-GROUP), changes one
   * (REQ-MCP-UPDATE-GROUP) or removes one (REQ-MCP-DELETE-GROUP), and shows it in open Web UIs.
   * Each throws an error named `GroupingError` as `group` does.
   */
  createGroup(input: GroupCreation): Promise<AgentGrouping>;
  updateGroup(id: string, patch: GroupPatch): Promise<AgentGrouping>;
  deleteGroup(id: string): Promise<AgentGrouping>;
  /** The grouping of the target's workspace, by the lines as they are now (REQ-MCP-GET-GROUPS). */
  getGroups(): Promise<AgentGrouping>;
  /**
   * Puts the agent's notes on the changes in place of the target's workspace's, read against the
   * target as it is now, and shows them in open Web UIs (REQ-MCP-NOTE). Throws an error named
   * `NotesError` that lists the problems when the diff does not have what they name.
   */
  annotate(notes: readonly NoteInput[]): Promise<void>;
  /**
   * Marks the changed lines the items name as reviewed, or clears them, read against the target as
   * it is now, and shows it in open Web UIs (REQ-MCP-MARK). Throws an error named `MarkError` that
   * lists the problems when the diff does not have what they name.
   */
  mark(items: readonly string[], reviewed: boolean): Promise<MarkedLines>;
  /**
   * Opens a target with its base in place of the shown one, and has open Web UIs show it. Throws
   * when it cannot be shown; the shown one then stays.
   */
  open(spec: TargetSpec): Promise<void>;
  close(): Promise<void>;
};

/** How an app server serves: what the command line that starts it sets. */
export type ServeOptions = {
  /**
   * Serves the Web UI from its source with Vite, so that an edit reaches an open page; for
   * developing Stetline. Otherwise the built Web UI is served, built first when its source is
   * newer.
   */
  readonly dev?: boolean;
  /**
   * The port and the token of the Web UI's URL; random when absent. Given again to a restarted
   * server, they keep its URL, so that an open page finds it again (for developing Stetline).
   */
  readonly port?: number;
  readonly token?: string;
};

export type ServerOptions = {
  /**
   * A directory inside the git repository to review: the working tree of a working tree target,
   * and where a branch target's repository is opened from.
   */
  readonly cwd: string;
  /** What to show first; by default the working tree against the mainline. */
  readonly spec?: TargetSpec;
  /**
   * Where feedback sent from the Web UI goes. Servers that report to the same agent session share
   * one. Defaults to a log of the server's own.
   */
  readonly feedback?: FeedbackLog;
  /** How it serves; by default the built Web UI, at a random port and token. */
  readonly serve?: ServeOptions;
  /**
   * Where the target's pull request is looked up (REQ-WEB-PULL-REQUEST); by default GitHub, with
   * the GitHub CLI (`gh`).
   */
  readonly pullRequests?: PullRequests;
  /**
   * Opens a URL in the user's default browser, for a link the Web UI follows
   * (REQ-SERVER-OPEN-LINK). Always given, so that a server started by a test opens none.
   */
  readonly openBrowser: (url: string) => void;
};

/** A token: a path segment of letters, digits and hyphens, long enough not to be guessed. */
const TOKEN = /^[A-Za-z0-9-]{32,}$/;

/**
 * The Web UI's package: its source, and its build in `dist/`. In the published package, only its
 * build, beside the bundle (scripts/build-packages.ts).
 */
const WEB_ROOT = fileURLToPath(
  new URL(import.meta.bundleInfo?.webRoot ?? '../../web', import.meta.url),
);

/**
 * Rejects requests whose Host header is not the address the server listens on, so that a page
 * on another site cannot reach the server through DNS rebinding.
 */
const hostCheck =
  (host: () => string): ServerMiddleware =>
  (request, next) =>
    request.headers.get('host') === host() ? next() : new Response('Forbidden', { status: 403 });

/** Accepts only requests under `/<token>/`, so that only the opener of the URL can use the server. */
const tokenCheck =
  (token: string): ServerMiddleware =>
  (request, next) =>
    new URL(request.url).pathname.startsWith(`/${token}/`)
      ? next()
      : new Response('Not Found', { status: 404 });

/** Starts the app server on 127.0.0.1 with a random port and a new token. */
export const startAppServer = async (options: ServerOptions): Promise<AppServer> => {
  const serving = options.serve ?? {};
  const token = serving.token ?? crypto.randomUUID();
  if (!TOKEN.test(token)) {
    throw new Error('the token must be at least 32 letters, digits or hyphens');
  }
  if (serving.dev !== true) {
    await ensureBuilt(WEB_ROOT);
  }
  const local = new GitRepository(nodeCommandRunner, options.cwd);
  const store = SqliteReviewStore.open(join(await local.dataDirectory(), 'stetline.db'));
  const feedback = options.feedback ?? new FeedbackLog();
  // The MCP server speaks on stdout: the app server logs on stderr.
  const log = (message: string) => process.stderr.write(`stetline: ${message}\n`);
  // A repository without a working tree (a bare one) has nothing to watch; it starts all the same.
  const directories = await local.directories().catch((error: unknown) => {
    log(`the working tree is not watched: ${error instanceof Error ? error.message : error}`);
    return undefined;
  });
  const api = createReviewApi(
    {
      local,
      store,
      feedback,
      clock: { now: () => Promise.resolve(Date.now()) },
      newId: () => crypto.randomUUID(),
      diffCache: new DiffCache(),
    },
    options.spec,
    {
      ...(directories === undefined
        ? {}
        : {
            watch: (onChange: () => Promise<void>) =>
              watchWorkingTree(directories, onChange, {
                ignored: (paths) => local.ignored(paths),
                log,
              }),
          }),
      log,
      pullRequests: options.pullRequests ?? new GhPullRequests(nodeCommandRunner, options.cwd),
      openBrowser: options.openBrowser,
      editors: { default: () => local.editor(), setDefault: (editor) => local.setEditor(editor) },
    },
  );
  const rpc = new RPCHandler(api.router);
  const rpcPrefix: `/${string}` = `/${token}/rpc`;
  const feedPath = `/${token}/feedback`;
  // Ends the reads of the feed still waiting when the server closes, so that nothing outlives
  // close().
  const closing = new AbortController();

  let host = '';
  let web: WebUi | undefined;
  // In development, the Web UI comes up after the server listens (Vite's HMR shares its port).
  // A request that comes before, such as an open page reloading after a restart at the same URL,
  // waits for it.
  const webUi = Promise.withResolvers<WebUi>();
  webUi.promise.catch(() => undefined);
  const server = serve({
    hostname: '127.0.0.1',
    port: serving.port ?? 0,
    silent: true,
    gracefulShutdown: false,
    middleware: [hostCheck(() => host), tokenCheck(token)],
    fetch: async (request) => {
      const { pathname } = new URL(request.url);
      if (pathname === feedPath) {
        return readFeed(request, feedback, closing.signal);
      }
      if (pathname.startsWith(`${rpcPrefix}/`)) {
        const { matched, response } = await rpc.handle(request, { prefix: rpcPrefix });
        if (matched) {
          return response;
        }
      }
      if (serving.dev !== true) {
        return serveBuilt(
          join(WEB_ROOT, 'dist'),
          new URL(request.url).pathname.slice(`/${token}/`.length),
        );
      }
      return (await webUi.promise).handle(request);
    },
  });
  await server.ready();
  const address = server.node?.server?.address();
  if (address === null || address === undefined || typeof address === 'string') {
    throw new Error('the server is not listening on a TCP port');
  }
  host = `127.0.0.1:${address.port}`;
  if (serving.dev === true) {
    const nodeServer = server.node?.server;
    if (nodeServer === undefined || !('maxHeadersCount' in nodeServer)) {
      throw new Error('the server is not a Node.js HTTP/1 server');
    }
    try {
      // Vite is a development dependency: loaded only here.
      const { startWebUi } = await import('./web-dev');
      web = await startWebUi(WEB_ROOT, nodeServer, `/${token}/`);
      webUi.resolve(web);
    } catch (error) {
      webUi.reject(error);
      closing.abort();
      api.close();
      await server.close(true);
      store.close();
      throw error;
    }
  }
  return {
    url: `http://${host}/${token}/`,
    // Read by the Web UI (packages/web/src/app.tsx, `opensLinksOutside`).
    embeddedUrl: `http://${host}/${token}/?links=default-browser`,
    feedback,
    feedUrl: `http://${host}${feedPath}`,
    reply: api.reply,
    group: api.group,
    createGroup: api.createGroup,
    updateGroup: api.updateGroup,
    deleteGroup: api.deleteGroup,
    getGroups: api.getGroups,
    annotate: api.annotate,
    mark: api.mark,
    open: api.open,
    close: async () => {
      closing.abort();
      api.close();
      await web?.close();
      await server.close(true);
      store.close();
    },
  };
};
