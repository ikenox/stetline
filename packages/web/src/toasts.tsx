import type { Comment } from '@stetline/api';
import { createSignal, For, onCleanup } from 'solid-js';

import { placeOf } from './thread';
import type { Arrival } from './unread';

/** How long a notification stays (REQ-WEB-COMMENT-NOTIFY). */
const SHOWN_MS = 8000;
/** The most notifications shown at once: older ones give way to newer ones. */
const MOST = 3;

type Toast = Arrival & { readonly key: number };

export type Notifications = {
  /** Notifies the replies that arrived, one notification per thread. */
  readonly notify: (arrived: readonly Arrival[]) => void;
  readonly toasts: () => readonly Toast[];
  readonly dismiss: (key: number) => void;
};

export const createNotifications = (): Notifications => {
  const [toasts, setToasts] = createSignal<readonly Toast[]>([]);
  const timers = new Map<number, ReturnType<typeof setTimeout>>();
  let next = 0;
  const dismiss = (key: number) => {
    clearTimeout(timers.get(key));
    timers.delete(key);
    setToasts((now) => now.filter((toast) => toast.key !== key));
  };
  onCleanup(() => {
    for (const timer of timers.values()) {
      clearTimeout(timer);
    }
  });
  return {
    toasts,
    dismiss,
    notify: (arrived) => {
      for (const arrival of arrived) {
        const key = next++;
        // A newer reply on the same thread takes the place of the older one's notification.
        for (const toast of toasts()) {
          if (toast.comment.id === arrival.comment.id) {
            dismiss(toast.key);
          }
        }
        setToasts((now) => [...now, { ...arrival, key }]);
        timers.set(
          key,
          setTimeout(() => dismiss(key), SHOWN_MS),
        );
      }
      for (const toast of toasts().slice(0, -MOST)) {
        dismiss(toast.key);
      }
    },
  };
};

/**
 * The notifications of the agent's replies that arrived while the page was open, in a corner of
 * the page (REQ-WEB-COMMENT-NOTIFY): each says where its thread is and how the reply starts, and
 * opens the thread when chosen.
 */
export const Toasts = (props: {
  readonly notifications: Notifications;
  readonly onOpen: (comment: Comment) => void;
}) => (
  <section class="toasts" aria-label="Notifications">
    <For each={props.notifications.toasts()}>
      {(toast) => (
        <div class="toast" role="status">
          <button
            type="button"
            class="toast-open"
            onClick={() => {
              props.notifications.dismiss(toast.key);
              props.onOpen(toast.comment);
            }}
          >
            <span class="toast-head">
              <span class="toast-title">Agent replied</span>
              <span class="place" title={placeOf(toast.comment)}>
                <span>{placeOf(toast.comment)}</span>
              </span>
            </span>
            <span class="toast-body">{toast.reply.body.split('\n')[0]}</span>
          </button>
          <button
            type="button"
            class="toast-close"
            aria-label="Dismiss"
            title="Dismiss"
            onClick={() => props.notifications.dismiss(toast.key)}
          >
            ×
          </button>
        </div>
      )}
    </For>
  </section>
);
