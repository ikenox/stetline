import type { Comment, FileDiff, FileSummary, Hunk, Note, Row } from '@stetline/api';
import {
  createComputed,
  createEffect,
  createMemo,
  createResource,
  createSignal,
  For,
  on,
  Show,
  untrack,
} from 'solid-js';
import type { Accessor } from 'solid-js';

import { api } from './api';
import { blockAt } from './block';
import type { RowRange } from './block';
import { hangingIndent } from './hanging-indent';
import { highlight, languageOf, sameRequest, tokensOfLine } from './highlight';
import type { Highlighted, SourceRequest, Token } from './highlight';
import { inlineChanges, piecesToShow } from './inline-diff';
import type { CharRange } from './inline-diff';
import { NoteView } from './note';
import { reviewedRuns, sameRuns } from './reviewed-hunks';
import type { ReviewedRun } from './reviewed-hunks';
import { Composer, flashingThread, jumpingTo, Thread, Unresolved } from './thread';
import type { ThreadActions, Writing } from './thread';
import { tokenizeInWorker } from './tokenize-in-worker';

/**
 * The comment being written on the file (REQ-WEB-COMMENT): on rows `first ..= last`, or, with no
 * rows, on lines no longer in the diff (REQ-WEB-FOLLOW).
 */
export type DraftShown = Writing & { readonly rows: RowRange | undefined };

/** Whether the click ended a text selection, which should not change the review. */
const isSelecting = (): boolean => window.getSelection()?.isCollapsed === false;

type Props = ThreadActions & {
  readonly file: FileSummary;
  /** The file's rows, once loaded, and the version they are of. */
  readonly diff: FileDiff | undefined;
  readonly version: string | undefined;
  /** Whether a row is reviewed now (the rows carry the state they were loaded with). */
  readonly isReviewed: (row: number) => boolean;
  /** Whether a row is reviewed and it was the agent that marked it. */
  readonly isMarkedByAgent: (row: number) => boolean;
  /**
   * The threads of this file: on its rows, and outdated ones written on it, which are shown at
   * its top (REQ-WEB-COMMENT-OUTDATED).
   */
  readonly comments: readonly Comment[];
  /** The agent's notes to show on the file's rows (REQ-WEB-NOTE). */
  readonly notes: readonly Note[];
  /** The comment being written on the file, if there is one. */
  readonly draft: DraftShown | undefined;
  /** Whether only the header is shown. */
  readonly collapsed: boolean;
  readonly onCollapsedChange: (collapsed: boolean) => void;
  /** Whether the diff of a generated file is left out until asked for (REQ-WEB-GENERATED). */
  readonly withheld: boolean;
  readonly onReveal: () => void;
  /** Marks every change line of the file reviewed, or clears them all when all are. */
  readonly onFileToggle: () => void;
  readonly onRowClick: (row: number) => void;
  readonly onHunkToggle: (hunk: number) => void;
  readonly onCommentClick: (row: number, shift: boolean) => void;
  readonly onDraftInput: (body: string) => void;
  readonly onCommentAdd: (pending: boolean) => void;
  readonly onCommentCancel: () => void;
  /**
   * A click on what opens the file in an editor (REQ-WEB-EDITOR), at a row or at its first change;
   * undefined when the file is not there to open.
   */
  readonly onOpenInEditor: ((clicked: MouseEvent, row?: number) => void) | undefined;
  /**
   * In the grouped view, the part of the file shown under one group (REQ-WEB-GROUP): only the
   * hunks with its own lines, the other changed lines folded. Without it, the whole file.
   */
  readonly section?: Section | undefined;
};

/** The part of a file shown under one group, or under the lines in no group (REQ-WEB-GROUP). */
export type Section = {
  /** Whether a changed row is one of the section's own: those shown, and those its clicks toggle. */
  readonly owns: (row: number) => boolean;
  /** Where a changed row that is not its own is: the group it is in, or that it is in none. */
  readonly elsewhere: (row: number) => string;
  /** The progress of its own lines. */
  readonly progress: FileSummary['progress'];
};

/**
 * What the table of a file's diff shows, one line after another: a hunk's header, a row, a thread
 * under the last row it is on, the comment being written under its last row, and a note of the
 * agent's above the first row it is on.
 */
type Line =
  | { readonly kind: 'hunk'; readonly hunk: number }
  | { readonly kind: 'row'; readonly row: number }
  /** Rows `first ..= last`, changed lines of another group or of none, folded to one line. */
  | { readonly kind: 'fold'; readonly first: number; readonly last: number }
  /** Above a run of reviewed hunks: opens and closes them, which are left out while closed. */
  | { readonly kind: 'reviewed'; readonly run: ReviewedRun; readonly open: boolean }
  | { readonly kind: 'thread'; readonly comment: Comment }
  | { readonly kind: 'draft' }
  | { readonly kind: 'note'; readonly note: Note };

