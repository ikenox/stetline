import type { Comment, Reply } from '@stetline/api';
import { createEffect, onCleanup } from 'solid-js';

/** When the last of the agent's replies to a thread was written, or 0 when it has none. */
export const lastAgentReplyAt = (comment: Comment): number =>
  Math.max(
    0,
    ...comment.replies.filter((reply) => reply.author === 'agent').map((reply) => reply.at),
  );

/** The agent's reply that arrived on a thread while the page was open (REQ-WEB-COMMENT-NOTIFY). */
export type Arrival = { readonly comment: Comment; readonly reply: Reply };

/**
 * The agent's replies that arrived since the comments were last seen, the last one per thread
 * (REQ-WEB-COMMENT-NOTIFY). `seen` keeps, per thread, when the last of the agent's replies seen was
 * written, and is brought up to date. A thread not seen before is only recorded: its replies were
 * there when the page opened, or it was written elsewhere, and either way did not arrive here.
 */
export const arrivals = (seen: Map<string, number>, comments: readonly Comment[]): Arrival[] => {
  const arrived: Arrival[] = [];
  for (const comment of comments) {
    const last = lastAgentReplyAt(comment);
    const before = seen.get(comment.id);
    seen.set(comment.id, Math.max(last, before ?? 0));
    if (before === undefined || last <= before) {
      continue;
    }
    const reply = comment.replies.findLast(
      (candidate) => candidate.author === 'agent' && candidate.at > before,
    );
    if (reply !== undefined) {
      arrived.push({ comment, reply });
    }
  }
  return arrived;
};

/** How long a thread is to be seen before it is read (REQ-WEB-COMMENT-UNREAD). */
export const DWELL_MS = 1000;

/**
 * Whether an observed thread counts as seen: half of it is in the view, or, when it is too tall
 * for that, it fills half the view.
 */
const isSeen = (entry: IntersectionObserverEntry): boolean =>
  entry.isIntersecting &&
  (entry.intersectionRatio >= 0.5 ||
    entry.intersectionRect.height >= (entry.rootBounds?.height ?? window.innerHeight) / 2);

/** Whether the reviewer can be looking at the page: its tab is in front and has the focus. */
const isActive = (): boolean => document.visibilityState === 'visible' && document.hasFocus();

type Watched = {
  readonly comment: () => Comment;
  visible: boolean;
  timer: ReturnType<typeof setTimeout> | undefined;
};

/** Reads threads as they are seen (REQ-WEB-COMMENT-UNREAD). */
export type ReadTracker = {
  /**
   * Watches a thread's element while it is shown: once an unread thread has been seen for
   * `DWELL_MS` while the page is active, `read` is called with it.
   */
  readonly watch: (element: Element, comment: () => Comment) => void;
  /** Starts the time on the screen again for the unread threads seen now, e.g. after a failed read. */
  readonly recheck: () => void;
};

export const createReadTracker = (read: (comment: Comment) => void): ReadTracker => {
  const watched = new Map<Element, Watched>();
  const disarm = (entry: Watched) => {
    if (entry.timer !== undefined) {
      clearTimeout(entry.timer);
      entry.timer = undefined;
    }
  };
  const arm = (entry: Watched) => {
    if (!entry.visible || entry.timer !== undefined || !isActive() || !entry.comment().unread) {
      return;
    }
    entry.timer = setTimeout(() => {
      entry.timer = undefined;
      if (entry.visible && isActive() && entry.comment().unread) {
        read(entry.comment());
      }
    }, DWELL_MS);
  };
  const observer = new IntersectionObserver(
    (entries) => {
      for (const change of entries) {
        const entry = watched.get(change.target);
        if (entry === undefined) {
          continue;
        }
        entry.visible = isSeen(change);
        if (entry.visible) {
          arm(entry);
        } else {
          disarm(entry);
        }
      }
    },
    { threshold: [0, 0.25, 0.5, 0.75, 1] },
  );
  // The time on the screen counts only while the page is active, from when it becomes so.
  const onActivity = () => {
    for (const entry of watched.values()) {
      if (isActive()) {
        arm(entry);
      } else {
        disarm(entry);
      }
    }
  };
  window.addEventListener('focus', onActivity);
  window.addEventListener('blur', onActivity);
  document.addEventListener('visibilitychange', onActivity);
  onCleanup(() => {
    observer.disconnect();
    window.removeEventListener('focus', onActivity);
    window.removeEventListener('blur', onActivity);
    document.removeEventListener('visibilitychange', onActivity);
  });

  return {
    recheck: () => {
      for (const entry of watched.values()) {
        arm(entry);
      }
    },
    watch: (element, comment) => {
      const entry: Watched = { comment, visible: false, timer: undefined };
      watched.set(element, entry);
      observer.observe(element);
      // A reply that arrives while the thread is in view is seen from then on.
      createEffect(() => {
        if (comment().unread && lastAgentReplyAt(comment()) > 0) {
          disarm(entry);
          arm(entry);
        }
      });
      onCleanup(() => {
        disarm(entry);
        watched.delete(element);
        observer.unobserve(element);
      });
    },
  };
};
