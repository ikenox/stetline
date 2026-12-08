import type { SnapshotRecord, SnapshotRef } from '@kaiko/lineage';
import { describe, expect, test } from 'vitest';

import { recordSnapshot } from './snapshot';

/** An in-memory store of the snapshots of one working tree, and the refs retained for them. */
const setup = (initial: readonly SnapshotRecord[] = []) => {
  const records = [...initial];
  const touched: { seq: number; now: number }[] = [];
  const retained: SnapshotRef[] = [];
  const deps = {
    store: {
      snapshots: () => Promise.resolve([...records]),
      touchSnapshot: (_worktree: string, seq: number, now: number) => {
        touched.push({ seq, now });
        return Promise.resolve();
      },
      addSnapshot: (_worktree: string, ref: SnapshotRef, now: number) => {
        const record = { ...ref, seq: records.length, observedAt: now };
        records.push(record);
        return Promise.resolve(record);
      },
    },
    local: {
      retain: (ref: SnapshotRef) => {
        retained.push(ref);
        return Promise.resolve();
      },
    },
  };
  return { deps, records, touched, retained };
};

describe('recordSnapshot', () => {
  test('records the first observation and keeps it reachable', async () => {
    const { deps, records, retained } = setup();
    const ref = { tree: 'W', head: 'H' };
    expect(await recordSnapshot(deps, '/repo', ref, 10)).toEqual({
      ...ref,
      seq: 0,
      observedAt: 10,
    });
    expect(records).toHaveLength(1);
    expect(retained).toEqual([ref]);
  });

  test('records nothing new for the same contents on the same HEAD, and marks it used', async () => {
    const last = { tree: 'W', head: 'H', seq: 0, observedAt: 10 };
    const { deps, records, touched, retained } = setup([last]);
    expect(await recordSnapshot(deps, '/repo', { tree: 'W', head: 'H' }, 20)).toEqual({
      ...last,
      observedAt: 20,
    });
    expect(records).toEqual([last]);
    expect(touched).toEqual([{ seq: 0, now: 20 }]);
    expect(retained).toEqual([]);
  });

  test('records changed contents as a new snapshot', async () => {
    const { deps, records, touched } = setup([{ tree: 'W', head: 'H', seq: 0, observedAt: 10 }]);
    await recordSnapshot(deps, '/repo', { tree: 'X', head: 'H' }, 20);
    expect(records.map((record) => record.tree)).toEqual(['W', 'X']);
    expect(touched).toEqual([]);
  });

  test('records the same contents on another HEAD as a new snapshot', async () => {
    const { deps, records } = setup([{ tree: 'W', head: 'G', seq: 0, observedAt: 10 }]);
    await recordSnapshot(deps, '/repo', { tree: 'W', head: 'H' }, 20);
    expect(records.map((record) => record.head)).toEqual(['G', 'H']);
  });
});
