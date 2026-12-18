import type { Comment } from '@kaiko/api';
import { createEffect, createSignal, For, Show } from 'solid-js';

import { renderMarkdown } from './markdown';

export type ThreadActions = {
  readonly onReply: (id: string, body: string) => void;
  readonly onResolve: (id: string, resolved: boolean) => void;
  readonly onDelete: (id: string) => void;
  /** Reads the thread once it has been seen (REQ-WEB-COMMENT-UNREAD). */
  readonly watchRead: (element: Element, comment: () => Comment) => void;
};

const SIGNS = { context: ' ', add: '+', del: '-' } as const;

/**
 * The thread to bring into view, once it is shown: its file may be collapsed or its rows not yet
 * loaded when it is asked for.
 */
const [jumpTarget, setJumpTarget] = createSignal<string>();
export const jumpToThread = (id: string): void => {
  setJumpTarget(id);
};

/** The thread just jumped to, flashed for a moment with its rows so that the eye finds them. */
const [flashing, setFlashing] = createSignal<string>();
export const flashingThread = flashing;
const FLASH_MS = 1500;

/**
 * The agent's replies that just arrived, by thread and time, flashed for a moment as they are
 * shown so that a reply arriving in view is noticed (REQ-WEB-COMMENT-NOTIFY).
 */
const [arrivedReplies, setArrivedReplies] = createSignal<ReadonlySet<string>>(new Set());
const replyKey = (id: string, at: number): string => `${id}@${at}`;
export const flashReplies = (replies: readonly { readonly id: string; readonly at: number }[]) => {
  const keys = replies.map(({ id, at }) => replyKey(id, at));
  if (keys.length === 0) {
    return;
  }
  setArrivedReplies((now) => new Set([...now, ...keys]));
  setTimeout(
    () => setArrivedReplies((now) => new Set([...now].filter((key) => !keys.includes(key)))),
    FLASH_MS,
  );
};

/** Where a comment was written, e.g. `src/a.ts:3-5`, by its new lines or else its old ones. */
export const placeOf = (comment: Comment): string => {
  const lines = comment.origin.newLines ?? comment.origin.oldLines;
  const range =
    lines === null ? '' : lines[0] === lines[1] ? `:${lines[0]}` : `:${lines[0]}-${lines[1]}`;
  return `${comment.origin.path}${range}`;
};

/**
 * A comment's or a reply's text, rendered as Markdown (REQ-WEB-COMMENT-MARKDOWN). A link opens in
 * a new tab, so that following it does not leave the review.
 */
const Body = (props: { readonly text: string }) => (
  <div
    class="markdown"
    innerHTML={renderMarkdown(props.text)}
    onClick={(event) => {
      const link = event.target instanceof Element ? event.target.closest('a[href]') : null;
      if (link instanceof HTMLAnchorElement) {
        event.preventDefault();
        window.open(link.href, '_blank', 'noopener,noreferrer');
      }
    }}
  />
);

/** A text box that sends its text with a button or Cmd/Ctrl-Enter. */
export const Composer = (props: {
  readonly label: string;
  readonly action: string;
  readonly onSend: (body: string) => void;
  readonly onCancel: () => void;
}) => {
  const [body, setBody] = createSignal('');
  const send = () => {
    if (body().trim() !== '') {
      props.onSend(body());
      setBody('');
    }
  };
  return (
    <div class="composer">
      <textarea
        aria-label={props.label}
        rows={3}
        value={body()}
        onInput={(event) => setBody(event.currentTarget.value)}
        onKeyDown={(event) => {
          // Cmd- or Ctrl-Enter sends, but not while an input method composes text.
          if (event.key === 'Enter' && (event.metaKey || event.ctrlKey) && !event.isComposing) {
            event.preventDefault();
            send();
          }
        }}
        ref={(element) => queueMicrotask(() => element.focus())}
      />
      <div class="actions">
        <button
          type="button"
          disabled={body().trim() === ''}
          title="Cmd+Enter or Ctrl+Enter"
          onClick={send}
        >
          {props.action}
        </button>
        <button type="button" onClick={() => props.onCancel()}>
          Cancel
        </button>
      </div>
    </div>
  );
};