/**
 * The lines of the table, by a key that names the same line in every version of the file
 * (REQ-WEB-FOLLOW): a row by its anchor, a hunk by its first row, a thread by its ID, a note by the
 * row it is above. A line kept
 * from one version to the next is the same element of the page, so that what is in it stays and
 * the browser keeps the view where it is (scroll anchoring) when lines come or go above it. A row
 * without an anchor (an untrackable one) is the same line only within its version.
 */
const linesOf = (
  diff: FileDiff,
  version: string,
  threadsEndingAt: (row: number) => readonly Comment[],
  notesStartingAt: (row: number) => readonly Note[],
  draftLast: number | undefined,
  section: Section | undefined,
  isOpened: (fold: string) => boolean,
  runs: readonly ReviewedRun[],
  isRunOpen: (run: ReviewedRun) => boolean,
): Map<string, Line> => {
  const lines = new Map<string, Line>();
  const rowKey = (row: number): string => {
    const anchor = diff.rows[row]?.anchor;
    const key = anchor === null || anchor === undefined ? `#${version}:${row}` : `=${anchor}`;
    // An anchor names one line of a file; were one found twice, the row would be keyed by its
    // position, so that no row is left out.
    return lines.has(`r${key}`) ? `r#${version}:${row}` : `r${key}`;
  };
  const runOfHunk = new Map(runs.flatMap((run) => run.map(({ hunk }) => [hunk, run] as const)));
  const end = (hunk: FileDiff['hunks'][number]) => hunk.firstRow + hunk.rowCount;
  /**
   * Whether a row is a changed line of another group, or of none, in a section. An untrackable line
   * is in no group and is never folded: it cannot be grouped, nor checked, so it stays in view.
   */
  const foreign = (row: number): boolean =>
    section !== undefined &&
    diff.rows[row]?.kind !== 'context' &&
    diff.rows[row]?.trackable !== false &&
    !section.owns(row);
  diff.hunks.forEach((hunk, hunkIndex) => {
    // A section shows only the hunks with lines of its own.
    if (section !== undefined) {
      let own = false;
      for (let row = hunk.firstRow; row < end(hunk) && !own; row++) {
        own = diff.rows[row]?.kind !== 'context' && section.owns(row);
      }
      if (!own) {
        return;
      }
    }
    const run = runOfHunk.get(hunkIndex);
    if (run !== undefined) {
      const open = isRunOpen(run);
      if (run[0]?.hunk === hunkIndex) {
        lines.set(`v${run[0].id}`, { kind: 'reviewed', run, open });
      }
      if (!open) {
        return;
      }
    }
    lines.set(`h${rowKey(hunk.firstRow)}`, { kind: 'hunk', hunk: hunkIndex });
    /** The last row of a run of others' lines that was opened. */
    let openedTo = -1;
    for (let row = hunk.firstRow; row < end(hunk); row++) {
      if (row > openedTo && foreign(row)) {
        // A run of others' lines is folded to one line, by its first row, until opened.
        let last = row;
        while (last + 1 < end(hunk) && foreign(last + 1)) {
          last++;
        }
        const fold = `f${rowKey(row)}`;
        if (!isOpened(fold)) {
          lines.set(fold, { kind: 'fold', first: row, last });
          for (let folded = row; folded <= last; folded++) {
            // Threads on folded lines stay in view, under the fold.
            for (const comment of threadsEndingAt(folded)) {
              lines.set(`t${comment.id}`, { kind: 'thread', comment });
            }
          }
          row = last;
          continue;
        }
        openedTo = last;
      }
      const key = rowKey(row);
      notesStartingAt(row).forEach((note, index) => {
        lines.set(`n${index}${key}`, { kind: 'note', note });
      });
      lines.set(key, { kind: 'row', row });
      for (const comment of threadsEndingAt(row)) {
        lines.set(`t${comment.id}`, { kind: 'thread', comment });
      }
      if (draftLast === row) {
        lines.set('d', { kind: 'draft' });
      }
    }
  });
  return lines;
};

/** Whether every change line of a file that has any is reviewed. */
export const isDone = (file: FileSummary): boolean =>
  file.progress.total > 0 && file.progress.reviewed === file.progress.total;

const sign = (row: Row): string => (row.kind === 'add' ? '+' : row.kind === 'del' ? '-' : ' ');

/**
 * The highlighted lines of one side of the file (REQ-WEB-HIGHLIGHT): the file read from its first
 * line to the last line shown, so that a hunk is highlighted in the context of the whole file.
 */
