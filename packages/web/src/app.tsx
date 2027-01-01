import type {
  Comment,
  Editor,
  FileDiff,
  FileSummary,
  Group,
  Grouping,
  MarkedBy,
  Note,
  PullRequest,
  Review,
  ReviewChange,
} from '@stetline/api';
import {
  batch,
  createComputed,
  createEffect,
  createMemo,
  createResource,
  createSignal,
  For,
  on,
  onCleanup,
  Show,
} from 'solid-js';
import type { Accessor } from 'solid-js';
import { createStore, reconcile } from 'solid-js/store';

import { api } from './api';
import type { Failure, Result } from './api';
import { blockAt } from './block';
import type { RowRange } from './block';
import { CommentsPanel, isInDiff, openInList } from './comments-panel';
import { DiffView, FilePath, Generated, isDone, LineStat, Progress, shiftHeld } from './diff-view';
import type { Section } from './diff-view';
import { draftOn, fileKey, placeDraft } from './draft';
import type { Draft } from './draft';
import { EditorMenu } from './editor';
import type { EditorMenuPlace } from './editor';
import { createFileTreeLayout } from './file-tree-layout';
import { groupedEntries, ownRuns, placeKey, rowGroups } from './grouping';
import type { GroupedEntry } from './grouping';
import type { Place } from './grouping';
import { createRepeater } from './repeater';
import { Body, flashReplies, jumpToThread, pendingCount, Unresolved } from './thread';
import type { ThreadActions } from './thread';
import { createNotifications, Toasts } from './toasts';
import { arrivals, createReadTracker, lastAgentReplyAt } from './unread';

/**
 * What the review shows (REQ-WEB-WORKTREE, REQ-WEB-BASE): the working tree and its branch, or the
 * repository, the branch and its tip; and the base it is diffed against.
 */
/**
 * The page's title (REQ-WEB-TITLE): the target and the base it is diffed against, most telling
 * first, as a narrow tab keeps the start. The target is its branch, or for a working tree with a
 * detached HEAD the name of its folder.
 */
export const titleOf = (review: Review | undefined): string => {
  if (review === undefined) {
    return 'Stetline';
  }
  const { target } = review;
  const name =
    target.kind === 'branch' || target.branch !== null
      ? target.branch
      : `${target.worktree.split(/[\\/]/).findLast((part) => part !== '') ?? target.worktree} (detached HEAD)`;
  return `${name} → ${review.base.name} · Stetline`;
};

/**
 * Whether the page was opened in a browser embedded in an app, as the URL it was opened with says
 * (the app server's `embeddedUrl`): such a browser opens new tabs inside it, over the review, so
 * links open in the default browser instead (REQ-WEB-LINK). Which browser shows the page is never
 * guessed.
 */
const opensLinksOutside =
  new URLSearchParams(window.location.search).get('links') === 'default-browser';

/**
 * What the pull request is of (REQ-WEB-PULL-REQUEST): the target's branch and the base. One looked
 * up for another is not shown.
 */
export const pullRequestKey = (review: Review | undefined): string | undefined => {
  if (review === undefined) {
    return undefined;
  }
  const { target } = review;
  const where = target.kind === 'worktree' ? target.worktree : target.ref;
  return JSON.stringify([target.kind, where, target.branch, review.base.name]);
};

/**
 * When to look the pull request up: again when it is of another branch or base, and when the
 * target's commits or whether they are pushed change, as its commits then may have too
 * (REQ-WEB-UNPULLED).
 */
const pullRequestLookupKey = (review: Review | undefined): string | undefined =>
  review === undefined
    ? undefined
    : JSON.stringify([pullRequestKey(review), review.target.commit, review.target.unpushed]);

/**
 * The icon of each state of a pull request (REQ-WEB-PULL-REQUEST), drawn as GitHub draws it (its
 * Octicons, MIT): open, merged and closed.
 */
const PULL_REQUEST_ICONS: Readonly<Record<PullRequest['state'], string>> = {
  open: 'M1.5 3.25a2.25 2.25 0 1 1 3 2.122v5.256a2.251 2.251 0 1 1-1.5 0V5.372A2.25 2.25 0 0 1 1.5 3.25Zm5.677-.177L9.573.677A.25.25 0 0 1 10 .854V2.5h1A2.5 2.5 0 0 1 13.5 5v5.628a2.251 2.251 0 1 1-1.5 0V5a1 1 0 0 0-1-1h-1v1.646a.25.25 0 0 1-.427.177L7.177 3.427a.25.25 0 0 1 0-.354ZM3.75 2.5a.75.75 0 1 0 0 1.5.75.75 0 0 0 0-1.5Zm0 9.5a.75.75 0 1 0 0 1.5.75.75 0 0 0 0-1.5Zm8.25.75a.75.75 0 1 0 1.5 0 .75.75 0 0 0-1.5 0Z',
  merged:
    'M5.45 5.154A4.25 4.25 0 0 0 9.25 7.5h1.378a2.251 2.251 0 1 1 0 1.5H9.25A5.734 5.734 0 0 1 5 7.123v3.505a2.25 2.25 0 1 1-1.5 0V5.372a2.25 2.25 0 1 1 1.95-.218ZM4.25 13.5a.75.75 0 1 0 0-1.5.75.75 0 0 0 0 1.5Zm8.5-4.5a.75.75 0 1 0 0-1.5.75.75 0 0 0 0 1.5ZM5 3.25a.75.75 0 1 0 0 .005V3.25Z',
  closed:
    'M3.25 1A2.25 2.25 0 0 1 4 5.372v5.256a2.251 2.251 0 1 1-1.5 0V5.372A2.251 2.251 0 0 1 3.25 1Zm9.5 5.5a.75.75 0 0 1 .75.75v3.378a2.251 2.251 0 1 1-1.5 0V7.25a.75.75 0 0 1 .75-.75Zm-2.03-5.273a.75.75 0 0 1 1.06 0l.97.97.97-.97a.748.748 0 0 1 1.265.332.75.75 0 0 1-.205.729l-.97.97.97.97a.751.751 0 0 1-.018 1.042.751.751 0 0 1-1.042.018l-.97-.97-.97.97a.749.749 0 0 1-1.275-.326.749.749 0 0 1 .215-.734l.97-.97-.97-.97a.75.75 0 0 1 0-1.06ZM2.5 12.25a.75.75 0 1 0 1.5 0 .75.75 0 0 0-1.5 0ZM3.25 3.5a.75.75 0 1 0 0-.005V3.5Zm9.5 8a.75.75 0 1 0 0 1.5.75.75 0 0 0 0-1.5Z',
};

/**
 * A link to the target's pull request: its number, after an icon of its state in the state's
 * color (REQ-WEB-PULL-REQUEST).
 */
const PullRequestLink = (props: {
  readonly pullRequest: PullRequest;
  readonly onOpen: (url: string) => void;
}) => (
  <a
    class={`pull-request ${props.pullRequest.state}`}
    href={props.pullRequest.url}
    rel="noopener noreferrer"
    onClick={(event) => {
      event.preventDefault();
      props.onOpen(props.pullRequest.url);
    }}
    aria-label={`Pull request #${props.pullRequest.number}, ${props.pullRequest.state}`}
    title={`${props.pullRequest.title} (${props.pullRequest.state})`}
  >
    <svg viewBox="0 0 16 16" aria-hidden="true">
      <path d={PULL_REQUEST_ICONS[props.pullRequest.state]} />
    </svg>
    {`#${props.pullRequest.number}`}
  </a>
);

/**
 * The icons of what the diff shown has on top of the pull request, from GitHub's Octicons (MIT): an
 * arrow up for commits to push, a pencil for edits to commit.
 */
const ARROW_UP =
  'M3.47 7.78a.75.75 0 0 1 0-1.06l4.25-4.25a.75.75 0 0 1 1.06 0l4.25 4.25a.751.751 0 0 1-.018 1.042.751.751 0 0 1-1.042.018L9 4.81v7.44a.75.75 0 0 1-1.5 0V4.81L4.53 7.78a.75.75 0 0 1-1.06 0Z';
const PENCIL =
  'M11.013 1.427a1.75 1.75 0 0 1 2.474 0l1.086 1.086a1.75 1.75 0 0 1 0 2.474l-8.61 8.61c-.21.21-.47.364-.756.445l-3.251.93a.75.75 0 0 1-.927-.928l.929-3.25c.081-.286.235-.547.445-.758l8.61-8.61Zm.176 4.823L9.75 4.81l-6.286 6.287a.253.253 0 0 0-.064.108l-.558 1.953 1.953-.558a.253.253 0 0 0 .108-.064Zm1.238-3.763a.25.25 0 0 0-.354 0L10.811 3.75l1.439 1.44 1.263-1.263a.25.25 0 0 0 0-.354Z';

