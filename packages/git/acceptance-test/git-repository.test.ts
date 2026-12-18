import { GitRepository, MainlineUnknownError, snapshotRef } from '@kaiko/git';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';

import { GitFixture, lines } from '../test-support/git-fixture';
import { nodeRunner } from '../test-support/node-runner';

let repo: GitFixture;
let git: GitRepository;

beforeEach(() => {
  repo = new GitFixture();
  git = new GitRepository(nodeRunner, repo.dir);
});

afterEach(() => {
  repo.dispose();
});

describe('GitRepository', () => {
  test('REQ-GIT-MAINLINE: mainline is the remote default branch', async () => {
    const sha = repo.commit('one', { 'a.ts': ['a'] });
    repo.setMainline(sha);
    expect(await git.mainline()).toEqual({ name: 'origin/main', commit: sha });
  });

  test('REQ-GIT-MAINLINE: mainline prefers kaiko.mainline from the configuration', async () => {
    const first = repo.commit('one', { 'a.ts': ['a'] });
    repo.setMainline(repo.commit('two', { 'a.ts': ['b'] }));
    repo.git('branch', 'trunk', first);
    repo.git('config', 'kaiko.mainline', 'trunk');
    expect(await git.mainline()).toEqual({ name: 'trunk', commit: first });
  });

  test('REQ-GIT-MAINLINE: a configured mainline that matches several refs is never guessed', async () => {
    const first = repo.commit('one', { 'a.ts': ['a'] });
    repo.git('branch', 'trunk', first);
    repo.git('tag', 'trunk', first);
    repo.git('config', 'kaiko.mainline', 'trunk');
    await expect(git.mainline()).rejects.toThrow('matches several refs');
    repo.git('config', 'kaiko.mainline', 'refs/heads/trunk');
    expect(await git.mainline()).toEqual({ name: 'trunk', commit: first });
  });

  test('REQ-GIT-MAINLINE: mainline is never guessed when unknown', async () => {
    repo.commit('one', { 'a.ts': ['a'] });
    await expect(git.mainline()).rejects.toThrow(MainlineUnknownError);
  });

  test('REQ-GIT-DIFF: diff parses git output regardless of the user configuration', async () => {
    const one = repo.commit('one', { 'a.ts': lines('a', 3) });
    repo.git('config', 'diff.noprefix', 'true');
    repo.git('config', 'diff.mnemonicPrefix', 'true');
    const two = repo.commit('two', { 'a.ts': ['a1', 'A2', 'a3'], 'b c.ts': ['x'] });
    const diff = await git.diff(one, two);
    expect(diff.kind === 'known' && diff.files.map((file) => [file.oldPath, file.newPath])).toEqual(
      [
        ['a.ts', 'a.ts'],
        [null, 'b c.ts'],
      ],
    );
  });

  test('REQ-GIT-READ-ONLY: writes the working tree with untracked files and leaves the index alone', async () => {
    repo.commit('one', { 'a.ts': ['a'] });
    repo.write({ 'a.ts': ['changed'], 'untracked.ts': ['u'] });
    const statusBefore = repo.git('status', '--porcelain');
    const tree = await git.snapshot();
    expect(repo.git('ls-tree', '--name-only', tree).split('\n')).toEqual(['a.ts', 'untracked.ts']);
    expect(repo.git('show', `${tree}:a.ts`)).toBe('changed');
    expect(repo.git('status', '--porcelain')).toBe(statusBefore);
  });

  test('REQ-GIT-UNTRACKED: does not include ignored files', async () => {
    repo.commit('one', { '.gitignore': ['ignored.ts'] });
    repo.write({ 'ignored.ts': ['secret'] });
    const tree = await git.snapshot();
    expect(repo.git('ls-tree', '--name-only', tree)).toBe('.gitignore');
  });

  test('REQ-GIT-READ-ONLY: retains and releases a snapshot with a ref outside branches and tags', async () => {
    const head = repo.commit('one', { 'a.ts': ['a'] });
    repo.write({ 'a.ts': ['x'] });
    const tree = await git.snapshot();
    await git.retain({ tree, head });
    expect(repo.git('rev-parse', snapshotRef({ tree, head }))).toBe(tree);
    expect(snapshotRef({ tree, head }).startsWith('refs/kaiko/')).toBe(true);
    await git.release({ tree, head });
    expect(repo.git('for-each-ref', 'refs/kaiko/')).toBe('');
  });

  test('REQ-GIT-ATTRIBUTES: reads attributes from the tree of the revision, subdirectories included', async () => {
    const sha = repo.commit('one', {
      '.gitattributes': ['*.gen.ts linguist-generated'],
      'sub/.gitattributes': ['b.ts linguist-generated'],
      'a.gen.ts': ['a'],
      'sub/b.ts': ['b'],
      'sub/c.ts': ['c'],
      'd e.gen.ts': ['d'],
    });
    repo.write({ '.gitattributes': null, 'sub/.gitattributes': ['c.ts linguist-generated'] });
    const paths = ['a.gen.ts', 'sub/b.ts', 'sub/c.ts', 'd e.gen.ts', 'missing.ts'];
    expect([...(await git.generated(sha, paths))].sort()).toEqual([
      'a.gen.ts',
      'd e.gen.ts',
      'sub/b.ts',
    ]);
    const tree = await git.snapshot();
    expect([...(await git.generated(tree, paths))]).toEqual(['sub/c.ts']);
    const sub = new GitRepository(nodeRunner, `${repo.dir}/sub`);
    expect((await sub.generated(sha, ['sub/b.ts'])).has('sub/b.ts')).toBe(true);
  });
});
