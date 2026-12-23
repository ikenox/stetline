import type { BundledLanguage } from 'shiki/langs';

import type { Token, Tokenize } from './highlight';

export type WorkerRequest = { readonly text: string; readonly language: BundledLanguage };
export type WorkerReply =
  | { readonly kind: 'done'; readonly lines: readonly (readonly Token[])[] }
  | { readonly kind: 'failed'; readonly reason: string };

/** The parts of a `Worker` used here. */
export type TokenizeWorker = Pick<Worker, 'postMessage' | 'terminate'> & {
  onmessage: ((event: MessageEvent<WorkerReply>) => void) | null;
  onerror: ((event: ErrorEvent) => void) | null;
};

/** A text that takes longer than this to highlight is shown plain (REQ-WEB-HIGHLIGHT). */
const LIMIT_MS = 5000;

/**
 * Highlights texts in a worker started with `start`, one at a time in the order asked, so that each
 * has the whole of `limitMs` to itself. Highlighting cannot be interrupted, so a worker that runs
 * over the limit is terminated, and the next text starts another.
 */
export const createWorkerTokenizer = (start: () => TokenizeWorker, limitMs: number): Tokenize => {
  let worker: TokenizeWorker | undefined;
  let last: Promise<unknown> = Promise.resolve();

  const run = (request: WorkerRequest) =>
    new Promise<readonly (readonly Token[])[] | undefined>((resolve, reject) => {
      const current = (worker ??= start());
      const discard = () => {
        current.terminate();
        worker = undefined;
      };
      const timer = setTimeout(() => {
        discard();
        resolve(undefined);
      }, limitMs);
      current.onmessage = ({ data }) => {
        clearTimeout(timer);
        if (data.kind === 'done') {
          resolve(data.lines);
        } else {
          reject(new Error(data.reason));
        }
      };
      current.onerror = (event) => {
        clearTimeout(timer);
        discard();
        reject(new Error(event.message));
      };
      current.postMessage(request);
    });

  return (text, language) => {
    const result = last.then(() => run({ text, language }));
    // The next text is highlighted whether or not this one could be.
    last = result.catch(() => undefined);
    return result;
  };
};

/** Highlights in the page's one worker, so that the page stays responsive meanwhile. */
export const tokenizeInWorker: Tokenize = createWorkerTokenizer(
  () => new Worker(new URL('./tokenize-worker.ts', import.meta.url), { type: 'module' }),
  LIMIT_MS,
);