/**
 * A comment and its replies (REQ-WEB-COMMENT-THREAD), which the reviewer replies to, resolves and
 * deletes. In the diff an outdated thread says where it was written and shows those rows
 * (REQ-WEB-COMMENT-OUTDATED); with `standalone`, it is shown in the comment list, under a line that
 * says where it was written, so it shows only the rows.
 */
export const Thread = (
  props: ThreadActions & { readonly comment: Comment; readonly standalone?: boolean },
) => {
  const [replying, setReplying] = createSignal(false);
  let element: HTMLDivElement | undefined;
  createEffect(() => {
    const id = props.comment.id;
    if (jumpTarget() !== id || element === undefined) {
      return;
    }
    setJumpTarget(undefined);
    element.scrollIntoView({ block: 'center' });
    setFlashing(id);
    setTimeout(() => setFlashing((now) => (now === id ? undefined : now)), FLASH_MS);
  });
  const outdated = () => props.comment.location.kind === 'outdated';
  return (
    <div
      ref={(div) => {
        element = div;
        props.watchRead(div, () => props.comment);
      }}
      classList={{
        thread: true,
        resolved: props.comment.resolved,
        outdated: outdated(),
        flashing: flashing() === props.comment.id,
      }}
      role="group"
      aria-label="Comment thread"
    >
      <Show when={props.standalone !== true && outdated()}>
        <div class="thread-head">
          <span class="place">{placeOf(props.comment)}</span>
          <span class="tag outdated">Outdated</span>
        </div>
      </Show>
      <Show when={props.standalone === true || outdated()}>
        <pre class="excerpt">
          <For each={props.comment.origin.excerpt}>
            {(line) => (
              <code class={line.kind}>
                {SIGNS[line.kind]}
                {line.text}
                {'\n'}
              </code>
            )}
          </For>
        </pre>
      </Show>
      <div class="message user">
        <span class="author">You</span>
        <Body text={props.comment.body} />
      </div>
      <For each={props.comment.replies}>
        {(reply) => (
          <div
            classList={{
              message: true,
              [reply.author]: true,
              flashing: arrivedReplies().has(replyKey(props.comment.id, reply.at)),
            }}
          >
            <span class="author">{reply.author === 'agent' ? 'Agent' : 'You'}</span>
            <Body text={reply.body} />
          </div>
        )}
      </For>
      <Show
        when={replying()}
        fallback={
          <div class="thread-actions">
            <button type="button" onClick={() => setReplying(true)}>
              Reply
            </button>
            <button
              type="button"
              onClick={() => props.onResolve(props.comment.id, !props.comment.resolved)}
            >
              {props.comment.resolved ? 'Unresolve' : 'Resolve'}
            </button>
            <button type="button" class="delete" onClick={() => props.onDelete(props.comment.id)}>
              Delete
            </button>
          </div>
        }
      >
        <Composer
          label="Reply"
          action="Reply"
          onSend={(body) => {
            setReplying(false);
            props.onReply(props.comment.id, body);
          }}
          onCancel={() => setReplying(false)}
        />
      </Show>
    </div>
  );
};

/**
 * The number of unresolved threads, as a speech bubble with the count (REQ-WEB-COMMENT-UNRESOLVED).
 * Shown only while there are some, unless `always`.
 */
export const Unresolved = (props: { readonly count: number; readonly always?: boolean }) => (
  <Show when={props.count > 0 || props.always === true}>
    <span
      class="unresolved"
      role="img"
      aria-label={`${props.count} unresolved ${props.count === 1 ? 'comment' : 'comments'}`}
      title={`${props.count} unresolved ${props.count === 1 ? 'comment' : 'comments'}`}
    >
      {/* A speech bubble, drawn as an outline. */}
      <svg viewBox="0 0 16 16" aria-hidden="true">
        <path d="M2.75 3.75a1.5 1.5 0 0 1 1.5-1.5h7.5a1.5 1.5 0 0 1 1.5 1.5v5.5a1.5 1.5 0 0 1-1.5 1.5H7.5l-3 2.75v-2.75h-.25a1.5 1.5 0 0 1-1.5-1.5Z" />
      </svg>
      {props.count}
    </span>
  </Show>
);
