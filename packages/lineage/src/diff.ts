/** A line of a hunk. `oldLine` / `newLine` are 1-based and absent on the side the line does not exist. */
export type DiffLine =
  | {
      readonly kind: 'context';
      readonly text: string;
      readonly oldLine: number;
      readonly newLine: number;
    }
  | { readonly kind: 'add'; readonly text: string; readonly newLine: number }
  | { readonly kind: 'del'; readonly text: string; readonly oldLine: number };

export type Hunk = {
  readonly oldStart: number;
  readonly oldLines: number;
  readonly newStart: number;
  readonly newLines: number;
  /** The text after the second `@@` (the enclosing function or section), without leading space. */
  readonly section: string;
  readonly lines: readonly DiffLine[];
};

export type FileStatus = 'added' | 'deleted' | 'modified' | 'renamed';

/** A file's mode before and after, e.g. `100644` and `100755`, when the diff changes it. */
export type ModeChange = { readonly old: string; readonly new: string };

export type FileDiff = {
  /** Path in the old state; `null` for an added file. */
  readonly oldPath: string | null;
  /** Path in the new state; `null` for a deleted file. */
  readonly newPath: string | null;
  readonly status: FileStatus;
  readonly binary: boolean;
  /** The change of the file's mode, or `null` when it keeps its mode (or is added or deleted). */
  readonly modeChange: ModeChange | null;
  /**
   * The blobs of the old and the new side, by full object name (`git diff --full-index`); `null`
   * on a side the file does not exist on, and on both when the diff names none (a file moved or
   * whose mode changed without a change of content, which has no lines).
   */
  readonly oldBlob: string | null;
  readonly newBlob: string | null;
  readonly hunks: readonly Hunk[];
};

/** Thrown when the input is not a git unified diff. */
export class DiffParseError extends Error {
  override readonly name = 'DiffParseError';
}

const HUNK_HEADER = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@ ?(.*)$/;

/** `index <old>..<new>`, with the mode after when it does not change. */
const INDEX_LINE = /^index ([0-9a-f]+)\.\.([0-9a-f]+)(?: \d+)?$/;

/** The object name of a side, or `null` for git's all-zero name of a side that does not exist. */
const blobOf = (name: string): string | null => (/^0+$/.test(name) ? null : name);

/**
 * Parses the output of `git diff`, which must use the
 * `a/` and `b/` prefixes.
 */
export const parseUnifiedDiff = (text: string): FileDiff[] => {
  const lines = text.split('\n');
  if (lines.at(-1) === '') {
    lines.pop();
  }
  const files: FileDiff[] = [];
  let index = 0;
  while (index < lines.length) {
    const line = lines[index] ?? '';
    if (!line.startsWith('diff --git ')) {
      throw new DiffParseError(`expected a "diff --git" line at line ${index + 1}: ${line}`);
    }
    const parsed = parseFile(lines, index);
    files.push(parsed.file);
    index = parsed.next;
  }
  return files;
};

const parseFile = (lines: readonly string[], start: number): { file: FileDiff; next: number } => {
  const headerPaths = parseDiffGitLine(lines[start] ?? '');
  let oldPath: string | null | undefined;
  let newPath: string | null | undefined;
  let renameFrom: string | undefined;
  let renameTo: string | undefined;
  let isNew = false;
  let isDeleted = false;
  let binary = false;
  let oldMode: string | undefined;
  let newMode: string | undefined;
  let oldBlob: string | null = null;
  let newBlob: string | null = null;
  let index = start + 1;

  for (; index < lines.length; index++) {
    const line = lines[index] ?? '';
    if (line.startsWith('diff --git ') || line.startsWith('@@ ')) {
      break;
    }
    if (line.startsWith('new file mode ')) {
      isNew = true;
    } else if (line.startsWith('deleted file mode ')) {
      isDeleted = true;
    } else if (line.startsWith('old mode ')) {
      oldMode = line.slice('old mode '.length);
    } else if (line.startsWith('new mode ')) {
      newMode = line.slice('new mode '.length);
    } else if (line.startsWith('rename from ')) {
      renameFrom = unquote(line.slice('rename from '.length));
    } else if (line.startsWith('rename to ')) {
      renameTo = unquote(line.slice('rename to '.length));
    } else if (line.startsWith('--- ')) {
      oldPath = parseSidePath(line.slice(4), 'a/');
    } else if (line.startsWith('+++ ')) {
      newPath = parseSidePath(line.slice(4), 'b/');
    } else if (line.startsWith('Binary files ') || line === 'GIT binary patch') {
      binary = true;
    } else {
      const blobs = INDEX_LINE.exec(line);
      if (blobs !== null) {
        oldBlob = blobOf(blobs[1] ?? '');
        newBlob = blobOf(blobs[2] ?? '');
      }
    }
  }

  const hunks: Hunk[] = [];
  while (index < lines.length && (lines[index] ?? '').startsWith('@@ ')) {
    const parsed = parseHunk(lines, index);
    hunks.push(parsed.hunk);
    index = parsed.next;
  }

  const resolvedOld = isNew
    ? null
    : (renameFrom ?? (oldPath === undefined ? headerPaths?.oldPath : oldPath) ?? null);
  const resolvedNew = isDeleted
    ? null
    : (renameTo ?? (newPath === undefined ? headerPaths?.newPath : newPath) ?? null);
  if (resolvedOld === null && resolvedNew === null) {
    throw new DiffParseError(`could not determine the paths of the file at line ${start + 1}`);
  }
  const status: FileStatus = isNew
    ? 'added'
    : isDeleted
      ? 'deleted'
      : resolvedOld !== resolvedNew
        ? 'renamed'
        : 'modified';
  return {
    file: {
      oldPath: resolvedOld,
      newPath: resolvedNew,
      status,
      binary,
      modeChange:
        oldMode === undefined || newMode === undefined ? null : { old: oldMode, new: newMode },
      oldBlob,
      newBlob,
      hunks,
    },
    next: index,
  };
};