const createHighlighted = (
  request: Accessor<SourceRequest | undefined>,
): Accessor<Highlighted | undefined> => {
  const current = createMemo(request, undefined, { equals: sameRequest });
  const [highlighted] = createResource(current, (next) =>
    highlight(
      next,
      async ({ blob, lines }) => {
        // A failed read has no data: the side is shown plain, and read again when next shown.
        const { data } = await api.source.read({ blob, lines });
        return data;
      },
      tokenizeInWorker,
    ),
  );
  // Tokens of the side shown before are not used while those of this side are on their way.
  return () => {
    const value = highlighted.latest;
    return value !== undefined && sameRequest(value.request, current()) ? value : undefined;
  };
};

/** The request for one side of a file, or `undefined` when there is nothing to highlight. */
const sideRequest = (
  file: FileSummary,
  diff: FileDiff | undefined,
  blob: string | null,
  path: string | null,
  lineOf: (row: Row) => number | null,
): SourceRequest | undefined => {
  const language = path === null ? undefined : languageOf(path);
  if (file.binary || diff === undefined || blob === null || language === undefined) {
    return undefined;
  }
  const lines = diff.rows.reduce((last, row) => Math.max(last, lineOf(row) ?? 0), 0);
  return lines === 0 ? undefined : { blob, lines, language };
};

/**
 * How much of a file is reviewed, as a pie read out as `38% reviewed` (never 0% or 100% while
 * partly reviewed), that turns into a check mark once the file is reviewed. It goes before the
 * path so that the pies line up, and the counts are in its tooltip. With `onToggle`, it is also
 * the file's check box (REQ-WEB-FILE-MARK). A file without change lines has no pie.
 */
export const Progress = (props: {
  readonly progress: FileSummary['progress'];
  readonly onToggle?: () => void;
}) => {
  const percent = () => {
    const { reviewed, total } = props.progress;
    if (reviewed === 0 || reviewed === total) {
      return reviewed === 0 ? 0 : 100;
    }
    return Math.min(99, Math.max(1, Math.floor((reviewed / total) * 100)));
  };
  const title = () => `${props.progress.reviewed}/${props.progress.total} lines reviewed`;
  const pie = (
    <Show when={props.progress.total > 0}>
      <svg
        classList={{ pie: true, done: percent() === 100 }}
        viewBox="0 0 16 16"
        role="img"
        aria-label={`${percent()}% reviewed`}
      >
        <circle class="whole" cx="8" cy="8" r="8" />
        {/* A circle of radius 4 stroked 8 wide fills the disk; its dashes are the reviewed share. */}
        <Show when={percent() > 0 && percent() < 100}>
          <circle
            class="share"
            cx="8"
            cy="8"
            r="4"
            pathLength="100"
            stroke-dasharray={`${percent()} 100`}
            transform="rotate(-90 8 8)"
          />
        </Show>
        <Show when={percent() === 100}>
          <path class="check" d="M3.75 8.25l2.75 2.75 5.75-5.75" />
        </Show>
      </svg>
    </Show>
  );
  return (
    <Show
      when={props.onToggle}
      fallback={
        <span class="progress" title={title()}>
          {pie}
        </span>
      }
    >
      {(onToggle) => (
        <button
          type="button"
          class="progress"
          role="checkbox"
          aria-label="Reviewed"
          aria-checked={
            percent() === 100 ? 'true' : props.progress.reviewed > 0 ? 'mixed' : 'false'
          }
          disabled={props.progress.total === 0}
          title={title()}
          onClick={() => onToggle()()}
        >
          {pie}
        </button>
      )}
    </Show>
  );
};

/** How many lines a diff adds and deletes, as `+3 -1`, leaving out a side that is 0. */
export const LineStat = (props: { readonly additions: number; readonly deletions: number }) => (
  <span class="line-stat" aria-label={`${props.additions} additions, ${props.deletions} deletions`}>
    <Show when={props.additions > 0}>
      <span class="additions">+{props.additions}</span>
    </Show>
    <Show when={props.deletions > 0}>
      <span class="deletions">-{props.deletions}</span>
    </Show>
  </span>
);

/**
 * A file's path; a moved or renamed one's as `old → new`, with the old path muted
 * (REQ-WEB-RENAME).
 */
export const FilePath = (props: { readonly file: FileSummary }) => (
  <Show
    when={
      props.file.status === 'renamed' && props.file.oldPath !== null
        ? props.file.oldPath
        : undefined
    }
    fallback={props.file.path}
  >
    {(oldPath) => (
      <>
        <span class="old-path">{oldPath()}</span>
        {/* An arrow drawn as a line and a chevron, lighter than the text's own `→`. */}
        <svg class="moved-to" viewBox="0 0 16 16" role="img" aria-label="moved to">
          <path d="M2.5 8h10.5M9 4l4 4-4 4" />
        </svg>
        {props.file.path}
      </>
    )}
  </Show>
);

