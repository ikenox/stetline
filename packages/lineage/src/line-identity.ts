import type { FileDiff } from './diff';

/**
 * Where a line was born: the state it first appeared in, and its path and line number there
 *.
 */
export type Birth = { readonly state: string; readonly path: string; readonly line: number };

/** The diff of one edge of the tracking graph, or `unknown` when it could not be obtained. */
export type EdgeDiff =
  | { readonly kind: 'known'; readonly files: readonly FileDiff[] }
  | { readonly kind: 'unknown'; readonly reason: string };

/** An edge from a parent state. Edges of a state are ordered as its parents. */
export type ParentEdge = { readonly parent: string; readonly diff: EdgeDiff };

/** A state of the tracking graph. A state without edges is a root. */
export type StateNode = { readonly id: string; readonly edges: readonly ParentEdge[] };

/** The resolved origin of a range of lines. */
type Origin = Birth | 'untrackable';

/** Lines `start .. start + length - 1` of a file; `length` may be `Infinity` for the tail. */
type Segment = { readonly start: number; readonly length: number; readonly origin: Origin };

/** A run of unchanged lines: new-side lines `newStart ..` correspond to old-side lines `oldStart ..`. */
export type UnchangedRun = {
  readonly newStart: number;
  readonly oldStart: number;
  readonly length: number;
};

export class UnknownStateError extends Error {
  override readonly name = 'UnknownStateError';
}

/** The tracking graph has a cycle, which a history never has: a bug in building the graph. */
export class CyclicGraphError extends Error {
  override readonly name = 'CyclicGraphError';
}

const segmentKey = (state: string, path: string): string => JSON.stringify([state, path]);

/**
 * Derives the unchanged runs of a file diff, including the implicit runs between and after hunks.
 * The last run is infinite because diffs do not state file lengths.
 */
export const unchangedRuns = (file: FileDiff): UnchangedRun[] => {
  const runs: UnchangedRun[] = [];
  let oldLine = 1;
  let newLine = 1;
  const push = (length: number) => {
    if (length > 0) {
      const last = runs.at(-1);
      if (
        last !== undefined &&
        last.newStart + last.length === newLine &&
        last.oldStart + last.length === oldLine
      ) {
        runs[runs.length - 1] = { ...last, length: last.length + length };
      } else {
        runs.push({ newStart: newLine, oldStart: oldLine, length });
      }
    }
  };
  for (const hunk of file.hunks) {
    // A hunk with zero lines on a side reports the line before the change as its start.
    const hunkOld = hunk.oldLines === 0 ? hunk.oldStart + 1 : hunk.oldStart;
    const gap = hunkOld - oldLine;
    push(gap);
    oldLine += gap;
    newLine += gap;
    for (const line of hunk.lines) {
      switch (line.kind) {
        case 'context':
          push(1);
          oldLine++;
          newLine++;
          break;
        case 'del':
          oldLine++;
          break;
        case 'add':
          newLine++;
          break;
      }
    }
  }
  push(Infinity);
  return runs;
};

/**
 * Computes births over a tracking graph using
 * only hunk line numbers. Results are memoized per state and path.
 */
export class BirthResolver {
  readonly #nodes: ReadonlyMap<string, StateNode>;
  readonly #cache = new Map<string, readonly Segment[]>();

  constructor(nodes: Iterable<StateNode>) {
    this.#nodes = new Map([...nodes].map((node) => [node.id, node]));
  }

