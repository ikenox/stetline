import type { FileDiff, Review, ReviewChange, Target } from '@kaiko/api';
import { batch, createEffect, createSignal, For, Show } from 'solid-js';
import { createStore, reconcile } from 'solid-js/store';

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
  // The review without rows, and the rows of the files loaded so far. Both are stores updated in
  // place, so a call redraws only what it changed.
  const [state, setState] = createStore<{ review?: Review }>({});
  const review = () => state.review;
  const [diffs, setDiffs] = createStore<Record<number, FileDiff | undefined>>({});
  // Whether each loaded row is reviewed, apart from the rows so that a toggle touches one flag.
  const [reviewed, setReviewed] = createStore<Record<number, boolean[]>>({});
  const [error, setError] = createSignal<string>();
  const [selected, setSelected] = createSignal(0);
  /** The row a shift-click extends a range from: the last row clicked without shift. */
  const [anchor, setAnchor] = createSignal<{ readonly file: number; readonly row: number }>();
  /** The range a new comment is being written on: where the "+" was clicked, extended by shift. */
  const [composing, setComposing] = createSignal<{ readonly file: number } & CommentRange>();

  const fail = (thrown: unknown) =>
    setError(thrown instanceof Error ? thrown.message : String(thrown));

  /**
   * Runs a call that returns the review. With `reload`, the target's rows may have changed
   * (another target, a refresh, a reset), so loaded rows are dropped and loaded again.
   */
  const run = async (call: () => Promise<Review>, options: { readonly reload?: boolean } = {}) => {
    try {
      const next = await call();
      if (options.reload === true) {
        setAnchor(undefined);
        setDiffs(reconcile({}));
        setReviewed(reconcile({}));
      }
      setState('review', reconcile(next));
      setError(undefined);
    } catch (thrown) {
      fail(thrown);
    }
  };

  /** Runs a mark and updates only the rows it changed. */
  const toggle = async (call: () => Promise<ReviewChange>) => {
    try {
      const { review: next, changes } = await call();
      setState('review', reconcile(next));
      batch(() => {
        for (const change of changes) {
          if (reviewed[change.file] === undefined) {
            continue;
          }
          for (let row = change.first; row <= change.last; row++) {
            setReviewed(change.file, row, change.reviewed);
          }
        }
      });
      setError(undefined);
    } catch (thrown) {
      fail(thrown);
    }
  };

  void run(() => api.review.get(), { reload: true });

  // Loads the rows of the file shown, once per review.
  createEffect(() => {
    const file = selected();
    if (review()?.files[file] !== undefined && diffs[file] === undefined) {
      api.review
        .file({ file })
        .then((diff) => {
          setReviewed(
            file,
            diff.rows.map((row) => row.reviewed),
          );
          setDiffs(file, diff);
        })
        .catch(fail);
    }
  });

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
  const isRowReviewed = (file: number, row: number) => reviewed[file]?.[row] ?? false;

  /**
   * A click on a change line toggles it and makes it the anchor; a shift-click sets every change
   * line from the anchor (in the same file) to the clicked line's new state.
   */
  const clickRow = (row: number, shift: boolean) => {
    const file = selected();
    const reviewedNow = !isRowReviewed(file, row);
    const from = anchor();
    if (shift && from !== undefined && from.file === file) {
      const first = Math.min(from.row, row);
      const last = Math.max(from.row, row);
      void toggle(() => api.review.mark({ file, first, last, reviewed: reviewedNow }));
      return;
    }
    setAnchor({ file, row });
    void toggle(() => api.review.mark({ file, first: row, last: row, reviewed: reviewedNow }));
  };

  /** Clears a hunk whose change lines are all reviewed, and marks every change line otherwise. */
  const toggleHunk = (hunkIndex: number) => {
    const file = selected();
    const hunk = diffs[file]?.hunks[hunkIndex];
    const rows = diffs[file]?.rows;
    if (hunk === undefined || rows === undefined) {
      return;
    }
    const last = hunk.firstRow + hunk.rowCount - 1;
    let allReviewed = true;
    let anyCheckable = false;
    for (let row = hunk.firstRow; row <= last; row++) {
      if (rows[row]?.checkable === true && rows[row]?.trackable === true) {
        anyCheckable = true;
        allReviewed &&= isRowReviewed(file, row);
      }
    }
    const reviewedNow = !(anyCheckable && allReviewed);
    void toggle(() => api.review.mark({ file, first: hunk.firstRow, last, reviewed: reviewedNow }));
  };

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
                void run(() => api.review.open({ target: choice.target }), { reload: true });
              }}
            >
              {choice.label}
            </button>
          )}
        </For>
        <button
          type="button"
          onClick={() => void run(() => api.review.refresh(), { reload: true })}
        >
          Refresh
        </button>
        <span class="label">{review()?.label}</span>
        <Show when={review()}>
          {(shown) => (
            <span class="worktree" aria-label="Working tree">
              {shown().worktree} · {shown().branch ?? 'detached HEAD'}
            </span>
          )}
        </Show>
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
              diff={diffs[selected()]}
              isReviewed={(row) => reviewed[selected()]?.[row] ?? false}
              anchorRow={anchor()?.file === selected() ? anchor()?.row : undefined}
              onRowClick={clickRow}
              onHunkToggle={toggleHunk}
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