/** What a file without lines to show is, in place of its empty diff (REQ-WEB-RENAME). */
const noLinesNotice = (file: FileSummary): string =>
  file.binary
    ? 'Binary file not shown.'
    : file.status === 'renamed'
      ? 'File renamed without changes.'
      : file.modeChange !== null
        ? 'Only the file mode changed.'
        : 'No changed lines.';

/** A file's mode before and after, when it changed (REQ-WEB-MODE). */
const ModeChange = (props: { readonly file: FileSummary }) => (
  <Show when={props.file.modeChange}>
    {(mode) => (
      <span
        class="mode-change"
        aria-label={`File mode changed from ${mode().old} to ${mode().new}`}
        title={`File mode changed from ${mode().old} to ${mode().new}`}
      >
        {mode().old} → {mode().new}
      </span>
    )}
  </Show>
);

/** Marks a generated file (REQ-WEB-GENERATED). */
export const Generated = (props: { readonly file: FileSummary }) => (
  <Show when={props.file.generated}>
    <span class="generated" title="Marked linguist-generated in .gitattributes">
      Generated
    </span>
  </Show>
);

/**
 * A line's text, with its syntax highlighting and the parts that changed from the line it replaced
 * (REQ-WEB-INLINE-DIFF).
 */
const Code = (props: {
  readonly tokens: readonly Token[] | undefined;
  readonly text: string;
  readonly changed: readonly CharRange[];
}) => (
  <Show when={props.tokens !== undefined || props.changed.length > 0} fallback={props.text}>
    <For each={piecesToShow(props.tokens, props.text, props.changed)}>
      {(piece) => (
        <span
          classList={{ changed: piece.changed }}
          style={{
            ...(piece.color === undefined ? {} : { '--light': piece.color }),
            ...(piece.dark === undefined ? {} : { '--dark': piece.dark }),
          }}
        >
          {piece.content}
        </span>
      )}
    </For>
  </Show>
);

/**
 * Whether Shift is held, which widens a click on a row to its whole hunk, and has one on a button
 * that opens an editor open the default at once.
 */
export const [shiftHeld, setShiftHeld] = createSignal(false);
const followShift = (event: KeyboardEvent) => setShiftHeld(event.shiftKey);
window.addEventListener('keydown', followShift);
window.addEventListener('keyup', followShift);
window.addEventListener('blur', () => setShiftHeld(false));

/** The mark of a control that opens and closes: points right while closed, and turns down. */
const Triangle = () => (
  <svg viewBox="0 0 10 10" aria-hidden="true">
    <path d="M3 1.5 7.5 5 3 8.5Z" />
  </svg>
);

const wholeHunk = (hunk: Hunk): RowRange => ({
  first: hunk.firstRow,
  last: hunk.firstRow + hunk.rowCount - 1,
});