  /** The birth of `line` of `path` in `state`, or `untrackable`. */
  birthOf(state: string, path: string, line: number): Origin {
    const segment = this.#segments(state, path).find(
      (candidate) => line >= candidate.start && line < candidate.start + candidate.length,
    );
    if (segment === undefined) {
      return 'untrackable';
    }
    if (segment.origin === 'untrackable') {
      return 'untrackable';
    }
    return { ...segment.origin, line: segment.origin.line + (line - segment.start) };
  }

  /**
   * The text of a line born by an edge diff, when the diff shows it (used to check
   * the content invariant). Lines born at a root have no known text.
   */
  bornText(birth: Birth): string | undefined {
    const node = this.#nodes.get(birth.state);
    const first = node?.edges[0];
    if (first === undefined || first.diff.kind === 'unknown') {
      return undefined;
    }
    const file = first.diff.files.find((candidate) => candidate.newPath === birth.path);
    for (const hunk of file?.hunks ?? []) {
      for (const line of hunk.lines) {
        if (line.kind === 'add' && line.newLine === birth.line) {
          return line.text;
        }
      }
    }
    return undefined;
  }

  /**
   * Resolves with an explicit stack rather than recursion, so that a long history does not
   * exhaust the call stack.
   */
  #segments(state: string, path: string): readonly Segment[] {
    const key = segmentKey(state, path);
    const stack: { readonly state: string; readonly path: string; readonly key: string }[] = [
      { state, path, key },
    ];
    const onStack = new Set([key]);
    for (let top = stack.at(-1); top !== undefined; top = stack.at(-1)) {
      if (this.#cache.has(top.key)) {
        stack.pop();
        onStack.delete(top.key);
        continue;
      }
      const result = this.#resolve(top.state, top.path);
      if (result.kind === 'needs') {
        const needKey = segmentKey(result.state, result.path);
        if (onStack.has(needKey)) {
          throw new CyclicGraphError(
            `the tracking graph has a cycle through ${result.state} (${result.path})`,
          );
        }
        stack.push({ state: result.state, path: result.path, key: needKey });
        onStack.add(needKey);
        continue;
      }
      this.#cache.set(top.key, result.segments);
      stack.pop();
      onStack.delete(top.key);
    }
    const segments = this.#cache.get(key);
    if (segments === undefined) {
      throw new Error(`the segments of ${state} (${path}) were not resolved`);
    }
    return segments;
  }

  /**
   * The segments of `path` in `state`, or the parent segments it needs first when they are not
   * resolved yet.
   */
  #resolve(
    state: string,
    path: string,
  ):
    | { readonly kind: 'resolved'; readonly segments: readonly Segment[] }
    | { readonly kind: 'needs'; readonly state: string; readonly path: string } {
    const node = this.#nodes.get(state);
    if (node === undefined) {
      throw new UnknownStateError(`state is not in the tracking graph: ${state}`);
    }
    if (node.edges.length === 0) {
      return {
        kind: 'resolved',
        segments: [{ start: 1, length: Infinity, origin: { state, path, line: 1 } }],
      };
    }

    const resolved: Segment[] = [];
    let unassigned: { start: number; length: number }[] = [{ start: 1, length: Infinity }];

    for (const edge of node.edges) {
      if (unassigned.length === 0) {
        break;
      }
      if (edge.diff.kind === 'unknown') {
        // Whether this edge maps the remaining lines cannot be decided.
        for (const range of unassigned) {
          resolved.push({ ...range, origin: 'untrackable' });
        }
        unassigned = [];
        break;
      }
      const file = edge.diff.files.find((candidate) => candidate.newPath === path);
      if (file?.status === 'added') {
        continue;
      }
      if (file?.binary === true) {
        for (const range of unassigned) {
          resolved.push({ ...range, origin: 'untrackable' });
        }
        unassigned = [];
        break;
      }
      const parentPath = file?.oldPath ?? path;
      const runs: readonly UnchangedRun[] =
        file === undefined ? [{ newStart: 1, oldStart: 1, length: Infinity }] : unchangedRuns(file);
      const parentSegments = this.#cache.get(segmentKey(edge.parent, parentPath));
      if (parentSegments === undefined) {
        return { kind: 'needs', state: edge.parent, path: parentPath };
      }

      const stillUnassigned: { start: number; length: number }[] = [];
      for (const range of unassigned) {
        let cursor = range.start;
        const rangeEnd = range.start + range.length;
        for (const run of runs) {
          const runEnd = run.newStart + run.length;
          const from = Math.max(cursor, run.newStart);
          const to = Math.min(rangeEnd, runEnd);
          if (from >= to) {
            continue;
          }
          if (from > cursor) {
            stillUnassigned.push({ start: cursor, length: from - cursor });
          }
          resolved.push(
            ...mapThrough(parentSegments, from, to - from, run.oldStart + (from - run.newStart)),
          );
          cursor = to;
        }
        if (cursor < rangeEnd) {
          stillUnassigned.push({ start: cursor, length: rangeEnd - cursor });
        }
      }
      unassigned = stillUnassigned;
    }

    for (const range of unassigned) {
      resolved.push({ ...range, origin: { state, path, line: range.start } });
    }
    return {
      kind: 'resolved',
      segments: resolved.toSorted((left, right) => left.start - right.start),
    };
  }
}

/**
 * Maps `length` lines starting at `start` in a child onto the parent's lines starting at
 * `parentStart`, splitting at the parent's segment boundaries.
 */
const mapThrough = (
  parentSegments: readonly Segment[],
  start: number,
  length: number,
  parentStart: number,
): Segment[] => {
  const result: Segment[] = [];
  let offset = 0;
  while (offset < length) {
    const parentLine = parentStart + offset;
    const segment = parentSegments.find(
      (candidate) =>
        parentLine >= candidate.start && parentLine < candidate.start + candidate.length,
    );
    if (segment === undefined) {
      result.push({ start: start + offset, length: length - offset, origin: 'untrackable' });
      break;
    }
    const available = segment.start + segment.length - parentLine;
    const take = Math.min(available, length - offset);
    const origin: Origin =
      segment.origin === 'untrackable'
        ? 'untrackable'
        : { ...segment.origin, line: segment.origin.line + (parentLine - segment.start) };
    result.push({ start: start + offset, length: take, origin });
    offset += take;
  }
  return result;
};
