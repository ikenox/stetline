import type { Editor } from '@stetline/api';
import { For, onCleanup, onMount, Show } from 'solid-js';

const EDITORS: readonly { readonly editor: Editor; readonly name: string }[] = [
  { editor: 'vscode', name: 'VS Code' },
  { editor: 'cursor', name: 'Cursor' },
  { editor: 'zed', name: 'Zed' },
];

/** Where the menu of editors is shown in the view, and the row of a file it opens. */
export type EditorMenuPlace = {
  readonly left: number;
  readonly top: number;
  readonly version: string;
  /** Undefined for the file's first change. */
  readonly row: number | undefined;
};

/** Angle brackets, as the buttons that open code in an editor have (`.opens-editor`). */
export const EditorIcon = () => (
  <svg class="editor-icon" viewBox="0 0 16 16" aria-hidden="true">
    <path d="M5 4 1.5 8 5 12M11 4l3.5 4-3.5 4M9.25 2.75l-2.5 10.5" />
  </svg>
);

/** The room kept between the menu and the edges of the view. */
const MARGIN = 8;

/**
 * The menu under the control of a line or of a file, to open it in an editor (REQ-WEB-EDITOR) and
 * to set the default one (REQ-WEB-EDITOR-DEFAULT).
 */
export const EditorMenu = (props: {
  readonly place: EditorMenuPlace;
  readonly onOpen: (editor: Editor) => void;
  readonly defaultEditor: Editor | null;
  readonly onSetDefault: (editor: Editor) => void;
  readonly onClose: () => void;
}) => {
  const defaultName = () => EDITORS.find(({ editor }) => editor === props.defaultEditor)?.name;
  let menu: HTMLDivElement | undefined;
  onMount(() => {
    if (menu === undefined) {
      return;
    }
    menu.showPopover();
    const { left, top } = props.place;
    menu.style.left = `${Math.max(MARGIN, Math.min(left, window.innerWidth - menu.offsetWidth - MARGIN))}px`;
    menu.style.top = `${Math.max(MARGIN, Math.min(top, window.innerHeight - menu.offsetHeight - MARGIN))}px`;
    menu.focus({ preventScroll: true });
  });
  // The menu stays where it is in the view, so it closes rather than part from its line.
  const close = () => props.onClose();
  window.addEventListener('scroll', close, { passive: true });
  onCleanup(() => window.removeEventListener('scroll', close));
  return (
    <div
      ref={(element) => (menu = element)}
      class="editor-menu"
      popover="auto"
      role="dialog"
      aria-label="Open in an editor"
      tabIndex={-1}
      onToggle={(event) => {
        if (event.newState === 'closed') {
          props.onClose();
        }
      }}
    >
      <div class="heading">Open in</div>
      <For each={EDITORS}>
        {({ editor, name }) => (
          <div class="editor">
            <button type="button" class="open" onClick={() => props.onOpen(editor)}>
              {name}
            </button>
            <Show
              when={props.defaultEditor === editor}
              fallback={
                <button
                  type="button"
                  class="set-default"
                  aria-label={`Set ${name} as default`}
                  onClick={() => props.onSetDefault(editor)}
                >
                  Set as default
                </button>
              }
            >
              <span class="is-default">Default</span>
            </Show>
          </div>
        )}
      </For>
      <div class="hint">
        <Show
          when={defaultName()}
          fallback={
            <>
              Set a default to open it at once with <kbd>Shift</kbd>+click on <EditorIcon />
            </>
          }
        >
          {(name) => (
            <>
              <kbd>Shift</kbd>+click on <EditorIcon /> opens {name()} at once
            </>
          )}
        </Show>
      </div>
    </div>
  );
};
