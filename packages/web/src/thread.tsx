import type { Comment } from '@stetline/api';
import { createEffect, createSignal, For, Show } from 'solid-js';
import type { JSX } from 'solid-js';
import { createStore } from 'solid-js/store';

import { renderMarkdown } from './markdown';

export type ThreadActions = {
  /**
   * Replies to a thread, at once or, when `pending`, to send later (REQ-WEB-COMMENT-PENDING).
   * Resolves to whether the reply was taken.
   */
  readonly onReply: (id: string, body: string, pending: boolean) => Promise<boolean>;
  /** Sends what of a thread is pending, up to its reply written at `at` when given. */
  readonly onSend: (id: string, at?: number) => void;
  readonly onResolve: (id: string, resolved: boolean) => void;
  readonly onDelete: (id: string) => void;
  /** Deletes the reply to a thread written at `at`. */
  readonly onDeleteReply: (id: string, at: number) => void;
  /** Reads the thread once it has been seen (REQ-WEB-COMMENT-UNREAD). */
  readonly watchRead: (element: Element, comment: () => Comment) => void;
  /** Opens a link of a comment's text in the user's default browser (REQ-WEB-LINK). */
  readonly onOpenLink: (url: string) => void;
};

const SIGNS = { context: ' ', add: '+', del: '-' } as const;

/** A text being written, and whether it is on its way. */
export type Writing = { readonly body: string; readonly sending: boolean };

/**
 * The replies being written, by thread. They are kept apart from the threads shown, so that a
 * reply being written stays as it is when its thread is shown anew, e.g. elsewhere once its lines
 * changed (REQ-WEB-FOLLOW).
 */
const [replies, setReplies] = createStore<Record<string, Writing | undefined>>({});

/**
 * The thread to bring into view, once it is shown: its file may be collapsed or its rows not yet
 * loaded when it is asked for.
 */
const [jumpTarget, setJumpTarget] = createSignal<string>();
export const jumpingTo = jumpTarget;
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
 * the user's default browser (REQ-WEB-LINK), so that following it does not leave the review.
 */
export const Body = (props: {
  readonly text: string;
  readonly onOpenLink: (url: string) => void;
}) => (
  <div
    class="markdown"
    innerHTML={renderMarkdown(props.text)}
    onClick={(event) => {
      const link = event.target instanceof Element ? event.target.closest('a[href]') : null;
      if (link instanceof HTMLAnchorElement) {
        event.preventDefault();
        props.onOpenLink(link.href);
      }
    }}
  />
);

/** Whether the keyboard has a Command key, to name the shortcut that sends as it is written. */
const IS_MAC = /Mac|iPhone|iPad/.test(navigator.platform);

/**
 * A text box that sends its text at once, with a button or Cmd/Ctrl-Enter, or keeps it to send
 * later, with another or Cmd/Ctrl-Shift-Enter (REQ-WEB-COMMENT, REQ-WEB-COMMENT-PENDING). The text
 * is held by its owner, so that it outlives the box (REQ-WEB-FOLLOW); while it is on its way, it
 * cannot be changed or sent again. With `blocked`, it cannot be sent, for the reason given.
 */
export const Composer = (props: {
  readonly label: string;
  readonly action: string;
  readonly placeholder?: string;
  readonly writing: Writing;
  readonly blocked?: string | undefined;
  readonly onInput: (body: string) => void;
  readonly onSend: (pending: boolean) => void;
  readonly onCancel: () => void;
}) => {
  const sendable = () =>
    props.writing.body.trim() !== '' && !props.writing.sending && props.blocked === undefined;
  const send = (pending: boolean) => {
    if (sendable()) {
      props.onSend(pending);
    }
  };
  return (
    <div class="composer">
      <Show when={props.blocked}>{(reason) => <p class="blocked">{reason()}</p>}</Show>
      <textarea
        aria-label={props.label}
        placeholder={props.placeholder}
        rows={3}
        value={props.writing.body}
        readOnly={props.writing.sending}
        onInput={(event) => props.onInput(event.currentTarget.value)}
        onKeyDown={(event) => {
          // Cmd- or Ctrl-Enter sends, with Shift later, but not while an input method composes text.
          if (event.key === 'Enter' && (event.metaKey || event.ctrlKey) && !event.isComposing) {
            event.preventDefault();
            send(event.shiftKey);
          } else if (event.key === 'Escape' && props.writing.body.trim() === '') {
            // Escape leaves an empty box; one with text in it stays, so that none is lost.
            event.preventDefault();
            props.onCancel();
          }
        }}
        ref={(element) =>
          queueMicrotask(() => {
            // The box is made anew when what it is on is shown anew: the text goes on at its end.
            element.focus();
            element.setSelectionRange(element.value.length, element.value.length);
          })
        }
      />
      <div class="actions">
        <span class="hint" aria-hidden="true">
          <kbd>{IS_MAC ? '⌘' : 'Ctrl'}</kbd>
          <kbd>↵</kbd> send · <kbd>⇧</kbd>
          <kbd>{IS_MAC ? '⌘' : 'Ctrl'}</kbd>
          <kbd>↵</kbd> later · Markdown
        </span>
        <button type="button" class="button ghost" onClick={() => props.onCancel()}>
          Cancel
        </button>
        <button
          type="button"
          class="button"
          disabled={!sendable()}
          title={`Keep to send later with the others pending (${IS_MAC ? 'Shift+Cmd+Enter' : 'Shift+Ctrl+Enter'})`}
          onClick={() => send(true)}
        >
          Send later
        </button>
        <button
          type="button"
          class="button primary"
          disabled={!sendable()}
          title={IS_MAC ? 'Cmd+Enter' : 'Ctrl+Enter'}
          onClick={() => send(false)}
        >
          {props.action}
        </button>
      </div>
    </div>
  );
};