/**
 * Marks after the pull request what the diff shown has on top of it: commits not pushed
 * (REQ-WEB-UNPUSHED) and uncommitted changes (REQ-WEB-UNCOMMITTED).
 */
const OnTop = (props: { readonly target: Review['target'] }) => {
  const marks = () => [
    ...(props.target.unpushed ? [{ icon: ARROW_UP, what: 'unpushed commits' }] : []),
    ...(props.target.kind === 'worktree' && props.target.uncommitted
      ? [{ icon: PENCIL, what: 'uncommitted changes' }]
      : []),
  ];
  const label = () =>
    `Shown here but not in the pull request: ${marks()
      .map((mark) => mark.what)
      .join(' and ')}`;
  return (
    <Show when={marks().length > 0}>
      <span class="on-top" role="img" aria-label={label()} data-tooltip={label()}>
        <For each={marks()}>
          {(mark) => (
            <svg viewBox="0 0 16 16" aria-hidden="true">
              <path d={mark.icon} />
            </svg>
          )}
        </For>
      </span>
    </Show>
  );
};

/** GitHub's Octicon (MIT) of an arrow down, for commits to pull. */
const ARROW_DOWN =
  'M13.03 8.22a.75.75 0 0 1 0 1.06l-4.25 4.25a.75.75 0 0 1-1.06 0L3.47 9.28a.751.751 0 0 1 .018-1.042.751.751 0 0 1 1.042-.018l2.97 2.97V3.75a.75.75 0 0 1 1.5 0v7.44l2.97-2.97a.75.75 0 0 1 1.06 0Z';
const UNPULLED = 'In the pull request but not shown here: commits this branch does not have';

/** Marks after the pull request that it has commits the diff shown lacks (REQ-WEB-UNPULLED). */
const Unpulled = () => (
  <span class="on-top" role="img" aria-label={UNPULLED} data-tooltip={UNPULLED}>
    <svg viewBox="0 0 16 16" aria-hidden="true">
      <path d={ARROW_DOWN} />
    </svg>
  </span>
);

const Place = (props: {
  readonly review: Review;
  readonly pullRequest: PullRequest | null;
  readonly onOpenLink: (url: string) => void;
}) => {
  const where = () => {
    const { target } = props.review;
    return target.kind === 'worktree'
      ? {
          label: 'Working tree',
          path: target.worktree,
          name: target.branch ?? 'detached HEAD',
          commit: undefined,
        }
      : {
          label: 'Branch',
          path: target.repository,
          name: target.branch,
          commit: target.commit.slice(0, 7),
        };
  };
  return (
    <span class="place">
      <span
        class="worktree"
        aria-label={where().label}
        title={`${where().path} · ${where().name}${where().commit === undefined ? '' : ` @ ${where().commit}`}`}
      >
        <span class="path">
          <span>{where().path}</span>
        </span>
        <span class="separator">{' · '}</span>
        <span class="branch">{where().name}</span>
        <Show when={where().commit}>
          {(commit) => <span class="commit">{` @ ${commit()}`}</span>}
        </Show>
      </span>
      <span
        class="base"
        aria-label="Base"
        title={`Base: ${props.review.base.name} (${props.review.base.commit.slice(0, 7)})`}
      >
        {props.review.base.name}
      </span>
      <Show when={props.pullRequest}>
        {(pullRequest) => (
          <>
            <PullRequestLink pullRequest={pullRequest()} onOpen={props.onOpenLink} />
            <OnTop target={props.review.target} />
            <Show when={pullRequest().unpulled}>
              <Unpulled />
            </Show>
          </>
        )}
      </Show>
    </span>
  );
};

/** How long after a failed read the threads still seen are read again (REQ-WEB-COMMENT-UNREAD). */
const READ_RETRY_MS = 5000;
/**
 * How long after a lookup of the pull request it is looked up again, in milliseconds. Nothing tells
 * of a change on GitHub, so it is asked again and again (REQ-WEB-PULL-REQUEST).
 */
const PULL_REQUEST_EVERY_MS = 30_000;
/** The same once the review changed or the page is visible again, when a change is likelier. */
const PULL_REQUEST_SOON_MS = 5000;

/** How many of the files with change lines are reviewed (REQ-WEB-FOOTER). */
const filesReviewed = (files: Review['files']): string => {
  const withChanges = files.filter((file) => file.progress.total > 0);
  return `${withChanges.filter(isDone).length} / ${withChanges.length} files reviewed`;
};

/**
 * The end of the files (REQ-WEB-FOOTER): how many are reviewed, and a way to the first one that is
 * not, so that the end of the page says where the review stands rather than only running out.
 */
const Footer = (props: {
  readonly files: Review['files'];
  readonly onGo: (file: number) => void;
}) => {
  const firstLeft = () => props.files.findIndex((file) => file.progress.total > 0 && !isDone(file));
  return (
    <footer class="diffs-footer">
      {/* Once all are reviewed, that alone: the count would say it again. */}
      <Show when={firstLeft() !== -1} fallback={<span class="all-done">All changes reviewed</span>}>
        <span>{filesReviewed(props.files)}</span>
        <button type="button" onClick={() => props.onGo(firstLeft())}>
          Go to the first file left: {props.files[firstLeft()]?.path}
        </button>
      </Show>
    </footer>
  );
};

/** Separates a file's key from its place in the key of a part of it. */
const PART_SEPARATOR = '\u0000';

/**
 * The key of a part of a file as shown: the file's key in the file view, and with its place in
 * the grouped view, where a file is shown under each group it has lines in.
 */
const partId = (key: string, place: Place | undefined): string =>
  place === undefined ? key : `${key}${PART_SEPARATOR}${placeKey(place)}`;

/** The file's key of a part's key (`partId`), also of an entry key of a file. */
const fileOfPart = (id: string): string => id.split(PART_SEPARATOR)[0] ?? id;

/** How the diff is read while a grouping exists (REQ-WEB-GROUP-VIEW). */
type View = 'groups' | 'files';
const VIEW_KEY = 'stetline.view';

/** The view last chosen, kept across visits; by group unless the files were chosen. */
const storedView = (): View => {
  try {
    return localStorage.getItem(VIEW_KEY) === 'files' ? 'files' : 'groups';
  } catch {
    return 'groups';
  }
};

const storeView = (view: View): void => {
  try {
    localStorage.setItem(VIEW_KEY, view);
  } catch {
    // Not kept: the next visit starts by group.
  }
};

const NOTES_KEY = 'stetline.notes';

/** Whether the agent's notes are shown, kept across visits; they are unless hidden. */
const storedNotesShown = (): boolean => {
  try {
    return localStorage.getItem(NOTES_KEY) !== 'hidden';
  } catch {
    return true;
  }
};

const storeNotesShown = (shown: boolean): void => {
  try {
    localStorage.setItem(NOTES_KEY, shown ? 'shown' : 'hidden');
  } catch {
    // Not kept: the next visit starts with the notes shown.
  }
};

/** The element ID of a group's header in the diff, by its number; `null` for the lines in no group. */
const groupId = (index: number | null): string =>
  index === null ? 'group-ungrouped' : `group-${index}`;

/** The group of a header's element ID (`groupId`). */
const groupOfId = (id: string): number | null => {
  const index = /^group-(\d+)$/.exec(id)?.[1];
  return index === undefined ? null : Number(index);
};

/** Brings a group's header in the diff to the top of the view (REQ-WEB-GROUP). */
const scrollToGroup = (index: number | null): void => {
  document.getElementById(groupId(index))?.scrollIntoView({ block: 'start' });
};

/**
 * A group's number in the order to read them, the same in the file list and in the diff. Not read
 * out: the groups are in order anyway.
 */
const GroupNumber = (props: { readonly index: number }) => (
  <span class="group-number" aria-hidden="true">
    {props.index + 1}
  </span>
);

/** How many files a group, or no group, has lines in. */
const GroupFiles = (props: { readonly count: number }) => (
  <span class="group-files">{`${props.count} ${props.count === 1 ? 'file' : 'files'}`}</span>
);

/**
 * The header of a group in the grouped view (REQ-WEB-GROUP): its number, its title, how many files
 * it has lines in, and its summary as Markdown.
 * It shows no progress of its own: one long generated file would outweigh the rest of the group.
 */
const GroupHeader = (props: {
  readonly group: Group;
  readonly index: number;
  readonly onOpenLink: (url: string) => void;
}) => (
  <section id={groupId(props.index)} class="group-header">
    <GroupNumber index={props.index} />
    <h2>{props.group.title}</h2>
    <GroupFiles count={props.group.files.length} />
    <Show when={props.group.summary.trim() !== ''}>
      <Body text={props.group.summary} onOpenLink={props.onOpenLink} />
    </Show>
  </section>
);

