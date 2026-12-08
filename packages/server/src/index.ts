import { DiffCache } from '@kaiko/application';
import { GitRepository } from '@kaiko/git';
import { SqliteReviewStore } from '@kaiko/sqlite';
import { RPCHandler } from '@orpc/server/fetch';
import { join } from 'node:path';
import { serve } from 'srvx';
import type { ServerMiddleware } from 'srvx';

import { FeedbackQueue } from './feedback-queue';
import { nodeCommandRunner } from './node-command-runner';
import { createReviewApi } from './review-api';
import { startWebUi } from './web';
import type { WebUi } from './web';

export { FeedbackQueue } from './feedback-queue';
export type { Feedback } from './feedback-queue';

export type KaikoServer = {
  /** The Web UI's URL, including the per-launch token. */
  readonly url: string;
  /** Feedback sent from the Web UI, waiting for an adapter or an agent. */
  readonly feedback: FeedbackQueue;
  close(): Promise<void>;
};

export type ServerOptions = {
  /** A directory inside the git repository to review. */
  readonly cwd: string;
  /**
   * Where feedback sent from the Web UI goes. Servers that report to the same agent session share
   * one. Defaults to a queue of the server's own.
   */
  readonly feedback?: FeedbackQueue;
};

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
export const startServer = async (options: ServerOptions): Promise<KaikoServer> => {
  const token = crypto.randomUUID();
  const local = new GitRepository(nodeCommandRunner, options.cwd);
  const store = SqliteReviewStore.open(join(await local.dataDirectory(), 'kaiko.db'));
  const feedback = options.feedback ?? new FeedbackQueue();
  const rpc = new RPCHandler(
    createReviewApi({
      local,
      store,
      feedback,
      clock: { now: () => Promise.resolve(Date.now()) },
      diffCache: new DiffCache(),
    }),
  );
  const rpcPrefix: `/${string}` = `/${token}/rpc`;

  let host = '';
  let web: WebUi | undefined;
  const server = serve({
    hostname: '127.0.0.1',
    port: 0,
    silent: true,
    gracefulShutdown: false,
    middleware: [hostCheck(() => host), tokenCheck(token)],
    fetch: async (request) => {
      if (new URL(request.url).pathname.startsWith(`${rpcPrefix}/`)) {
        const { matched, response } = await rpc.handle(request, { prefix: rpcPrefix });
        if (matched) {
          return response;
        }
      }
      // The URL is handed out only once the Web UI is up.
      return web === undefined
        ? new Response('Service Unavailable', { status: 503 })
        : web.handle(request);
    },
  });
  await server.ready();
  const address = server.node?.server?.address();
  if (address === null || address === undefined || typeof address === 'string') {
    throw new Error('the server is not listening on a TCP port');
  }
  host = `127.0.0.1:${address.port}`;
  const nodeServer = server.node?.server;
  if (nodeServer === undefined || !('maxHeadersCount' in nodeServer)) {
    throw new Error('the server is not a Node.js HTTP/1 server');
  }
  web = await startWebUi(nodeServer, `/${token}/`);
  return {
    url: `http://${host}/${token}/`,
    feedback,
    close: async () => {
      await web?.close();
      await server.close(true);
      store.close();
    },
  };
};
