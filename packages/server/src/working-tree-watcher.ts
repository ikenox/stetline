import { watch } from 'node:fs';
import type { FSWatcher } from 'node:fs';
import { join, sep } from 'node:path';

/** How long the files stay quiet before a change is told, in milliseconds. */
const QUIET_MS = 300;
/**
 * How long a change waits at most, in milliseconds: files that never stay quiet (a build in watch
 * mode, a log) do not keep a change from being told.
 */
const MAX_WAIT_MS = 2000;

export type WatchedDirectories = {
  /** The working tree's root. */
  readonly worktree: string;
  /** The working tree's own git directory, which has its HEAD. */
  readonly gitDir: string;
  /** The git directory every working tree of the repository shares, which has the refs. */
  readonly commonDir: string;
};

export type WatchOptions = {
  /**
   * The paths among `paths` (from the working tree's root) that the repository ignores. Changes
   * only to ignored files are not told. Without it, every change is told.
   */
  readonly ignored?: (paths: readonly string[]) => Promise<ReadonlySet<string>>;
  /** Where a failure is told, which the watcher does not stop for. */
  readonly log?: (message: string) => void;
};

/** An error's message, for a log line. */
const messageOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

export type Watcher = { close(): void };

/** Whether `name`, relative to the working tree's root, is in its `.git` (a plain repository's). */
const inDotGit = (name: string): boolean => name === '.git' || name.startsWith(`.git${sep}`);

/** A path as git names it: relative to the root, separated by slashes. */
const gitPath = (name: string): string => name.split(sep).join('/');

/**
 * Watches what a review of local changes is loaded from (REQ-SERVER-WATCH): the files of the
 * working tree, its HEAD, and the refs (branches, the remote's branches, packed refs), so that a
 * commit, a switch or a fetch is seen as well as an edit. Kaiko's own writes to the git
 * directories (objects, its index, its snapshot refs and data) are not watched.
 *
 * The OS tells of each change (FSEvents, inotify): nothing is polled. Changes are gathered until
 * the files stay quiet for a while, or at most for a longer while, and `onChange` is called once
 * for them, unless they were all to files the repository ignores. One call runs at a time: the
 * changes that come while it runs are told once it ends. However many files change, then, at most
 * one call runs and one waits. A change told is only a hint: whether the review moved is for
 * `onChange` to tell.
 */
export const watchWorkingTree = (
  directories: WatchedDirectories,
  onChange: () => Promise<void>,
  options: WatchOptions = {},
): Watcher => {
  let closed = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  /** When the first change gathered came, or undefined when none is. */
  let since: number | undefined;
  /** The files of the working tree changed, as git names them. */
  let paths = new Set<string>();
  /** Whether HEAD or a ref changed, or a change that names no file came. */
  let other = false;

  /** Tells the changes gathered, unless they were all to ignored files. */
  const tellOnce = async (): Promise<void> => {
    const changed = [...paths];
    const refs = other;
    paths = new Set();
    other = false;
    since = undefined;
    if (!refs && options.ignored !== undefined) {
      try {
        const ignored = await options.ignored(changed);
        if (changed.every((path) => ignored.has(path))) {
          return;
        }
      } catch (error) {
        // Whether they are ignored is unknown: told, for `onChange` to tell.
        options.log?.(`could not tell whether the files changed are ignored: ${messageOf(error)}`);
      }
    }
    if (!closed) {
      try {
        await onChange();
      } catch (error) {
        // The next change is told all the same.
        options.log?.(`a change of the working tree was not followed: ${messageOf(error)}`);
      }
    }
  };
  /** Whether a call of `onChange` runs, and whether changes were gathered meanwhile. */
  let running = false;
  let again = false;
  const tell = async (): Promise<void> => {
    if (running) {
      again = true;
      return;
    }
    running = true;
    try {
      do {
        again = false;
        await tellOnce();
      } while (again && !closed);
    } finally {
      running = false;
    }
  };
  /** Gathers a change: a file of the working tree, or else HEAD or a ref (`undefined`). */
  const changed = (path: string | undefined) => {
    if (path === undefined) {
      other = true;
    } else {
      paths.add(path);
    }
    since ??= Date.now();
    clearTimeout(timer);
    const wait = Math.max(0, Math.min(QUIET_MS, since + MAX_WAIT_MS - Date.now()));
    timer = setTimeout(() => void tell(), wait);
  };

  const watchers: FSWatcher[] = [];
  /** Watches a directory, gathering the changes whose name `relevant` accepts. */
  const follow = (
    directory: string,
    recursive: boolean,
    relevant: (name: string) => boolean,
    gathered: (name: string | null) => string | undefined,
  ): void => {
    try {
      const watcher = watch(directory, { recursive }, (_event, name) => {
        if (name === null || relevant(name)) {
          changed(gathered(name));
        }
      });
      // A watched directory that goes away (e.g. refs/remotes removed) is not fatal.
      watcher.on('error', () => watcher.close());
      watchers.push(watcher);
    } catch {
      // A directory that does not exist yet (e.g. no remote's refs) is not watched.
    }
  };

  const ofWorkingTree = (name: string | null) => (name === null ? undefined : gitPath(name));
  const ofGit = () => undefined;
  follow(directories.worktree, true, (name) => !inDotGit(name), ofWorkingTree);
  const headAndPackedRefs = new Set(['HEAD', 'packed-refs']);
  follow(directories.gitDir, false, (name) => headAndPackedRefs.has(name), ofGit);
  if (directories.commonDir !== directories.gitDir) {
    follow(directories.commonDir, false, (name) => name === 'packed-refs', ofGit);
  }
  follow(
    join(directories.commonDir, 'refs'),
    true,
    (name) => !name.startsWith(`kaiko${sep}`),
    ofGit,
  );

  return {
    close: () => {
      closed = true;
      clearTimeout(timer);
      for (const watcher of watchers) {
        watcher.close();
      }
    },
  };
};
