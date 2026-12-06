import { serve } from 'srvx';
import type { ServerMiddleware } from 'srvx';

export type KaikoServer = {
  /** The Web UI's URL, including the per-launch token. */
  readonly url: string;
  close(): Promise<void>;
};

const page = `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>Kaiko</title></head>
<body><h1>Kaiko</h1></body>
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
export const startServer = async (): Promise<KaikoServer> => {
  const token = crypto.randomUUID();
  let host = '';
  const server = serve({
    hostname: '127.0.0.1',
    port: 0,
    silent: true,
    gracefulShutdown: false,
    middleware: [hostCheck(() => host), tokenCheck(token)],
    fetch: () => new Response(page, { headers: { 'content-type': 'text/html; charset=utf-8' } }),
  });
  await server.ready();
  const address = server.node?.server?.address();
  if (address === null || address === undefined || typeof address === 'string') {
    throw new Error('the server is not listening on a TCP port');
  }
  host = `127.0.0.1:${address.port}`;
  return { url: `http://${host}/${token}/`, close: () => server.close(true) };
};