const parseHunk = (lines: readonly string[], start: number): { hunk: Hunk; next: number } => {
  const header = lines[start] ?? '';
  const match = HUNK_HEADER.exec(header);
  if (match === null) {
    throw new DiffParseError(`invalid hunk header at line ${start + 1}: ${header}`);
  }
  const oldStart = Number(match[1]);
  const oldLines = match[2] === undefined ? 1 : Number(match[2]);
  const newStart = Number(match[3]);
  const newLines = match[4] === undefined ? 1 : Number(match[4]);
  const section = match[5] ?? '';

  const diffLines: DiffLine[] = [];
  let oldLine = oldStart;
  let newLine = newStart;
  let remainingOld = oldLines;
  let remainingNew = newLines;
  let index = start + 1;
  while (index < lines.length && (remainingOld > 0 || remainingNew > 0)) {
    const line = lines[index] ?? '';
    const marker = line[0];
    const body = line.slice(1);
    if (marker === ' ' || line === '') {
      // An empty line is a context line whose trailing space was stripped by some tools.
      diffLines.push({ kind: 'context', text: body, oldLine, newLine });
      oldLine++;
      newLine++;
      remainingOld--;
      remainingNew--;
    } else if (marker === '-') {
      diffLines.push({ kind: 'del', text: body, oldLine });
      oldLine++;
      remainingOld--;
    } else if (marker === '+') {
      diffLines.push({ kind: 'add', text: body, newLine });
      newLine++;
      remainingNew--;
    } else if (marker === '\\') {
      // "\ No newline at end of file" describes the previous line, not a line of its own.
    } else {
      throw new DiffParseError(`unexpected line in hunk at line ${index + 1}: ${line}`);
    }
    index++;
  }
  if (remainingOld !== 0 || remainingNew !== 0) {
    throw new DiffParseError(`hunk at line ${start + 1} ended before its declared length`);
  }
  while (index < lines.length && (lines[index] ?? '').startsWith('\\')) {
    index++;
  }
  return {
    hunk: { oldStart, oldLines, newStart, newLines, section, lines: diffLines },
    next: index,
  };
};

/** Reads the paths of a `diff --git a/<old> b/<new>` line. Returns `undefined` when ambiguous. */
const parseDiffGitLine = (line: string): { oldPath: string; newPath: string } | undefined => {
  const rest = line.slice('diff --git '.length);
  if (rest.startsWith('"')) {
    const first = readQuoted(rest);
    if (first === undefined) {
      return undefined;
    }
    const second = rest.slice(first.length + 1);
    const newSide = second.startsWith('"') ? unquote(second) : second;
    return stripPair(unquote(first), newSide);
  }
  // Unquoted: both sides are the same length when the path did not change, which is the only case
  // where the header is the sole source of the paths (mode changes and empty files).
  if ((rest.length - 1) % 2 === 0) {
    const half = (rest.length - 1) / 2;
    const left = rest.slice(0, half);
    const right = rest.slice(half + 1);
    if (left.startsWith('a/') && right.startsWith('b/') && left.slice(2) === right.slice(2)) {
      return { oldPath: left.slice(2), newPath: right.slice(2) };
    }
  }
  return undefined;
};

const stripPair = (
  left: string,
  right: string,
): { oldPath: string; newPath: string } | undefined =>
  left.startsWith('a/') && right.startsWith('b/')
    ? { oldPath: left.slice(2), newPath: right.slice(2) }
    : undefined;

const parseSidePath = (raw: string, prefix: 'a/' | 'b/'): string | null => {
  const value = unquote(raw.replace(/\t$/, ''));
  if (value === '/dev/null') {
    return null;
  }
  if (!value.startsWith(prefix)) {
    throw new DiffParseError(`expected the "${prefix}" prefix: ${raw}`);
  }
  return value.slice(prefix.length);
};

/** Returns the leading quoted token including both quotes, or `undefined` if it is unterminated. */
const readQuoted = (text: string): string | undefined => {
  for (let index = 1; index < text.length; index++) {
    const char = text[index];
    if (char === '\\') {
      index++;
    } else if (char === '"') {
      return text.slice(0, index + 1);
    }
  }
  return undefined;
};

const ESCAPES: Readonly<Record<string, string>> = {
  a: '\x07',
  b: '\b',
  t: '\t',
  n: '\n',
  v: '\v',
  f: '\f',
  r: '\r',
  '"': '"',
  '\\': '\\',
};

/** Decodes git's C-style quoting (used for paths with special characters). */
export const unquote = (text: string): string => {
  if (!text.startsWith('"') || !text.endsWith('"') || text.length < 2) {
    return text;
  }
  // Code points, so that surrogate pairs stay together.
  const body = Array.from(text.slice(1, -1));
  // Octal escapes are UTF-8 bytes; percent-encoding lets decodeURIComponent reassemble them.
  let percentEncoded = '';
  for (let index = 0; index < body.length; index++) {
    const char = body[index] ?? '';
    if (char !== '\\') {
      percentEncoded += encodeURIComponent(char);
      continue;
    }
    const next = body[index + 1] ?? '';
    if (/[0-7]/.test(next)) {
      const byte = Number.parseInt(body.slice(index + 1, index + 4).join(''), 8);
      percentEncoded += `%${byte.toString(16).padStart(2, '0')}`;
      index += 3;
    } else {
      percentEncoded += encodeURIComponent(ESCAPES[next] ?? next);
      index += 1;
    }
  }
  return decodeURIComponent(percentEncoded);
};