/** A file's diff in the unified layout: two line-number columns, the sign and the text. */
export const DiffView = (props: Props) => {
  // Worked out once for the file rather than for each of its rows, which look theirs up in them.
  const comments = createMemo(() => props.comments);
  const notes = createMemo(() => props.notes);
  /**
   * The rows of the comment being written, which stay the same as its text is typed: what depends
   * on them, down to every row of the file, is not worked out again on each key. A signal rather
   * than a memo, as every row would be checked again each time a memo runs, changed or not.
   */
  const [draftRows, setDraftRows] = createSignal<RowRange | undefined>(undefined, {
    equals: (a, b) => a?.first === b?.first && a?.last === b?.last,
  });
  createComputed(() => setDraftRows(props.draft?.rows));
  const threadsEndingAt = (row: number) =>
    comments().filter(
      (comment) => comment.location.kind === 'current' && comment.location.lastRow === row,
    );
  const notesStartingAt = (row: number) => notes().filter((note) => note.firstRow === row);
  const outdated = () => comments().filter((comment) => comment.location.kind === 'outdated');
  const unresolved = () => comments().filter((comment) => !comment.resolved).length;
  /** The unresolved threads on the hunks of a run, hidden with them while it is closed. */
  const unresolvedIn = (run: ReviewedRun) =>
    comments().filter(
      ({ location, resolved }) =>
        !resolved &&
        location.kind === 'current' &&
        run.some(({ hunk }) => hunk === hunkOf(location.lastRow)),
    ).length;
  const actions: ThreadActions = {
    onReply: (id, body, pending) => props.onReply(id, body, pending),
    onSend: (id, at) => props.onSend(id, at),
    onResolve: (id, resolved) => props.onResolve(id, resolved),
    onDelete: (id) => props.onDelete(id),
    onDeleteReply: (id, at) => props.onDeleteReply(id, at),
    watchRead: (element, comment) => props.watchRead(element, comment),
    onOpenLink: (url) => props.onOpenLink(url),
  };
  /** The folds of others' lines opened by hand, by their keys (REQ-WEB-GROUP). */
  const [opened, setOpened] = createSignal<ReadonlySet<string>>(new Set());
  const open = (fold: string) => setOpened((before) => new Set([...before, fold]));
  /** Whether a changed row is one of the section's own, or any in the whole file. */
  const isOwn = (row: number): boolean => props.section?.owns(row) ?? true;
  /** Whether all the lines that can be reviewed here are: the file's, or the section's own. */
  const done = () => {
    const { reviewed, total } = props.section?.progress ?? props.file.progress;
    return total > 0 && reviewed === total;
  };
  /** Whether every changed row that `done` counts is marked, which shows a moment before it. */
  const allMarked = (diff: FileDiff): boolean =>
    diff.rows.every(
      (row, index) =>
        row.kind === 'context' || !row.trackable || !isOwn(index) || props.isReviewed(index),
    );
  /**
   * The runs of reviewed hunks to fold (REQ-WEB-HUNK-COLLAPSE): none once everything is reviewed,
   * when the header of the file folds it all. Until that is known, a click that reviews the last
   * hunk leaves the folds as they are, so that the file collapses from how it was seen.
   */
  const folding = createMemo(
    (before: { readonly diff: FileDiff | undefined; readonly runs: readonly ReviewedRun[] }) => {
      const { diff } = props;
      if (diff === undefined || done()) {
        return { diff, runs: [] };
      }
      return before.diff === diff && allMarked(diff)
        ? before
        : { diff, runs: reviewedRuns(diff, props.isReviewed, props.section?.owns, draftRows()) };
    },
    { diff: undefined, runs: [] },
  );
  const runs = createMemo(() => folding().runs, [], { equals: sameRuns });
  /** The reviewed hunks opened by hand, by their IDs. */
  const [openHunks, setOpenHunks] = createSignal<ReadonlySet<string>>(new Set());
  /** A run is closed again when a hunk just reviewed joins it. */
  const isRunOpen = (run: ReviewedRun): boolean => run.every(({ id }) => openHunks().has(id));
  const setRunOpen = (run: ReviewedRun, open: boolean) =>
    setOpenHunks((before) => {
      const after = new Set(before);
      for (const { id } of run) {
        if (open) {
          after.add(id);
        } else {
          after.delete(id);
        }
      }
      return after;
    });
  // A hunk is opened by hand only for as long as it stays reviewed. Those of a file opened once all
  // of it was reviewed are open, and those of a collapsed one are not, however they were before:
  // when some of it is unreviewed again, by a click or an edit, what was seen stays in view, and
  // what was not stays folded.
  createComputed(() => {
    const { diff } = props;
    if (diff === undefined) {
      return;
    }
    const now = reviewedRuns(diff, props.isReviewed, props.section?.owns, undefined).flatMap(
      (run) => run.map(({ id }) => id),
    );
    setOpenHunks((before) => {
      const after = done() ? (props.collapsed ? [] : now) : now.filter((id) => before.has(id));
      return after.length === before.size && after.every((id) => before.has(id))
        ? before
        : new Set(after);
    });
  });
  // A thread jumped to is opened with its hunk (REQ-WEB-COMMENT-JUMP).
  createEffect(() => {
    const location = comments().find((comment) => comment.id === jumpingTo())?.location;
    if (location?.kind !== 'current') {
      return;
    }
    const hunk = hunkOf(location.lastRow);
    const run = runs().find((candidate) => candidate.some((it) => it.hunk === hunk));
    if (run !== undefined) {
      setRunOpen(run, true);
    }
  });
  const lines = createMemo(() =>
    props.diff === undefined || props.version === undefined
      ? new Map<string, Line>()
      : linesOf(
          props.diff,
          props.version,
          threadsEndingAt,
          notesStartingAt,
          draftRows()?.last,
          props.section,
          (fold) => opened().has(fold),
          runs(),
          isRunOpen,
        ),
  );
  const keys = createMemo(() => [...lines().keys()]);
  let header: HTMLHeadingElement | undefined;
  let body: HTMLTableSectionElement | undefined;
  /** Where the lines come into view: below the file's header at its place at the top. */
  const linesTop = (): number =>
    header === undefined
      ? 0
      : Number.parseFloat(getComputedStyle(header).top) + header.offsetHeight;
  /** The hunk at the top of the view before the lines change, when it is read from inside. */
  let readHunk: number | undefined;
  // Runs before the page is changed, unlike an effect.
  createComputed(
    on(lines, (_now, before) => {
      readHunk = undefined;
      if (before === undefined || body === undefined || !body.isConnected) {
        return;
      }
      const top = linesTop();
      const { top: bodyTop, bottom } = body.getBoundingClientRect();
      if (bodyTop >= top || bottom <= top) {
        return;
      }
      const shown = [...before.values()];
      for (const [index, element] of [...body.children].entries()) {
        const line = shown[index];
        if (line?.kind === 'hunk') {
          readHunk = line.hunk;
        } else if (line?.kind === 'reviewed') {
          readHunk = undefined;
        }
        if (element.getBoundingClientRect().bottom > top) {
          return;
        }
      }
    }),
  );
  // A hunk folded while read from inside leaves its fold at the top of the view, with what comes
  // next below it, rather than the view somewhere further on.
  createEffect(
    on(lines, (now) => {
      const read = readHunk;
      const index = [...now.values()].findIndex(
        (line) =>
          line.kind === 'reviewed' && !line.open && line.run.some(({ hunk }) => hunk === read),
      );
      const fold = body?.children[index];
      if (read === undefined || fold === undefined || props.collapsed) {
        return;
      }
      const place = () => window.scrollBy({ top: fold.getBoundingClientRect().top - linesTop() });
      // Again on the next frame, once the browser's scroll anchoring has settled.
      place();
      requestAnimationFrame(place);
    }),
  );
  /**
   * What a fold holds, e.g. `3 lines in “Core”`: by the group of its first line, and of the
   * others when they are in other groups.
   */
  const foldLabel = (first: number, last: number): string => {
    const places = new Set<string>();
    for (let row = first; row <= last; row++) {
      places.add(props.section?.elsewhere(row) ?? '');
    }
    const count = last - first + 1;
    const lines = `${count} ${count === 1 ? 'line' : 'lines'}`;
    return `${lines} ${[...places].join(', ')}`;
  };
  /** The hunk header or the row under the pointer, by index. */
  const [hovered, setHovered] = createSignal<{ readonly hunk: number; readonly row?: number }>();
  /**
   * The rows a click would toggle, shown while the pointer is over a row or a hunk header: the
   * row's block, or the whole hunk on its header or with Shift held.
   */
  const pointed = createMemo((): RowRange | undefined => {
    const target = hovered();
    const rows = props.diff?.rows;
    const hunk = target === undefined ? undefined : props.diff?.hunks[target.hunk];
    if (target === undefined || rows === undefined || hunk === undefined) {
      return undefined;
    }
    return target.row === undefined || shiftHeld()
      ? wholeHunk(hunk)
      : blockAt(rows, hunk, target.row);
  });
  const inPointed = (row: number) => {
    const range = pointed();
    return range !== undefined && row >= range.first && row <= range.last;
  };
  /** The rows of the thread just jumped to, flashed with it. */
  const flashed = createMemo((): RowRange | undefined => {
    const location = comments().find((comment) => comment.id === flashingThread())?.location;
    return location?.kind === 'current'
      ? { first: location.firstRow, last: location.lastRow }
      : undefined;
  });
  const inFlashed = (row: number) => {
    const range = flashed();
    return range !== undefined && row >= range.first && row <= range.last;
  };
  const inComposing = (row: number) => {
    const rows = draftRows();
    return rows !== undefined && row >= rows.first && row <= rows.last;
  };
  const oldSide = createHighlighted(() =>
    sideRequest(
      props.file,
      props.diff,
      props.file.oldBlob,
      props.file.oldPath,
      (row) => row.oldLine,
    ),
  );
  const newSide = createHighlighted(() =>
    sideRequest(
      props.file,
      props.diff,
      props.file.newBlob,
      props.file.newPath,
      (row) => row.newLine,
    ),
  );
  /** A deleted line is on the old side; added and context lines are on the new side. */
  const tokensOf = (row: Row) =>
    row.kind === 'del'
      ? tokensOfLine(oldSide(), row.oldLine, row.text)
      : tokensOfLine(newSide(), row.newLine, row.text);

  /** The first and the last rows of each block, where its review bar is cut off from the next. */
  const blockEdges = createMemo(() => {
    const firsts = new Set<number>();
    const lasts = new Set<number>();
    const rows = props.diff?.rows ?? [];
    for (const hunk of props.diff?.hunks ?? []) {
      for (let row = hunk.firstRow; row < hunk.firstRow + hunk.rowCount; row++) {
        const block = blockAt(rows, hunk, row);
        if (block !== undefined) {
          firsts.add(block.first);
          lasts.add(block.last);
          row = block.last;
        }
      }
    }
    return { firsts, lasts };
  });

  /** The parts of replaced lines that changed, by row (REQ-WEB-INLINE-DIFF). */
  const changedParts = createMemo(() =>
    props.diff === undefined ? new Map() : inlineChanges(props.diff.rows, props.diff.hunks),
  );

  /** The digits of the file's largest line number, which the line-number columns are as wide as. */
  const lineDigits = createMemo(() => {
    let largest = 0;
    for (const row of props.diff?.rows ?? []) {
      largest = Math.max(largest, row.oldLine ?? 0, row.newLine ?? 0);
    }
    return Math.max(2, String(largest).length);
  });

  /** The hunk the row at `index` is in. */
  const hunkOf = (index: number): number =>
    props.diff?.hunks.findIndex(
      (hunk) => index >= hunk.firstRow && index < hunk.firstRow + hunk.rowCount,
    ) ?? -1;

  const draftComposer = (draft: Accessor<DraftShown>) => (
    <Composer
      label="Comment"
      action="Comment"
      placeholder="Leave a comment"
      writing={draft()}
      blocked={
        draft().rows === undefined
          ? 'The lines this comment was on have changed. Choose lines with + to send it there.'
          : undefined
      }
      onInput={props.onDraftInput}
      onSend={props.onCommentAdd}
      onCancel={props.onCommentCancel}
    />
  );

  const HunkLine = (line: { readonly hunk: () => number }) => (
    <tr
      class="hunk"
      onMouseEnter={() => setHovered({ hunk: line.hunk() })}
      onClick={() => {
        if (!isSelecting()) {
          props.onHunkToggle(line.hunk());
        }
      }}
    >
      <td colSpan={4}>
        <code>{props.diff?.hunks[line.hunk()]?.header}</code>
      </td>
    </tr>
  );

  const RowLine = (line: { readonly index: () => number }) => {
    // Most changes to the lines leave a row where it is: its code is then not drawn again.
    const index = createMemo(line.index);
    return (
      <Show when={props.diff?.rows[index()]}>
        {(row) => (
          <tr
            classList={{
              [row().kind]: true,
              reviewed: props.isReviewed(index()),
              'by-agent': props.isMarkedByAgent(index()),
              untrackable: !row().trackable,
              checkable: row().checkable,
              // Another group's line, opened from its fold: shown, but not toggled from here.
              foreign: row().kind !== 'context' && row().trackable && !isOwn(index()),
              'block-first': blockEdges().firsts.has(index()),
              'block-last': blockEdges().lasts.has(index()),
              composing: inComposing(index()),
              flashing: inFlashed(index()),
              // A hunk's unchanged lines do not change on a click on its header.
              pointed: row().kind !== 'context' && isOwn(index()) && inPointed(index()),
            }}
            onMouseEnter={() => setHovered({ hunk: hunkOf(index()), row: index() })}
            onMouseDown={(event) => {
              // A shift-click toggles the hunk, not extends the text selection.
              if (event.shiftKey) {
                event.preventDefault();
              }
            }}
            onClick={(event) => {
              // Another group's line is toggled under its own group, not from here.
              if (isSelecting() || (row().kind !== 'context' && !isOwn(index()))) {
                return;
              }
              if (event.shiftKey) {
                props.onHunkToggle(hunkOf(index()));
              } else {
                props.onRowClick(index());
              }
            }}
          >
            <td
              class="comment-gutter"
              title={
                !row().checkable
                  ? undefined
                  : !row().trackable
                    ? 'Not tracked'
                    : props.isMarkedByAgent(index())
                      ? 'Reviewed by the agent'
                      : props.isReviewed(index())
                        ? 'Reviewed'
                        : 'Not reviewed'
              }
            >
              {row().checkable && !row().trackable ? '?' : ''}
              <button
                type="button"
                aria-label="Comment on this line"
                onClick={(event) => {
                  event.stopPropagation();
                  props.onCommentClick(index(), event.shiftKey);
                }}
              >
                +
              </button>
              <Show when={props.onOpenInEditor}>
                {(open) => (
                  <button
                    type="button"
                    class="opens-editor open-line"
                    aria-label="Open this line in an editor"
                    title="Open in an editor"
                    onClick={(event) => {
                      event.stopPropagation();
                      open()(event, index());
                    }}
                  />
                )}
              </Show>
            </td>
            <td class="line">{row().oldLine ?? ''}</td>
            <td class="line">{row().newLine ?? ''}</td>
            <td class="text">
              <code data-sign={sign(row())} style={{ '--hang': hangingIndent(row().text) }}>
                <Code
                  tokens={tokensOf(row())}
                  text={row().text}
                  changed={changedParts().get(index()) ?? []}
                />
              </code>
            </td>
          </tr>
        )}
      </Show>
    );
  };

  return (
    <section class="diff">
      <h2 class="file-header" ref={(element) => (header = element)}>
        <button
          type="button"
          class="collapse"
          aria-label={props.collapsed ? 'Expand file' : 'Collapse file'}
          aria-expanded={!props.collapsed}
          onClick={() => props.onCollapsedChange(!props.collapsed)}
        >
          <Triangle />
        </button>
        <Progress
          progress={props.section?.progress ?? props.file.progress}
          onToggle={props.onFileToggle}
        />
        {/* The path opens and closes the file too, as a larger target than the triangle. */}
        <span class="path" onClick={() => props.onCollapsedChange(!props.collapsed)}>
          <FilePath file={props.file} />
        </span>
        <Generated file={props.file} />
        <ModeChange file={props.file} />
        <LineStat additions={props.file.additions} deletions={props.file.deletions} />
        <Unresolved count={unresolved()} />
        <Show when={props.onOpenInEditor}>
          {(open) => (
            <button
              type="button"
              class="opens-editor open-in-editor"
              aria-label="Open in an editor"
              title="Open in an editor"
              onClick={(event) => open()(event)}
            />
          )}
        </Show>
      </h2>
      {/* What a collapsed file hides: all of it but its header. */}
      <Show when={!props.collapsed}>
        <div class="file-body">
          {/* A comment being written on lines no longer in the diff stays, at the top with the
              outdated threads, so that what was written is not lost (REQ-WEB-FOLLOW). */}
          <Show
            when={
              outdated().length > 0 ||
              (props.draft !== undefined &&
                props.draft.rows === undefined &&
                props.diff !== undefined)
            }
          >
            <div class="outdated-threads">
              <Show when={props.draft?.rows === undefined ? props.draft : undefined}>
                {(draft) => <div class="outdated-draft">{draftComposer(draft)}</div>}
              </Show>
              <For each={outdated()}>{(comment) => <Thread comment={comment} {...actions} />}</For>
            </div>
          </Show>
          <Show when={props.withheld}>
            <div class="withheld">
              <span>Generated files are not rendered by default.</span>
              <button type="button" onClick={() => props.onReveal()}>
                Load diff
              </button>
            </div>
          </Show>
          <Show when={props.diff?.hunks.length === 0}>
            <div class="no-lines">{noLinesNotice(props.file)}</div>
          </Show>
          <Show when={!props.withheld && props.diff?.hunks.length !== 0}>
            <table
              style={{ '--line-digits': lineDigits() }}
              onMouseLeave={() => setHovered(undefined)}
            >
              <tbody ref={(element) => (body = element)}>
                <For each={keys()}>
                  {(key) => {
                    const line = () => lines().get(key);
                    // A key names one kind of line for good: only what is in it changes.
                    const kind = untrack(line)?.kind;
                    switch (kind) {
                      case 'hunk':
                        return (
                          <HunkLine
                            hunk={() => ((it) => (it?.kind === 'hunk' ? it.hunk : -1))(line())}
                          />
                        );
                      case 'row':
                        return (
                          <RowLine
                            index={() => ((it) => (it?.kind === 'row' ? it.row : -1))(line())}
                          />
                        );
                      case 'thread':
                        return (
                          <Show
                            when={((it) => (it?.kind === 'thread' ? it.comment : undefined))(
                              line(),
                            )}
                          >
                            {(comment) => (
                              <tr class="comment">
                                <td colSpan={4}>
                                  <Thread comment={comment()} {...actions} />
                                </td>
                              </tr>
                            )}
                          </Show>
                        );
                      case 'note':
                        return (
                          <Show
                            when={((it) => (it?.kind === 'note' ? it.note : undefined))(line())}
                          >
                            {(note) => (
                              <tr class="note-row">
                                <td colSpan={4}>
                                  <NoteView note={note()} onOpenLink={props.onOpenLink} />
                                </td>
                              </tr>
                            )}
                          </Show>
                        );
                      case 'fold':
                        return (
                          <Show when={((it) => (it?.kind === 'fold' ? it : undefined))(line())}>
                            {(fold) => (
                              <tr class="fold">
                                <td colSpan={4}>
                                  <button type="button" onClick={() => open(key)}>
                                    {foldLabel(fold().first, fold().last)}
                                  </button>
                                </td>
                              </tr>
                            )}
                          </Show>
                        );
                      case 'reviewed':
                        return (
                          <Show when={((it) => (it?.kind === 'reviewed' ? it : undefined))(line())}>
                            {(fold) => (
                              <tr class="reviewed-hunks">
                                <td colSpan={4}>
                                  <button
                                    type="button"
                                    aria-expanded={fold().open}
                                    onClick={() => setRunOpen(fold().run, !fold().open)}
                                  >
                                    <Triangle />
                                    {fold().run.length} reviewed{' '}
                                    {fold().run.length === 1 ? 'hunk' : 'hunks'}
                                    <Unresolved
                                      count={fold().open ? 0 : unresolvedIn(fold().run)}
                                    />
                                  </button>
                                </td>
                              </tr>
                            )}
                          </Show>
                        );
                      case 'draft':
                        return (
                          <Show when={props.draft}>
                            {(draft) => (
                              <tr class="composer">
                                <td colSpan={4}>{draftComposer(draft)}</td>
                              </tr>
                            )}
                          </Show>
                        );
                      case undefined:
                        return undefined;
                    }
                  }}
                </For>
              </tbody>
            </table>
          </Show>
        </div>
      </Show>
    </section>
  );
};
