import { describe, expect, test } from 'vitest';

import type { EdgeDiff } from '../lineage/line-identity';
import { DiffCache } from './diff-cache';

const known: EdgeDiff = { kind: 'known', files: [] };
const unknown: EdgeDiff = { kind: 'unknown', reason: 'too large' };

describe('DiffCache', () => {
  test('computes a diff once per pair of objects', async () => {
    const cache = new DiffCache();
    let calls = 0;
    const compute = () => {
      calls++;
      return Promise.resolve(known);
    };
    expect(await cache.get('a', 'b', compute)).toBe(known);
    expect(await cache.get('a', 'b', compute)).toBe(known);
    await cache.get('b', 'a', compute);
    expect(calls).toBe(2);
  });

  test('does not cache unknown diffs', async () => {
    const cache = new DiffCache();
    let calls = 0;
    const compute = () => {
      calls++;
      return Promise.resolve(unknown);
    };
    await cache.get('a', 'b', compute);
    await cache.get('a', 'b', compute);
    expect(calls).toBe(2);
  });

  test('drops the oldest entry beyond its limit', async () => {
    const cache = new DiffCache(1);
    let calls = 0;
    const compute = () => {
      calls++;
      return Promise.resolve(known);
    };
    await cache.get('a', 'b', compute);
    await cache.get('c', 'd', compute);
    await cache.get('a', 'b', compute);
    expect(calls).toBe(3);
  });
});
