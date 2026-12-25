import { REPOSITORY_NAMESPACE } from '@stetline/git';
import { watch } from 'node:fs';
import type { FSWatcher } from 'node:fs';
import { lstat, readdir } from 'node:fs/promises';
import { isAbsolute, join, relative, sep } from 'node:path';

/** How long the files stay quiet before a change is told, in milliseconds. */
export const QUIET_MS = 300;
/**
 * How long a change waits at most, in milliseconds: files that never stay quiet (a build in watch
 * mode, a log) do not keep a change from being told.
 */
export const MAX_WAIT_MS = 2000;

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
  /**
   * How the working tree is watched. `recursive`: one watch of the whole tree, as macOS
   * (FSEvents) and Windows watch a tree. `directories`: one watch of each directory not ignored,
   * as elsewhere (Linux) a recursive watch would watch every file and directory, ignored ones
   * too (`node_modules`, `.git/objects`). By default, as the platform does best.
   */
  readonly strategy?: 'recursive' | 'directories';
  /** How many directories are watched at most, one by one (`directories`). */
  readonly maxDirectories?: number;
};

/** How many directories are watched at most, one by one, by default. */
const MAX_DIRECTORIES = 20_000;

export type Watcher = {
  close(): void;
  /** The directories watched one by one (`directories`), from the root (`''` for the root). */
  watching(): readonly string[];
};

/** An error's message, for a log line. */
const messageOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

/**
 * The git directories inside the working tree, relative to its root: `.git`, and the git
 * directories themselves when they are inside it under another name (e.g. `--git-dir=.dotfiles`).
 * Stetline writes there (its index, objects, refs, data), so changes there are not the working
 * tree's.
 */
const gitDirectoriesWithin = (directories: WatchedDirectories): readonly string[] => {
  const within = new Set(['.git']);
  for (const directory of [directories.gitDir, directories.commonDir]) {
    const path = relative(directories.worktree, directory);
    if (path !== '' && !path.startsWith('..') && !isAbsolute(path)) {
      within.add(path);
    }
  }
  return [...within];
};

/** Whether `name` is `directory` or inside it. */
const isWithin = (name: string, directory: string): boolean =>
  name === directory || name.startsWith(`${directory}${sep}`);

/** A path as git names it: relative to the root, separated by slashes. */
const gitPath = (name: string): string => name.split(sep).join('/');

export type ChangeGatherer = {
  /** Gathers a change: a file of the working tree (as git names it), or else HEAD or a ref. */
  changed(path: string | undefined): void;
  /** Tells nothing more; a call of `onChange` under way runs to its end. */
  close(): void;
};

/**
 * Gathers changes and tells them to `onChange`, so that however many come, few calls are made.
 * Changes are gathered until none comes for a while (`QUIET_MS`), or at most for a longer while
 * (`MAX_WAIT_MS`), and told in one call, unless they were all to files the repository ignores.
 * One call runs at a time: the changes that come while it runs are told in one more call once it
 * ends. With no change, nothing is scheduled.
 */
export const gatherChanges = (
  onChange: () => Promise<void>,
  options: WatchOptions = {},
): ChangeGatherer => {
  let closed = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  /** When the first change gathered came, or undefined when none is. */
  let since: number | undefined;
  /** The files of the working tree changed, as git names them. */
  let paths = new Set<string>();
  /** Whether HEAD or a ref changed, or a change that names no file came. */
  let other = false;

  /** Tells the changes gathered, unless there are none or they were all to ignored files. */
  const tellOnce = async (): Promise<void> => {
    const changed = [...paths];
    const refs = other;
    paths = new Set();
    other = false;
    since = undefined;
    if (changed.length === 0 && !refs) {
      return;
    }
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
    timer = undefined;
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

  return {
    changed: (path) => {
      if (closed) {
        return;
      }
      if (path === undefined) {
        other = true;
      } else {
        paths.add(path);
      }
      since ??= Date.now();
      clearTimeout(timer);
      const wait = Math.max(0, Math.min(QUIET_MS, since + MAX_WAIT_MS - Date.now()));
      timer = setTimeout(() => void tell(), wait);
    },
    close: () => {
      closed = true;
      clearTimeout(timer);
      timer = undefined;
    },
  };
};

/**
 * Watches what a review of local changes is loaded from (REQ-SERVER-WATCH): the files of the
 * working tree, its HEAD, and the refs (branches, the remote's branches, packed refs), so that a
 * commit, a switch or a fetch is seen as well as an edit. Stetline's own writes to the git
 * directories (objects, its index, its snapshot refs and data) are not watched, so that looking
 * at a change does not make another.
 *
 * The OS tells of each change (FSEvents, inotify): nothing is polled. The changes are told to
 * `onChange` as `gatherChanges` does. A change told is only a hint: whether the review moved is
 * for `onChange` to tell.
 */
export const watchWorkingTree = (
  directories: WatchedDirectories,
  onChange: () => Promise<void>,
  options: WatchOptions = {},
): Watcher => {
  const gatherer = gatherChanges(onChange, options);
  const changed = (path: string | undefined) => gatherer.changed(path);
  const gitDirectories = gitDirectoriesWithin(directories);
  const inGitDirectory = (name: string) =>
    gitDirectories.some((directory) => isWithin(name, directory));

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
      // A watched directory that goes away (e.g. refs/remotes removed) is not fatal, but the
      // changes under it are no longer told.
      watcher.on('error', (error) => {
        options.log?.(`stopped watching ${directory}: ${messageOf(error)}`);
        watcher.close();
      });
      watchers.push(watcher);
    } catch (error) {
      // A directory that does not exist yet (e.g. no remote's refs) is not watched.
      if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) {
        options.log?.(`could not watch ${directory}: ${messageOf(error)}`);
      }
    }
  };

  const ofWorkingTree = (name: string | null) => (name === null ? undefined : gitPath(name));
  const ofGit = () => undefined;
  const strategy =
    options.strategy ??
    (process.platform === 'darwin' || process.platform === 'win32' ? 'recursive' : 'directories');
  const shown =
    strategy === 'recursive'
      ? undefined
      : watchDirectories(directories.worktree, changed, inGitDirectory, options);
  if (strategy === 'recursive') {
    follow(directories.worktree, true, (name) => !inGitDirectory(name), ofWorkingTree);
  }
  const headAndPackedRefs = new Set(['HEAD', 'packed-refs']);
  follow(directories.gitDir, false, (name) => headAndPackedRefs.has(name), ofGit);
  if (directories.commonDir !== directories.gitDir) {
    follow(directories.commonDir, false, (name) => name === 'packed-refs', ofGit);
  }
  follow(
    join(directories.commonDir, 'refs'),
    true,
    // Stetline's snapshot refs, and their directory itself when it is made.
    (name) => name !== REPOSITORY_NAMESPACE && !name.startsWith(`${REPOSITORY_NAMESPACE}${sep}`),
    ofGit,
  );

  return {
    close: () => {
      gatherer.close();
      shown?.close();
      for (const watcher of watchers) {
        watcher.close();
      }
    },
    watching: () => shown?.watching() ?? [],
  };
};

