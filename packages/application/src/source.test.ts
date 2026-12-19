import { describe, expect, test } from 'vitest';

import type { FileContent, LocalRepository } from './ports';
import { OBJECT_NAME, readSource, SOURCE_MAX_BYTES } from './source';

const SHA = 'a'.repeat(40);

/** A repository whose only working method is `readFile`, which returns `content` and records its calls. */
const repositoryWith = (content: FileContent) => {
  const calls: (readonly [string, string, number])[] = [];
  const unused = () => Promise.reject(new Error('not used'));
  const local: LocalRepository = {
    root: unused,
    branch: unused,
    head: unused,
    mainline: unused,
    commit: unused,
    ref: unused,
    remoteBranch: unused,
    mergeBase: unused,
    commits: unused,
    snapshot: unused,
    snapshotDiffers: unused,
    retain: unused,
    release: unused,
    diff: unused,
    ancestry: unused,
    hasCommit: unused,
    readFile: (revision, path, maxBytes) => {
      calls.push([revision, path, maxBytes]);
      return Promise.resolve(content);
    },
    generated: unused,
  };
  return { local, calls };
};

describe('readSource', () => {
  test('reads the file from its first line to the last line asked for', async () => {
    const { local, calls } = repositoryWith({ kind: 'text', text: 'one\ntwo\nthree\nfour\n' });
    await expect(readSource(local, SHA, 'dir/a.ts', 2)).resolves.toEqual({
      kind: 'text',
      text: 'one\ntwo',
    });
    expect(calls).toEqual([[SHA, 'dir/a.ts', SOURCE_MAX_BYTES]]);
  });

  test('returns the whole file when it has no more lines than asked for', async () => {
    const { local } = repositoryWith({ kind: 'text', text: 'one\ntwo\n' });
    await expect(readSource(local, SHA, 'a.ts', 2)).resolves.toEqual({
      kind: 'text',
      text: 'one\ntwo',
    });
    await expect(readSource(local, SHA, 'a.ts', 3)).resolves.toEqual({
      kind: 'text',
      text: 'one\ntwo\n',
    });
  });

  test('separates lines at \\n only, as git does, keeping \\r', async () => {
    const { local } = repositoryWith({ kind: 'text', text: 'one\r\ntwo\rstill two\nthree' });
    await expect(readSource(local, SHA, 'a.ts', 2)).resolves.toEqual({
      kind: 'text',
      text: 'one\r\ntwo\rstill two',
    });
  });

  test('reads a file without a final newline to its end', async () => {
    const { local } = repositoryWith({ kind: 'text', text: 'one' });
    await expect(readSource(local, SHA, 'a.ts', 1)).resolves.toEqual({ kind: 'text', text: 'one' });
  });

  test('REQ-WEB-HIGHLIGHT: does not read a file larger than 1 MiB', async () => {
    expect(SOURCE_MAX_BYTES).toBe(1024 * 1024);
    const { local } = repositoryWith({ kind: 'too-large' });
    await expect(readSource(local, SHA, 'a.ts', 1)).resolves.toEqual({ kind: 'too-large' });
  });

  test('reports a missing file', async () => {
    const { local } = repositoryWith({ kind: 'missing' });
    await expect(readSource(local, SHA, 'a.ts', 1)).resolves.toEqual({ kind: 'missing' });
  });

  test('accepts only full object names, so that a request always reads the same content', async () => {
    const { local, calls } = repositoryWith({ kind: 'missing' });
    for (const revision of ['HEAD', 'main', 'a'.repeat(39), 'A'.repeat(40), `${SHA}:a.ts`]) {
      await expect(readSource(local, revision, 'a.ts', 1)).rejects.toThrow(RangeError);
    }
    await expect(readSource(local, 'b'.repeat(64), 'a.ts', 1)).resolves.toEqual({
      kind: 'missing',
    });
    expect(calls).toHaveLength(1);
    expect(OBJECT_NAME.test(SHA)).toBe(true);
  });

  test('rejects a number of lines that is not positive', async () => {
    const { local } = repositoryWith({ kind: 'text', text: 'one\n' });
    for (const lines of [0, -1, 1.5]) {
      await expect(readSource(local, SHA, 'a.ts', lines)).rejects.toThrow(RangeError);
    }
  });
});
