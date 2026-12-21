import type { FileDiff, FileStatus, ModeChange } from './diff';
import type { Birth, BirthResolver } from './line-identity';

export type Sign = '+' | '-' | ' ';

/**
 * The review key of a change line: its sign and the birth of the line (line-identity.md), which
 * reviewed state is kept under. Opaque.
 */
export type ReviewKey = string;

/** The review key of a change line. */
export const reviewKey = (sign: '+' | '-', birth: Birth): ReviewKey =>
  JSON.stringify([sign, birth.state, birth.path, birth.line]);

/**
 * The anchor of any displayed line, used to place comments (REQ-APP-COMMENT-ANCHOR). Change lines use
 * their review key; context lines use the birth of their new-side line.
 */
export const anchorOf = (sign: Sign, birth: Birth): string =>
  JSON.stringify([sign, birth.state, birth.path, birth.line]);

export type Row = {
  readonly kind: 'context' | 'add' | 'del';
  readonly text: string;
  readonly oldLine: number | null;
  readonly newLine: number | null;
  /** Review key of a change line; `null` for context lines and untrackable lines. */
  readonly key: ReviewKey | null;
  /** Anchor for comments; `null` when the line is untrackable. */
  readonly anchor: string | null;
  /** Whether the line could be tracked. Context lines are always trackable. */
  readonly trackable: boolean;
};

export type DisplayedHunk = {
  readonly oldStart: number;
  readonly newStart: number;
  readonly section: string;
  /** Index of the hunk's first row in the file's flattened rows. */
  readonly firstRow: number;
  readonly rowCount: number;
};

export type DisplayedFile = {
  readonly oldPath: string | null;
  readonly newPath: string | null;
  /** The path to show and to identify the file by: the new path, or the old path when deleted. */
  readonly path: string;
  readonly status: FileStatus;
  readonly binary: boolean;
  readonly modeChange: ModeChange | null;
  /** The blobs of the old and the new side (FileDiff). */
  readonly oldBlob: string | null;
  readonly newBlob: string | null;
  readonly hunks: readonly DisplayedHunk[];
  readonly rows: readonly Row[];
};

export type InvariantViolation = {
  readonly path: string;
  readonly line: number;
  readonly sign: '+' | '-';
  readonly expected: string;
  readonly actual: string;
};

/** The two ends of the displayed diff. */
export type DisplayEnds = { readonly old: string; readonly new: string };

/**
 * Builds the displayed rows of a diff between `ends.old` (O) and `ends.new` (T) and looks up the
 * review key of every change line by position. Which lines are
 * changes comes from the displayed diff alone. A line whose known born
 * text differs from the displayed text breaks the content invariant and is made untrackable.
 */
export const buildDisplay = (
  display: readonly FileDiff[],
  resolver: BirthResolver,
  ends: DisplayEnds,
  options: { readonly untrackable?: boolean } = {},
): { files: DisplayedFile[]; violations: InvariantViolation[] } => {
  const violations: InvariantViolation[] = [];
  const files = display.map((file): DisplayedFile => {
    const rows: Row[] = [];
    const hunks: DisplayedHunk[] = [];
    for (const hunk of file.hunks) {
      const firstRow = rows.length;
      for (const line of hunk.lines) {
        switch (line.kind) {
          case 'add': {
            const birth = lookup(resolver, ends.new, file.newPath, line.newLine, options);
            const checked = checkInvariant(resolver, birth, line.text, '+', violations);
            rows.push({
              kind: 'add',
              text: line.text,
              oldLine: null,
              newLine: line.newLine,
              key: checked === undefined ? null : reviewKey('+', checked),
              anchor: checked === undefined ? null : anchorOf('+', checked),
              trackable: checked !== undefined,
            });
            break;
          }
          case 'del': {
            const birth = lookup(resolver, ends.old, file.oldPath, line.oldLine, options);
            const checked = checkInvariant(resolver, birth, line.text, '-', violations);
            rows.push({
              kind: 'del',
              text: line.text,
              oldLine: line.oldLine,
              newLine: null,
              key: checked === undefined ? null : reviewKey('-', checked),
              anchor: checked === undefined ? null : anchorOf('-', checked),
              trackable: checked !== undefined,
            });
            break;
          }
          case 'context': {
            const birth = lookup(resolver, ends.new, file.newPath, line.newLine, options);
            rows.push({
              kind: 'context',
              text: line.text,
              oldLine: line.oldLine,
              newLine: line.newLine,
              key: null,
              anchor: birth === undefined ? null : anchorOf(' ', birth),
              trackable: true,
            });
            break;
          }
        }
      }
      hunks.push({
        oldStart: hunk.oldStart,
        newStart: hunk.newStart,
        section: hunk.section,
        firstRow,
        rowCount: rows.length - firstRow,
      });
    }
    const path = file.newPath ?? file.oldPath ?? '';
    return {
      oldPath: file.oldPath,
      newPath: file.newPath,
      path,
      status: file.status,
      binary: file.binary,
      modeChange: file.modeChange,
      oldBlob: file.oldBlob,
      newBlob: file.newBlob,
      hunks,
      rows,
    };
  });
  return { files, violations };
};

const lookup = (
  resolver: BirthResolver,
  state: string,
  path: string | null,
  line: number,
  options: { readonly untrackable?: boolean },
): Birth | undefined => {
  if (options.untrackable === true || path === null) {
    return undefined;
  }
  const origin = resolver.birthOf(state, path, line);
  return origin === 'untrackable' ? undefined : origin;
};

const checkInvariant = (
  resolver: BirthResolver,
  birth: Birth | undefined,
  text: string,
  sign: '+' | '-',
  violations: InvariantViolation[],
): Birth | undefined => {
  if (birth === undefined) {
    return undefined;
  }
  const expected = resolver.bornText(birth);
  if (expected !== undefined && expected !== text) {
    violations.push({ path: birth.path, line: birth.line, sign, expected, actual: text });
    return undefined;
  }
  return birth;
};
