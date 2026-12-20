import { serve } from 'srvx';

import type { FeedbackLog } from './feedback-log';
import { hostCheck, tokenCheck } from './guards';

/** The feed of a feedback log over HTTP: where an adapter reads it from. */
export type FeedbackFeed = {
  /** The feed's URL, including the per-launch token. */
  readonly url: string;
  close(): Promise<void>;
};

/** How long a read waits for feedback when it does not say, and at most, in seconds. */
const DEFAULT_WAIT = 25;
const MAX_WAIT = 55;

/**
 * Serves `log` on 127.0.0.1, at a random port and a new token: `GET <url>?after=<cursor>&wait=<s>`
 * answers `{ feedback: [{ text, cursor }], cursor }` as soon as there is feedback after the cursor, or with
 * none after the wait. The contract is the `kaiko_feedback_feed` tool's (packages/mcp).
 *
 * Each read ends with the feedback it answers instead of streaming it, so that a reader gets each
 * piece at once even through an HTTP client that hands over a body only when it has ended.
 */
export const startFeedbackFeed = async (log: FeedbackLog): Promise<FeedbackFeed> => {
  const token = crypto.randomUUID();
  const path = `/${token}/feedback`;
  // Ends the reads still waiting when the feed closes, so that nothing outlives close().
  const closing = new AbortController();
  let host = '';
  const server = serve({
    hostname: '127.0.0.1',
    port: 0,
    silent: true,
    gracefulShutdown: false,
    middleware: [hostCheck(() => host), tokenCheck(token)],
    fetch: async (request) => {
      const url = new URL(request.url);
      if (url.pathname !== path) {
        return new Response('Not Found', { status: 404 });
      }
      if (request.method !== 'GET') {
        return new Response('Method Not Allowed', { status: 405, headers: { allow: 'GET' } });
      }
      const waitParam = url.searchParams.get('wait');
      const wait = waitParam === null ? DEFAULT_WAIT : Number(waitParam);
      if (waitParam === '' || !Number.isFinite(wait) || wait < 0 || wait > MAX_WAIT) {
        return new Response(`wait must be a number of seconds from 0 to ${MAX_WAIT}`, {
          status: 400,
        });
      }
      const read = await log.wait(
        url.searchParams.get('after') ?? undefined,
        wait * 1000,
        AbortSignal.any([closing.signal, request.signal]),
      );
      return Response.json(read, { headers: { 'cache-control': 'no-store' } });
    },
  });
  await server.ready();
  const address = server.node?.server?.address();
  if (address === null || address === undefined || typeof address === 'string') {
    throw new Error('the feedback feed is not listening on a TCP port');
  }
  host = `127.0.0.1:${address.port}`;
  return {
    url: `http://${host}${path}`,
    close: async () => {
      closing.abort();
      await server.close(true);
    },
  };
};
