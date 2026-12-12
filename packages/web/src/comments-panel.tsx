import type { Comment } from '@kaiko/api';
import { For, Show } from 'solid-js';

import type { ThreadActions } from './thread';
import { placeOf, Thread } from './thread';

type Props = ThreadActions & {
  readonly comments: readonly Comment[];
  /** Scrolls to a file of the diff. */
  readonly onGo: (file: number) => void;
};

/** The file a thread is shown in, or null when it is shown only here. */
const fileOf = (comment: Comment): number | null => comment.location.file;

/**
 * Every thread, with how many are unresolved (REQ-WEB-COMMENT-UNRESOLVED). A thread shown in the
 * diff is listed with a way to it; an outdated one whose file is not in the diff is shown here
 * in full, to be replied to and resolved (REQ-WEB-COMMENT-OUTDATED).
 */
export const CommentsPanel = (props: Props) => {
  const unresolved = () => props.comments.filter((comment) => !comment.resolved).length;
  return (
    <Show when={props.comments.length > 0}>
      <section class="comments-panel" aria-label="Comments">
        <div class="summary">
          {unresolved()} unresolved {unresolved() === 1 ? 'comment' : 'comments'}
        </div>
        <ul>
          <For each={props.comments}>
            {(comment) => (
              <li classList={{ resolved: comment.resolved }}>
                <Show
                  when={fileOf(comment) !== null}
                  fallback={
                    <Thread
                      comment={comment}
                      standalone
                      onReply={props.onReply}
                      onResolve={props.onResolve}
                      onDelete={props.onDelete}
                    />
                  }
                >
                  <button
                    type="button"
                    class="place"
                    onClick={() => {
                      const file = fileOf(comment);
                      if (file !== null) {
                        props.onGo(file);
                      }
                    }}
                  >
                    {placeOf(comment)}
                  </button>
                  <Show when={comment.location.kind === 'outdated'}>
                    <span class="tag outdated">Outdated</span>
                  </Show>
                  <Show when={comment.resolved}>
                    <span class="tag resolved">Resolved</span>
                  </Show>
                  <span class="body">{comment.body.split('\n')[0]}</span>
                  <Show when={comment.replies.length > 0}>
                    <span class="count">
                      {comment.replies.length} {comment.replies.length === 1 ? 'reply' : 'replies'}
                    </span>
                  </Show>
                </Show>
              </li>
            )}
          </For>
        </ul>
      </section>
    </Show>
  );
};
