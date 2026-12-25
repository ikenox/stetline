import { GitRepository, MainlineUnknownError, snapshotRef } from '@stetline/git';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';

import { GitFixture, lines } from '../test-support/git-fixture';
import { nodeRunner } from '../test-support/node-runner';
import { Tripwire } from '../test-support/tripwire';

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

  test('REQ-GIT-MAINLINE: mainline prefers stetline.mainline from the configuration', async () => {
    const first = repo.commit('one', { 'a.ts': ['a'] });
    repo.setMainline(repo.commit('two', { 'a.ts': ['b'] }));
    repo.git('branch', 'trunk', first);
    repo.git('config', 'stetline.mainline', 'trunk');
    expect(await git.mainline()).toEqual({ name: 'trunk', commit: first });
  });

  test('REQ-GIT-MAINLINE: a configured mainline that matches several refs is never guessed', async () => {
    const first = repo.commit('one', { 'a.ts': ['a'] });
    repo.git('branch', 'trunk', first);
    repo.git('tag', 'trunk', first);
    repo.git('config', 'stetline.mainline', 'trunk');
    await expect(git.mainline()).rejects.toThrow('matches several refs');
    repo.git('config', 'stetline.mainline', 'refs/heads/trunk');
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

  test('REQ-GIT-TRACKED-IGNORED: keeps the files HEAD has though .gitignore matches them', async () => {
    repo.commit('one', { '.gitignore': ['dist/'] });
    repo.write({ 'dist/evil.js': ['evil'] });
    repo.git('add', '--force', 'dist/evil.js');
    repo.commit('add an ignored file');
    repo.write({ 'dist/other.js': ['other'] });
    const tree = await git.snapshot();
    expect(repo.git('ls-tree', '-r', '--name-only', tree).split('\n')).toEqual([
      '.gitignore',
      'dist/evil.js',
    ]);
    repo.write({ 'dist/evil.js': ['changed'] });
    expect(await git.snapshotDiffers(tree)).toBe(true);
    expect(repo.git('show', `${await git.snapshot()}:dist/evil.js`)).toBe('changed');
    repo.write({ 'dist/evil.js': null });
    expect(repo.git('ls-tree', '-r', '--name-only', await git.snapshot())).toBe('.gitignore');
  });

  test('REQ-GIT-UNTRACKED, REQ-GIT-TRACKED-IGNORED: snapshots a branch with no commit yet', async () => {
    repo.write({ '.gitignore': ['ignored.ts'], 'a.ts': ['a'], 'ignored.ts': ['i'] });
    const tree = await git.snapshot();
    expect(repo.git('ls-tree', '--name-only', tree).split('\n')).toEqual(['.gitignore', 'a.ts']);
  });

  test('REQ-GIT-READ-ONLY: retains and releases a snapshot with a ref outside branches and tags', async () => {
    const head = repo.commit('one', { 'a.ts': ['a'] });
    repo.write({ 'a.ts': ['x'] });
    const tree = await git.snapshot();
    await git.retain({ tree, head });
    expect(repo.git('rev-parse', snapshotRef({ tree, head }))).toBe(tree);
    expect(snapshotRef({ tree, head }).startsWith('refs/stetline/')).toBe(true);
    await git.release({ tree, head });
    expect(repo.git('for-each-ref', 'refs/stetline/')).toBe('');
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

describe('GitRepository and the code a repository chooses', () => {
  let tripwire: Tripwire;

  beforeEach(() => {
    tripwire = new Tripwire();
  });

  afterEach(() => {
    tripwire.dispose();
  });

  test('REQ-GIT-NO-REPOSITORY-CODE: a directory shaped like a bare repository is not taken for one, and runs nothing', async () => {
    const head = repo.commit('one', { 'a.ts': ['a'] });
    const evil = tripwire.plantBareRepository(repo, 'evil');
    // The plant works against git as it is: git takes the directory for a repository and runs
    // its monitor and hooks.
    repo.git('-C', evil, 'status', '--porcelain');
    repo.git('-C', evil, 'update-ref', 'refs/probe', head);
    expect(tripwire.ran).toEqual(expect.arrayContaining(['fsmonitor', 'reference-transaction']));
    tripwire.reset();

    const inside = new GitRepository(nodeRunner, evil);
    await expect(inside.snapshot()).rejects.toThrow();
    const tree = repo.git('rev-parse', 'HEAD^{tree}');
    await expect(inside.retain({ tree, head })).rejects.toThrow();
    await expect(inside.root()).rejects.toThrow();
    expect(tripwire.ran).toEqual([]);
  });

  test("REQ-GIT-NO-REPOSITORY-CODE: runs neither the repository's file system monitor nor its hooks", async () => {
    repo.commit('one', { 'a.ts': ['a'] });
    tripwire.arm(repo);
    repo.git('update-ref', 'refs/probe', 'HEAD');
    repo.git('status', '--porcelain');
    expect(tripwire.ran).toEqual(expect.arrayContaining(['fsmonitor', 'reference-transaction']));
    tripwire.reset();

    repo.write({ 'a.ts': ['changed'], 'b.ts': ['b'] });
    const head = await git.head();
    const tree = await git.snapshot();
    await git.snapshotDiffers(tree);
    await git.retain({ tree, head });
    await git.release({ tree, head });
    expect(repo.git('ls-tree', '--name-only', tree).split('\n')).toContain('b.ts');
    expect(tripwire.ran).toEqual([]);
  });
});
