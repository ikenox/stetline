import type { EdgeDiff } from '../lineage/line-identity';

/**
 * Caches diffs between two objects named by their full SHAs, which never change. Unknown diffs are
 * not cached, so that a later attempt can obtain them.
 */
export class DiffCache {
  readonly #entries = new Map<string, EdgeDiff>();
  readonly #limit: number;

  constructor(limit = 2000) {
    this.#limit = limit;
  }

  async get(from: string, to: string, compute: () => Promise<EdgeDiff>): Promise<EdgeDiff> {
    const key = `${from}..${to}`;
    const cached = this.#entries.get(key);
    if (cached !== undefined) {
      return cached;
    }
    const diff = await compute();
    if (diff.kind === 'known') {
      if (this.#entries.size >= this.#limit) {
        const oldest = this.#entries.keys().next();
        if (oldest.done !== true) {
          this.#entries.delete(oldest.value);
        }
      }
      this.#entries.set(key, diff);
    }
    return diff;
  }
}
