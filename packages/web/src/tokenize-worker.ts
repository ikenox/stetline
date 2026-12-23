import { tokenize } from './tokenize';
import type { WorkerReply, WorkerRequest } from './tokenize-in-worker';

// Highlights the texts it is sent, one reply for each, away from the page's own thread.

const reply = (message: WorkerReply): void => {
  self.postMessage(message);
};

self.addEventListener('message', ({ data }: MessageEvent<WorkerRequest>) => {
  tokenize(data.text, data.language).then(
    (lines) => reply({ kind: 'done', lines }),
    (error: unknown) => reply({ kind: 'failed', reason: String(error) }),
  );
});
