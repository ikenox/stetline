import type { Accessor } from 'solid-js';
import { createSignal } from 'solid-js';

const WIDTH_KEY = 'kaiko.files.width';
const OPEN_KEY = 'kaiko.files.open';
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

export type FileTreeLayout = {
  readonly open: Accessor<boolean>;
  readonly width: Accessor<number>;
  toggle(): void;
  resize(width: number): void;
};

/** Whether the file list is shown and how wide it is, kept across visits in the browser. */
export const createFileTreeLayout = (): FileTreeLayout => {
  const initialWidth = Number(stored(WIDTH_KEY));
  const [open, setOpen] = createSignal(stored(OPEN_KEY) === 'true');
  const [width, setWidth] = createSignal(
    Number.isFinite(initialWidth) && initialWidth > 0 ? clampWidth(initialWidth) : DEFAULT_WIDTH,
  );
  return {
    open,
    width,
    toggle: () => {
      const next = !open();
      setOpen(next);
      store(OPEN_KEY, String(next));
    },
    resize: (next) => {
      const clamped = clampWidth(next);
      setWidth(clamped);
      store(WIDTH_KEY, String(clamped));
    },
  };
};
