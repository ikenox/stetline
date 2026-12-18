import { watch } from 'node:fs';
import type { FSWatcher } from 'node:fs';
import { join, sep } from 'node:path';

/** How long the files stay quiet before a change is told, in milliseconds. */
const QUIET_MS = 300;

export type WatchedDirectories = {
  /** The working tree's root. */
  readonly worktree: string;
  /** The working tree's own git directory, which has its HEAD. */
  readonly gitDir: string;
  /** The git directory every working tree of the repository shares, which has the refs. */
  readonly commonDir: string;
};

export type Watcher = { close(): void };

/** Whether `name`, relative to the working tree's root, is in its `.git` (a plain repository's). */
const inDotGit = (name: string): boolean => name === '.git' || name.startsWith(`.git${sep}`);

/**
 * Watches what a review of local changes is loaded from (REQ-SERVER-WATCH): the files of the
 * working tree, its HEAD, and the refs (branches, the remote's branches, packed refs), so that a
 * commit, a switch or a fetch is seen as well as an edit. Kaiko's own writes to the git
 * directories (objects, its index, its snapshot refs and data) are not watched. Calls `onChange`
 * once the files stay quiet for a while after a change. An event is only a hint: it may come for
 * a file that changes nothing shown, such as an ignored one, so whether the review moved is for
 * `onChange` to tell.
 */
export const watchWorkingTree = (
  directories: WatchedDirectories,
  onChange: () => void,
): Watcher => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const changed = () => {
    clearTimeout(timer);
    timer = setTimeout(onChange, QUIET_MS);
  };
  const watchers: FSWatcher[] = [];
  /** Watches a directory, telling the changes whose name `relevant` accepts. */
  const follow = (
    directory: string,
    recursive: boolean,
    relevant: (name: string) => boolean,
  ): void => {
    try {
      const watcher = watch(directory, { recursive }, (_event, name) => {
        if (name === null || relevant(name)) {
          changed();
        }
      });
      // A watched directory that goes away (e.g. refs/remotes removed) is not fatal.
      watcher.on('error', () => watcher.close());
      watchers.push(watcher);
    } catch {
      // A directory that does not exist yet (e.g. no remote's refs) is not watched.
    }
  };

  follow(directories.worktree, true, (name) => !inDotGit(name));
  const headAndPackedRefs = new Set(['HEAD', 'packed-refs']);
  follow(directories.gitDir, false, (name) => headAndPackedRefs.has(name));
  if (directories.commonDir !== directories.gitDir) {
    follow(directories.commonDir, false, (name) => name === 'packed-refs');
  }
  follow(join(directories.commonDir, 'refs'), true, (name) => !name.startsWith(`kaiko${sep}`));

  return {
    close: () => {
      clearTimeout(timer);
      for (const watcher of watchers) {
        watcher.close();
      }
    },
  };
};