/** The mark of an outdated thread (REQ-WEB-COMMENT-OUTDATED): a clock, as written a while ago. */
export const OutdatedTag = () => (
  <span class="tag outdated" title="The lines it was written on have changed since">
    <svg viewBox="0 0 16 16" aria-hidden="true">
      <circle cx="8" cy="8" r="5.75" />
      <path d="M8 4.75V8l2.25 1.5" />
    </svg>
    Outdated
  </span>
);

/** A bin, for the buttons that delete. */
const BinIcon = () => (
  <svg viewBox="0 0 16 16" aria-hidden="true">
    <path d="M2.75 4.25h10.5M6.25 4.25v-1.5h3.5v1.5M4.25 4.25l.6 8.6a1 1 0 0 0 1 .9h4.3a1 1 0 0 0 1-.9l.6-8.6M6.75 7v4M9.25 7v4" />
  </svg>
);

/** The reviewer's and the agent's marks, before their messages. */
const Avatar = (props: { readonly author: 'user' | 'agent' }) => (
  <span class={`avatar ${props.author}`} aria-hidden="true">
    <Show
      when={props.author === 'agent'}
      fallback={
        // A head and shoulders.
        <svg viewBox="0 0 16 16">
          <circle cx="8" cy="5.75" r="2.75" />
          <path d="M2.75 13.5c.6-2.6 2.75-4 5.25-4s4.65 1.4 5.25 4" />
        </svg>
      }
    >
      {/* A sparkle. */}
      <svg viewBox="0 0 16 16">
        <path d="M8 1.75c.4 3.1 1.65 4.35 4.75 4.75-3.1.4-4.35 1.65-4.75 4.75-.4-3.1-1.65-4.35-4.75-4.75 3.1-.4 4.35-1.65 4.75-4.75Z" />
        <path d="M12.5 10.5c.2 1.3.7 1.8 2 2-1.3.2-1.8.7-2 2-.2-1.3-.7-1.8-2-2 1.3-.2 1.8-.7 2-2Z" />
      </svg>
    </Show>
  </span>
);

/**
 * A message of a thread: who wrote it, and its text; `tools` at the right of the name. One kept to
 * send later says so, with a way to send it now (REQ-WEB-COMMENT-PENDING).
 */
const Message = (props: {
  readonly author: 'user' | 'agent';
  readonly text: string;
  readonly flashing?: boolean;
  readonly pending?: boolean;
  readonly onSend?: () => void;
  readonly onOpenLink: (url: string) => void;
  readonly tools?: JSX.Element;
}) => (
  <div
    classList={{
      message: true,
      [props.author]: true,
      pending: props.pending === true,
      flashing: props.flashing === true,
    }}
  >
    <Avatar author={props.author} />
    <div class="message-head">
      <span class="author">{props.author === 'agent' ? 'Agent' : 'You'}</span>
      <Show when={props.pending === true}>
        <span class="tag pending" title="Not sent to the agent yet">
          Pending
        </span>
        <button type="button" class="send-now" onClick={() => props.onSend?.()}>
          Send now
        </button>
      </Show>
      {props.tools}
    </div>
    <Body text={props.text} onOpenLink={props.onOpenLink} />
  </div>
);

/**
 * A comment and its replies (REQ-WEB-COMMENT-THREAD), which the reviewer replies to, resolves and
 * deletes. In the diff an outdated thread says where it was written and shows those rows
 * (REQ-WEB-COMMENT-OUTDATED); with `standalone`, it is shown in the comment list, under a line that
 * says where it was written, so it shows only the rows.
 */
