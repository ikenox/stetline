import type { FeedbackLog } from './feedback-log';

/** How long a read waits for feedback when it does not say, and at most, in seconds. */
const DEFAULT_WAIT = 25;
const MAX_WAIT = 55;

/**
 * Answers a read of the feedback feed: `GET <feed>?after=<cursor>&wait=<s>` answers
 * `{ feedback: [{ text, cursor }], cursor }` as soon as there is feedback in `log` after the
 * cursor, or with none after the wait or once `signal` aborts. The contract is the
 * `stetline_feedback_feed` tool's (packages/mcp).
 *
 * Each read ends with the feedback it answers instead of streaming it, so that a reader gets each
 * piece at once even through an HTTP client that hands over a body only when it has ended.
 */
export const readFeed = async (
  request: Request,
  log: FeedbackLog,
  signal: AbortSignal,
): Promise<Response> => {
  if (request.method !== 'GET') {
    return new Response('Method Not Allowed', { status: 405, headers: { allow: 'GET' } });
  }
  const url = new URL(request.url);
  const waitParam = url.searchParams.get('wait');
  const wait = waitParam === null ? DEFAULT_WAIT : Number(waitParam);
  if (waitParam === '' || !Number.isFinite(wait) || wait < 0 || wait > MAX_WAIT) {
    return new Response(`wait must be a number of seconds from 0 to ${MAX_WAIT}`, { status: 400 });
  }
  const read = await log.wait(
    url.searchParams.get('after') ?? undefined,
    wait * 1000,
    AbortSignal.any([signal, request.signal]),
  );
  return Response.json(read, { headers: { 'cache-control': 'no-store' } });
};