/**
 * Watches each directory of the working tree that the repository does not ignore, on its own
 * (`directories`). The tree is walked a level at a time, asking git which directories of the
 * level are ignored. A directory made later is watched with what is in it, as it appears; one
 * removed is no longer watched. Past `maxDirectories`, no more are watched, and that is logged.
 */
const watchDirectories = (
  root: string,
  changed: (path: string | undefined) => void,
  inGitDirectory: (path: string) => boolean,
  options: WatchOptions,
): Watcher => {
  const watched = new Map<string, FSWatcher>();
  const most = options.maxDirectories ?? MAX_DIRECTORIES;
  let closed = false;
  let full = false;
  const childOf = (directory: string, name: string) =>
    directory === '' ? gitPath(name) : `${directory}/${gitPath(name)}`;

  /** Stops watching a directory removed, and those under it. */
  const forget = (directory: string) => {
    for (const [path, watcher] of watched) {
      if (path === directory || path.startsWith(`${directory}/`)) {
        watcher.close();
        watched.delete(path);
      }
    }
  };
  /** A name changed in a watched directory: a directory made is watched, one removed is not. */
  const settle = async (path: string) => {
    try {
      if ((await lstat(join(root, path))).isDirectory() && !watched.has(path)) {
        await walk([path]);
      }
    } catch {
      forget(path);
    }
  };
  const watchOne = (directory: string) => {
    if (closed || watched.has(directory)) {
      return;
    }
    if (watched.size >= most) {
      if (!full) {
        full = true;
        options.log?.(
          `watching ${most} directories, the most: changes in others are not told until reloaded`,
        );
      }
      return;
    }
    try {
      const watcher = watch(join(root, directory), (_event, name) => {
        if (name === null) {
          changed(directory === '' ? undefined : directory);
          return;
        }
        const path = childOf(directory, name);
        if (!inGitDirectory(path)) {
          changed(path);
          void settle(path);
        }
      });
      watcher.on('error', () => forget(directory));
      watched.set(directory, watcher);
    } catch (error) {
      if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) {
        options.log?.(`could not watch ${join(root, directory)}: ${messageOf(error)}`);
      }
    }
  };
  /** Watches the directories given and those under them, but ignored ones, a level at a time. */
  const walk = async (from: readonly string[]) => {
    let level = from.filter((path) => !inGitDirectory(path));
    while (level.length > 0 && !closed && !full) {
      let ignored: ReadonlySet<string> = new Set();
      const asked = level.filter((path) => path !== '');
      if (asked.length > 0 && options.ignored !== undefined) {
        try {
          ignored = await options.ignored(asked);
        } catch (error) {
          options.log?.(`could not tell which directories are ignored: ${messageOf(error)}`);
        }
      }
      const next: string[] = [];
      for (const directory of level) {
        if (ignored.has(directory)) {
          continue;
        }
        watchOne(directory);
        try {
          for (const entry of await readdir(join(root, directory), { withFileTypes: true })) {
            const path = childOf(directory, entry.name);
            if (entry.isDirectory() && !inGitDirectory(path)) {
              next.push(path);
            }
          }
        } catch {
          // Removed meanwhile.
        }
      }
      level = next;
    }
  };

  void walk(['']);
  return {
    close: () => {
      closed = true;
      for (const watcher of watched.values()) {
        watcher.close();
      }
      watched.clear();
    },
    watching: () => [...watched.keys()],
  };
};