/**
 * The file list by group (REQ-WEB-GROUP): the groups in order, each with the files it has lines
 * in and the progress of those lines; then the files with lines in no group.
 */
const GroupNav = (props: {
  readonly grouping: Grouping;
  readonly files: readonly FileSummary[];
  /** Whether a file's part in a place is the one at the top of the view. */
  readonly isCurrent: (file: number, place: Place) => boolean;
  /** The group whose header is at the top of the view; undefined when a file is. */
  readonly currentGroup: number | null | undefined;
  readonly onGo: (file: number, place: Place) => void;
}) => {
  const FileButton = (file: {
    readonly file: number;
    readonly progress: FileSummary['progress'];
    readonly place: Place;
  }) => (
    <Show when={props.files[file.file]}>
      {(summary) => (
        <button
          type="button"
          classList={{
            file: true,
            active: props.isCurrent(file.file, file.place),
            done: file.progress.total > 0 && file.progress.reviewed === file.progress.total,
          }}
          onClick={() => props.onGo(file.file, file.place)}
        >
          <Progress progress={file.progress} />
          <span class="path">
            <FilePath file={summary()} />
          </span>
        </button>
      )}
    </Show>
  );
  const GroupItem = (item: { readonly group: Group; readonly index: number }) => (
    <div class="group">
      <button
        type="button"
        classList={{ 'group-title': true, active: props.currentGroup === item.index }}
        title={item.group.summary}
        onClick={() => scrollToGroup(item.index)}
      >
        <GroupNumber index={item.index} />
        <span class="title">{item.group.title}</span>
      </button>
      <div class="group-children">
        <For each={item.group.files}>{(file) => <FileButton {...file} place={item.index} />}</For>
      </div>
    </div>
  );
  return (
    <nav class="files grouped">
      <For each={props.grouping.groups}>
        {(group, index) => (
          <Show when={group.files.length > 0}>
            <GroupItem group={group} index={index()} />
          </Show>
        )}
      </For>
      <Show when={props.grouping.ungrouped.length > 0}>
        <div class="group ungrouped">
          <button
            type="button"
            classList={{ 'group-title': true, active: props.currentGroup === null }}
            onClick={() => scrollToGroup(null)}
          >
            <span class="group-number" aria-hidden="true">
              <span class="dot" />
            </span>
            <span class="title">In no group</span>
          </button>
          <div class="group-children">
            <For each={props.grouping.ungrouped}>
              {(file) => <FileButton {...file} place={null} />}
            </For>
          </div>
        </div>
      </Show>
    </nav>
  );
};

/** Where the view starts below the toolbar, which stays at the top (REQ-WEB-TOOLBAR). */
const viewTop = (): number =>
  document.querySelector('.toolbar')?.getBoundingClientRect().bottom ?? 0;

/** How long what is below a file slides when the file is opened or closed, in milliseconds. */
const SLIDE_MS = 100;
/** The slides under way. */
let slides: Animation[] = [];

/**
 * Slides what is below a section from where it was (`before`, the top of what follows it) to where
 * it is now, so that the eye can follow a file being opened or closed (REQ-WEB-FILE-COLLAPSE). The
 * page is laid out at once and only drawn on its way, so that a large file costs no more, and
 * nothing that reads the layout has to wait. What is out of the view on either end is cut short to
 * its edge, so that a long file does not make the slide a flash.
 */
const slideBelow = (section: HTMLElement, before: number): void => {
  const next = section.nextElementSibling;
  if (next === null || window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
    return;
  }
  const after = next.getBoundingClientRect().top;
  const edge = window.innerHeight;
  const from = Math.min(before, edge) - after;
  const to = Math.min(after, edge) - after;
  if (from === to) {
    return;
  }
  // Only what is seen on the way: the rest of a long review is not drawn anyway.
  const highest = Math.min(from, to);
  for (let below: Element | null = next; below !== null; below = below.nextElementSibling) {
    if (below.getBoundingClientRect().top + highest >= edge) {
      break;
    }
    slides.push(
      below.animate(
        [{ transform: `translateY(${from}px)` }, { transform: `translateY(${to}px)` }],
        { duration: SLIDE_MS, easing: 'ease-out' },
      ),
    );
  }
};

/**
 * Slides what is below a file when it is opened or closed (`slideBelow`), and keeps the file in view
 * when it collapses (REQ-WEB-FILE-COLLAPSE) while read from inside: the
 * collapsed header would otherwise end up out of the view, and the view somewhere in the files
 * after it. Instead the header comes to the top of the view, below the toolbar, with the next file
 * right below it.
 */
const followCollapse = (
  section: () => HTMLElement | undefined,
  collapsed: Accessor<boolean>,
): void => {
  /** The top of what follows the section before the change; undefined when it is not in view. */
  let nextTop: number | undefined;
  // Runs before the page is changed, unlike an effect.
  createComputed(
    on(
      collapsed,
      () => {
        const element = section();
        const rect = element?.getBoundingClientRect();
        // With the section out of the view, the browser keeps what is seen in place by itself.
        nextTop =
          rect !== undefined && rect.bottom > viewTop() && rect.top < window.innerHeight
            ? element?.nextElementSibling?.getBoundingClientRect().top
            : undefined;
        // Where things are is read below from the layout, without a slide still under way.
        for (const slide of slides) {
          slide.cancel();
        }
        slides = [];
      },
      { defer: true },
    ),
  );
  createEffect(
    on(collapsed, (now, before) => {
      const element = section();
      // The first run has no state before it (`on` with `defer` would not record one).
      if (now && before === false && element !== undefined) {
        // Once the collapse is laid out, and again on the next frame, when the page has settled:
        // wherever the browser's scroll anchoring left the view, the header is placed from there.
        const place = () => {
          const { top, height } = element.getBoundingClientRect();
          const start = viewTop();
          if (top < start || top + height > window.innerHeight) {
            window.scrollBy({ top: top - start });
          }
        };
        place();
        requestAnimationFrame(place);
      }
      if (nextTop !== undefined && element !== undefined) {
        slideBelow(element, nextTop);
        nextTop = undefined;
      }
    }),
  );
};

/** A file's rows, and the version of the file they are of. */
type Loaded = { readonly version: string; readonly diff: FileDiff };

