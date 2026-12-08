import type { Review, Target } from '@kaiko/api';
import { createSignal, For, Show } from 'solid-js';

import { api } from './api';
import { CommentsPanel } from './comments-panel';
import type { CommentRange } from './diff-view';
import { DiffView } from './diff-view';

const TARGETS: readonly { readonly label: string; readonly target: Target }[] = [
  { label: 'Branch changes', target: { kind: 'local', mode: 'mainline' } },
  { label: 'Uncommitted changes', target: { kind: 'local', mode: 'head' } },
];

const sameTarget = (a: Target, b: Target): boolean => JSON.stringify(a) === JSON.stringify(b);

export const App = () => {
  const [review, setReview] = createSignal<Review>();
  const [error, setError] = createSignal<string>();
  const [selected, setSelected] = createSignal(0);
  /** The range a new comment is being written on: where the "+" was clicked, extended by shift. */
  const [composing, setComposing] = createSignal<{ readonly file: number } & CommentRange>();

  /** Runs an API call and shows the review it returns, or its error. */
  const run = async (call: () => Promise<Review>) => {
    try {
      setReview(await call());
      setError(undefined);
    } catch (thrown) {
      setError(thrown instanceof Error ? thrown.message : String(thrown));
    }
  };
  void run(() => api.review.get());

  /** The file shown, with the revisions its sides are read from. */
  const current = () => {
    const shown = review();
    const file = shown?.files[selected()];
    return shown === undefined || file === undefined
      ? undefined
      : { file, revisions: shown.revisions };
  };
  const commentsOf = (file: number) =>
    (review()?.comments ?? []).filter(
      (comment) => comment.location.kind === 'current' && comment.location.file === file,
    );
  const startOrExtendComment = (row: number, shift: boolean) => {
    const file = selected();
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
  const isShown = (target: Target): boolean => {
    const shown = review();
    return shown !== undefined && sameTarget(shown.target, target);
  };

  return (
    <div class="app">
      <header class="toolbar">
        <strong>Kaiko</strong>
        <For each={TARGETS}>
          {(choice) => (
            <button
              type="button"
              classList={{ active: isShown(choice.target) }}
              onClick={() => {
                setSelected(0);
                setComposing(undefined);
                void run(() => api.review.open({ target: choice.target }));
              }}
            >
              {choice.label}
            </button>
          )}
        </For>
        <button type="button" onClick={() => void run(() => api.review.refresh())}>
          Refresh
        </button>
        <span class="label">{review()?.label}</span>
      </header>
      <CommentsPanel
        comments={review()?.comments ?? []}
        files={review()?.files ?? []}
        onSend={(mode) => void run(() => api.comments.submit({ mode }))}
        onResend={(id, mode) => void run(() => api.comments.resend({ id, mode }))}
        onDelete={(id) => void run(() => api.comments.delete({ id }))}
      />
      <Show when={error()}>{(message) => <div class="error">{message()}</div>}</Show>
      <For each={review()?.errors ?? []}>{(message) => <div class="error">{message}</div>}</For>
      <div class="main">
        <nav class="files">
          <For each={review()?.files ?? []}>
            {(file, index) => (
              <button
                type="button"
                classList={{
                  file: true,
                  active: index() === selected(),
                  done: file.progress.total > 0 && file.progress.reviewed === file.progress.total,
                }}
                onClick={() => {
                  setSelected(index());
                  setComposing(undefined);
                }}
              >
                <span class="path">{file.path}</span>
                <span class="progress">
                  {file.progress.reviewed}/{file.progress.total}
                </span>
              </button>
            )}
          </For>
        </nav>
        <Show when={current()} fallback={<p class="empty">No changes.</p>}>
          {(shown) => (
            <DiffView
              file={shown().file}
              revisions={shown().revisions}
              anchorRow={review()?.anchor?.file === selected() ? review()?.anchor?.row : undefined}
              onRowClick={(row, shift) =>
                void run(() => api.review.click({ file: selected(), row, shift }))
              }
              onHunkToggle={(hunk) =>
                void run(() => api.review.toggleHunk({ file: selected(), hunk }))
              }
              comments={commentsOf(selected())}
              composing={composing()?.file === selected() ? composing() : undefined}
              onCommentClick={startOrExtendComment}
              onCommentCancel={() => setComposing(undefined)}
              onCommentAdd={(body) => {
                const range = composing();
                if (range !== undefined) {
                  setComposing(undefined);
                  void run(() =>
                    api.comments.add({
                      file: range.file,
                      first: range.first,
                      last: range.last,
                      body,
                    }),
                  );
                }
              }}
              onCommentDelete={(id) => void run(() => api.comments.delete({ id }))}
            />
          )}
        </Show>
      </div>
    </div>
  );
};
