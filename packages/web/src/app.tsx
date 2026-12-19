import type { Comment, FileDiff, PullRequest, Review, ReviewChange } from '@kaiko/api';
import type { Accessor } from 'solid-js';
import {
  batch,
  createEffect,
  createResource,
  createSignal,
  For,
  on,
  onCleanup,
  Show,
} from 'solid-js';
import { createStore, reconcile } from 'solid-js/store';

import type { Failure, Result } from './api';
import { api } from './api';
import { blockAt } from './block';
import { CommentsPanel, isInDiff, openInList } from './comments-panel';
import type { CommentRange } from './diff-view';
import { DiffView, FilePath, Generated, isDone, LineStat, Progress } from './diff-view';
import { createFileTreeLayout } from './file-tree-layout';
import type { ThreadActions } from './thread';
import { flashReplies, jumpToThread, pendingCount, Unresolved } from './thread';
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
    return 'Kaiko';
  }
  const { target } = review;
  const name =
    target.kind === 'branch' || target.branch !== null
      ? target.branch
      : `${target.worktree.split(/[\\/]/).findLast((part) => part !== '') ?? target.worktree} (detached HEAD)`;
  return `${name} → ${review.base.name} · Kaiko`;
};

/**
 * What the pull request is looked up by (REQ-WEB-PULL-REQUEST): the target's branch and the base,
 * so that it is looked up again only when one of them is another.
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
        {(pullRequest) => <PullRequestLink pullRequest={pullRequest()} onOpen={props.onOpenLink} />}
      </Show>
    </span>
  );
};

/** How long after a failed read the threads still seen are read again (REQ-WEB-COMMENT-UNREAD). */
const READ_RETRY_MS = 5000;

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

/** Where the view starts below the toolbar, which stays at the top (REQ-WEB-TOOLBAR). */
const viewTop = (): number =>
  document.querySelector('.toolbar')?.getBoundingClientRect().bottom ?? 0;

/**
 * Keeps a file in view when it collapses (REQ-WEB-FILE-COLLAPSE) while read from inside: the
 * collapsed header would otherwise end up out of the view, and the view somewhere in the files
 * after it. Instead the header comes to the top of the view, below the toolbar, with the next file
 * right below it.
 */
