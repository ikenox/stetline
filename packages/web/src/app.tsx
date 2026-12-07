import type { Review, Target } from '@kaiko/api';
import { createSignal, For, Show } from 'solid-js';

import { api } from './api';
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

  const current = () => review()?.files[selected()];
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
                onClick={() => setSelected(index())}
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
          {(file) => (
            <DiffView
              file={file()}
              anchorRow={review()?.anchor?.file === selected() ? review()?.anchor?.row : undefined}
              onRowClick={(row, shift) =>
                void run(() => api.review.click({ file: selected(), row, shift }))
              }
              onHunkToggle={(hunk) =>
                void run(() => api.review.toggleHunk({ file: selected(), hunk }))
              }
            />
          )}
        </Show>
      </div>
    </div>
  );
};
