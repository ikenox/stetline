import type { Comment } from '@stetline/api';
import { createEffect, createSignal, For, Show } from 'solid-js';

import { hasPending, jumpToThread, OutdatedTag, pendingCount, placeOf, Thread } from './thread';
import type { ThreadActions } from './thread';

/**
 * Whether a thread is shown in the diff: an unresolved one whose file is in it. A resolved thread
 * is shown only here (REQ-WEB-COMMENT-RESOLVE), and so is an outdated one whose file is not in the
 * diff (REQ-WEB-COMMENT-OUTDATED).
 */
export const isInDiff = (comment: Comment): boolean =>
  !comment.resolved && comment.location.file !== null;

/**
 * How many replies a thread has, as a reply arrow with the count after its first line, in the
 * accent color when the agent wrote the last one, so that a thread waiting on the reviewer stands
 * out.
 */
const Replies = (props: { readonly comment: Comment }) => {
  const count = () => props.comment.replies.length;
  const byAgent = () => props.comment.replies.at(-1)?.author === 'agent';
  const label = () =>
    `${count()} ${count() === 1 ? 'reply' : 'replies'}${byAgent() ? ', the last from the agent' : ''}`;
  return (
    <Show when={count() > 0}>
      <span
        classList={{ replies: true, agent: byAgent() }}
        role="img"
        aria-label={label()}
        title={label()}
      >
        {/* A reply arrow, drawn as an outline. */}
        <svg viewBox="0 0 16 16" aria-hidden="true">
          <path d="M6.5 4 2.75 7.5 6.5 11" />
          <path d="M3 7.5h6.25a4 4 0 0 1 4 4v1" />
        </svg>
        {count()}
      </span>
    </Show>
  );
};

/** A thread not in the diff to open in the comment list and bring into view, once it is shown. */
const [listTarget, setListTarget] = createSignal<string>();
export const openInList = (id: string): void => {
  setListTarget(id);
};

/** The mark of an unread thread (REQ-WEB-COMMENT-UNREAD). */
const UnreadMark = () => <span class="unread-mark" role="img" aria-label="Unread" title="Unread" />;

type Props = ThreadActions & {
  readonly comments: readonly Comment[];
  /** Opens the file a thread is shown in and brings the thread into view. */
  readonly onGo: (comment: Comment) => void;
  /** Reads every unread thread (REQ-WEB-COMMENT-UNREAD). */
  readonly onReadAll: () => void;
};

/**
 * The comment list in the sidebar (REQ-WEB-COMMENT-LIST): the unresolved threads, and the resolved
 * ones too while they are asked for. A thread shown in the diff is listed with a way to it
 * (REQ-WEB-COMMENT-JUMP); one that is not opens here in full, to be read, replied to, unresolved
 * or deleted.
 */
export const CommentsPanel = (props: Props) => {
  const [showResolved, setShowResolved] = createSignal(false);
  /** The threads opened here. */
  const [opened, setOpened] = createSignal<ReadonlySet<string>>(new Set());
  const toggleOpened = (id: string) =>
    setOpened((now) => {
      const next = new Set(now);
      if (!next.delete(id)) {
        next.add(id);
      }
      return next;
    });
  const shown = () => props.comments.filter((comment) => showResolved() || !comment.resolved);
  // A thread asked for from elsewhere, e.g. a notification (REQ-WEB-COMMENT-NOTIFY), opens here.
  createEffect(() => {
    const id = listTarget();
    const comment = props.comments.find((candidate) => candidate.id === id);
    if (id === undefined || comment === undefined) {
      return;
    }
    setListTarget(undefined);
    if (comment.resolved) {
      setShowResolved(true);
    }
    setOpened((now) => new Set(now).add(id));
    jumpToThread(id);
  });
  return (
    <section class="comments-panel" aria-label="Comments">
      <Show when={pendingCount(props.comments) > 0}>
        {/* Sent from the toolbar, which stays in view (REQ-WEB-COMMENT-PENDING). */}
        <p class="pending-bar">{pendingCount(props.comments)} pending, not sent to the agent yet</p>
      </Show>
      <div class="filters">
        <label>
          <input
            type="checkbox"
            checked={showResolved()}
            onChange={(event) => setShowResolved(event.currentTarget.checked)}
          />
          Show resolved
        </label>
        <Show when={props.comments.some((comment) => comment.unread)}>
          <button type="button" class="read-all" onClick={() => props.onReadAll()}>
            Mark all as read
          </button>
        </Show>
      </div>
      <Show
        when={shown().length > 0}
        fallback={
          <p class="empty">{showResolved() ? 'No comments.' : 'No unresolved comments.'}</p>
        }
      >
        <ul>
          <For each={shown()}>
            {(comment) => {
              const inDiff = () => isInDiff(comment);
              const isOpen = () => !inDiff() && opened().has(comment.id);
              return (
                <li classList={{ resolved: comment.resolved }}>
                  <button
                    type="button"
                    class="item"
                    aria-expanded={inDiff() ? undefined : isOpen()}
                    onClick={() => (inDiff() ? props.onGo(comment) : toggleOpened(comment.id))}
                  >
                    <span class="item-head">
                      <Show when={comment.unread}>
                        <UnreadMark />
                      </Show>
                      {/* A long path loses its start rather than its end, which names the file and lines. */}
                      <span class="place" title={placeOf(comment)}>
                        <span>{placeOf(comment)}</span>
                      </span>
                      <Show when={hasPending(comment)}>
                        <span class="tag pending">Pending</span>
                      </Show>
                      <Show when={comment.location.kind === 'outdated'}>
                        <OutdatedTag />
                      </Show>
                      <Show when={comment.resolved}>
                        <span class="tag resolved">Resolved</span>
                      </Show>
                    </span>
                    <span class="item-body">
                      <span class="body">{isOpen() ? '' : comment.body.split('\n')[0]}</span>
                      <Replies comment={comment} />
                    </span>
                  </button>
                  <Show when={isOpen()}>
                    <Thread
                      comment={comment}
                      standalone
                      onReply={props.onReply}
                      onSend={props.onSend}
                      onResolve={props.onResolve}
                      onDelete={props.onDelete}
                      onDeleteReply={props.onDeleteReply}
                      watchRead={props.watchRead}
                      onOpenLink={props.onOpenLink}
                    />
                  </Show>
                </li>
              );
            }}
          </For>
        </ul>
      </Show>
    </section>
  );
};