const keepInViewOnCollapse = (
  section: () => HTMLElement | undefined,
  collapsed: Accessor<boolean>,
): void => {
  createEffect(
    on(collapsed, (now, before) => {
      const element = section();
      // The first run has no state before it (`on` with `defer` would not record one).
      if (now && before === false && element !== undefined) {
        // Once the collapse is laid out, and again on the next frame, when the page has settled
        // (style.css turns off the browser's scroll anchoring, which would move the view first).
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
    }),
  );
};

type Revisions = Review['revisions'];

const sameRevisions = (a: Revisions | undefined, b: Revisions | undefined): boolean =>
  a !== undefined && b !== undefined && a.old === b.old && a.new === b.new;

export const App = () => {
  // The review without rows, and the rows of the files loaded so far. Both are stores updated in
  // place, so a call redraws only what it changed.
  const [state, setState] = createStore<{ review?: Review }>({});
  const review = () => state.review;
  const [diffs, setDiffs] = createStore<Record<number, FileDiff | undefined>>({});
  // Whether each loaded row is reviewed, apart from the rows so that a toggle touches one flag.
  const [reviewed, setReviewed] = createStore<Record<number, boolean[]>>({});
  const [error, setError] = createSignal<string>();
  /** The file at the top of the view, highlighted in the file list. */
  const [current, setCurrent] = createSignal(0);
  /** The range a new comment is being written on: where the "+" was clicked, extended by shift. */
  const [composing, setComposing] = createSignal<{ readonly file: number } & CommentRange>();

  const layout = createFileTreeLayout();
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
  /** Resizes the file list while its edge is dragged. */
  const startResize = (event: PointerEvent & { readonly currentTarget: HTMLElement }) => {
    event.preventDefault();
    const handle = event.currentTarget;
    handle.setPointerCapture(event.pointerId);
    const left = handle.parentElement?.getBoundingClientRect().left ?? 0;
    const move = (moved: PointerEvent) => layout.resize(moved.clientX - left);
    const stop = () => {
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
        // The review was loaded again since this page read it (REQ-SERVER-STALE): show it as it is.
        void run(() => api.review.get(), { reload: true });
        return;
      case 'COMMENT_NOT_FOUND':
        // The comment was deleted elsewhere: show the comments as they are.
        void run(() => api.review.get());
        return;
      case 'TARGET_UNAVAILABLE':
      case 'OUT_OF_RANGE':
        setError(error.message);
        return;
    }
  };

  /**
   * Opens a page outside Kaiko in the user's default browser, whatever browser shows the Web UI
   * (REQ-WEB-LINK): the app server opens it, as a page cannot open another browser. A failure is
   * shown, as following the link did nothing.
   */
  const openLink = async (url: string): Promise<void> => {
    const result = await api.browser.open({ url });
    if (!result.isSuccess) {
      fail(result);
    }
  };

  /**
   * Runs a call that returns the review. With `reload`, or when the review's revisions changed
   * (another target, a refresh, a reset), the target's rows may have changed, so loaded rows are
   * dropped and loaded again. Returns whether the call succeeded.
   */
  const run = async (
    call: () => Promise<Result<Review>>,
    options: { readonly reload?: boolean } = {},
  ): Promise<boolean> => {
    const result = await call();
    if (!result.isSuccess) {
      fail(result);
      return false;
    }
    const next = result.data;
    notifyArrivals(next.comments);
    const reload = options.reload === true || !sameRevisions(review()?.revisions, next.revisions);
    if (reload) {
      setComposing(undefined);
      loading.clear();
      setDiffs(reconcile({}));
      setReviewed(reconcile({}));
      setChosen(reconcile({}));
      setRevealed(reconcile({}));
    }
    setState('review', reconcile(next));
    if (reload) {
      // Files already near the view do not cross its edge again: observe them anew to reload.
      for (const element of sections.keys()) {
        nearView.unobserve(element);
        nearView.observe(element);
      }
    }
    setError(undefined);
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
    notifyArrivals(next.comments);
    setState('review', reconcile(next));
    batch(() => {
      for (const change of changes) {
        // A mark changes the file's state, which undoes opening or closing it by hand: a file
        // reviewed again collapses even if it was opened by hand before.
        setChosen(change.file, undefined);
        if (reviewed[change.file] === undefined) {
          continue;
        }
        for (let row = change.first; row <= change.last; row++) {
          setReviewed(change.file, row, change.reviewed);
        }
      }
    });
    setError(undefined);
  };

  /** Files whose rows are loaded or on their way, since the review was last loaded. */
  const loading = new Set<number>();
  /** Loads the rows of a file once per review, when it comes near the view. */
  const load = (file: number) => {
    const revisions = review()?.revisions;
    if (
      revisions === undefined ||
      loading.has(file) ||
      review()?.files[file] === undefined ||
      isWithheld(file)
    ) {
      return;
    }
    loading.add(file);
    void api.review.file({ revisions, file }).then((result) => {
      if (!result.isSuccess) {
        loading.delete(file);
        fail(result);
        return;
      }
      const diff = result.data;
      if (!loading.has(file) || !sameRevisions(review()?.revisions, revisions)) {
        return; // The review was loaded again meanwhile.
      }
      batch(() => {
        setReviewed(
          file,
          diff.rows.map((row) => row.reviewed),
        );
        setDiffs(file, diff);
      });
    });
  };

  const sections = new Map<Element, number>();
  // Rows are loaded a little before a file scrolls into view, so that it is ready when seen.
  const nearView = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        const file = sections.get(entry.target);
        if (entry.isIntersecting && file !== undefined) {
          load(file);
        }
      }
    },
    { rootMargin: '1500px 0px' },
  );
  onCleanup(() => nearView.disconnect());
  const observe = (element: HTMLElement, file: number) => {
    sections.set(element, file);
    nearView.observe(element);
    onCleanup(() => {
      sections.delete(element);
      nearView.unobserve(element);
    });
  };

  /** Follows which file is at the top of the view. */
  const followScroll = () => {
    const start = viewTop();
    let top = 0;
    for (const [element, file] of sections) {
      if (element.getBoundingClientRect().top <= start + 1 && file > top) {
        top = file;
      }
    }
    setCurrent(top);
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

  /**
   * Opens the file a thread is shown in, if it is collapsed, and brings the thread into view
   * (REQ-WEB-COMMENT-JUMP).
   */
  const goToComment = (comment: Comment) => {
    const file = comment.location.file;
    const summary = file === null ? undefined : review()?.files[file];
    if (file === null || summary === undefined) {
      return;
    }
    if (isCollapsed(file)) {
      setChosen(file, { collapsed: false, done: isDone(summary) });
    }
    if (isWithheld(file)) {
      reveal(file);
    }
    scrollToFile(file);
    jumpToThread(comment.id);
  };
  const scrollToFile = (file: number) => {
    document.getElementById(`file-${file}`)?.scrollIntoView({ block: 'start' });
    setCurrent(file);
  };
  /**
   * The threads shown in a file: unresolved ones on its rows, or outdated ones written on it. A
   * resolved thread is shown only in the comment list (REQ-WEB-COMMENT-RESOLVE).
   */
  const commentsOf = (file: number) =>
    (review()?.comments ?? []).filter(
      (comment) => isInDiff(comment) && comment.location.file === file,
    );
  const unresolvedIn = (file: number) => commentsOf(file).length;
  const unresolvedCount = () =>
    (review()?.comments ?? []).filter((comment) => !comment.resolved).length;
  /** How many comments and replies are kept to send later (REQ-WEB-COMMENT-PENDING). */
  const pending = () => pendingCount(review()?.comments ?? []);
  createEffect(() => {
    document.title = titleOf(review());
  });
  // Looked up apart from the review, which is shown without waiting for it (REQ-WEB-PULL-REQUEST).
  const [pullRequestLookup] = createResource(
    () => pullRequestKey(review()),
    async () => {
      const { error, data } = await api.review.pullRequest();
      return error === null ? data : null;
    },
  );
  /** The pull request of the target and the base shown; none while it is looked up again. */
  const pullRequest = () =>
    pullRequestLookup.state === 'ready' ? (pullRequestLookup() ?? null) : null;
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
      void run(() => api.comments.reply({ id, body, readUpTo: shownUpTo(id), pending })),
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
  const isRowReviewed = (file: number, row: number) => reviewed[file]?.[row] ?? false;

  /**
   * Files opened or closed by hand, with whether they were reviewed then. A file is collapsed
   * once every change line is reviewed, until it is opened by hand; a change of its state undoes
   * the choice.
   */
  const [chosen, setChosen] = createStore<
    Record<number, { readonly collapsed: boolean; readonly done: boolean } | undefined>
  >({});
  const isCollapsed = (file: number): boolean => {
    const summary = review()?.files[file];
    if (summary === undefined) {
      return false;
    }
    const done = isDone(summary);
    const choice = chosen[file];
    return choice !== undefined && choice.done === done ? choice.collapsed : done;
  };

  /** Generated files whose diff was asked for; the others' diffs are left out (REQ-WEB-GENERATED). */
  const [revealed, setRevealed] = createStore<Record<number, boolean | undefined>>({});
  const isWithheld = (file: number): boolean =>
    review()?.files[file]?.generated === true && revealed[file] !== true;
  const reveal = (file: number) => {
    setRevealed(file, true);
    load(file);
  };

  /** Marks every change line of a file reviewed, or clears them all when all are. */
  const toggleFile = (file: number) => {
    const shown = review();
    const summary = shown?.files[file];
    if (shown === undefined || summary === undefined || summary.rowCount === 0) {
      return;
    }
    const reviewedNow = !isDone(summary);
    const { revisions } = shown;
    void toggle(() =>
      api.review.mark({
        revisions,
        file,
        first: 0,
        last: summary.rowCount - 1,
        reviewed: reviewedNow,
      }),
    );
  };

  /** Clears rows whose change lines are all reviewed, and marks every change line otherwise. */
  const toggleRows = (file: number, first: number, last: number) => {
    const rows = diffs[file]?.rows;
    const revisions = review()?.revisions;
    if (rows === undefined || revisions === undefined) {
      return;
    }
    let allReviewed = true;
    let anyCheckable = false;
    for (let row = first; row <= last; row++) {
      if (rows[row]?.checkable === true && rows[row]?.trackable === true) {
        anyCheckable = true;
        allReviewed &&= isRowReviewed(file, row);
      }
    }
    const reviewedNow = !(anyCheckable && allReviewed);
    void toggle(() => api.review.mark({ revisions, file, first, last, reviewed: reviewedNow }));
  };

  const toggleHunk = (file: number, hunkIndex: number) => {
    const hunk = diffs[file]?.hunks[hunkIndex];
    if (hunk !== undefined) {
      toggleRows(file, hunk.firstRow, hunk.firstRow + hunk.rowCount - 1);
    }
  };

  /** A click on a change line toggles its block; one on an unchanged line does nothing. */
  const clickRow = (file: number, row: number) => {
    const rows = diffs[file]?.rows;
    const hunk = diffs[file]?.hunks.find(
      (candidate) => row >= candidate.firstRow && row < candidate.firstRow + candidate.rowCount,
    );
    if (rows !== undefined && hunk !== undefined) {
      const block = blockAt(rows, hunk, row);
      if (block !== undefined) {
        toggleRows(file, block.first, block.last);
      }
    }
  };

  /** Loads the target again, once it is outdated (REQ-WEB-OUTDATED). */
  const refresh = () => void run(() => api.review.refresh(), { reload: true });

  const startOrExtendComment = (file: number, row: number, shift: boolean) => {
    const started = composing();
    if (shift && started !== undefined && started.file === file) {
      setComposing({
        file,
        first: Math.min(started.first, row),
        last: Math.max(started.last, row),
      });
    } else {
      setComposing({ file, first: row, last: row });
    }
  };
  // The target and base the app server was opened with (REQ-WEB-TARGET); the page has no way to
  // switch them.
  void run(() => api.review.get(), { reload: true });

  // Reads the review again when it changes apart from this page's own calls: when the agent replies
  // (REQ-WEB-COMMENT-THREAD); when the target or base is opened anew, whose rows are then loaded
  // again; or when it became outdated or current again (REQ-WEB-OUTDATED), whose rows stay as they
  // are. A broken stream is opened again after a while.
  const following = new AbortController();
  onCleanup(() => following.abort());
  void (async () => {
    while (!following.signal.aborted) {
      try {
        const { error, data: changes } = await api.review.changes(undefined, {
          signal: following.signal,
        });
        if (error !== null) {
          throw error;
        }
        for await (const change of changes) {
          await run(() => api.review.get(), { reload: change.kind === 'reopened' });
        }
      } catch {
        // The server went away or the stream broke: try again below.
      }
      await new Promise((resolve) => setTimeout(resolve, 2000));
    }
  })();

  return (
    <div class="app">
      <header class="toolbar">
        {/* What the sidebar shows: each opens it on its view, or closes it when it shows that. */}
        <div class="sidebar-toggles">
          <button
            type="button"
            class="files-toggle"
            aria-label="File tree"
            title="Files"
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
            title="Comments"
            aria-pressed={layout.open() && layout.view() === 'comments'}
            onClick={() => layout.toggleView('comments')}
          >
            <Unresolved count={unresolvedCount()} always />
            <Show when={unreadCount() > 0}>
              <span
                class="unread"
                role="img"
                aria-label={`${unreadCount()} unread ${unreadCount() === 1 ? 'comment' : 'comments'}`}
                title={`${unreadCount()} unread ${unreadCount() === 1 ? 'comment' : 'comments'}`}
              >
                {unreadCount()}
              </span>
            </Show>
          </button>
        </div>
        {/* The working tree or a branch moved since the diff was loaded: say so, and leave when to
            reload to the reviewer, so that what they are reading does not move under them
            (REQ-WEB-OUTDATED). */}
        <Show when={review()?.outdated === true}>
          <button
            type="button"
            class="outdated"
            title="The working tree or a branch changed since this diff was loaded"
            onClick={refresh}
          >
            Changed · Reload
          </button>
        </Show>
        {/* What is kept to send later, with the way to send it all, wherever the reviewer is
            (REQ-WEB-COMMENT-PENDING). */}
        <Show when={pending() > 0}>
          <button
            type="button"
            class="send-pending"
            aria-label={`Send ${pending()} pending`}
            title="Send the pending comments and replies to the agent"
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
      <Show when={error()}>{(message) => <div class="error">{message()}</div>}</Show>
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
              <nav class="files">
                <For each={review()?.files ?? []}>
                  {(file, index) => (
                    <button
                      type="button"
                      classList={{
                        file: true,
                        active: index() === current(),
                        done:
                          file.progress.total > 0 && file.progress.reviewed === file.progress.total,
                      }}
                      onClick={() => scrollToFile(index())}
                    >
                      <Progress progress={file.progress} />
                      <span class="path">
                        <FilePath file={file} />
                      </span>
                      <Generated file={file} />
                      <Unresolved count={unresolvedIn(index())} />
                    </button>
                  )}
                </For>
              </nav>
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
            <For each={review()?.files ?? []}>
              {(file, index) => {
                let section: HTMLDivElement | undefined;
                keepInViewOnCollapse(
                  () => section,
                  () => isCollapsed(index()),
                );
                return (
                  <div
                    id={`file-${index()}`}
                    class="file-section"
                    ref={(element) => {
                      section = element;
                      observe(element, index());
                    }}
                    style={
                      diffs[index()] === undefined && !isCollapsed(index()) && !isWithheld(index())
                        ? { 'min-height': `${file.rowCount * 20 + 40}px` }
                        : undefined
                    }
                  >
                    <DiffView
                      file={file}
                      revisions={review()?.revisions ?? { old: '', new: '' }}
                      diff={diffs[index()]}
                      isReviewed={(row) => isRowReviewed(index(), row)}
                      collapsed={isCollapsed(index())}
                      withheld={isWithheld(index())}
                      onReveal={() => reveal(index())}
                      onCollapsedChange={(collapsed) =>
                        setChosen(index(), { collapsed, done: isDone(file) })
                      }
                      onFileToggle={() => toggleFile(index())}
                      onRowClick={(row) => clickRow(index(), row)}
                      onHunkToggle={(hunk) => toggleHunk(index(), hunk)}
                      comments={commentsOf(index())}
                      composing={composing()?.file === index() ? composing() : undefined}
                      onCommentClick={(row, shift) => startOrExtendComment(index(), row, shift)}
                      onCommentCancel={() => setComposing(undefined)}
                      onCommentAdd={(body, pending) => {
                        const range = composing();
                        const revisions = review()?.revisions;
                        if (range !== undefined && revisions !== undefined) {
                          setComposing(undefined);
                          void run(() =>
                            api.comments.add({
                              revisions,
                              file: range.file,
                              first: range.first,
                              last: range.last,
                              body,
                              pending,
                            }),
                          );
                        }
                      }}
                      {...threadActions}
                    />
                  </div>
                );
              }}
            </For>
            <Show when={review()}>
              {(shown) => <Footer files={shown().files} onGo={scrollToFile} />}
            </Show>
          </Show>
        </div>
      </div>
      <Toasts notifications={notifications} onOpen={openThread} />
    </div>
  );
};
