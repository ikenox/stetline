import { afterEach, describe, expect, test, vi } from 'vitest';

import { clampWidth, createFileTreeLayout, MAX_WIDTH, MIN_WIDTH } from './file-tree-layout';

const memoryStorage = (initial: Record<string, string> = {}) => {
  const items = new Map(Object.entries(initial));
  return {
    items,
    getItem: (key: string) => items.get(key) ?? null,
    setItem: (key: string, value: string) => void items.set(key, value),
  };
};

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('clampWidth', () => {
  test('keeps a width within the bounds and rounds it', () => {
    expect(clampWidth(300.4)).toBe(300);
    expect(clampWidth(MIN_WIDTH - 1)).toBe(MIN_WIDTH);
    expect(clampWidth(MAX_WIDTH + 1)).toBe(MAX_WIDTH);
    expect(clampWidth(MIN_WIDTH)).toBe(MIN_WIDTH);
    expect(clampWidth(MAX_WIDTH)).toBe(MAX_WIDTH);
  });
});

describe('createFileTreeLayout', () => {
  test('starts closed at the default width when nothing is stored', () => {
    vi.stubGlobal('localStorage', memoryStorage());
    const layout = createFileTreeLayout();
    expect(layout.open()).toBe(false);
    expect(layout.width()).toBe(280);
  });

  test('works without storage', () => {
    vi.stubGlobal('localStorage', undefined);
    const layout = createFileTreeLayout();
    layout.toggle();
    layout.resize(400);
    expect(layout.open()).toBe(true);
    expect(layout.width()).toBe(400);
  });

  test('keeps whether it is open and its clamped width for the next visit', () => {
    const storage = memoryStorage();
    vi.stubGlobal('localStorage', storage);
    const layout = createFileTreeLayout();
    layout.toggle();
    layout.resize(10_000);
    expect(layout.width()).toBe(MAX_WIDTH);
    const next = createFileTreeLayout();
    expect(next.open()).toBe(true);
    expect(next.width()).toBe(MAX_WIDTH);
  });

  test('opens on a view, switches views, closes on the view shown, and keeps the view', () => {
    vi.stubGlobal('localStorage', memoryStorage());
    const layout = createFileTreeLayout();
    expect(layout.view()).toBe('files');
    layout.toggleView('comments');
    expect([layout.open(), layout.view()]).toEqual([true, 'comments']);
    layout.toggleView('files');
    expect([layout.open(), layout.view()]).toEqual([true, 'files']);
    layout.toggleView('files');
    expect([layout.open(), layout.view()]).toEqual([false, 'files']);
    layout.toggleView('comments');
    expect(createFileTreeLayout().view()).toBe('comments');
  });

  test('ignores a stored width that is not a positive number', () => {
    vi.stubGlobal('localStorage', memoryStorage({ 'stetline.files.width': 'wide' }));
    expect(createFileTreeLayout().width()).toBe(280);
  });
});
