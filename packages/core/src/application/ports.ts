import type { EdgeDiff } from '../domain/line-identity';

export type CommandResult = {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
  /** Whether the output was cut short by the host. */
  readonly truncated?: boolean;
};

export type CommandOptions = {
  readonly cwd?: string;
  readonly env?: Readonly<Record<string, string>>;
  readonly stdin?: string;
};

/** Runs a command without a shell. `argv[0]` is the executable. */
export interface CommandRunner {
  run(argv: readonly string[], options?: CommandOptions): Promise<CommandResult>;
}

/** A persistent key-value store of JSON values. */
export interface Storage {
  get(key: string): Promise<unknown>;
  set(key: string, value: unknown): Promise<void>;
  delete(key: string): Promise<void>;
  keys(): Promise<string[]>;
}

/** Where feedback messages go (REQ-COMMENT-FILL, REQ-COMMENT-SUBMIT). */
export interface FeedbackSink {
  /** Puts the text into the prompt box as a draft for the person to send. */
  fill(text: string): Promise<void>;
  /** Sends the text as a prompt that starts a turn. */
  submit(text: string): Promise<void>;
}

export interface Clock {
  /** Milliseconds since the epoch. */
  now(): Promise<number>;
}

export type Commit = { readonly sha: string; readonly parents: readonly string[] };

/** How `a` relates to `b` in the commit graph. */
export type Ancestry = 'ancestor' | 'descendant' | 'identical' | 'diverged';

/** Access to the local git repository. */
export interface LocalRepository {
  /** The absolute path of the working tree's top-level directory. */
  root(): Promise<string>;
  head(): Promise<string>;
  /** The commit of the mainline (the remote's default branch). */
  mainline(): Promise<string>;
  mergeBase(a: string, b: string): Promise<string>;
  /** Commits reachable from `to` but not from `from`, with their parents. */
  commits(from: string, to: string): Promise<readonly Commit[]>;
  /** Writes the working tree, untracked files included, as a tree object (LID-SNAPSHOT-CREATE). */
  snapshot(): Promise<string>;
  /** Keeps a snapshot reachable (LID-SNAPSHOT-RETAIN). */
  retain(snapshot: SnapshotRef): Promise<void>;
  release(snapshot: SnapshotRef): Promise<void>;
  /** The diff between two tree-ish objects (commits or trees). */
  diff(from: string, to: string): Promise<EdgeDiff>;
  ancestry(a: string, b: string): Promise<Ancestry>;
  hasCommit(sha: string): Promise<boolean>;
}

/** A recorded snapshot: the tree of the working tree and the HEAD it was taken on. */
export type SnapshotRef = { readonly tree: string; readonly head: string };
