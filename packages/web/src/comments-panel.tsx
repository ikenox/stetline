import type { Comment } from '@kaiko/api';
import { createSignal, For, Show } from 'solid-js';

import type { ThreadActions } from './thread';
import { placeOf, Thread } from './thread';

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

type Props = ThreadActions & {
  readonly comments: readonly Comment[];
  /** Opens the file a thread is shown in and brings the thread into view. */
  readonly onGo: (comment: Comment) => void;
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
  return (
    <section class="comments-panel" aria-label="Comments">
      <label class="filters">
        <input
          type="checkbox"
          checked={showResolved()}
          onChange={(event) => setShowResolved(event.currentTarget.checked)}
        />
        Show resolved
      </label>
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
                      {/* A long path loses its start rather than its end, which names the file and lines. */}
                      <span class="place" title={placeOf(comment)}>
                        <span>{placeOf(comment)}</span>
                      </span>
                      <Show when={comment.location.kind === 'outdated'}>
                        <span class="tag outdated">Outdated</span>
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
                      onResolve={props.onResolve}
                      onDelete={props.onDelete}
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
