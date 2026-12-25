import type { SnapshotRef } from '@stetline/lineage';
import { describe, expect, test } from 'vitest';

import { prune, RETENTION_MS } from './retention';

const setup = (expired: readonly SnapshotRef[]) => {
  const limits: number[] = [];
  const released: SnapshotRef[] = [];
  const deps = {
    store: {
      prune: (limit: number) => {
        limits.push(limit);
        return Promise.resolve(expired);
      },
    },
    local: {
      release: (snapshot: SnapshotRef) => {
        released.push(snapshot);
        return Promise.resolve();
      },
    },
  };
  return { deps, limits, released };
};

describe('prune', () => {
  test('keeps data for 90 days', () => {
    expect(RETENTION_MS).toBe(90 * 24 * 60 * 60 * 1000);
  });

  test('deletes data last used more than 90 days ago and releases the snapshots left unused', async () => {
    const expired = [
      { tree: 't1', head: 'h' },
      { tree: 't2', head: 'h' },
    ];
    const { deps, limits, released } = setup(expired);
    await prune(deps, RETENTION_MS + 5);
    expect(limits).toEqual([5]);
    expect(released).toEqual(expired);
  });

  test('releases nothing when no snapshot expired', async () => {
    const { deps, released } = setup([]);
    await prune(deps, RETENTION_MS);
    expect(released).toEqual([]);
  });
});