export const App = () => {
  // The review without rows, and the rows of the files loaded so far, by file (`fileKey`). Both
  // are stores updated in place, so a call redraws only what it changed.
  const [state, setState] = createStore<{ review?: Review }>({});
  const review = () => state.review;
  const [diffs, setDiffs] = createStore<Record<string, Loaded | undefined>>({});
  // Who marked each loaded row reviewed, apart from the rows so that a toggle touches one entry.
  const [reviewed, setReviewed] = createStore<Record<string, (MarkedBy | null)[] | undefined>>({});
  const [error, setError] = createSignal<string>();
  /** The file at the top of the view, by index, highlighted in the file list. */
  const [current, setCurrent] = createSignal(0);
  /**
   * The group whose header is at the top of the view, before any of its files (null for the lines
   * in no group), highlighted in the file list in place of a file; undefined when a file is.
   */
  const [currentGroup, setCurrentGroup] = createSignal<number | null | undefined>();
  /** The part of a file at the top of the view (`partId`), highlighted in the grouped file list. */
  const [currentPart, setCurrentPart] = createSignal<string>();
  /** The comment being written, not sent yet (REQ-WEB-COMMENT). */
  const [draft, setDraft] = createSignal<Draft>();
  const [draftSending, setDraftSending] = createSignal(false);
  /** The part of a file the comment being written was started in (`partId`), shown only there. */
  const [draftPart, setDraftPart] = createSignal<string>();

  /** The files by `fileKey`, in the order of the review, and the index of each. */
  const keys = createMemo(() => (review()?.files ?? []).map(fileKey), [], {
    equals: (a, b) => a.length === b.length && a.every((key, index) => key === b[index]),
  });
  const indexOf = createMemo(() => new Map(keys().map((key, index) => [key, index])));
  const summaryOf = (key: string): FileSummary | undefined => {
    const index = indexOf().get(key);
    return index === undefined ? undefined : review()?.files[index];
  };

  const layout = createFileTreeLayout();

  /** The view chosen for reading while a grouping exists (REQ-WEB-GROUP-VIEW). */
  const [viewChoice, setViewChoice] = createSignal<View>(storedView());
  const chooseView = (view: View) => {
    setViewChoice(view);
    storeView(view);
  };
  /** The grouping shown: the agent's, unless there is none or the file view was chosen. */
  const grouping = (): Grouping | null =>
    viewChoice() === 'files' ? null : (review()?.grouping ?? null);
  /**
   * What the grouped view shows, by key (`groupedEntries`), a file by its `fileKey` so that it
   * stays the same element of the page from one load to the next (REQ-WEB-FOLLOW).
   */
  const entries = createMemo((): ReadonlyMap<string, GroupedEntry> => {
    const shown = grouping();
    if (shown === null) {
      return new Map();
    }
    return new Map(
      [...groupedEntries(shown, keys().length)].map(([key, entry]) => [
        entry.kind === 'file' ? partId(keys()[entry.file] ?? key, entry.place) : key,
        entry,
      ]),
    );
  });
  const entryKeys = createMemo(() => [...entries().keys()], [], {
    equals: (a, b) => a.length === b.length && a.every((key, index) => key === b[index]),
  });
  const titles = createMemo(() => {
    const shown = grouping();
    return shown === null ? [] : shown.groups.map((group) => group.title);
  });
  /** The group of each changed row of each file, by `fileKey`, while grouped. */
  const groupsOfRows = createMemo(() => {
    const shown = grouping();
    const groups = new Map<string, ReadonlyMap<number, number | null>>();
    if (shown !== null) {
      keys().forEach((key, index) => groups.set(key, rowGroups(shown, index)));
    }
    return groups;
  });
  /** The places a file is shown in, in order, while grouped. */
  const placesOf = (key: string): readonly Place[] =>
    [...entries().values()].flatMap((entry) =>
      entry.kind === 'file' && keys()[entry.file] === key ? [entry.place] : [],
    );
  /**
   * The part of a file shown in a place of the grouped view (REQ-WEB-GROUP): its own lines, where
   * the others are, and the progress of its own lines. The files without changed lines, and every
   * file in the file view, are shown whole.
   */
  const sectionOf = (key: string, place: Place | undefined): Section | undefined => {
    const shown = grouping();
    const index = indexOf().get(key);
    if (shown === null || index === undefined || place === undefined || place === 'rest') {
      return undefined;
    }
    const groups = groupsOfRows().get(key) ?? new Map<number, number | null>();
    const part = place === null ? shown.ungrouped : (shown.groups[place]?.files ?? []);
    return {
      owns: (row) => groups.get(row) === place,
      elsewhere: (row) => {
        const group = groups.get(row);
        return group === null || group === undefined
          ? 'in no group'
          : `in “${titles()[group] ?? ''}”`;
      },
      progress: part.find((entry) => entry.file === index)?.progress ?? { reviewed: 0, total: 0 },
    };
  };
  /**
   * The place a thread is shown in, in the grouped view: where its first changed line is, or the
   * file's first place for a thread on unchanged lines only, or an outdated one. A thread is shown
   * in one place only.
   */
  const placeOfComment = (comment: Comment, key: string): Place | undefined => {
    const places = placesOf(key);
    const { location } = comment;
    if (location.kind === 'current') {
      const groups = groupsOfRows().get(key);
      for (let row = location.firstRow; row <= location.lastRow; row++) {
        const group = groups?.get(row);
        if (group !== undefined && places.includes(group)) {
          return group;
        }
      }
    }
    return places[0];
  };
  /** Whether the agent's notes are shown (REQ-WEB-NOTE-TOGGLE). */
  const [notesShown, setNotesShown] = createSignal(storedNotesShown());
  const toggleNotes = () => {
    const shown = !notesShown();
    setNotesShown(shown);
    storeNotesShown(shown);
  };
  /**
   * The notes to show on a file, in the grouped view on its part in `place`: those whose first
   * line, always a changed one, is there (REQ-WEB-NOTE).
   */
  const notesOf = (key: string, place: Place | undefined): readonly Note[] => {
    if (!notesShown()) {
      return [];
    }
    const file = indexOf().get(key);
    const groups = place === undefined ? undefined : groupsOfRows().get(key);
    return (review()?.notes ?? []).filter(
      (note) => note.file === file && (groups === undefined || groups.get(note.firstRow) === place),
    );
  };
  /**
   * Asks the agent to group the changes and post its notes on them, or to post both again
   * (REQ-WEB-GROUP-REQUEST).
   */
  const [askingToGroup, setAskingToGroup] = createSignal(false);
  /** Whether the agent is asked for a grouping and notes, until it has posted both. */
  const groupAwaited = () =>
    askingToGroup() || review()?.groupingAwaited === true || review()?.notesAwaited === true;
  /** Whether changed lines the agent can still group are in no group, while a grouping exists. */
  const someUngrouped = () => (review()?.grouping?.ungroupedLines ?? 0) > 0;
  /** What the control of the comment list does, and what the numbers on it are. */
  const commentsTooltip = () => {
    const act = layout.open() && layout.view() === 'comments' ? 'Hide' : 'Show';
    const unread = unreadCount() > 0 ? `, ${unreadCount()} unread` : '';
    return `${act} the comment list: ${unresolvedCount()} unresolved${unread}`;
  };
  /** What the control that asks for a grouping and notes does, or waits for. */
  const groupTooltip = () => {
    if (groupAwaited()) {
      return 'Waiting for the agent to group the changes and note on them. Click to ask again';
    }
    if ((review()?.grouping ?? null) === null) {
      return 'Ask the agent to group the changes and note on them';
    }
    return `Ask the agent to post its grouping and notes again${someUngrouped() ? ': some changes are in no group' : ''}`;
  };
  const requestGrouping = async () => {
    setAskingToGroup(true);
    try {
      await run(() => api.grouping.request());
    } finally {
      setAskingToGroup(false);
    }
  };
  /**
   * The agent's replies seen so far, per thread, and the notifications of those that arrived while
   * the page was open (REQ-WEB-COMMENT-NOTIFY).
   */
  const seenReplies = new Map<string, number>();
  const notifications = createNotifications();
  const notifyArrivals = (comments: readonly Comment[]) => {
    const arrived = arrivals(seenReplies, comments);
    notifications.notify(arrived);
    flashReplies(arrived.map(({ comment, reply }) => ({ id: comment.id, at: reply.at })));
  };
  /**
   * Leaves the files out of the view as they are laid out now, until the returned function is
   * called: they keep their height, and only one scrolled to is laid out. For while the width of
   * the diffs keeps changing, when laying out every loaded line each time would make it stutter.
   */
  const freezeOutOfView = (): (() => void) => {
    const heights = [...sections.keys()].flatMap((element) => {
      const { top, bottom, height } = element.getBoundingClientRect();
      const inView = bottom > 0 && top < window.innerHeight;
      return element instanceof HTMLElement && !inView ? [{ element, height }] : [];
    });
    for (const { element, height } of heights) {
      element.style.setProperty('contain-intrinsic-height', `${height}px`);
      element.style.setProperty('content-visibility', 'auto');
    }
    return () => {
      for (const { element } of heights) {
        element.style.removeProperty('content-visibility');
        element.style.removeProperty('contain-intrinsic-height');
      }
    };
  };
  /** Resizes the file list while its edge is dragged. */
  const startResize = (event: PointerEvent & { readonly currentTarget: HTMLElement }) => {
    event.preventDefault();
    const handle = event.currentTarget;
    handle.setPointerCapture(event.pointerId);
    const left = handle.parentElement?.getBoundingClientRect().left ?? 0;
    const move = (moved: PointerEvent) => layout.resize(moved.clientX - left);
    const unfreeze = freezeOutOfView();
    const stop = () => {
      unfreeze();
      handle.removeEventListener('pointermove', move);
      handle.removeEventListener('pointerup', stop);
      handle.removeEventListener('pointercancel', stop);
    };
    handle.addEventListener('pointermove', move);
    handle.addEventListener('pointerup', stop);
    handle.addEventListener('pointercancel', stop);
  };

  /**
   * Shows what a failed call means. Every error the contract declares is handled here by its code,
   * so that one added to the contract does not pass unhandled (REQ-SERVER-ERRORS).
   */
  const fail = (failure: Failure) => {
    if (!failure.isDefined) {
      setError(failure.error.message);
      return;
    }
    const { error } = failure;
    switch (error.code) {
      case 'STALE':
      // The file changed since this page read it (REQ-SERVER-STALE): show the review as it is.
      case 'COMMENT_NOT_FOUND':
        // The comment was deleted elsewhere: show the comments as they are.
        void run(() => api.review.get());
        return;
      case 'TARGET_UNAVAILABLE':
      case 'OUT_OF_RANGE':
      case 'NO_DEFAULT_EDITOR':
      case 'EDITOR_UNAVAILABLE':
        setError(error.message);
        return;
      case 'PULL_REQUEST_UNAVAILABLE':
        // The review is shown without the pull request (REQ-WEB-PULL-REQUEST).
        return;
    }
  };

  /** The menu of editors, while it is open: where, and what it opens (REQ-WEB-EDITOR). */
  const [editorMenu, setEditorMenu] = createSignal<EditorMenuPlace>();
  /**
   * The default editor (REQ-WEB-EDITOR-DEFAULT): read again each time the menu opens, as it can be
   * set elsewhere too. None while it is not known.
   */
  const [readDefault, { mutate: putDefault, refetch: readDefaultAgain }] = createResource(
    async () => (await api.editor.getDefault()).data ?? null,
  );
  const defaultEditor = () => readDefault.latest ?? null;
  const setDefaultEditor = async (editor: Editor): Promise<void> => {
    const result = await api.editor.setDefault({ editor });
    if (result.isSuccess) {
      putDefault(editor);
    } else {
      fail(result);
    }
  };
  const showEditorMenu = (menu: EditorMenuPlace) => {
    setEditorMenu(menu);
    void readDefaultAgain();
  };
  /** Opens a file in an editor, or without one in the default. */
  const openInEditor = async (menu: EditorMenuPlace, editor?: Editor): Promise<void> => {
    const { version, row } = menu;
    const result = await api.editor.open({ version, row, editor });
    if (result.isSuccess) {
      setError(undefined);
    } else if (result.isDefined && result.error.code === 'NO_DEFAULT_EDITOR') {
      showEditorMenu(menu);
    } else {
      fail(result);
    }
  };
  /** A click opens the menu, and one with Shift the default editor at once, when there is one. */
  const clickEditor = (event: MouseEvent, version: string, row?: number) => {
    const at = event.currentTarget;
    if (!(at instanceof Element)) {
      return;
    }
    const { left, bottom } = at.getBoundingClientRect();
    const menu = { left, top: bottom, version, row };
    if (event.shiftKey) {
      void openInEditor(menu);
    } else {
      showEditorMenu(menu);
    }
  };

  /** Puts a file's rows of a version in place of those shown. */
  const putDiff = (key: string, version: string, diff: FileDiff) => {
    setReviewed(
      key,
      diff.rows.map((row) => row.markedBy),
    );
    setDiffs(key, { version, diff });
  };

  /**
   * Opens a page outside Stetline (REQ-WEB-LINK): in a new tab or, in a browser embedded in an app, in
   * the user's default browser. The app server opens that one, as a page cannot open another
   * browser; a failure is shown, as following the link did nothing.
   */
  const openLink = async (url: string): Promise<void> => {
    if (!opensLinksOutside) {
      window.open(url, '_blank', 'noopener,noreferrer');
      return;
    }
    const result = await api.browser.open({ url });
    if (!result.isSuccess) {
      fail(result);
    }
  };

  /** How many reviews were taken in: a review taken in after another is newer. */
  let taken = 0;
  /**
   * How many times lines were marked apart from this page's own calls, and how many of those the
   * rows shown have. Counted, as lines may be marked again while the rows are being read.
   */
  let marksMade = 0;
  let marksShown = 0;
  /**
   * Shows a review a call returned (REQ-WEB-FOLLOW). The loaded files whose diff changed are loaded
   * again first, or all of them when lines were marked elsewhere, and then the review and their
   * rows change at once, so that the page never shows the files of one load with the rows of
   * another. Files kept from the last load stay as they are. A review taken in later wins over this
   * one.
   */
  const show = async (next: Review): Promise<void> => {
    const mine = ++taken;
    const marks = marksMade;
    const rereadsMarks = marks !== marksShown;
    notifyArrivals(next.comments);
    const changed = next.files.flatMap((summary) => {
      const key = fileKey(summary);
      const loaded = diffs[key];
      return loaded !== undefined && (rereadsMarks || loaded.version !== summary.version)
        ? [{ key, version: summary.version }]
        : [];
    });
    const fetched = await Promise.all(
      changed.map(async ({ key, version }) => ({
        key,
        version,
        result: await api.review.file({ version }),
      })),
    );
    if (mine !== taken) {
      return;
    }
    for (const { result } of fetched) {
      if (!result.isSuccess) {
        fail(result);
        return;
      }
    }
    batch(() => {
      const present = new Set(next.files.map(fileKey));
      for (const key of Object.keys(diffs)) {
        if (!present.has(key)) {
          setDiffs(key, undefined);
          setReviewed(key, undefined);
        }
      }
      for (const { key, version, result } of fetched) {
        if (!result.isSuccess) {
          continue;
        }
        if (diffs[key]?.version === version) {
          // The same rows: only which are reviewed can differ.
          setReviewed(
            key,
            result.data.rows.map((row) => row.markedBy),
          );
        } else {
          putDiff(key, version, result.data);
        }
      }
      setState('review', reconcile(next));
    });
    marksShown = marks;
    setError(undefined);
  };

  /** Runs a call that returns the review, and shows it. Returns whether the call succeeded. */
  const run = async (call: () => Promise<Result<Review>>): Promise<boolean> => {
    const result = await call();
    if (!result.isSuccess) {
      fail(result);
      return false;
    }
    void show(result.data);
    return true;
  };

  /** Runs a mark and updates only the rows it changed. */
  const toggle = async (call: () => Promise<Result<ReviewChange>>) => {
    const result = await call();
    if (!result.isSuccess) {
      fail(result);
      return;
    }
    const { review: next, changes } = result.data;
    const marked = new Set<string>();
    batch(() => {
      for (const change of changes) {
        const summary = next.files.find((file) => file.version === change.version);
        if (summary === undefined) {
          continue;
        }
        const key = fileKey(summary);
        marked.add(key);
        if (diffs[key]?.version !== change.version) {
          continue;
        }
        for (let row = change.first; row <= change.last; row++) {
          setReviewed(key, row, change.reviewed ? 'user' : null);
        }
      }
    });
    await show(next);
    // A mark changes the file's state, which undoes opening or closing it by hand: a file reviewed
    // again collapses even if it was opened by hand before. Only once the new state is shown: by
    // the old one, a file opened by hand would collapse for a moment when a line is cleared.
    batch(() => {
      for (const id of Object.keys(chosen)) {
        if (marked.has(fileOfPart(id))) {
          setChosen(id, undefined);
        }
      }
    });
  };

  /** The version of each file whose rows were asked for and have not come yet. */
  const asked = new Map<string, string>();
  /** Loads the rows of a file when it comes near the view, unless those shown are current. */
  const load = (key: string) => {
    const summary = summaryOf(key);
    if (
      summary === undefined ||
      isWithheld(key) ||
      diffs[key]?.version === summary.version ||
      asked.get(key) === summary.version
    ) {
      return;
    }
    const { version } = summary;
    asked.set(key, version);
    void api.review.file({ version }).then((result) => {
      if (asked.get(key) === version) {
        asked.delete(key);
      }
      if (!result.isSuccess) {
        fail(result);
        return;
      }
      // The rows are shown with the review they were asked for, not with another loaded since.
      if (summaryOf(key)?.version === version) {
        putDiff(key, version, result.data);
      }
    });
  };

  const sections = new Map<Element, string>();
  /** The part of a file each section shows (`partId`). */
  const parts = new Map<Element, string>();
  // Rows are loaded a little before a file scrolls into view, so that it is ready when seen.
  const nearView = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        const key = sections.get(entry.target);
        if (entry.isIntersecting && key !== undefined) {
          load(key);
        }
      }
    },
    { rootMargin: '1500px 0px' },
  );
  onCleanup(() => nearView.disconnect());
  const observe = (element: HTMLElement, key: string, part: string) => {
    sections.set(element, key);
    parts.set(element, part);
    nearView.observe(element);
    onCleanup(() => {
      sections.delete(element);
      parts.delete(element);
      nearView.unobserve(element);
    });
  };

  /**
   * Follows which file is at the top of the view, or, in the grouped view, which group's header
   * when no file of the group has come up to the top yet.
   */
  const followScroll = () => {
    const start = viewTop();
    // The file whose section starts last above the top of the view: in the grouped view the
    // files are not in the order of the review.
    let top = 0;
    let part: string | undefined;
    let closest = -Infinity;
    for (const [element, key] of sections) {
      const { top: at } = element.getBoundingClientRect();
      if (at <= start + 1 && at > closest) {
        closest = at;
        top = indexOf().get(key) ?? 0;
        part = parts.get(element);
      }
    }
    let group: number | null | undefined;
    for (const header of document.querySelectorAll<HTMLElement>('.group-header[id]')) {
      const { top: at } = header.getBoundingClientRect();
      if (at <= start + 1 && at > closest) {
        closest = at;
        group = groupOfId(header.id);
      }
    }
    batch(() => {
      setCurrentGroup(group);
      setCurrent(group === undefined ? top : -1);
      setCurrentPart(group === undefined ? part : undefined);
    });
  };
  let scheduled = false;
  const onScroll = () => {
    if (!scheduled) {
      scheduled = true;
      requestAnimationFrame(() => {
        scheduled = false;
        followScroll();
      });
    }
  };
  window.addEventListener('scroll', onScroll, { passive: true });
  onCleanup(() => window.removeEventListener('scroll', onScroll));

  /** The key of the file at an index of the review. */
  const keyAt = (index: number | null): string | undefined =>
    index === null ? undefined : keys()[index];

  /**
   * Opens the file a thread is shown in, if it is collapsed, and brings the thread into view
   * (REQ-WEB-COMMENT-JUMP).
   */
  const goToComment = (comment: Comment) => {
    const file = comment.location.file;
    const key = keyAt(file);
    const summary = key === undefined ? undefined : summaryOf(key);
    if (file === null || key === undefined || summary === undefined) {
      return;
    }
    const place = grouping() === null ? undefined : placeOfComment(comment, key);
    const id = partId(key, place);
    if (isCollapsed(id, key, place)) {
      setChosen(id, { collapsed: false, done: isPartDone(key, place) });
    }
    if (isWithheld(key)) {
      reveal(key);
    }
    scrollToFile(file, place);
    jumpToThread(comment.id);
  };
  /**
   * Brings a file to the top of the view: in the grouped view its part in `place`, or its first
   * part when no place is given.
   */
  const scrollToFile = (file: number, place?: Place) => {
    const element =
      place === undefined
        ? document.querySelector(`[data-file="${file}"]`)
        : document.getElementById(`file-${file}-${placeKey(place)}`);
    element?.scrollIntoView({ block: 'start' });
    setCurrent(file);
  };
  /**
   * The threads shown in a file: unresolved ones on its rows, or outdated ones written on it. A
   * resolved thread is shown only in the comment list (REQ-WEB-COMMENT-RESOLVE).
   */
  const commentsOf = (key: string, place?: Place) =>
    (review()?.comments ?? []).filter(
      (comment) =>
        isInDiff(comment) &&
        keyAt(comment.location.file) === key &&
        (place === undefined || placeOfComment(comment, key) === place),
    );
  const unresolvedIn = (key: string) => commentsOf(key).length;
  const unresolvedCount = () =>
    (review()?.comments ?? []).filter((comment) => !comment.resolved).length;
  /** How many comments and replies are kept to send later (REQ-WEB-COMMENT-PENDING). */
  const pending = () => pendingCount(review()?.comments ?? []);
  createEffect(() => {
    document.title = titleOf(review());
  });
  // Looked up apart from the review, which is shown without waiting for it (REQ-WEB-PULL-REQUEST).
  const [pullRequestLookup, { refetch: lookUpPullRequest }] = createResource<
    { readonly of: string | undefined; readonly found: PullRequest | null },
    string
  >(
    () => pullRequestLookupKey(review()),
    async (_key, { value }) => {
      const of = pullRequestKey(review());
      pullRequestRepeater.started();
      const { error, data } = await api.review.pullRequest();
      pullRequestRepeater.ended();
      // One that cannot be looked up again (e.g. offline for a while) stays as it was found.
      return error === null
        ? { of, found: data }
        : value !== undefined && value.of === of
          ? value
          : { of, found: null };
    },
  );
  const pullRequestRepeater = createRepeater({
    run: () => void lookUpPullRequest(),
    every: PULL_REQUEST_EVERY_MS,
    soon: PULL_REQUEST_SOON_MS,
  });
  onCleanup(() => pullRequestRepeater.close());
  /**
   * The pull request of the target and the base shown: none while it is first looked up for them,
   * and the one found last while it is looked up again.
   */
  const pullRequest = () => {
    const { state } = pullRequestLookup;
    const lookup =
      state === 'ready' || state === 'refreshing' ? pullRequestLookup.latest : undefined;
    return lookup?.of === pullRequestKey(review()) ? (lookup?.found ?? null) : null;
  };
  const sendAll = () => void run(() => api.comments.send({}));
  /** The unresolved threads the agent replied to since they were read (REQ-WEB-COMMENT-UNREAD). */
  const unreadCount = () =>
    (review()?.comments ?? []).filter((comment) => comment.unread && !comment.resolved).length;

  /**
   * Threads to read up to the agent's replies they show, sent together once the ones seen at the
   * same moment are in (REQ-WEB-COMMENT-UNREAD).
   */
  const toRead = new Map<string, number>();
  const readThreads = (comments: readonly Comment[]) => {
    const first = toRead.size === 0;
    for (const comment of comments) {
      toRead.set(comment.id, lastAgentReplyAt(comment));
    }
    if (first && toRead.size > 0) {
      setTimeout(() => {
        const reads = [...toRead].map(([id, upTo]) => ({ id, upTo }));
        toRead.clear();
        void run(() => api.comments.read({ reads })).then((read) => {
          // Threads still seen are read again a while after a failure.
          if (!read) {
            setTimeout(readTracker.recheck, READ_RETRY_MS);
          }
        });
      }, 50);
    }
  };
  const readTracker = createReadTracker((comment) => readThreads([comment]));
  /** The time of the last of the agent's replies a thread shows. */
  const shownUpTo = (id: string): number => {
    const comment = review()?.comments.find((candidate) => candidate.id === id);
    return comment === undefined ? 0 : lastAgentReplyAt(comment);
  };

  const threadActions: ThreadActions = {
    // Replying and resolving read the agent's replies the thread shows (REQ-APP-COMMENT-READ).
    onReply: (id, body, pending) =>
      run(() => api.comments.reply({ id, body, readUpTo: shownUpTo(id), pending })),
    onSend: (id, at) => void run(() => api.comments.send({ id, at })),
    onResolve: (id, resolved) =>
      void run(() => api.comments.resolve({ id, resolved, readUpTo: shownUpTo(id) })),
    onDelete: (id) => void run(() => api.comments.delete({ id })),
    onDeleteReply: (id, at) => void run(() => api.comments.deleteReply({ id, at })),
    watchRead: readTracker.watch,
    onOpenLink: (url) => void openLink(url),
  };

  /**
   * Opens the thread of a notification (REQ-WEB-COMMENT-NOTIFY): in the diff when it is shown
   * there, and otherwise in the comment list.
   */
  const openThread = (notified: Comment) => {
    const comment = review()?.comments.find((candidate) => candidate.id === notified.id);
    if (comment === undefined) {
      return;
    }
    if (isInDiff(comment)) {
      goToComment(comment);
    } else {
      layout.show('comments');
      openInList(comment.id);
    }
  };
  const rowMarkedBy = (key: string, row: number) => reviewed[key]?.[row] ?? null;
  const isRowReviewed = (key: string, row: number) => rowMarkedBy(key, row) !== null;

  /**
   * Files opened or closed by hand, with whether they were reviewed then. A file is collapsed
   * once every change line is reviewed, until it is opened by hand; a change of its state undoes
   * the choice.
   */
  const [chosen, setChosen] = createStore<
    Record<string, { readonly collapsed: boolean; readonly done: boolean } | undefined>
  >({});
  /** Whether every changed line of a part of a file is reviewed (the whole file without a place). */
  const isPartDone = (key: string, place: Place | undefined): boolean => {
    const section = sectionOf(key, place);
    if (section === undefined) {
      const summary = summaryOf(key);
      return summary !== undefined && isDone(summary);
    }
    return section.progress.total > 0 && section.progress.reviewed === section.progress.total;
  };
  /** Whether a part of a file is collapsed: once its lines are all reviewed, unless opened by hand. */
  const isCollapsed = (id: string, key: string, place: Place | undefined): boolean => {
    if (summaryOf(key) === undefined) {
      return false;
    }
    const done = isPartDone(key, place);
    const choice = chosen[id];
    return choice !== undefined && choice.done === done ? choice.collapsed : done;
  };

  /** Generated files whose diff was asked for; the others' diffs are left out (REQ-WEB-GENERATED). */
  const [revealed, setRevealed] = createStore<Record<string, boolean | undefined>>({});
  const isWithheld = (key: string): boolean =>
    summaryOf(key)?.generated === true && revealed[key] !== true;
  const reveal = (key: string) => {
    setRevealed(key, true);
    load(key);
  };

  /**
   * Marks rows `first ..= last` of a file, or clears them, as a click does: the section's own
   * lines only, so that none of another group's lines (folded away, or shown dimmed) is marked from
   * here (REQ-WEB-GROUP).
   */
  const markRows = async (
    key: string,
    version: string,
    first: number,
    last: number,
    reviewed: boolean,
    section: Section | undefined,
  ) => {
    const rows = diffs[key]?.diff.rows ?? [];
    const runs =
      section === undefined
        ? [{ first, last }]
        : ownRuns(first, last, (row) => rows[row]?.kind === 'context' || section.owns(row));
    if (runs.length > 0) {
      await toggle(() => api.review.mark({ version, ranges: [...runs], reviewed }));
    }
  };

  /**
   * Marks every change line of a file (of its part, in the grouped view) reviewed, or clears them
   * all when all are.
   */
  const toggleFile = async (key: string, place: Place | undefined) => {
    const summary = summaryOf(key);
    const section = sectionOf(key, place);
    if (summary === undefined || summary.rowCount === 0) {
      return;
    }
    const reviewedNow = !isPartDone(key, place);
    if (section !== undefined && diffs[key]?.version !== summary.version) {
      // Which rows are the part's own is known from its rows: read them first, as for a part
      // not yet near the view, or a generated file whose diff is not shown.
      const result = await api.review.file({ version: summary.version });
      if (!result.isSuccess) {
        fail(result);
        return;
      }
      putDiff(key, summary.version, result.data);
    }
    await markRows(key, summary.version, 0, summary.rowCount - 1, reviewedNow, section);
  };

  /** Clears rows whose change lines are all reviewed, and marks every change line otherwise. */
  const toggleRows = (key: string, first: number, last: number, section?: Section) => {
    const loaded = diffs[key];
    if (loaded === undefined) {
      return;
    }
    const { rows } = loaded.diff;
    let allReviewed = true;
    let anyCheckable = false;
    for (let row = first; row <= last; row++) {
      if (
        rows[row]?.checkable === true &&
        rows[row]?.trackable === true &&
        (section === undefined || section.owns(row))
      ) {
        anyCheckable = true;
        allReviewed &&= isRowReviewed(key, row);
      }
    }
    if (section !== undefined && !anyCheckable) {
      return;
    }
    const reviewedNow = !(anyCheckable && allReviewed);
    void markRows(key, loaded.version, first, last, reviewedNow, section);
  };

  const toggleHunk = (key: string, hunkIndex: number, section?: Section) => {
    const hunk = diffs[key]?.diff.hunks[hunkIndex];
    if (hunk !== undefined) {
      toggleRows(key, hunk.firstRow, hunk.firstRow + hunk.rowCount - 1, section);
    }
  };

  /** A click on a change line toggles its block; one on an unchanged line does nothing. */
  const clickRow = (key: string, row: number, section?: Section) => {
    const diff = diffs[key]?.diff;
    const hunk = diff?.hunks.find(
      (candidate) => row >= candidate.firstRow && row < candidate.firstRow + candidate.rowCount,
    );
    if (diff !== undefined && hunk !== undefined) {
      const block = blockAt(diff.rows, hunk, row);
      if (block !== undefined) {
        toggleRows(key, block.first, block.last, section);
      }
    }
  };

  /** Where the comment being written is in the rows of its file shown now (REQ-WEB-FOLLOW). */
  const draftRows = (written: Draft): RowRange | undefined => {
    const loaded = diffs[written.file];
    return loaded === undefined ? undefined : placeDraft(written, loaded.version, loaded.diff.rows);
  };

  /**
   * Starts a comment on a row, or with Shift extends the one being written to it. What was written
   * goes with it to the rows chosen.
   */
  const startOrExtendComment = (key: string, row: number, shift: boolean, part: string) => {
    const loaded = diffs[key];
    if (loaded === undefined || draftSending()) {
      return;
    }
    setDraftPart(part);
    const started = draft();
    const place = started !== undefined && started.file === key ? draftRows(started) : undefined;
    const range =
      shift && place !== undefined
        ? { first: Math.min(place.first, row), last: Math.max(place.last, row) }
        : { first: row, last: row };
    setDraft(draftOn(key, loaded.version, loaded.diff.rows, range, started?.body ?? ''));
  };

  /** Sends the comment being written, at once or to send later; it stays until it is taken. */
  const addComment = async (pending: boolean) => {
    const written = draft();
    const loaded = written === undefined ? undefined : diffs[written.file];
    const place = written === undefined ? undefined : draftRows(written);
    if (written === undefined || loaded === undefined || place === undefined) {
      return;
    }
    setDraftSending(true);
    const sent = await run(() =>
      api.comments.add({
        version: loaded.version,
        first: place.first,
        last: place.last,
        body: written.body,
        pending,
      }),
    );
    setDraftSending(false);
    if (sent) {
      setDraft(undefined);
    }
  };

  /**
   * A file's section of the diff: its header and, unless collapsed, its rows. In the grouped view,
   * the part of the file in `place` (REQ-WEB-GROUP).
   */
  const fileSection = (key: string, place?: Place) => {
    const id = partId(key, place);
    let element: HTMLDivElement | undefined;
    followCollapse(
      () => element,
      () => isCollapsed(id, key, place),
    );
    const index = () => indexOf().get(key) ?? 0;
    const loaded = () => diffs[key];
    const section = createMemo(() => sectionOf(key, place));
    return (
      <Show when={summaryOf(key)}>
        {(file) => (
          <div
            id={place === undefined ? `file-${index()}` : `file-${index()}-${placeKey(place)}`}
            data-file={index()}
            class="file-section"
            ref={(div) => {
              element = div;
              observe(div, key, id);
            }}
            style={
              loaded() === undefined && !isCollapsed(id, key, place) && !isWithheld(key)
                ? { 'min-height': `${file().rowCount * 24 + 40}px` }
                : undefined
            }
          >
            <DiffView
              file={file()}
              diff={loaded()?.diff}
              version={loaded()?.version}
              isReviewed={(row) => isRowReviewed(key, row)}
              isMarkedByAgent={(row) => rowMarkedBy(key, row) === 'agent'}
              collapsed={isCollapsed(id, key, place)}
              withheld={isWithheld(key)}
              onReveal={() => reveal(key)}
              onCollapsedChange={(collapsed) =>
                setChosen(id, { collapsed, done: isPartDone(key, place) })
              }
              onFileToggle={() => void toggleFile(key, place)}
              onRowClick={(row) => clickRow(key, row, section())}
              onHunkToggle={(hunk) => toggleHunk(key, hunk, section())}
              comments={commentsOf(key, grouping() === null ? undefined : place)}
              notes={notesOf(key, grouping() === null ? undefined : place)}
              draft={((written) =>
                written === undefined ||
                written.file !== key ||
                (grouping() !== null && draftPart() !== id)
                  ? undefined
                  : { body: written.body, sending: draftSending(), rows: draftRows(written) })(
                draft(),
              )}
              onCommentClick={(row, shift) => startOrExtendComment(key, row, shift, id)}
              onDraftInput={(body) =>
                setDraft((written) => (written === undefined ? undefined : { ...written, body }))
              }
              onCommentAdd={(pending) => void addComment(pending)}
              onCommentCancel={() => setDraft(undefined)}
              onOpenInEditor={
                review()?.target.kind === 'worktree' && file().newPath !== null
                  ? (event, row) => clickEditor(event, file().version, row)
                  : undefined
              }
              section={section()}
              {...threadActions}
            />
          </div>
        )}
      </Show>
    );
  };

  // The target and base the app server was opened with (REQ-WEB-TARGET); the page has no way to
  // switch them.
  void run(() => api.review.get());

  // Reads the review again when it changes apart from this page's own calls: when the agent replies
  // (REQ-WEB-COMMENT-THREAD), and when it was loaded again or opened anew (REQ-WEB-FOLLOW). A broken
  // stream is opened again after a while, and the review read for what changed meanwhile.
  const following = new AbortController();
  onCleanup(() => following.abort());
  void (async () => {
    let missed = false;
    while (!following.signal.aborted) {
      try {
        const { error, data: changes } = await api.review.changes(undefined, {
          signal: following.signal,
        });
        if (error !== null) {
          throw error;
        }
        if (missed) {
          marksMade++;
          await run(() => api.review.get());
        }
        for await (const change of changes) {
          if (change.kind === 'marked') {
            marksMade++;
          }
          await run(() => api.review.get());
          if (change.kind !== 'comments') {
            pullRequestRepeater.hasten();
          }
        }
      } catch {
        // The server went away or the stream broke: try again below.
      }
      missed = true;
      await new Promise((resolve) => setTimeout(resolve, 2000));
    }
  })();

  return (
    <div
      classList={{
        app: true,
        // What a click with Shift does now, which the buttons that open an editor show.
        'opens-at-once': shiftHeld() && defaultEditor() !== null,
      }}
    >
      <header class="toolbar">
        {/* What the sidebar shows: each opens it on its view, or closes it when it shows that. */}
        <div class="sidebar-toggles">
          <button
            type="button"
            class="files-toggle"
            aria-label="File tree"
            data-tooltip={`${layout.open() && layout.view() === 'files' ? 'Hide' : 'Show'} the file list`}
            aria-pressed={layout.open() && layout.view() === 'files'}
            onClick={() => layout.toggleView('files')}
          >
            {/* Two files, one behind the other, drawn as outlines. */}
            <svg viewBox="0 0 16 16" aria-hidden="true">
              <path d="M6 2.25h4l3 3v6.5a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1v-8.5a1 1 0 0 1 1-1Z" />
              <path d="M10 2.25v3h3" />
              <path d="M3 5v8.25a1.5 1.5 0 0 0 1.5 1.5H10" />
            </svg>
          </button>
          <button
            type="button"
            class="comments-toggle"
            aria-label="Comments"
            data-tooltip={commentsTooltip()}
            aria-pressed={layout.open() && layout.view() === 'comments'}
            onClick={() => layout.toggleView('comments')}
          >
            <Unresolved count={unresolvedCount()} always />
            <Show when={unreadCount() > 0}>
              <span
                class="unread"
                role="img"
                aria-label={`${unreadCount()} unread ${unreadCount() === 1 ? 'comment' : 'comments'}`}
              >
                {unreadCount()}
              </span>
            </Show>
          </button>
        </div>
        {/* By group or by file, while the agent's grouping exists (REQ-WEB-GROUP-VIEW). */}
        <Show when={review()?.grouping}>
          <div class="view-toggles" role="group" aria-label="View">
            <button
              type="button"
              data-tooltip="Show the changes by group"
              aria-pressed={viewChoice() === 'groups'}
              onClick={() => chooseView('groups')}
            >
              Groups
            </button>
            <button
              type="button"
              data-tooltip="Show the changes by file"
              aria-pressed={viewChoice() === 'files'}
              onClick={() => chooseView('files')}
            >
              Files
            </button>
          </div>
        </Show>
        {/* Hides the agent's notes and shows them again, while there are any (REQ-WEB-NOTE-TOGGLE). */}
        <Show when={(review()?.notes.length ?? 0) > 0}>
          <button
            type="button"
            class="notes-toggle"
            data-tooltip={`${notesShown() ? 'Hide' : 'Show'} the notes on the changes`}
            aria-pressed={notesShown()}
            onClick={toggleNotes}
          >
            Notes
          </button>
        </Show>
        {/* Asks the agent to group the changes and post its notes, or to post both again with the
            lines in no group (REQ-WEB-GROUP-REQUEST). */}
        <Show when={review()}>
          {(shown) => (
            <button
              type="button"
              class="request-grouping"
              disabled={askingToGroup()}
              aria-label={
                groupAwaited()
                  ? 'Waiting for the agent'
                  : shown().grouping === null
                    ? 'Group changes'
                    : someUngrouped()
                      ? 'Regroup, some changes are in no group'
                      : 'Regroup'
              }
              aria-description={groupTooltip()}
              data-tooltip={groupTooltip()}
              onClick={() => void requestGrouping()}
            >
              {/* A list with a sparkle, in the agent's color: the agent does it, unlike the switch of
                  the view beside it. A turning ring from when it is asked until it has posted both. */}
              <svg viewBox="0 0 16 16" aria-hidden="true">
                <Show
                  when={!groupAwaited()}
                  fallback={<path class="spinner" d="M8 2.25A5.75 5.75 0 1 1 2.25 8" />}
                >
                  <path d="M2 4.5h3.5M2 8.75h5.5M2 13h11" />
                  <path
                    class="sparkle"
                    d="M11.5.5c.45 2.7 1.3 3.55 4 4-2.7.45-3.55 1.3-4 4-.45-2.7-1.3-3.55-4-4 2.7-.45 3.55-1.3 4-4Z"
                  />
                </Show>
              </svg>
              <Show when={someUngrouped() && !groupAwaited()}>
                <span class="dot" />
              </Show>
            </button>
          )}
        </Show>
        {/* What is kept to send later, with the way to send it all, wherever the reviewer is
            (REQ-WEB-COMMENT-PENDING). */}
        <Show when={pending() > 0}>
          <button
            type="button"
            class="send-pending"
            aria-label={`Send ${pending()} pending`}
            data-tooltip="Send the pending comments and replies to the agent"
            onClick={sendAll}
          >
            <span class="label">Send pending</span>
            <span class="count">{pending()}</span>
          </button>
        </Show>
        <Show when={review()}>
          {(shown) => <span class="files-reviewed">{filesReviewed(shown().files)}</span>}
        </Show>
        <Show when={review()}>
          {(shown) => (
            <LineStat
              additions={shown().files.reduce((sum, file) => sum + file.additions, 0)}
              deletions={shown().files.reduce((sum, file) => sum + file.deletions, 0)}
            />
          )}
        </Show>
        <Show when={review()}>
          {(shown) => (
            <Place
              review={shown()}
              pullRequest={pullRequest()}
              onOpenLink={(url) => void openLink(url)}
            />
          )}
        </Show>
      </header>
      <Show when={error()}>{(message) => <div class="error failed">{message()}</div>}</Show>
      <For each={review()?.errors ?? []}>{(message) => <div class="error">{message}</div>}</For>
      <div class="main">
        <Show when={layout.open()}>
          <aside class="sidebar" style={{ width: `${layout.width()}px` }}>
            <Show
              when={layout.view() === 'files'}
              fallback={
                <CommentsPanel
                  comments={review()?.comments ?? []}
                  onGo={goToComment}
                  onReadAll={() =>
                    readThreads((review()?.comments ?? []).filter((comment) => comment.unread))
                  }
                  {...threadActions}
                />
              }
            >
              <Show
                when={grouping()}
                fallback={
                  <nav class="files">
                    <For each={keys()}>
                      {(key) => (
                        <Show when={summaryOf(key)}>
                          {(file) => (
                            <button
                              type="button"
                              classList={{
                                file: true,
                                active: indexOf().get(key) === current(),
                                done:
                                  file().progress.total > 0 &&
                                  file().progress.reviewed === file().progress.total,
                              }}
                              onClick={() => scrollToFile(indexOf().get(key) ?? 0)}
                            >
                              <Progress progress={file().progress} />
                              <span class="path">
                                <FilePath file={file()} />
                              </span>
                              <Generated file={file()} />
                              <Unresolved count={unresolvedIn(key)} />
                            </button>
                          )}
                        </Show>
                      )}
                    </For>
                  </nav>
                }
              >
                {(shown) => (
                  <GroupNav
                    grouping={shown()}
                    files={review()?.files ?? []}
                    isCurrent={(file, place) => currentPart() === partId(keys()[file] ?? '', place)}
                    currentGroup={currentGroup()}
                    onGo={scrollToFile}
                  />
                )}
              </Show>
            </Show>
          </aside>
          <div
            class="resizer"
            role="separator"
            aria-orientation="vertical"
            aria-label="Resize the file tree"
            onPointerDown={startResize}
          />
        </Show>
        <div class="diffs">
          <Show when={review()?.files.length !== 0} fallback={<p class="empty">No changes.</p>}>
            {/* By the files' identities, so that a file kept from one load to the next is the same
                element of the page (REQ-WEB-FOLLOW). */}
            <Show
              when={grouping() !== null}
              fallback={<For each={keys()}>{(key) => fileSection(key)}</For>}
            >
              <For each={entryKeys()}>
                {(entryKey) => (
                  <Show when={entries().get(entryKey)}>
                    {(entry) => {
                      const shown = entry();
                      switch (shown.kind) {
                        case 'group':
                          return (
                            <GroupHeader
                              group={shown.group}
                              index={shown.index}
                              onOpenLink={(url) => void openLink(url)}
                            />
                          );
                        case 'file':
                          return fileSection(fileOfPart(entryKey), shown.place);
                        case 'ungrouped':
                          return (
                            <section id={groupId(null)} class="group-header ungrouped">
                              <h2>In no group</h2>
                              <GroupFiles count={grouping()?.ungrouped.length ?? 0} />
                            </section>
                          );
                        case 'rest':
                          return (
                            <section class="group-header rest">
                              <h2>Other files</h2>
                            </section>
                          );
                      }
                    }}
                  </Show>
                )}
              </For>
            </Show>
            <Show when={review()}>
              {(shown) => <Footer files={shown().files} onGo={scrollToFile} />}
            </Show>
          </Show>
        </div>
      </div>
      {/* Another menu for each place, so that the last one closing does not close the next. */}
      <Show when={editorMenu()} keyed>
        {(menu) => (
          <EditorMenu
            place={menu}
            onOpen={(editor) => {
              setEditorMenu(undefined);
              void openInEditor(menu, editor);
            }}
            defaultEditor={defaultEditor()}
            onSetDefault={(editor) => void setDefaultEditor(editor)}
            onClose={() => setEditorMenu((shown) => (shown === menu ? undefined : shown))}
          />
        )}
      </Show>
      <Toasts notifications={notifications} onOpen={openThread} />
    </div>
  );
};
