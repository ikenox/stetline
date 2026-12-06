import { describe, expect, test } from 'vitest';

import type { EdgeDiff } from '../domain/line-identity';
import type { GraphInput, SnapshotRecord } from './graph';
import { buildGraph, orderByAncestry, snapshotId } from './graph';
import type { Ancestry } from './ports';

/** A linear history where a commit is an ancestor of every later one in `order`. */
const linear =
  (order: readonly string[]) =>
  (a: string, b: string): Promise<Ancestry> => {
    const left = order.indexOf(a);
    const right = order.indexOf(b);
    if (left === -1 || right === -1) {
      return Promise.resolve('diverged');
    }
    return Promise.resolve(left === right ? 'identical' : left < right ? 'ancestor' : 'descendant');
  };

const noDiff = (): Promise<EdgeDiff> => Promise.resolve({ kind: 'known', files: [] });

const input = (overrides: Partial<GraphInput>): GraphInput => ({
  commits: [],
  displayOld: 'F',
  snapshots: [],
  ancestry: linear(['F', 'B1', 'B2']),
  commitDiff: noDiff,
  localDiff: noDiff,
  hasLocalCommit: () => Promise.resolve(true),
  ...overrides,
});

const edgesOf = (graph: Awaited<ReturnType<typeof buildGraph>>, id: string) =>
  graph.kind === 'ok'
    ? graph.nodes.find((node) => node.id === id)?.edges.map((edge) => edge.parent)
    : undefined;

const snapshot = (tree: string, head: string, seq: number): SnapshotRecord => ({
  tree,
  head,
  seq,
  observedAt: 0,
});

describe('buildGraph', () => {
  test('LID-GRAPH-NODES: includes the commits, their outside parents and O', async () => {
    const graph = await buildGraph(
      input({
        commits: [
          { sha: 'C1', parents: ['F'] },
          { sha: 'M', parents: ['C1', 'B2'] },
        ],
        displayOld: 'B2',
      }),
    );
    expect(graph.kind === 'ok' && graph.nodes.map((node) => node.id)).toEqual([
      'F',
      'B2',
      'C1',
      'M',
    ]);
  });

  test('LID-GRAPH-EDGES: commits have edges from each parent in order, base nodes from the previous one', async () => {
    const graph = await buildGraph(
      input({
        commits: [
          { sha: 'C1', parents: ['F'] },
          { sha: 'M', parents: ['C1', 'B2'] },
        ],
        displayOld: 'B1',
      }),
    );
    expect(edgesOf(graph, 'F')).toEqual([]);
    expect(edgesOf(graph, 'B1')).toEqual(['F']);
    expect(edgesOf(graph, 'B2')).toEqual(['B1']);
    expect(edgesOf(graph, 'M')).toEqual(['C1', 'B2']);
  });

  test('LID-GRAPH-EDGES: fetches each edge diff from its parent to its child', async () => {
    const fetched: string[] = [];
    await buildGraph(
      input({
        commits: [{ sha: 'C1', parents: ['F'] }],
        commitDiff: (from, to) => {
          fetched.push(`${from}->${to}`);
          return noDiff();
        },
      }),
    );
    expect(fetched).toEqual(['F->C1']);
  });

  test('LID-GRAPH-PRECONDITION: fails when base nodes are not on one line of history', async () => {
    const graph = await buildGraph(
      input({ commits: [{ sha: 'M', parents: ['F', 'X'] }], ancestry: linear(['F']) }),
    );
    expect(graph.kind).toBe('precondition-failed');
  });

  test('a commit of the target used as O is not a base node', async () => {
    const graph = await buildGraph(
      input({ commits: [{ sha: 'C1', parents: ['F'] }], displayOld: 'C1' }),
    );
    expect(graph.kind === 'ok' && graph.nodes.map((node) => node.id)).toEqual(['F', 'C1']);
  });

  test('LID-SNAPSHOT-PARENTS: a snapshot has HEAD first and the previous snapshot on the same HEAD second', async () => {
    const snapshots = [snapshot('t1', 'F', 1), snapshot('other', 'B1', 2), snapshot('t2', 'F', 3)];
    const graph = await buildGraph(input({ snapshots, displaySnapshot: snapshots[2]! }));
    expect(edgesOf(graph, snapshotId(snapshot('t2', 'F', 3)))).toEqual([
      'F',
      snapshotId(snapshot('t1', 'F', 1)),
    ]);
    expect(edgesOf(graph, snapshotId(snapshot('t1', 'F', 1)))).toEqual(['F']);
    expect(edgesOf(graph, snapshotId(snapshot('other', 'B1', 2)))).toBeUndefined();
  });

  test('LID-SNAPSHOT-PARENTS: snapshot edges are local diffs from the parent to the snapshot tree', async () => {
    const fetched: string[] = [];
    const snapshots = [snapshot('t1', 'F', 1), snapshot('t2', 'F', 2)];
    await buildGraph(
      input({
        snapshots,
        displaySnapshot: snapshots[1]!,
        localDiff: (from, to) => {
          fetched.push(`${from}->${to}`);
          return noDiff();
        },
      }),
    );
    expect(fetched.toSorted()).toEqual(['F->t1', 'F->t2', 't1->t2']);
  });

  test('LID-OBSERVED-COMMIT-EDGE: a commit gets an edge from the last snapshot on its first parent, after its parents', async () => {
    const snapshots = [snapshot('t1', 'F', 1), snapshot('t2', 'F', 2)];
    const fetched: string[] = [];
    const graph = await buildGraph(
      input({
        commits: [{ sha: 'C1', parents: ['F'] }],
        snapshots,
        localDiff: (from, to) => {
          fetched.push(`${from}->${to}`);
          return noDiff();
        },
      }),
    );
    expect(edgesOf(graph, 'C1')).toEqual(['F', snapshotId(snapshots[1]!)]);
    expect(fetched).toContain('t2->C1');
  });

  test('LID-OBSERVED-COMMIT-EDGE: there is no such edge when the commit is not in the local repository', async () => {
    const graph = await buildGraph(
      input({
        commits: [{ sha: 'C1', parents: ['F'] }],
        snapshots: [snapshot('t1', 'F', 1)],
        hasLocalCommit: () => Promise.resolve(false),
      }),
    );
    expect(edgesOf(graph, 'C1')).toEqual(['F']);
  });
});

describe('orderByAncestry', () => {
  test('orders base nodes from the oldest and drops duplicates', async () => {
    expect(await orderByAncestry(['B2', 'F', 'B1', 'F'], linear(['F', 'B1', 'B2']))).toEqual({
      kind: 'ok',
      order: ['F', 'B1', 'B2'],
    });
  });

  test('treats identical commits as one', async () => {
    const identical = (): Promise<Ancestry> => Promise.resolve('identical');
    expect(await orderByAncestry(['A', 'B'], identical)).toEqual({ kind: 'ok', order: ['A'] });
  });

  test('LID-GRAPH-PRECONDITION: fails for diverged commits', async () => {
    const result = await orderByAncestry(['F', 'X'], linear(['F']));
    expect(result.kind).toBe('failed');
  });
});
