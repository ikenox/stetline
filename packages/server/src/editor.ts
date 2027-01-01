import type { Editor } from '@stetline/api';
import type { DisplayedFile } from '@stetline/lineage';
import { spawn } from 'node:child_process';

/** A place to open in an editor, by absolute paths. */
export type EditorPlace = {
  /** The working tree the file is in, opened as the editor's project. */
  readonly worktree: string;
  readonly path: string;
  /** Counted from 1; undefined for a file without lines to show. */
  readonly line: number | undefined;
};

type EditorCommand = {
  /**
   * What starts the editor, tried in order. Besides its command's names, where macOS keeps it in
   * the app: the command is on the PATH only once the user installed it from the editor, and an
   * app server started by a desktop app may have a shorter PATH than the user's shell.
   */
  readonly executables: readonly string[];
  readonly args: (place: EditorPlace) => readonly string[];
};

const at = ({ path, line }: EditorPlace): string => (line === undefined ? path : `${path}:${line}`);

/** VS Code and its forks: the position in a path is read only with `--goto`. */
const vscodeArgs = (place: EditorPlace): readonly string[] => [place.worktree, '--goto', at(place)];

export const EDITOR_COMMANDS: Readonly<Record<Editor, EditorCommand>> = {
  vscode: {
    executables: ['code', '/Applications/Visual Studio Code.app/Contents/Resources/app/bin/code'],
    args: vscodeArgs,
  },
  cursor: {
    executables: ['cursor', '/Applications/Cursor.app/Contents/Resources/app/bin/cursor'],
    args: vscodeArgs,
  },
  zed: {
    // Some Linux distributions name it `zeditor`.
    executables: ['zed', 'zeditor', '/Applications/Zed.app/Contents/MacOS/cli'],
    args: (place) => [place.worktree, at(place)],
  },
};

/** Thrown when an editor could not be started, or its command failed. */
export class EditorUnavailableError extends Error {
  override readonly name = 'EditorUnavailableError';
}

/** Runs a command to its end, without a shell; returns false when there is no such executable. */
const run = (executable: string, args: readonly string[]): Promise<boolean> =>
  new Promise((resolve, reject) => {
    // Detached, so that an editor the command turns into outlives the app server.
    const child = spawn(executable, args, { stdio: 'ignore', detached: true });
    child.on('error', (error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') {
        resolve(false);
      } else {
        reject(new EditorUnavailableError(`Could not start ${executable}: ${error.message}`));
      }
    });
    child.on('exit', (code, signal) => {
      if (code === 0) {
        resolve(true);
      } else {
        reject(new EditorUnavailableError(`${executable} failed (${code ?? signal}).`));
      }
    });
    child.unref();
  });

/** Opens a place in an editor. */
export const openInEditor = async (
  { executables, args }: EditorCommand,
  place: EditorPlace,
): Promise<void> => {
  for (const executable of executables) {
    if (await run(executable, args(place))) {
      return;
    }
  }
  throw new EditorUnavailableError(
    `The editor's command \`${executables[0]}\` was not found. Install it from the editor, and make sure it is on the PATH.`,
  );
};

/**
 * The line of the new side to open for a row of a file (REQ-WEB-EDITOR): its own, or for a deleted
 * row, which the file has no more, that of the next row of the hunk that is still there, or else of
 * the one before. Without a row, the first changed one. Undefined for a file without rows.
 */
export const lineToOpen = (file: DisplayedFile, row?: number): number | undefined => {
  const { rows } = file;
  const index = row ?? rows.findIndex(({ kind }) => kind !== 'context');
  if (row === undefined && index === -1) {
    return undefined;
  }
  const hunk = file.hunks.find(
    ({ firstRow, rowCount }) => index >= firstRow && index < firstRow + rowCount,
  );
  if (hunk === undefined) {
    throw new RangeError(`The file has no row ${index}.`);
  }
  const lineOf = ({ newLine }: { readonly newLine: number | null }) => newLine !== null;
  const after = rows.slice(index, hunk.firstRow + hunk.rowCount).find(lineOf);
  const before = rows.slice(hunk.firstRow, index).findLast(lineOf);
  // A hunk that leaves no line has those before it as its start, 0 at the start of the file.
  return after?.newLine ?? before?.newLine ?? Math.max(1, hunk.newStart);
};
