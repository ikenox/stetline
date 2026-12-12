import type { EdgeDiff, ParentEdge, StateNode } from './line-identity';

export type Commit = { readonly sha: string; readonly parents: readonly string[] };

/** How `a` relates to `b` in the commit graph. */
export type Ancestry = 'ancestor' | 'descendant' | 'identical' | 'diverged';

/** A recorded snapshot: the tree of the working tree and the HEAD it was taken on. */
export type SnapshotRef = { readonly tree: string; readonly head: string };

/** A snapshot as recorded in observation order. */
export type SnapshotRecord = SnapshotRef & { readonly seq: number; readonly observedAt: number };

/** The state id of a snapshot. */
export const snapshotId = (snapshot: SnapshotRef): string =>
  `snapshot:${snapshot.tree}:${snapshot.head}`;

export type GraphInput = {
  /** The commits of the branch since it left the mainline. */
  readonly commits: readonly Commit[];
  /** The old side of the displayed diff (O). Added as a base node unless it is one of `commits`. */
  readonly displayOld: string;
  /** Recorded snapshots, in observation order. */
  readonly snapshots: readonly SnapshotRecord[];
  /** The snapshot displayed as T, if any. It must be the last recorded snapshot on its HEAD. */
  readonly displaySnapshot?: SnapshotRef;
  readonly ancestry: (a: string, b: string) => Promise<Ancestry>;
  /** The diff of an edge between commits. */
  readonly commitDiff: (from: string, to: string) => Promise<EdgeDiff>;
  /** The diff of an edge that has a snapshot at either end, computed by local git. */
  readonly localDiff: (from: string, to: string) => Promise<EdgeDiff>;
  /** Whether the local repository has a commit, so that a snapshot can be diffed against it. */
  readonly hasLocalCommit: (sha: string) => Promise<boolean>;
};

export type Graph =
  | { readonly kind: 'ok'; readonly nodes: readonly StateNode[] }
  | { readonly kind: 'precondition-failed'; readonly reason: string };

/**
 * Builds the tracking graph, fetching every edge diff it needs.
 */
export const buildGraph = async (input: GraphInput): Promise<Graph> => {
  const commitIds = new Set(input.commits.map((commit) => commit.sha));
  const baseCandidates = new Set<string>();
  for (const commit of input.commits) {
    for (const parent of commit.parents) {
      if (!commitIds.has(parent)) {
        baseCandidates.add(parent);
      }
    }
  }
  if (!commitIds.has(input.displayOld)) {
    baseCandidates.add(input.displayOld);
  }

  const ordered = await orderByAncestry([...baseCandidates], input.ancestry);
  if (ordered.kind === 'failed') {
    return { kind: 'precondition-failed', reason: ordered.reason };
  }

  const nodes: StateNode[] = [];
  const [first, ...rest] = ordered.order;
  if (first !== undefined) {
    nodes.push({ id: first, edges: [] });
  }
  let previous = first;
  for (const base of rest) {
    if (previous !== undefined) {
      nodes.push({
        id: base,
        edges: [{ parent: previous, diff: await input.commitDiff(previous, base) }],
      });
    }
    previous = base;
  }

  const lastSnapshotOn = (head: string): SnapshotRecord | undefined =>
    input.snapshots.filter((snapshot) => snapshot.head === head).at(-1);

  const neededSnapshots = new Map<string, SnapshotRecord>();
  const needSnapshot = (snapshot: SnapshotRecord): void => {
    neededSnapshots.set(snapshotId(snapshot), snapshot);
  };

  for (const commit of input.commits) {
    const edges: ParentEdge[] = [];
    for (const parent of commit.parents) {
      edges.push({ parent, diff: await input.commitDiff(parent, commit.sha) });
    }
    // The observed-to-commit edge: the last snapshot observed on the first parent, after the parents.
    const firstParent = commit.parents[0];
    const observed = firstParent === undefined ? undefined : lastSnapshotOn(firstParent);
    if (observed !== undefined && (await input.hasLocalCommit(commit.sha))) {
      needSnapshot(observed);
      edges.push({
        parent: snapshotId(observed),
        diff: await input.localDiff(observed.tree, commit.sha),
      });
    }
    nodes.push({ id: commit.sha, edges });
  }

  if (input.displaySnapshot !== undefined) {
    const displayedId = snapshotId(input.displaySnapshot);
    const displayed = input.snapshots.find((snapshot) => snapshotId(snapshot) === displayedId);
    if (displayed !== undefined) {
      needSnapshot(displayed);
    }
  }

  // Snapshot parents: HEAD first, then the snapshot observed on the same HEAD just before the
  // first observation of this one. A state can be observed again later (A, B, A), and the records
  // of one state are one vertex; taking the parent of its first observation keeps the graph acyclic.
  const firstObservation = new Map<string, SnapshotRecord>();
  for (const snapshot of input.snapshots) {
    const id = snapshotId(snapshot);
    if (!firstObservation.has(id)) {
      firstObservation.set(id, snapshot);
    }
  }
  const pending = [...neededSnapshots.values()];
  const added = new Set<string>();
  const known = new Set([...commitIds, ...ordered.order]);
  while (pending.length > 0) {
    const snapshot = pending.pop();
    if (snapshot === undefined) {
      break;
    }
    const id = snapshotId(snapshot);
    if (added.has(id) || !known.has(snapshot.head)) {
      continue;
    }
    added.add(id);
    const edges: ParentEdge[] = [
      { parent: snapshot.head, diff: await input.localDiff(snapshot.head, snapshot.tree) },
    ];
    const first = firstObservation.get(id) ?? snapshot;
    const previousOnHead = input.snapshots
      .filter((candidate) => candidate.head === snapshot.head && candidate.seq < first.seq)
      .at(-1);
    if (previousOnHead !== undefined) {
      edges.push({
        parent: snapshotId(previousOnHead),
        diff: await input.localDiff(previousOnHead.tree, snapshot.tree),
      });
      pending.push(previousOnHead);
    }
    nodes.push({ id, edges });
  }

  return { kind: 'ok', nodes };
};

/**
 * Orders base nodes from the oldest. They must form a single chain of ancestors
 *.
 */
export const orderByAncestry = async (
  candidates: readonly string[],
  ancestry: (a: string, b: string) => Promise<Ancestry>,
): Promise<{ kind: 'ok'; order: string[] } | { kind: 'failed'; reason: string }> => {
  const order: string[] = [];
  for (const candidate of new Set(candidates)) {
    let index = 0;
    while (index < order.length) {
      const existing = order[index] ?? '';
      const relation = await ancestry(candidate, existing);
      if (relation === 'diverged') {
        return {
          kind: 'failed',
          reason: `base commits ${candidate} and ${existing} are not on one line of history`,
        };
      }
      if (relation === 'identical') {
        index = -1;
        break;
      }
      if (relation === 'ancestor') {
        break;
      }
      index++;
    }
    if (index !== -1) {
      order.splice(index, 0, candidate);
    }
  }
  for (let index = 1; index < order.length; index++) {
    const relation = await ancestry(order[index - 1] ?? '', order[index] ?? '');
    if (relation !== 'ancestor') {
      return {
        kind: 'failed',
        reason: `base commits ${order[index - 1]} and ${order[index]} are not on one line of history`,
      };
    }
  }
  return { kind: 'ok', order };
};
