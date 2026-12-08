import { DiffCache } from '@kaiko/application';
import { GitRepository } from '@kaiko/git';
import { SqliteReviewStore } from '@kaiko/sqlite';
import { RPCHandler } from '@orpc/server/fetch';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { serve } from 'srvx';
import type { ServerMiddleware } from 'srvx';

import { FeedbackQueue } from './feedback-queue';
import { nodeCommandRunner } from './node-command-runner';
import { createReviewApi } from './review-api';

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
  /** The built Web UI. Defaults to the web package's build output in this repository. */
  readonly webDir?: string;
};

const DEFAULT_WEB_DIR = fileURLToPath(new URL('../../web/dist', import.meta.url));

const CONTENT_TYPES: Readonly<Record<string, string>> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.json': 'application/json',
  '.woff2': 'font/woff2',
};

/** Serves a file of the built Web UI, or its index.html for any other path. */
const serveWeb = async (webDir: string, path: string): Promise<Response> => {
  const relative = normalize(path === '' ? 'index.html' : path);
  const file = join(webDir, relative);
  if (relative.startsWith('..') || !file.startsWith(webDir + sep)) {
    return new Response('Not Found', { status: 404 });
  }
  for (const candidate of [file, join(webDir, 'index.html')]) {
    try {
      const body = await readFile(candidate);
      return new Response(body, {
        headers: {
          'content-type': CONTENT_TYPES[extname(candidate)] ?? 'application/octet-stream',
          // Built assets carry a content hash in their names; index.html must always be fresh.
          'cache-control': candidate.endsWith('index.html')
            ? 'no-cache'
            : 'public, max-age=31536000, immutable',
        },
      });
    } catch {
      // Not there: fall back to index.html, then to the placeholder.
    }
  }
  return new Response(page, { headers: { 'content-type': 'text/html; charset=utf-8' } });
};

const page = `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>Kaiko</title></head>
<body><h1>Kaiko</h1><p>The Web UI is not built. Run <code>pnpm --filter @kaiko/web build</code>.</p></body>
</html>
`;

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
  const webDir = options.webDir ?? DEFAULT_WEB_DIR;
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
      return serveWeb(webDir, new URL(request.url).pathname.slice(`/${token}/`.length));
    },
  });
  await server.ready();
  const address = server.node?.server?.address();
  if (address === null || address === undefined || typeof address === 'string') {
    throw new Error('the server is not listening on a TCP port');
  }
  host = `127.0.0.1:${address.port}`;
  return {
    url: `http://${host}/${token}/`,
    feedback,
    close: async () => {
      await server.close(true);
      store.close();
    },
  };
};