export const Thread = (
  props: ThreadActions & { readonly comment: Comment; readonly standalone?: boolean },
) => {
  const reply = () => replies[props.comment.id];
  const sendReply = async (writing: Writing, pending: boolean) => {
    const id = props.comment.id;
    setReplies(id, { ...writing, sending: true });
    const taken = await props.onReply(id, writing.body, pending);
    // Once taken, the reply is in the thread; otherwise it is left to send again.
    setReplies(id, taken ? undefined : { ...writing, sending: false });
  };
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
          <OutdatedTag />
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
      <div class="messages">
        <Message
          author="user"
          text={props.comment.body}
          pending={props.comment.pending}
          onSend={() => props.onSend(props.comment.id)}
          onOpenLink={props.onOpenLink}
          tools={
            // As on a reply, shown while the comment is pointed at; it deletes the whole thread.
            <div class="message-tools">
              <button
                type="button"
                class="button small ghost danger icon"
                aria-label="Delete thread"
                title="Delete thread"
                onClick={() => props.onDelete(props.comment.id)}
              >
                <BinIcon />
              </button>
            </div>
          }
        />
        <For each={props.comment.replies}>
          {(reply) => (
            <Message
              author={reply.author}
              text={reply.body}
              flashing={arrivedReplies().has(replyKey(props.comment.id, reply.at))}
              pending={reply.pending === true}
              onSend={() => props.onSend(props.comment.id, reply.at)}
              onOpenLink={props.onOpenLink}
              tools={
                // Only the reviewer's own replies can be deleted: the agent still has its replies
                // in its session. Shown while the reply is pointed at, so that a bin on each does
                // not crowd them.
                reply.author === 'user' && (
                  <div class="message-tools">
                    <button
                      type="button"
                      class="button small ghost danger icon"
                      aria-label="Delete reply"
                      title="Delete reply"
                      onClick={() => props.onDeleteReply(props.comment.id, reply.at)}
                    >
                      <BinIcon />
                    </button>
                  </div>
                )
              }
            />
          )}
        </For>
      </div>
      <Show
        when={reply()}
        fallback={
          <div class="thread-actions">
            {/* Looks like the box it opens, so that replying reads as writing in it. */}
            <button
              type="button"
              class="reply-field"
              aria-label="Reply"
              onClick={() => setReplies(props.comment.id, { body: '', sending: false })}
            >
              Reply…
            </button>
          </div>
        }
      >
        {(writing) => (
          <Composer
            label="Reply"
            action="Reply"
            placeholder="Reply…"
            writing={writing()}
            onInput={(body) =>
              setReplies(props.comment.id, (now) => (now === undefined ? now : { ...now, body }))
            }
            onSend={(pending) => void sendReply(writing(), pending)}
            onCancel={() => setReplies(props.comment.id, undefined)}
          />
        )}
      </Show>
      {/* On a row of its own under the way to reply, as GitHub does, so that it is not taken for
          part of replying. */}
      <div class="thread-footer">
        <button
          type="button"
          class="button small resolve"
          onClick={() => props.onResolve(props.comment.id, !props.comment.resolved)}
        >
          <Show
            when={props.comment.resolved}
            fallback={
              // A check mark.
              <svg viewBox="0 0 16 16" aria-hidden="true">
                <path d="M3.25 8.5 6.5 11.75l6.25-7" />
              </svg>
            }
          >
            {/* An arrow turning back. */}
            <svg viewBox="0 0 16 16" aria-hidden="true">
              <path d="M5.75 3.25 2.75 6.25l3 3" />
              <path d="M2.75 6.25h6.5a4 4 0 0 1 0 8h-2.5" />
            </svg>
          </Show>
          {props.comment.resolved ? 'Unresolve' : 'Resolve'}
        </button>
      </div>
    </div>
  );
};

/**
 * The number of unresolved threads, as a speech bubble with the count (REQ-WEB-COMMENT-UNRESOLVED).
 * Shown only while there are some, unless `always`, as on the toolbar's control, which says the
 * count in its own tooltip.
 */
export const Unresolved = (props: { readonly count: number; readonly always?: boolean }) => (
  <Show when={props.count > 0 || props.always === true}>
    <span
      class="unresolved"
      role="img"
      aria-label={`${props.count} unresolved ${props.count === 1 ? 'comment' : 'comments'}`}
      title={
        props.always === true
          ? undefined
          : `${props.count} unresolved ${props.count === 1 ? 'comment' : 'comments'}`
      }
    >
      {/* A speech bubble, drawn as an outline. */}
      <svg viewBox="0 0 16 16" aria-hidden="true">
        <path d="M2.75 3.75a1.5 1.5 0 0 1 1.5-1.5h7.5a1.5 1.5 0 0 1 1.5 1.5v5.5a1.5 1.5 0 0 1-1.5 1.5H7.5l-3 2.75v-2.75h-.25a1.5 1.5 0 0 1-1.5-1.5Z" />
      </svg>
      {props.count}
    </span>
  </Show>
);

/** How many comments and replies are kept to send later (REQ-WEB-COMMENT-PENDING). */
export const pendingCount = (comments: readonly Comment[]): number =>
  comments.reduce(
    (sum, comment) =>
      sum +
      (comment.pending ? 1 : 0) +
      comment.replies.filter((reply) => reply.pending === true).length,
    0,
  );

/** Whether a thread holds something kept to send later. */
export const hasPending = (comment: Comment): boolean => pendingCount([comment]) > 0;
