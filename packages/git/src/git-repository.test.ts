import { readFileSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import { GitFixture, lines } from '../test-support/git-fixture';
import { nodeRunner } from '../test-support/node-runner';
import { GitCommandError, GitRepository } from './git-repository';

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
  test('the data directory is under the common git directory, shared by working trees', async () => {
    repo.commit('one', { 'a.ts': ['a'] });
    const common = repo.git('rev-parse', '--path-format=absolute', '--git-common-dir');
    expect(await git.dataDirectory()).toBe(`${common}/stetline`);
    const other = `${repo.dir}-worktree`;
    repo.git('worktree', 'add', '--quiet', '-b', 'other', other);
    try {
      expect(await new GitRepository(nodeRunner, other).dataDirectory()).toBe(`${common}/stetline`);
    } finally {
      repo.git('worktree', 'remove', '--force', other);
    }
  });

  test('the editor is set for the repository, over the user configuration, for all its working trees', async () => {
    repo.commit('one', { 'a.ts': ['a'] });
    const user = join(repo.dir, 'user-config');
    writeFileSync(user, '');
    vi.stubEnv('GIT_CONFIG_GLOBAL', user);
    const other = `${repo.dir}-worktree`;
    repo.git('worktree', 'add', '--quiet', '-b', 'other', other);
    try {
      expect(await git.editor()).toBeNull();
      writeFileSync(user, '[stetline]\n\teditor = zed\n');
      expect(await git.editor()).toBe('zed');
      await new GitRepository(nodeRunner, other).setEditor('vscode');
      expect(await git.editor()).toBe('vscode');
      expect(readFileSync(user, 'utf8')).toBe('[stetline]\n\teditor = zed\n');
    } finally {
      vi.unstubAllEnvs();
      repo.git('worktree', 'remove', '--force', other);
    }
  });

  test('root and head', async () => {
    const sha = repo.commit('one', { 'a.ts': ['a'] });
    expect(await git.head()).toBe(sha);
    expect(await git.root()).toBe(repo.git('rev-parse', '--show-toplevel'));
  });

  test('branch names the checked-out branch, or null on a detached HEAD', async () => {
    const sha = repo.commit('one', { 'a.ts': ['a'] });
    repo.git('checkout', '--quiet', '-b', 'feature');
    expect(await git.branch()).toBe('feature');
    repo.git('checkout', '--quiet', '--detach', sha);
    expect(await git.branch()).toBeNull();
  });

  test('branch keeps the full name of a branch whose short name would be ambiguous', async () => {
    const sha = repo.commit('one', { 'a.ts': ['a'] });
    repo.git('checkout', '--quiet', '-b', 'feature');
    repo.git('tag', 'feature', sha);
    expect(await git.branch()).toBe('feature');
  });

  test('commit resolves a name as git rev-parse does, or gives null', async () => {
    const one = repo.commit('one', { 'a.ts': ['a'] });
    const two = repo.commit('two', { 'a.ts': ['b'] });
    repo.git('tag', 'v1', one);
    const commit = (sha: string) => ({ kind: 'commit', sha });
    expect(await git.commit('HEAD')).toEqual(commit(two));
    expect(await git.commit('HEAD^')).toEqual(commit(one));
    expect(await git.commit('v1')).toEqual(commit(one));
    expect(await git.commit(one.slice(0, 7))).toEqual(commit(one));
    expect(await git.commit('nothing')).toEqual({ kind: 'missing' });
    expect(await git.commit('--all')).toEqual({ kind: 'missing' });
    // A name that matches several refs is reported, not taken as the first of them, even when
    // the user's configuration turns git's warning off; named in full, it is a commit again.
    repo.git('branch', 'v1', two);
    repo.git('config', 'core.warnAmbiguousRefs', 'false');
    expect(await git.commit('v1')).toEqual({ kind: 'ambiguous' });
    expect(await git.commit('heads/v1')).toEqual(commit(two));
    expect(await git.commit('tags/v1')).toEqual(commit(one));
  });

  test('ref resolves a name to the full name of a ref, as git rev-parse --symbolic-full-name does', async () => {
    const one = repo.commit('one', { 'a.ts': ['a'] });
    repo.git('update-ref', 'refs/remotes/origin/feature', one);
    expect(await git.ref('origin/feature')).toEqual({
      kind: 'ref',
      ref: 'refs/remotes/origin/feature',
    });
    repo.git('branch', 'origin/feature', one);
    expect(await git.ref('origin/feature')).toEqual({ kind: 'ambiguous' });
    expect(await git.ref('heads/origin/feature')).toEqual({
      kind: 'ref',
      ref: 'refs/heads/origin/feature',
    });
    expect(await git.ref(one)).toEqual({ kind: 'not-a-ref' });
    expect(await git.ref('nothing')).toEqual({ kind: 'missing' });
    expect(await git.ref('main..origin/feature')).toEqual({ kind: 'missing' });
    expect(await git.ref('--all')).toEqual({ kind: 'missing' });
  });

  test("remoteBranch gives a remote-tracking branch's name after its remote's", async () => {
    const one = repo.commit('one', { 'a.ts': ['a'] });
    repo.git('remote', 'add', 'origin', 'https://example.com/origin.git');
    repo.git('remote', 'add', 'my/fork', 'https://example.com/fork.git');
    for (const ref of [
      'refs/remotes/origin/feature/x',
      'refs/remotes/my/fork/topic',
      'refs/remotes/unknown/feature',
    ]) {
      repo.git('update-ref', ref, one);
    }
    repo.git('symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/feature/x');
    expect(await git.remoteBranch('refs/remotes/origin/feature/x')).toBe('feature/x');
    // A remote's name may hold a slash.
    expect(await git.remoteBranch('refs/remotes/my/fork/topic')).toBe('topic');
    expect(await git.remoteBranch('refs/remotes/unknown/feature')).toBeNull();
    expect(await git.remoteBranch('refs/remotes/origin/HEAD')).toBeNull();
  });

  test("remoteBranch gives a local branch's upstream on its remote, and null for others", async () => {
    const one = repo.commit('one', { 'a.ts': ['a'] });
    repo.git('remote', 'add', 'origin', 'https://example.com/origin.git');
    repo.git('update-ref', 'refs/remotes/origin/pushed-name', one);
    repo.git('branch', '--quiet', '--track', 'local-name', 'origin/pushed-name');
    repo.git('branch', '--quiet', 'untracked', one);
    repo.git('branch', '--quiet', '--track', 'on-local', 'untracked');
    repo.git('tag', 'v1', one);
    expect(await git.remoteBranch('refs/heads/local-name')).toBe('pushed-name');
    expect(await git.remoteBranch('refs/heads/untracked')).toBeNull();
    // An upstream in the repository itself (`.`) is on no remote.
    expect(await git.remoteBranch('refs/heads/on-local')).toBeNull();
    expect(await git.remoteBranch('refs/heads/missing')).toBeNull();
    expect(await git.remoteBranch('refs/tags/v1')).toBeNull();
  });

  test('localBranches gives the branches by their name on the remote, with their working trees', async () => {
    const one = repo.commit('one', { 'a.ts': ['a'] });
    repo.git('remote', 'add', 'origin', 'https://example.com/origin.git');
    repo.git('update-ref', 'refs/remotes/origin/topic', one);
    expect(await git.localBranches('topic')).toEqual([]);
    // By its own name without an upstream on a remote; by its upstream's with one.
    repo.git('branch', '--quiet', 'topic', one);
    repo.git('branch', '--quiet', 'topic-not', one);
    repo.git('branch', '--quiet', '--track', 'renamed', 'origin/topic');
    repo.git('branch', '--quiet', '--track', 'on-local', 'topic');
    expect(await git.localBranches('renamed')).toEqual([]);
    expect(await git.localBranches('on-local')).toEqual([
      { ref: 'refs/heads/on-local', worktrees: [] },
    ]);
    const linked = `${repo.dir}-linked tree`;
    try {
      repo.git('worktree', 'add', '--quiet', linked, 'renamed');
      const root = repo.git('-C', linked, 'rev-parse', '--show-toplevel');
      expect(await git.localBranches('topic')).toEqual([
        { ref: 'refs/heads/renamed', worktrees: [root] },
        { ref: 'refs/heads/topic', worktrees: [] },
      ]);
      expect(await git.localBranches('main')).toEqual([
        { ref: 'refs/heads/main', worktrees: [await git.root()] },
      ]);
    } finally {
      rmSync(linked, { recursive: true, force: true });
    }
    // A working tree whose directory is gone has nothing checked out.
    expect(await git.localBranches('topic')).toEqual([
      { ref: 'refs/heads/renamed', worktrees: [] },
      { ref: 'refs/heads/topic', worktrees: [] },
    ]);
  });

  test('trackingBranches gives the remote-tracking branches of a name on every remote', async () => {
    const one = repo.commit('one', { 'a.ts': ['a'] });
    repo.git('update-ref', 'refs/remotes/unknown/topic', one);
    expect(await git.trackingBranches('topic')).toEqual([]);
    repo.git('remote', 'add', 'origin', 'https://example.com/origin.git');
    repo.git('remote', 'add', 'fork', 'https://example.com/fork.git');
    repo.git('update-ref', 'refs/remotes/fork/topic/sub', one);
    expect(await git.trackingBranches('topic')).toEqual([]);
    repo.git('update-ref', 'refs/remotes/origin/topic', one);
    expect(await git.trackingBranches('topic')).toEqual(['refs/remotes/origin/topic']);
    expect(await git.trackingBranches('topic/sub')).toEqual(['refs/remotes/fork/topic/sub']);
  });

  test('unpushed compares with the upstream on its remote, or else with the branches of the same name', async () => {
    const one = repo.commit('one', { 'a.ts': ['a'] });
    const two = repo.commit('two', { 'a.ts': ['b'] });
    repo.git('remote', 'add', 'origin', 'https://example.com/origin.git');
    repo.git('remote', 'add', 'fork', 'https://example.com/fork.git');
    repo.git('branch', '--quiet', 'topic', two);
    const topic = 'refs/heads/topic';
    // Nothing on a remote to tell from; a ref under the branch's name is another branch.
    expect(await git.unpushed(topic, two)).toBe(false);
    repo.git('update-ref', 'refs/remotes/origin/topic/sub', one);
    expect(await git.unpushed(topic, two)).toBe(false);
    repo.git('update-ref', '-d', 'refs/remotes/origin/topic/sub');

    // Without an upstream: pushed once on any remote.
    repo.git('update-ref', 'refs/remotes/origin/topic', one);
    expect(await git.unpushed(topic, two)).toBe(true);
    expect(await git.unpushed(topic, one)).toBe(false);
    repo.git('update-ref', 'refs/remotes/fork/topic', two);
    expect(await git.unpushed(topic, two)).toBe(false);

    // With one, the upstream alone.
    repo.git('update-ref', 'refs/remotes/origin/pushed-name', one);
    repo.git('branch', '--quiet', '--set-upstream-to', 'origin/pushed-name', 'topic');
    expect(await git.unpushed(topic, two)).toBe(true);
    // The remote's branch is ahead: nothing is left to push.
    repo.git('update-ref', 'refs/remotes/origin/pushed-name', two);
    expect(await git.unpushed(topic, one)).toBe(false);
    // The upstream is gone.
    repo.git('update-ref', '-d', 'refs/remotes/origin/pushed-name');
    expect(await git.unpushed(topic, two)).toBe(false);

    expect(await git.unpushed('refs/remotes/origin/topic', two)).toBe(false);
    expect(await git.unpushed('refs/tags/v1', two)).toBe(false);
  });

  test('mergeBase gives the best common ancestor, or null when there is none', async () => {
    const base = repo.commit('base', { 'a.ts': ['a'] });
    const one = repo.commit('one', { 'a.ts': ['b'] });
    expect(await git.mergeBase(base, one)).toBe(base);
    repo.git('checkout', '--quiet', '--orphan', 'unrelated');
    const unrelated = repo.commit('unrelated', { 'u.ts': ['u'] });
    expect(await git.mergeBase(one, unrelated)).toBeNull();
    await expect(git.mergeBase(one, 'nothing')).rejects.toThrow(GitCommandError);
  });

  test('commits lists commits with their parents from the oldest', async () => {
    const base = repo.commit('base', { 'a.ts': ['a'] });
    const one = repo.commit('one', { 'a.ts': ['b'] });
    const two = repo.commit('two', { 'a.ts': ['c'] });
    expect(await git.commits(base, two)).toEqual([
      { sha: one, parents: [base] },
      { sha: two, parents: [one] },
    ]);
    expect(await git.commits(two, two)).toEqual([]);
  });

  test('diff detects renames', async () => {
    const one = repo.commit('one', { 'old.ts': lines('l', 20) });
    const two = repo.commit('two', { 'old.ts': null, 'new.ts': [...lines('l', 20), 'extra'] });
    const diff = await git.diff(one, two);
    expect(diff.kind === 'known' && diff.files[0]).toMatchObject({
      oldPath: 'old.ts',
      newPath: 'new.ts',
      status: 'renamed',
    });
  });

  test('diff is unknown for a missing object', async () => {
    repo.commit('one', { 'a.ts': ['a'] });
    expect((await git.diff('0000000000000000000000000000000000000000', 'HEAD')).kind).toBe(
      'unknown',
    );
  });

  test('ancestry', async () => {
    const base = repo.commit('base', { 'a.ts': ['a'] });
    const left = repo.commit('left', { 'a.ts': ['l'] });
    repo.git('checkout', '--quiet', '-b', 'other', base);
    const right = repo.commit('right', { 'a.ts': ['r'] });
    expect(await git.ancestry(base, left)).toBe('ancestor');
    expect(await git.ancestry(left, base)).toBe('descendant');
    expect(await git.ancestry(left, left)).toBe('identical');
    expect(await git.ancestry(left, right)).toBe('diverged');
  });

  test('hasCommit', async () => {
    const sha = repo.commit('one', { 'a.ts': ['a'] });
    expect(await git.hasCommit(sha)).toBe(true);
    expect(await git.hasCommit('1111111111111111111111111111111111111111')).toBe(false);
  });

  test('equal contents give the same tree', async () => {
    repo.commit('one', { 'a.ts': ['a'] });
    repo.write({ 'a.ts': ['x'] });
    const first = await git.snapshot();
    expect(await git.snapshot()).toBe(first);
  });

  test('snapshots taken at once give the same tree', async () => {
    repo.commit('one', { 'a.ts': ['a'] });
    repo.write({ 'a.ts': ['x'] });
    const trees = await Promise.all([git.snapshot(), git.snapshot(), git.snapshot()]);
    expect(new Set(trees).size).toBe(1);
  });

  test('a snapshot waits while another process holds the lock of the index', async () => {
    repo.commit('one', { 'a.ts': ['a'] });
    repo.write({ 'a.ts': ['x'] });
    const expected = await git.snapshot();
    const lock = `${repo.git('rev-parse', '--absolute-git-dir')}/stetline-index.lock`;
    writeFileSync(lock, '');
    setTimeout(() => rmSync(lock), 100);
    expect(await git.snapshot()).toBe(expected);
  });

  test('a snapshot fails when the lock of the index is never released', async () => {
    repo.commit('one', { 'a.ts': ['a'] });
    writeFileSync(`${repo.git('rev-parse', '--absolute-git-dir')}/stetline-index.lock`, '');
    await expect(git.snapshot()).rejects.toThrow(/stetline-index\.lock/);
  });

  /** The blob of a path of a tree-ish object. */
  const blobOf = (revision: string, path: string): string =>
    repo.git('rev-parse', `${revision}:${path}`).trim();

  test('readBlob reads a blob by its full name, from a commit or a snapshot', async () => {
    const sha = repo.commit('one', { 'a.ts': ['a1', 'a2'], 'dir/b c*.ts': ['b'] });
    expect(await git.readBlob(blobOf(sha, 'a.ts'), 100)).toEqual({
      kind: 'text',
      text: 'a1\na2\n',
    });
    expect(await git.readBlob(blobOf(sha, 'dir/b c*.ts'), 100)).toEqual({
      kind: 'text',
      text: 'b\n',
    });
    repo.write({ 'a.ts': ['changed'] });
    const tree = await git.snapshot();
    expect(await git.readBlob(blobOf(tree, 'a.ts'), 100)).toEqual({
      kind: 'text',
      text: 'changed\n',
    });
  });

  test('readBlob does not read a blob longer than the limit', async () => {
    const sha = repo.commit('one', { 'a.ts': ['12345'] });
    expect(await git.readBlob(blobOf(sha, 'a.ts'), 6)).toEqual({ kind: 'text', text: '12345\n' });
    expect(await git.readBlob(blobOf(sha, 'a.ts'), 5)).toEqual({ kind: 'too-large' });
  });

  test('readBlob reports what is not a blob as missing', async () => {
    const sha = repo.commit('one', { 'dir/a.ts': ['a'] });
    expect(await git.readBlob(sha, 100)).toEqual({ kind: 'missing' });
    expect(await git.readBlob(blobOf(sha, 'dir'), 100)).toEqual({ kind: 'missing' });
    expect(await git.readBlob('f'.repeat(40), 100)).toEqual({ kind: 'missing' });
    expect(await git.readBlob('--help', 100)).toEqual({ kind: 'missing' });
  });

  test('generated asks nothing of git for no paths', async () => {
    const sha = repo.commit('one', { '.gitattributes': ['* linguist-generated'] });
    expect(await git.generated(sha, [])).toEqual(new Set());
  });

  test('generated takes paths literally, with any character but NUL', async () => {
    const sha = repo.commit('one', {
      '.gitattributes': ['*.gen linguist-generated', '[*].ts linguist-generated'],
    });
    const paths = ['日本語.gen', 'tab\there.gen', '"quoted".gen', '*.ts', 'a.ts'];
    expect([...(await git.generated(sha, paths))].sort()).toEqual(
      ['"quoted".gen', '*.ts', 'tab\there.gen', '日本語.gen'].sort(),
    );
  });

  test('generated fails on a revision that is not in the repository', async () => {
    repo.commit('one', { 'a.ts': ['a'] });
    await expect(git.generated('f'.repeat(40), ['a.ts'])).rejects.toThrow(GitCommandError);
  });

  describe('snapshotDiffers', () => {
    /** The objects in the repository, loose or packed, by name. */
    const objects = (): string[] =>
      repo
        .git('cat-file', '--batch-all-objects', '--batch-check=%(objectname)')
        .split('\n')
        .filter((name) => name !== '');

    test('tells whether a snapshot taken now would differ, writing no object', async () => {
      repo.commit('one', { 'a.ts': ['a'], 'b.ts': ['b'], '.gitignore': ['*.log'] });
      const tree = await git.snapshot();
      const before = objects();
      expect(await git.snapshotDiffers(tree)).toBe(false);

      repo.write({ 'a.ts': ['changed'] });
      expect(await git.snapshotDiffers(tree)).toBe(true);
      repo.write({ 'a.ts': ['a'] });
      expect(await git.snapshotDiffers(tree)).toBe(false);

      repo.write({ 'c.ts': ['new'] });
      expect(await git.snapshotDiffers(tree)).toBe(true);
      repo.write({ 'c.ts': null });
      expect(await git.snapshotDiffers(tree)).toBe(false);

      repo.write({ 'b.ts': null });
      expect(await git.snapshotDiffers(tree)).toBe(true);
      repo.write({ 'b.ts': ['b'] });

      // Neither an ignored file nor a file touched without a change of contents.
      repo.write({ 'debug.log': ['x'] });
      const later = new Date(Date.now() + 5_000);
      utimesSync(join(repo.dir, 'a.ts'), later, later);
      expect(await git.snapshotDiffers(tree)).toBe(false);

      expect(objects()).toEqual(before);
    });

    test('sees an edit that keeps the size, made at once after the snapshot', async () => {
      repo.commit('one', { 'a.ts': ['aaaa'] });
      const tree = await git.snapshot();
      repo.write({ 'a.ts': ['bbbb'] });
      expect(await git.snapshotDiffers(tree)).toBe(true);
    });

    test('compares with the tree asked, wherever another snapshot left the index', async () => {
      repo.commit('one', { 'a.ts': ['a'] });
      const first = await git.snapshot();
      repo.write({ 'a.ts': ['x'] });
      const second = await git.snapshot();
      expect(await git.snapshotDiffers(first)).toBe(true);
      expect(await git.snapshotDiffers(second)).toBe(false);
      repo.write({ 'a.ts': ['a'] });
      expect(await git.snapshotDiffers(first)).toBe(false);
      expect(await git.snapshotDiffers(second)).toBe(true);
    });
  });

  describe('directories', () => {
    test('the root and git directory, which a plain repository shares', async () => {
      repo.commit('one', { 'a.ts': ['a'] });
      const root = await git.root();
      expect(await git.directories()).toEqual({
        worktree: root,
        gitDir: join(root, '.git'),
        commonDir: join(root, '.git'),
      });
    });

    test('in a linked working tree, its own git directory apart from the shared one', async () => {
      repo.commit('one', { 'a.ts': ['a'] });
      const linked = `${repo.dir}-linked`;
      repo.git('worktree', 'add', '--quiet', '-b', 'linked', linked);
      try {
        const root = await git.root();
        const directories = await new GitRepository(nodeRunner, linked).directories();
        expect(directories.commonDir).toBe(join(root, '.git'));
        expect(directories.gitDir.startsWith(join(root, '.git', 'worktrees'))).toBe(true);
        expect(directories.worktree).not.toBe(root);
      } finally {
        repo.git('worktree', 'remove', '--force', linked);
      }
    });
  });

  describe('ignored', () => {
    beforeEach(() => {
      repo.commit('one', { 'a.ts': ['a'], 'real/b.ts': ['b'], '.gitignore': ['foo', '*.log'] });
    });

    test('asks nothing of git for no paths', async () => {
      await expect(git.ignored([])).resolves.toEqual(new Set());
    });

    test('the paths the repository ignores, as given', async () => {
      await expect(git.ignored(['foo', 'x/debug.log', 'a.ts', 'new.ts'])).resolves.toEqual(
        new Set(['foo', 'x/debug.log']),
      );
    });

    test('takes names literally, not as pathspec magic', async () => {
      await expect(git.ignored([':(top)foo', ':!foo', ':(exclude)a.ts'])).resolves.toEqual(
        new Set(),
      );
    });

    test('counts paths whose contents git does not track as ignored, and asks for the rest', async () => {
      symlinkSync('real', join(repo.dir, 'link'));
      repo.git('add', 'link');
      repo.git('commit', '--quiet', '-m', 'link');
      await expect(git.ignored(['link/b.ts', 'a.ts', 'z.log', 'new.ts'])).resolves.toEqual(
        new Set(['link/b.ts', 'z.log']),
      );
    });

    test('counts a path inside a submodule as ignored', async () => {
      const sub = new GitFixture();
      try {
        sub.commit('sub', { 's.ts': ['s'] });
        repo.git('-c', 'protocol.file.allow=always', 'submodule', 'add', '--quiet', sub.dir, 'sm');
        repo.git('commit', '--quiet', '-m', 'submodule');
        await expect(git.ignored(['sm/s.ts', 'a.ts'])).resolves.toEqual(new Set(['sm/s.ts']));
      } finally {
        sub.dispose();
      }
    });
  });
});
