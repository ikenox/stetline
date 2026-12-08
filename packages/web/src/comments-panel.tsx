import type { Comment, FileSummary } from '@kaiko/api';
import { For, Show } from 'solid-js';

type Props = {
  readonly comments: readonly Comment[];
  readonly files: readonly FileSummary[];
  readonly onSend: (mode: 'fill' | 'submit') => void;
  readonly onResend: (id: string, mode: 'fill' | 'submit') => void;
  readonly onDelete: (id: string) => void;
};

const place = (comment: Comment): string => {
  const lines = comment.origin.newLines ?? comment.origin.oldLines;
  const range =
    lines === null ? '' : lines[0] === lines[1] ? `:${lines[0]}` : `:${lines[0]}-${lines[1]}`;
  return `${comment.origin.path}${range}`;
};

/**
 * Draft comments wait here until they are sent together as one message; sent and outdated ones
 * stay listed.
 */
export const CommentsPanel = (props: Props) => {
  const drafts = () => props.comments.filter((comment) => comment.state === 'draft');
  return (
    <Show when={props.comments.length > 0}>
      <section class="comments-panel" aria-label="Comments">
        <div class="send">
          <span>
            {drafts().length} draft {drafts().length === 1 ? 'comment' : 'comments'}
          </span>
          <button
            type="button"
            disabled={drafts().length === 0}
            onClick={() => props.onSend('fill')}
          >
            Put in the prompt box
          </button>
          <button
            type="button"
            disabled={drafts().length === 0}
            onClick={() => props.onSend('submit')}
          >
            Send now
          </button>
        </div>
        <ul>
          <For each={props.comments}>
            {(comment) => (
              <li classList={{ sent: comment.state === 'sent' }}>
                <span class="place">{place(comment)}</span>
                <Show when={comment.location.kind === 'outdated'}>
                  <span class="outdated">Outdated</span>
                </Show>
                <span class="state">{comment.state === 'sent' ? 'Sent' : 'Draft'}</span>
                <span class="body">{comment.body}</span>
                <Show
                  when={comment.state === 'sent'}
                  fallback={
                    <button type="button" onClick={() => props.onDelete(comment.id)}>
                      Delete
                    </button>
                  }
                >
                  <button type="button" onClick={() => props.onResend(comment.id, 'fill')}>
                    Resend
                  </button>
                </Show>
              </li>
            )}
          </For>
        </ul>
      </section>
    </Show>
  );
};
