import type { DisplayedFile, ReviewKey } from '@stetline/lineage';

import { resolveItem } from './items';
import type { GroupItem } from './items';

// What the agent says about changed lines (REQ-APP-NOTE), held by their review keys as a grouping
// holds its lines. A note is on lines, not on a group, so it needs no grouping.

/** A note as the agent posts it. */
export type NoteInput = {
  /** The lines it is on, named as an item of a grouping: `path` or `path:first-last`. */
  readonly at: string;
  /** Markdown. */
  readonly body: string;
};

/** A note, with the changed lines it named when posted. */
export type Note = GroupItem & { readonly body: string };

/** The notes of a workspace, as the agent last posted them. */
export type Notes = {
  /** When they were posted, in milliseconds since the epoch. */
  readonly postedAt: number;
  readonly notes: readonly Note[];
};

/** Where a note is in the displayed diff. */
export type NoteLocation = {
  /** The index of the file. */
  readonly file: number;
  /** The first and the last of its lines still in the diff: changed lines. */
  readonly firstRow: number;
  readonly lastRow: number;
  /** Whether its lines are no longer those it was posted on (REQ-APP-NOTE-TRACK). */
  readonly outdated: boolean;
};

/** A note the agent posted names something the displayed diff does not have, or says nothing. */
export class NotesError extends Error {
  override readonly name = 'NotesError';
  readonly problems: readonly string[];

  constructor(problems: readonly string[]) {
    super(problems.join('\n'));
    this.problems = problems;
  }
}

/**
 * Resolves the notes the agent posted against the displayed diff (REQ-APP-NOTE-RESOLVE). Throws a
 * `NotesError` naming every problem, so that the notes are taken whole or not at all.
 */
export const resolveNotes = (
  inputs: readonly NoteInput[],
  files: readonly DisplayedFile[],
): readonly Note[] => {
  const problems: string[] = [];
  const notes = inputs.flatMap(({ at, body }) => {
    if (body.trim() === '') {
      problems.push(`${at}: the note is empty.`);
    }
    const item = resolveItem(at, files, problems);
    return item === undefined ? [] : [{ ...item, body }];
  });
  if (problems.length > 0) {
    throw new NotesError([...new Set(problems)]);
  }
  return notes;
};

/**
 * Finds a note in the displayed files by its lines (REQ-APP-NOTE-TRACK), or null when none of them
 * is there. It is outdated when one of them is not, or when another changed line is among them: all
 * the trackable ones between its first and its last were its own when it was posted.
 */
export const locateNote = (note: Note, files: readonly DisplayedFile[]): NoteLocation | null => {
  const keys = new Set<ReviewKey>(note.keys);
  for (const [file, { rows }] of files.entries()) {
    const isOwn = (key: ReviewKey | null) => key !== null && keys.has(key);
    const firstRow = rows.findIndex((row) => isOwn(row.key));
    if (firstRow === -1) {
      continue;
    }
    const lastRow = rows.findLastIndex((row) => isOwn(row.key));
    const among = rows.slice(firstRow, lastRow + 1).filter((row) => row.key !== null);
    const own = among.filter((row) => isOwn(row.key)).length;
    return { file, firstRow, lastRow, outdated: own < keys.size || own < among.length };
  }
  return null;
};
