import type { Accessor } from 'solid-js';
import { createSignal } from 'solid-js';

const WIDTH_KEY = 'stetline.files.width';
const OPEN_KEY = 'stetline.files.open';
const VIEW_KEY = 'stetline.sidebar.view';
export const MIN_WIDTH = 160;
export const MAX_WIDTH = 640;
const DEFAULT_WIDTH = 280;

/** A width kept within the bounds a file list may take. */
export const clampWidth = (width: number): number =>
  Math.round(Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, width)));

const stored = (key: string): string | null => {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
};

const store = (key: string, value: string): void => {
  try {
    localStorage.setItem(key, value);
  } catch {
    // Not kept: the next visit starts from the default.
  }
};

/** What the sidebar shows: the file list or the comment list. */
export type SidebarView = 'files' | 'comments';

export type FileTreeLayout = {
  readonly open: Accessor<boolean>;
  readonly width: Accessor<number>;
  readonly view: Accessor<SidebarView>;
  toggle(): void;
  /**
   * Shows a view: opens the sidebar on it, or closes the sidebar when it already shows it, as the
   * toolbar's button for that view does.
   */
  toggleView(view: SidebarView): void;
  /** Opens the sidebar on a view, whatever it shows now. */
  show(view: SidebarView): void;
  resize(width: number): void;
};

/**
 * Whether the sidebar (the file list or the comment list) is shown, which of them, and how wide it
 * is, kept across visits in the browser.
 */
export const createFileTreeLayout = (): FileTreeLayout => {
  const initialWidth = Number(stored(WIDTH_KEY));
  const [open, setOpen] = createSignal(stored(OPEN_KEY) === 'true');
  const [view, setView] = createSignal<SidebarView>(
    stored(VIEW_KEY) === 'comments' ? 'comments' : 'files',
  );
  const setOpenKept = (next: boolean) => {
    setOpen(next);
    store(OPEN_KEY, String(next));
  };
  const select = (next: SidebarView) => {
    setView(next);
    store(VIEW_KEY, next);
  };
  const [width, setWidth] = createSignal(
    Number.isFinite(initialWidth) && initialWidth > 0 ? clampWidth(initialWidth) : DEFAULT_WIDTH,
  );
  return {
    open,
    width,
    view,
    toggle: () => setOpenKept(!open()),
    toggleView: (next) => {
      if (open() && view() === next) {
        setOpenKept(false);
      } else {
        select(next);
        setOpenKept(true);
      }
    },
    show: (next) => {
      select(next);
      setOpenKept(true);
    },
    resize: (next) => {
      const clamped = clampWidth(next);
      setWidth(clamped);
      store(WIDTH_KEY, String(clamped));
    },
  };
};
