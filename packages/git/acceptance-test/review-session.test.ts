import {
  CommentNotFoundError,
  pullRequestOf,
  ReviewSession,
  targetOfPullRequest,
} from '@stetline/application';
import type { Dependencies, PullRequest, PullRequests, TargetSpec } from '@stetline/application';
import { GitRepository } from '@stetline/git';
import type { EdgeDiff } from '@stetline/lineage';
import { SqliteReviewStore } from '@stetline/sqlite';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';

import { ManualClock, RecordingFeedback } from '../test-support/fakes';
import { GitFixture, lines } from '../test-support/git-fixture';
import { nodeRunner } from '../test-support/node-runner';

/** The local repository, with edges whose diff can be made unknown as `from..to`. */
class TestRepository extends GitRepository {
  readonly unknownDiffs = new Set<string>();

  override diff(from: string, to: string): Promise<EdgeDiff> {
    if (this.unknownDiffs.has(`${from}..${to}`)) {
      return Promise.resolve({ kind: 'unknown', reason: 'too large' });
    }
    return super.diff(from, to);
  }
}

type Env = {
  repo: GitFixture;
  deps: Dependencies & {
    store: SqliteReviewStore;
    feedback: RecordingFeedback;
    clock: ManualClock;
    newId: () => string;
    local: TestRepository;
  };
  base: string;
};

let env: Env;

/** A repository with `a.ts` (a1..a10) on main, checked out on a `feature` branch. */
const setup = (): Env => {
  const repo = new GitFixture();
  const base = repo.commit('base', { 'a.ts': lines('a', 10) });
  repo.setMainline(base);
  repo.git('checkout', '--quiet', '-b', 'feature');
  return {
    repo,
    base,
    deps: {
      store: SqliteReviewStore.open(':memory:'),
      feedback: new RecordingFeedback(),
      clock: new ManualClock(),
      newId: () => crypto.randomUUID(),
      local: new TestRepository(nodeRunner, repo.dir),
    },
  };
};

beforeEach(() => {
  env = setup();
});

afterEach(() => {
  env.deps.store.close();
  env.repo.dispose();
});

/** The working tree against the mainline: what opens when nothing is asked for. */
const WORKTREE: TargetSpec = { target: { kind: 'worktree' } };
/** The working tree against HEAD: its uncommitted changes only. */
const UNCOMMITTED: TargetSpec = { base: 'HEAD', target: { kind: 'worktree' } };

const open = (spec: TargetSpec = WORKTREE) => ReviewSession.open(env.deps, spec);

/** Commits `from ..= to` of the branch: a branch at `to` against the parent of `from`. */
const commits = (from: string, to: string): TargetSpec => {
  env.repo.git('branch', '--force', `at-${to.slice(0, 7)}`, to);
  return { base: `${from}^`, target: { kind: 'branch', name: `at-${to.slice(0, 7)}` } };
};

const fileIndex = (session: ReviewSession, path: string): number => {
  const index = session.files.findIndex((file) => file.path === path);
  if (index === -1) {
    throw new Error(`no file ${path} in ${session.files.map((file) => file.path).join(', ')}`);
  }
  return index;
};

/** Finds a row by its kind and text. */
const at = (
  session: ReviewSession,
  path: string,
  kind: 'add' | 'del' | 'context',
  text: string,
) => {
  const file = fileIndex(session, path);
  const row =
    session.files[file]?.rows.findIndex(
      (candidate) => candidate.kind === kind && candidate.text === text,
    ) ?? -1;
  if (row === -1) {
    throw new Error(`no ${kind} row "${text}" in ${path}`);
  }
  return { file, row };
};

const isReviewedAt = (
  session: ReviewSession,
  path: string,
  kind: 'add' | 'del',
  text: string,
): boolean => {
  const { file, row } = at(session, path, kind, text);
  const key = session.files[file]?.rows[row]?.key;
  return key !== null && key !== undefined && session.reviewed.has(key);
};

/** Toggles one change line, as a click in the Web UI does. */
const click = async (session: ReviewSession, path: string, kind: 'add' | 'del', text: string) => {
  const { file, row } = at(session, path, kind, text);
  await session.mark(file, [{ first: row, last: row }], !isReviewedAt(session, path, kind, text));
};

const changes = (session: ReviewSession, path: string) =>
  session.files[fileIndex(session, path)]?.rows
    .filter((row) => row.kind !== 'context')
    .map((row) => `${row.kind === 'add' ? '+' : '-'}${row.text}`);

const reviewAll = async (session: ReviewSession) => {
  for (const [file, displayed] of session.files.entries()) {
    for (const [row, candidate] of displayed.rows.entries()) {
      if (candidate.key !== null && !session.reviewed.has(candidate.key)) {
        await session.mark(file, [{ first: row, last: row }], true);
      }
    }
  }
};

const replace = (source: string[], index: number, value: string): string[] =>
  source.map((line, current) => (current === index ? value : line));

describe('provided form', () => {
  test('REQ-APP-DISPLAY-DIFF: shows the changes as the source computes them', async () => {
    env.repo.commit('change', { 'a.ts': replace(lines('a', 10), 1, 'A2') });
    const session = await open();
    expect(changes(session, 'a.ts')).toEqual(['-a2', '+A2']);
  });
});

describe('generated files', () => {
  const generated = (session: ReviewSession) =>
    session.files.filter((_, index) => session.generated(index)).map((file) => file.path);

  test('REQ-APP-GENERATED: files marked linguist-generated on the new side are generated', async () => {
    env.repo.commit('generated', {
      '.gitattributes': ['gen/** linguist-generated', '*.lock linguist-generated=true'],
      'gen/a.ts': ['a'],
      'b.lock': ['b'],
      'c.ts': ['c'],
    });
    const session = await open();
    expect(generated(session)).toEqual(['b.lock', 'gen/a.ts']);
    // Generated files are checked like any other.
    await click(session, 'gen/a.ts', 'add', 'a');
    expect(isReviewedAt(session, 'gen/a.ts', 'add', 'a')).toBe(true);
  });

  test('REQ-APP-GENERATED, REQ-GIT-ATTRIBUTES: the attributes are those of the state under review', async () => {
    const one = env.repo.commit('one', { 'gen.ts': ['g'] });
    env.repo.write({ '.gitattributes': ['gen.ts linguist-generated'] });
    // The commit has no attributes, whatever the working tree says.
    expect(generated(await open(commits(one, one)))).toEqual([]);
    // The working tree's snapshot has them, uncommitted as they are.
    expect(generated(await open())).toEqual(['gen.ts']);
  });

  test('REQ-APP-GENERATED: a file is not generated when its attribute is unset or false', async () => {
    env.repo.commit('generated', {
      '.gitattributes': [
        '*.ts linguist-generated',
        'b.ts -linguist-generated',
        'c.ts linguist-generated=false',
      ],
      'a.ts': ['x'],
      'b.ts': ['b'],
      'c.ts': ['c'],
    });
    expect(generated(await open())).toEqual(['a.ts']);
  });
});

describe('review targets', () => {
  test('REQ-APP-TARGET-WORKTREE: shows the branch changes and uncommitted changes against the mainline', async () => {
    env.repo.commit('committed', { 'b.ts': ['b1'] });
    env.repo.write({ 'a.ts': replace(lines('a', 10), 2, 'A3') });
    const session = await open();
    expect(session.files.map((file) => file.path)).toEqual(['a.ts', 'b.ts']);
    expect(session.base).toEqual({ name: 'origin/main', commit: env.base });
    expect(session.target).toEqual({
      kind: 'worktree',
      worktree: env.repo.git('rev-parse', '--show-toplevel'),
      branch: 'feature',
      commit: env.repo.git('rev-parse', 'HEAD'),
      uncommitted: true,
      unpushed: false,
    });
  });

  test('REQ-APP-TARGET-WORKTREE: tells whether anything is uncommitted, as the working tree changes', async () => {
    env.repo.commit('committed', { 'b.ts': ['b1'], '.gitignore': ['ignored'] });
    const session = await open();
    const uncommitted = async () => {
      await session.refresh();
      return session.target.kind === 'worktree' && session.target.uncommitted;
    };
    expect(await uncommitted()).toBe(false);
    env.repo.write({ ignored: ['x'] });
    expect(await uncommitted()).toBe(false);
    env.repo.write({ 'untracked.ts': ['u1'] });
    expect(await uncommitted()).toBe(true);
    env.repo.git('add', 'untracked.ts');
    expect(await uncommitted()).toBe(true);
    env.repo.git('commit', '--quiet', '-m', 'add it');
    expect(await uncommitted()).toBe(false);
  });

  test('REQ-APP-BASE: shows the changes against a base given by name, such as HEAD', async () => {
    env.repo.commit('committed', { 'b.ts': ['b1'] });
    env.repo.write({ 'a.ts': replace(lines('a', 10), 2, 'A3') });
    const session = await open(UNCOMMITTED);
    expect(session.files.map((file) => file.path)).toEqual(['a.ts']);
    expect(changes(session, 'a.ts')).toEqual(['-a3', '+A3']);
    expect(session.base.name).toBe('HEAD');
  });

  test('REQ-APP-BASE-UNKNOWN: a base that matches several refs is an error, not the first of them', async () => {
    env.repo.commit('one', { 'b.ts': ['b1'] });
    // A tag fetched from a remote, named like a branch, would come first in git's order.
    env.repo.git('tag', 'feature', env.base);
    await expect(open({ base: 'feature', target: { kind: 'worktree' } })).rejects.toThrow(
      'the base feature matches several refs',
    );
    const named = await open({ base: 'tags/feature', target: { kind: 'worktree' } });
    expect(named.files.map((file) => file.path)).toEqual(['b.ts']);
  });

  test('REQ-APP-BASE-UNKNOWN: a base that is not a commit, or shares no history, is an error', async () => {
    await expect(open({ base: 'nothing', target: { kind: 'worktree' } })).rejects.toThrow(
      'the base nothing is not a commit',
    );
    env.repo.git('checkout', '--quiet', '--orphan', 'unrelated');
    env.repo.commit('unrelated', { 'u.ts': ['u'] });
    env.repo.git('checkout', '--quiet', 'feature');
    await expect(open({ base: 'unrelated', target: { kind: 'worktree' } })).rejects.toThrow(
      'has no common ancestor',
    );
  });

  test('REQ-APP-OBSERVE: what was loaded aside is shown only when the session was not refreshed since', async () => {
    const session = await open();
    env.repo.write({ 'b.ts': ['b1'] });
    const show = await session.load();
    expect(session.files).toEqual([]);
    expect(await show()).toBe(true);
    expect(session.files.map((file) => file.path)).toEqual(['b.ts']);

    const older = await session.load();
    env.repo.write({ 'c.ts': ['c1'] });
    await session.refresh();
    expect(await older()).toBe(false);
    expect(session.files.map((file) => file.path)).toEqual(['b.ts', 'c.ts']);
  });

  test('REQ-APP-UNPUSHED: tells of commits not pushed, until they are pushed', async () => {
    const remote = new GitFixture();
    try {
      env.repo.git('remote', 'add', 'origin', remote.dir);
      env.repo.commit('one', { 'b.ts': ['b1'] });
      const session = await open();
      const branch = await open({ target: { kind: 'branch', name: 'feature' } });
      /** Loads both again when they moved, and tells whether each has unpushed commits. */
      const unpushed = async () => {
        const told: boolean[] = [];
        for (const each of [session, branch]) {
          if (await each.moved()) {
            await each.refresh();
          }
          told.push(each.target.unpushed);
        }
        return told;
      };
      // Never pushed: there is no branch on the remote to tell from.
      expect(await unpushed()).toEqual([false, false]);
      // Pushed without an upstream, then with one.
      env.repo.git('push', '--quiet', 'origin', 'feature');
      expect(await unpushed()).toEqual([false, false]);
      env.repo.commit('two', { 'b.ts': ['b2'] });
      expect(await unpushed()).toEqual([true, true]);
      env.repo.git('push', '--quiet', '--set-upstream', 'origin', 'feature');
      expect(await unpushed()).toEqual([false, false]);
      // A commit amended after it was pushed is another one.
      env.repo.git('commit', '--quiet', '--amend', '-m', 'two, amended');
      expect(await unpushed()).toEqual([true, true]);
      const pushed = await open({ target: { kind: 'branch', name: 'origin/feature' } });
      expect(pushed.target.unpushed).toBe(false);
    } finally {
      remote.dispose();
    }
  });

  test('REQ-APP-PULL-REQUEST: finds the pull request by the names of the branches on the remote', async () => {
    const pr = (number: number, state: PullRequest['state']): PullRequest => ({
      number,
      title: `PR ${number}`,
      url: `https://github.com/o/r/pull/${number}`,
      state,
      commit: tip,
    });
    const tip = env.repo.commit('committed', { 'b.ts': ['b1'] });
    const asked: string[] = [];
    const pullRequests = {
      find: (head: string, base: string) => {
        asked.push(`${head}..${base}`);
        return Promise.resolve(
          head === 'pushed' && base === 'main'
            ? [pr(1, 'closed'), pr(3, 'open'), pr(2, 'open')]
            : [],
        );
      },
      branches: () => Promise.reject(new Error('not used')),
    };
    const find = async (spec: TargetSpec) => {
      const session = await open(spec);
      return pullRequestOf(env.deps.local, pullRequests, session.target, session.base.name);
    };
    env.repo.git('remote', 'add', 'origin', 'https://example.com/origin.git');
    env.repo.git('update-ref', 'refs/remotes/origin/pushed', tip);

    // A branch without an upstream goes by its own name.
    expect(await find(WORKTREE)).toBeNull();
    // The branch's upstream, against the mainline `origin/main`: the newest open one.
    env.repo.git('branch', '--quiet', '--set-upstream-to', 'origin/pushed');
    expect(await find(WORKTREE)).toEqual({ ...pr(3, 'open'), unpulled: false });
    expect(await find({ target: { kind: 'branch', name: 'origin/pushed' } })).toEqual({
      ...pr(3, 'open'),
      unpulled: false,
    });
    expect(asked).toEqual(['feature..main', 'pushed..main', 'pushed..main']);

    // None for a base that is not a branch, or a detached HEAD.
    expect(await find({ base: env.base, target: { kind: 'worktree' } })).toBeNull();
    env.repo.git('checkout', '--quiet', '--detach');
    expect(await find(WORKTREE)).toBeNull();
    expect(asked).toHaveLength(3);
  });

  test('REQ-APP-UNPULLED: tells of commits of the pull request the target does not have, until it has them', async () => {
    const tip = env.repo.commit('one', { 'b.ts': ['b1'] });
    env.repo.git('remote', 'add', 'origin', 'https://example.com/origin.git');
    let commit = tip;
    const pullRequests: PullRequests = {
      find: () => Promise.resolve([{ number: 1, title: 'T', url: 'u', state: 'open', commit }]),
      branches: () => Promise.reject(new Error('not used')),
    };
    const unpulled = async () => {
      const { target, base } = await open();
      return (await pullRequestOf(env.deps.local, pullRequests, target, base.name))?.unpulled;
    };
    expect(await unpulled()).toBe(false);
    env.repo.commit('two', { 'b.ts': ['b2'] });
    expect(await unpulled()).toBe(false);
    // Pushed by another: not fetched, then fetched, then pulled.
    commit = 'f'.repeat(40);
    expect(await unpulled()).toBe(true);
    commit = env.repo.commit('three', { 'b.ts': ['b3'] });
    env.repo.git('reset', '--quiet', '--hard', 'HEAD~1');
    expect(await unpulled()).toBe(true);
    env.repo.git('merge', '--quiet', '--ff-only', commit);
    expect(await unpulled()).toBe(false);
  });

  test('REQ-APP-TARGET-FROM-PR, REQ-APP-TARGET-FROM-PR-REMOTE, REQ-APP-TARGET-FROM-PR-UNKNOWN: takes the target and the base from a pull request', async () => {
    const pushed = env.repo.commit('pushed', { 'b.ts': ['b1'] });
    env.repo.git('remote', 'add', 'origin', 'https://example.com/origin.git');
    env.repo.git('update-ref', 'refs/remotes/origin/feature', pushed);
    const tip = env.repo.commit('not pushed', { 'c.ts': ['c1'] });
    env.repo.write({ 'd.ts': ['d1'] });
    let commit = pushed;
    const pullRequests: PullRequests = {
      find: () => Promise.reject(new Error('not used')),
      branches: () => Promise.resolve({ head: 'feature', base: 'main', commit, fromFork: false }),
    };
    const from = (remote: boolean) => targetOfPullRequest(env.deps.local, pullRequests, 1, remote);
    const shown = async (remote: boolean) => {
      const session = await open((await from(remote)).spec);
      expect(session.base.name).toBe('origin/main');
      return [session.target, session.files.map((file) => file.path)];
    };
    // Checked out: the working tree, then as on the remote.
    expect((await from(false)).worktree).toBe(await env.deps.local.root());
    expect(await shown(false)).toMatchObject([
      { kind: 'worktree', branch: 'feature' },
      ['b.ts', 'c.ts', 'd.ts'],
    ]);
    expect(await shown(true)).toMatchObject([{ branch: 'origin/feature' }, ['b.ts']]);
    // Checked out nowhere: the tip of the local branch.
    env.repo.git('checkout', '--quiet', '--detach');
    expect(await shown(false)).toMatchObject([
      { kind: 'branch', branch: 'feature', commit: tip },
      ['b.ts', 'c.ts'],
    ]);
    // Nothing local; then nothing fetched of the last commit.
    env.repo.git('branch', '--quiet', '-D', 'feature');
    await expect(from(false)).rejects.toThrow('no local branch');
    commit = 'f'.repeat(40);
    await expect(from(true)).rejects.toThrow('run git fetch');
  });

  test('REQ-APP-TARGET-BRANCH: shows a local or remote-tracking branch up to its tip, without the uncommitted changes', async () => {
    const tip = env.repo.commit('committed', { 'b.ts': ['b1'] });
    env.repo.write({ 'a.ts': replace(lines('a', 10), 2, 'A3') });
    env.repo.git('update-ref', 'refs/remotes/origin/feature', tip);
    for (const name of ['feature', 'origin/feature']) {
      const session = await open({ target: { kind: 'branch', name } });
      expect(session.files.map((file) => file.path)).toEqual(['b.ts']);
      expect(session.target).toMatchObject({ kind: 'branch', branch: name, commit: tip });
    }
  });

  test('REQ-APP-TARGET-BRANCH: a commit range of the branch is a branch at its end against the parent of its start', async () => {
    const one = env.repo.commit('one', { 'a.ts': replace(lines('a', 10), 0, 'A1') });
    const two = env.repo.commit('two', { 'b.ts': ['b1'] });
    const single = await open(commits(two, two));
    expect(single.files.map((file) => file.path)).toEqual(['b.ts']);
    const both = await open(commits(one, two));
    expect(both.files.map((file) => file.path)).toEqual(['a.ts', 'b.ts']);
    expect(changes(both, 'a.ts')).toEqual(['-a1', '+A1']);
  });

  test('REQ-APP-TARGET-UNKNOWN: a branch name that is missing, ambiguous or not a branch is an error', async () => {
    const tip = env.repo.commit('committed', { 'b.ts': ['b1'] });
    env.repo.git('update-ref', 'refs/remotes/origin/feature', tip);
    env.repo.git('branch', 'origin/feature', tip);
    env.repo.git('tag', 'v1', tip);
    const branch = (name: string) => open({ target: { kind: 'branch', name } });
    await expect(branch('nothing')).rejects.toThrow('nothing is not a branch');
    await expect(branch('origin/feature')).rejects.toThrow('is ambiguous');
    await expect(branch(tip)).rejects.toThrow(`${tip} is not a branch`);
    await expect(branch('v1')).rejects.toThrow('v1 is not a branch, but refs/tags/v1');
    // Named in full, the ambiguous name is a branch again.
    expect((await branch('remotes/origin/feature')).target).toMatchObject({
      ref: 'refs/remotes/origin/feature',
    });
  });

  test('REQ-APP-REF-RELOAD: a base and a branch given by name follow their refs on refresh', async () => {
    env.repo.git('branch', 'target', env.repo.commit('one', { 'b.ts': ['b1'] }));
    const session = await open({ base: 'origin/main', target: { kind: 'branch', name: 'target' } });
    expect(session.files.map((file) => file.path)).toEqual(['b.ts']);
    env.repo.git('branch', '--force', 'target', env.repo.commit('two', { 'c.ts': ['c1'] }));
    env.repo.git('update-ref', 'refs/remotes/origin/main', env.repo.git('rev-parse', 'HEAD~1'));
    await session.refresh();
    expect(session.files.map((file) => file.path)).toEqual(['c.ts']);
  });

  test('REQ-GIT-UNTRACKED: includes untracked files', async () => {
    env.repo.write({ 'new.ts': ['n1', 'n2'] });
    const session = await open(UNCOMMITTED);
    expect(changes(session, 'new.ts')).toEqual(['+n1', '+n2']);
  });

  test('REQ-GIT-TRACKED-IGNORED: shows a committed file that .gitignore matches among the changes', async () => {
    env.repo.setMainline(env.repo.commit('ignore dist', { '.gitignore': ['dist/'] }));
    env.repo.write({ 'dist/evil.js': ['evil'] });
    env.repo.git('add', '--force', 'dist/evil.js');
    env.repo.commit('add an ignored file');
    expect(changes(await open(), 'dist/evil.js')).toEqual(['+evil']);
    expect((await open(UNCOMMITTED)).files).toEqual([]);
  });
});

describe('line review', () => {
  test('REQ-APP-MARK: marks and clears a change line and keeps it across sessions', async () => {
    env.repo.commit('change', { 'a.ts': replace(lines('a', 10), 1, 'A2') });
    const session = await open();
    await click(session, 'a.ts', 'add', 'A2');
    expect(isReviewedAt(session, 'a.ts', 'add', 'A2')).toBe(true);
    expect(isReviewedAt(await open(), 'a.ts', 'add', 'A2')).toBe(true);
    await click(session, 'a.ts', 'add', 'A2');
    expect(isReviewedAt(await open(), 'a.ts', 'add', 'A2')).toBe(false);
  });

  test('REQ-APP-UNTRACKABLE: lines that cannot be tracked cannot be checked', async () => {
    const one = env.repo.commit('change', { 'a.ts': replace(lines('a', 10), 1, 'A2') });
    env.repo.commit('more', { 'b.ts': ['b1'] });
    env.deps.local.unknownDiffs.add(`${env.base}..${one}`);
    const session = await open();
    const { file, row } = at(session, 'a.ts', 'add', 'A2');
    expect(session.files[file]?.rows[row]?.trackable).toBe(false);
    await session.mark(file, [{ first: row, last: row }], true);
    expect(session.reviewed.size).toBe(0);
    // The deleted line comes from the merge base, which needs no unknown edge, so it stays trackable.
    expect(session.progress(file)).toEqual({ reviewed: 0, total: 1, untrackable: 1 });
  });
});

describe('ranges', () => {
  beforeEach(() => {
    env.repo.commit('change', {
      'a.ts': ['x1', 'x2', 'x3', 'x4', ...lines('a', 10)],
      'b.ts': ['b1'],
    });
  });

  const states = (session: ReviewSession, texts: readonly string[]) =>
    texts.map((text) => isReviewedAt(session, 'a.ts', 'add', text));

  test('REQ-APP-MARK: marks and clears every change line of a range of a file', async () => {
    const session = await open();
    const file = fileIndex(session, 'a.ts');
    const first = at(session, 'a.ts', 'add', 'x1').row;
    const third = at(session, 'a.ts', 'add', 'x3').row;
    await session.mark(file, [{ first, last: third }], true);
    expect(states(session, ['x1', 'x2', 'x3', 'x4'])).toEqual([true, true, true, false]);
    await session.mark(file, [{ first: first + 1, last: third }], false);
    expect(states(session, ['x1', 'x2', 'x3'])).toEqual([true, false, false]);
    expect(isReviewedAt(session, 'b.ts', 'add', 'b1')).toBe(false);
    expect(states(await open(), ['x1', 'x2', 'x3'])).toEqual([true, false, false]);
  });

  test('REQ-APP-MARK: rejects a range outside the file', async () => {
    const session = await open();
    const file = fileIndex(session, 'b.ts');
    await expect(session.mark(file, [{ first: 0, last: 99 }], true)).rejects.toThrow();
  });
});

describe('hunks and progress', () => {
  beforeEach(() => {
    env.repo.git('checkout', '--quiet', 'main');
    env.repo.setMainline(env.repo.commit('longer file', { 'a.ts': lines('a', 20) }));
    env.repo.git('checkout', '--quiet', 'feature');
    env.repo.git('merge', '--quiet', '--ff-only', 'main');
    env.repo.commit('two hunks', { 'a.ts': replace(replace(lines('a', 20), 1, 'A2'), 17, 'A18') });
  });

  test('REQ-APP-FILE-PROGRESS: counts reviewed change lines of a file', async () => {
    const session = await open();
    await click(session, 'a.ts', 'add', 'A2');
    expect(session.progress(fileIndex(session, 'a.ts'))).toEqual({
      reviewed: 1,
      total: 4,
      untrackable: 0,
    });
  });
});

describe('updates of the diff', () => {
  test('REQ-APP-UPDATE-CHANGED: a rewritten line becomes unreviewed', async () => {
    env.repo.commit('add', { 'a.ts': [...lines('a', 10), 'n1', 'n2'] });
    await reviewAll(await open());
    env.repo.commit('edit', { 'a.ts': [...lines('a', 10), 'n1', 'N2'] });
    const session = await open();
    expect(isReviewedAt(session, 'a.ts', 'add', 'n1')).toBe(true);
    expect(isReviewedAt(session, 'a.ts', 'add', 'N2')).toBe(false);
  });

  test('REQ-APP-UPDATE-UNCHANGED: untouched lines stay reviewed when their line numbers shift', async () => {
    env.repo.commit('add', { 'a.ts': [...lines('a', 10), 'n1', 'n2'] });
    await reviewAll(await open());
    env.repo.commit('insert above', { 'a.ts': ['top', ...lines('a', 10), 'n1', 'n2'] });
    const session = await open();
    expect(isReviewedAt(session, 'a.ts', 'add', 'n1')).toBe(true);
    expect(isReviewedAt(session, 'a.ts', 'add', 'n2')).toBe(true);
    expect(isReviewedAt(session, 'a.ts', 'add', 'top')).toBe(false);
  });

  test('REQ-GIT-RENAME, REQ-APP-UPDATE-RENAME: a renamed file shows only its changed lines, which stay reviewed', async () => {
    env.repo.commit('add', { 'a.ts': [...lines('a', 10), 'n1', 'n2'] });
    await reviewAll(await open());
    env.repo.git('mv', 'a.ts', 'b.ts');
    env.repo.commit('rename', {});
    const session = await open();
    expect(session.files.map((file) => [file.path, file.status])).toEqual([['b.ts', 'renamed']]);
    expect(changes(session, 'b.ts')).toEqual(['+n1', '+n2']);
    expect(isReviewedAt(session, 'b.ts', 'add', 'n1')).toBe(true);
    expect(isReviewedAt(session, 'b.ts', 'add', 'n2')).toBe(true);
  });

  test('REQ-APP-UPDATE-RENAME: a line edited along with the rename becomes unreviewed', async () => {
    env.repo.commit('add', { 'a.ts': [...lines('a', 10), 'n1', 'n2'] });
    await reviewAll(await open());
    env.repo.git('mv', 'a.ts', 'b.ts');
    env.repo.commit('rename and edit', { 'b.ts': [...lines('a', 10), 'n1', 'N2'] });
    const session = await open();
    expect(isReviewedAt(session, 'b.ts', 'add', 'n1')).toBe(true);
    expect(isReviewedAt(session, 'b.ts', 'add', 'N2')).toBe(false);
  });

  test('REQ-GIT-RENAME, REQ-APP-UPDATE-RENAME: an uncommitted rename keeps the reviewed lines', async () => {
    env.repo.commit('add', { 'a.ts': [...lines('a', 10), 'n1', 'n2'] });
    await reviewAll(await open());
    env.repo.git('mv', 'a.ts', 'b.ts');
    const session = await open();
    expect(session.files.map((file) => [file.path, file.status])).toEqual([['b.ts', 'renamed']]);
    expect(isReviewedAt(session, 'b.ts', 'add', 'n1')).toBe(true);
  });

  test('REQ-APP-UPDATE-SAME-CONTENT: a line removed and added again with the same content becomes unreviewed', async () => {
    env.repo.commit('add', { 'a.ts': [...lines('a', 10), 'x'] });
    await reviewAll(await open());
    env.repo.commit('remove', { 'a.ts': lines('a', 10) });
    env.repo.commit('add again', { 'a.ts': [...lines('a', 10), 'x'] });
    expect(isReviewedAt(await open(), 'a.ts', 'add', 'x')).toBe(false);
  });

  test('REQ-APP-UPDATE-SAME-CONTENT: lines with the same content are told apart', async () => {
    env.repo.commit('add', { 'a.ts': [...lines('a', 10), 'dup', 'dup'] });
    await click(await open(), 'a.ts', 'add', 'dup');
    env.repo.commit('insert above', { 'a.ts': ['top', ...lines('a', 10), 'dup', 'dup'] });
    const session = await open();
    const keys = session.files[fileIndex(session, 'a.ts')]?.rows
      .filter((row) => row.kind === 'add' && row.text === 'dup')
      .map((row) => row.key);
    expect(keys?.map((key) => key !== null && session.reviewed.has(key))).toEqual([true, false]);
  });

  test('REQ-APP-UPDATE-BASE-MERGE: merging the mainline keeps the branch lines reviewed', async () => {
    env.repo.commit('feature', {
      'a.ts': replace(lines('a', 10), 1, 'A2').filter((line) => line !== 'a5'),
    });
    await reviewAll(await open());
    env.repo.git('checkout', '--quiet', 'main');
    const mainTip = env.repo.commit('main moves', {
      'c.ts': ['c1'],
      'a.ts': replace(lines('a', 10), 8, 'A9'),
    });
    env.repo.setMainline(mainTip);
    env.repo.git('checkout', '--quiet', 'feature');
    env.repo.git('merge', '--quiet', '--no-edit', 'main');
    const session = await open();
    expect(changes(session, 'a.ts')).toEqual(['-a2', '+A2', '-a5']);
    expect(isReviewedAt(session, 'a.ts', 'add', 'A2')).toBe(true);
    expect(isReviewedAt(session, 'a.ts', 'del', 'a2')).toBe(true);
    expect(isReviewedAt(session, 'a.ts', 'del', 'a5')).toBe(true);
  });

  test('REQ-APP-UPDATE-CONFLICT: lines of a conflict resolution start unreviewed and can be checked', async () => {
    env.repo.commit('feature', { 'a.ts': replace(replace(lines('a', 10), 2, 'feature'), 8, 'F9') });
    await reviewAll(await open());
    env.repo.git('checkout', '--quiet', 'main');
    const mainTip = env.repo.commit('main', { 'a.ts': replace(lines('a', 10), 2, 'main') });
    env.repo.setMainline(mainTip);
    env.repo.git('checkout', '--quiet', 'feature');
    expect(() => env.repo.git('merge', '--quiet', '--no-edit', 'main')).toThrow();
    env.repo.write({ 'a.ts': replace(replace(lines('a', 10), 2, 'resolved'), 8, 'F9') });
    env.repo.git('add', 'a.ts');
    env.repo.git('commit', '--quiet', '--no-edit');
    const session = await open();
    expect(changes(session, 'a.ts')).toEqual(['-main', '+resolved', '-a9', '+F9']);
    expect(isReviewedAt(session, 'a.ts', 'del', 'main')).toBe(false);
    expect(isReviewedAt(session, 'a.ts', 'add', 'resolved')).toBe(false);
    expect(isReviewedAt(session, 'a.ts', 'add', 'F9')).toBe(true);
    await click(session, 'a.ts', 'add', 'resolved');
    expect(isReviewedAt(session, 'a.ts', 'add', 'resolved')).toBe(true);
  });

  test('REQ-APP-UPDATE-LOCAL-TO-COMMIT: lines reviewed as uncommitted changes stay reviewed after commit', async () => {
    env.repo.write({ 'a.ts': replace(lines('a', 10), 3, 'A4'), 'new.ts': ['n1'] });
    await reviewAll(await open(UNCOMMITTED));
    env.repo.commit('commit the reviewed changes');
    const session = await open();
    expect(isReviewedAt(session, 'a.ts', 'add', 'A4')).toBe(true);
    expect(isReviewedAt(session, 'a.ts', 'del', 'a4')).toBe(true);
    expect(isReviewedAt(session, 'new.ts', 'add', 'n1')).toBe(true);
  });

  test('REQ-APP-UPDATE-LOCAL-TO-COMMIT: lines edited after the review become unreviewed', async () => {
    env.repo.write({ 'a.ts': replace(lines('a', 10), 3, 'A4'), 'new.ts': ['n1', 'n2'] });
    await reviewAll(await open(UNCOMMITTED));
    env.repo.commit('commit with an extra edit', { 'new.ts': ['n1', 'N2'] });
    const session = await open();
    expect(isReviewedAt(session, 'new.ts', 'add', 'n1')).toBe(true);
    expect(isReviewedAt(session, 'new.ts', 'add', 'N2')).toBe(false);
  });

  test('REQ-APP-UPDATE-REWRITE: amended commits are not carried over', async () => {
    env.repo.commit('change', { 'a.ts': replace(lines('a', 10), 1, 'A2') });
    await reviewAll(await open());
    env.repo.git('commit', '--quiet', '--amend', '-m', 'reworded');
    const session = await open();
    expect(isReviewedAt(session, 'a.ts', 'add', 'A2')).toBe(false);
  });

  test('REQ-APP-UPDATE-UNCHANGED: uncommitted lines stay reviewed when other lines are edited', async () => {
    env.repo.write({ 'a.ts': ['x1', ...lines('a', 10), 'x2'] });
    const first = await open(UNCOMMITTED);
    await click(first, 'a.ts', 'add', 'x2');
    env.repo.write({ 'a.ts': ['X1', ...lines('a', 10), 'x2'] });
    await first.refresh();
    expect(isReviewedAt(first, 'a.ts', 'add', 'x2')).toBe(true);
    expect(isReviewedAt(first, 'a.ts', 'add', 'X1')).toBe(false);
  });
});

describe('sharing review state', () => {
  test('REQ-APP-SHARE-RANGE: a review of a commit range is shared with the working tree', async () => {
    const one = env.repo.commit('one', { 'a.ts': replace(lines('a', 10), 1, 'A2') });
    env.repo.commit('two', { 'b.ts': ['b1'] });
    await reviewAll(await open(commits(one, one)));
    const all = await open();
    expect(isReviewedAt(all, 'a.ts', 'add', 'A2')).toBe(true);
    expect(isReviewedAt(all, 'a.ts', 'del', 'a2')).toBe(true);
    expect(isReviewedAt(all, 'b.ts', 'add', 'b1')).toBe(false);
  });

  test('REQ-APP-SHARE-RANGE: a review is shared between a remote-tracking branch, the local branch and its working tree', async () => {
    const tip = env.repo.commit('one', { 'a.ts': replace(lines('a', 10), 1, 'A2') });
    env.repo.git('update-ref', 'refs/remotes/origin/feature', tip);
    await reviewAll(await open({ target: { kind: 'branch', name: 'origin/feature' } }));
    const local = await open({ target: { kind: 'branch', name: 'feature' } });
    expect(isReviewedAt(local, 'a.ts', 'add', 'A2')).toBe(true);
    expect(isReviewedAt(await open(), 'a.ts', 'del', 'a2')).toBe(true);
  });
});

describe('comments', () => {
  beforeEach(() => {
    env.repo.commit('change', { 'a.ts': replace(replace(lines('a', 10), 1, 'A2'), 2, 'A3') });
  });

  const comment = async (session: ReviewSession, body: string, pending = false) => {
    const first = at(session, 'a.ts', 'del', 'a2');
    const last = at(session, 'a.ts', 'add', 'A3');
    return session.addComment(first.file, first.row, last.row, body, pending);
  };

  /** The first line of what each message sent says, after its marker. */
  const sentHeads = () => env.deps.feedback.sent.map((text) => text.split('\n').at(-1));

  test('REQ-APP-COMMENT-PENDING: a pending comment and reply are kept, not sent, until all are sent in the order written', async () => {
    const session = await open();
    const id = await comment(session, 'first, kept', true);
    env.deps.clock.time += 1000;
    await session.reply(id, 'user', 'a reply, kept', null, true);
    env.deps.clock.time += 1000;
    await comment(session, 'second, kept', true);
    expect(env.deps.feedback.sent).toEqual([]);
    const reopened = await open();
    expect(
      reopened.comments.map((shown) => [shown.pending, shown.replies.map((r) => r.pending)]),
    ).toEqual([
      [true, [true]],
      [true, []],
    ]);

    expect(await reopened.sendPending()).toBe(3);
    expect(sentHeads()).toEqual(['first, kept', 'a reply, kept', 'second, kept']);
    expect((await open()).comments.map((shown) => shown.pending)).toEqual([false, false]);
    expect(await reopened.sendPending()).toBe(0);
    expect(env.deps.feedback.sent).toHaveLength(3);
  });

  test('REQ-APP-COMMENT-PENDING: what is sent of a thread goes after what of it was written before and kept', async () => {
    const session = await open();
    const id = await comment(session, 'kept', true);
    env.deps.clock.time += 1000;
    await session.reply(id, 'user', 'first reply, kept', null, true);
    env.deps.clock.time += 1000;
    await session.reply(id, 'user', 'second reply, kept', null, true);
    const [first] = session.comments[0]?.replies ?? [];

    // Sending one reply sends the comment and the replies before it, not those after.
    expect(await session.sendPending({ id, at: first?.at ?? -1 })).toBe(2);
    expect(sentHeads()).toEqual(['kept', 'first reply, kept']);

    // A reply sent at once goes after what of the thread is still kept.
    env.deps.clock.time += 1000;
    await session.reply(id, 'user', 'at once');
    expect(sentHeads()).toEqual(['kept', 'first reply, kept', 'second reply, kept', 'at once']);
    expect(session.comments[0]?.replies.some((reply) => reply.pending === true)).toBe(false);

    await expect(session.sendPending({ id: 'missing' })).rejects.toThrow(CommentNotFoundError);
  });

  test('REQ-APP-COMMENT-RANGE: a comment can be added on any range of rows', async () => {
    const session = await open();
    await comment(session, 'Why rename these?');
    expect(session.comments).toMatchObject([
      { body: 'Why rename these?', resolved: false, location: { kind: 'current', path: 'a.ts' } },
    ]);
  });

  test('REQ-APP-COMMENT-SEND: each comment is sent on its own as soon as it is written', async () => {
    const session = await open();
    await comment(session, 'first');
    expect(env.deps.feedback.sent).toHaveLength(1);
    expect(env.deps.feedback.sent[0]).toContain('first');
    await comment(session, 'second');
    expect(env.deps.feedback.sent).toHaveLength(2);
    expect(env.deps.feedback.sent[1]).toContain('second');
    expect(env.deps.feedback.sent[1]).not.toContain('first');
  });

  test("REQ-APP-COMMENT-FORMAT: on the session's own working tree, the message names the file, the lines and the ID, with the signed excerpt and the comment, and nothing of the target", async () => {
    const root = env.repo.git('rev-parse', '--show-toplevel');
    const session = await open({ ...WORKTREE, home: root });
    const id = await comment(session, 'Why rename these?');
    const message = env.deps.feedback.sent[0] ?? '';
    expect(message.split('\n').slice(1)).toEqual([
      `In \`a.ts\` at lines 2-3 (Stetline comment ${id}):`,
      '```diff',
      '-a2',
      '-a3',
      '+A2',
      '+A3',
      '```',
      'Why rename these?',
    ]);
    expect(message).not.toContain(root);
  });

  test("REQ-APP-COMMENT-FORMAT: on a working tree that is not known to be the session's, the message names it and its branch", async () => {
    const root = env.repo.git('rev-parse', '--show-toplevel');
    for (const spec of [WORKTREE, { ...WORKTREE, home: '/elsewhere' }]) {
      const session = await open(spec);
      const id = await comment(session, 'Why rename these?');
      expect(env.deps.feedback.sent.at(-1)?.split('\n')[1]).toBe(
        `In \`a.ts\` at lines 2-3 (Stetline comment ${id}), in the working tree ${root} on branch feature:`,
      );
    }
  });

  test('REQ-APP-COMMENT-FORMAT: on a branch, the message names the branch and its tip, and the repository when it is not the session’s', async () => {
    const root = env.repo.git('rev-parse', '--show-toplevel');
    const head = env.repo.git('rev-parse', 'HEAD');
    const branch = `at-${head.slice(0, 7)}`;
    const session = await open({ ...commits(head, head), home: root });
    const id = await comment(session, 'Why rename these?');
    expect(env.deps.feedback.sent[0]?.split('\n')[1]).toBe(
      `In \`a.ts\` at lines 2-3 (Stetline comment ${id}), on branch ${branch} at ${head.slice(0, 12)}:`,
    );
    await session.reply(id, 'user', 'Keep them.');
    expect(env.deps.feedback.sent[1]?.split('\n')[1]).toBe(
      `Reply to Stetline comment ${id} in \`a.ts\` at lines 2-3, on branch ${branch} at ${head.slice(0, 12)}:`,
    );
    const elsewhere = await open(commits(head, head));
    const other = await comment(elsewhere, 'And here?');
    expect(env.deps.feedback.sent.at(-1)?.split('\n')[1]).toBe(
      `In \`a.ts\` at lines 2-3 (Stetline comment ${other}), on branch ${branch} at ${head.slice(0, 12)} of the repository ${root}:`,
    );
  });

  test('REQ-APP-COMMENT-MARKER: a comment and a reply start with a marker, then a line naming them, then what the reviewer wrote', async () => {
    const session = await open();
    const id = await comment(session, 'Why rename these?\nThey were fine.');
    await session.reply(id, 'user', 'Keep A3 renamed.');
    const parts = (message: string | undefined) => {
      const [first = '', , ...rest] = (message ?? '').split('\n');
      const json = /^<!-- stetline-feedback (.*) -->$/.exec(first)?.[1] ?? 'null';
      return { marker: JSON.parse(json), after: rest.join('\n') };
    };
    const sent = parts(env.deps.feedback.sent[0]);
    expect(sent.marker).toEqual({
      kind: 'comment',
      id,
      path: 'a.ts',
      newLines: [2, 3],
      oldLines: [2, 3],
      summary: 'Why rename these?',
    });
    expect(sent.after).toBe(
      ['```diff', '-a2', '-a3', '+A2', '+A3', '```', 'Why rename these?', 'They were fine.'].join(
        '\n',
      ),
    );
    const replied = parts(env.deps.feedback.sent[1]);
    expect(replied.marker).toMatchObject({ kind: 'reply', id, summary: 'Keep A3 renamed.' });
    expect(replied.after).toBe(
      ['> Why rename these?', '> They were fine.', '', 'Keep A3 renamed.'].join('\n'),
    );
  });

  test("REQ-APP-COMMENT-THREAD: the agent and the reviewer reply to a comment, and only the reviewer's replies are sent", async () => {
    const session = await open();
    const id = await comment(session, 'Why rename these?');
    await session.reply(id, 'agent', 'Renamed them back.');
    await session.reply(id, 'user', 'Keep A3 renamed.');
    expect(session.comments[0]?.replies).toMatchObject([
      { author: 'agent', body: 'Renamed them back.' },
      { author: 'user', body: 'Keep A3 renamed.' },
    ]);
    expect(env.deps.feedback.sent).toHaveLength(2);
    expect(env.deps.feedback.sent[1]).toContain(`Reply to Stetline comment ${id} `);
    expect(env.deps.feedback.sent[1]).toContain('> Why rename these?');
    expect(env.deps.feedback.sent[1]).toContain('Keep A3 renamed.');
    expect((await open()).comments[0]?.replies).toHaveLength(2);
  });

  test('REQ-APP-COMMENT-THREAD: a reply from another session reaches a comment this one did not load', async () => {
    const session = await open();
    const id = await comment(await open(), 'written elsewhere');
    await session.reply(id, 'agent', 'done');
    expect(session.comments.map((shown) => shown.replies.length)).toEqual([1]);
    await expect(session.reply('missing', 'agent', 'x')).rejects.toThrow(CommentNotFoundError);
  });

  test('REQ-APP-COMMENT-RESOLVE: the reviewer resolves a comment and opens it again; replies do not resolve it', async () => {
    const session = await open();
    const id = await comment(session, 'fix');
    await session.reply(id, 'agent', 'Fixed.');
    expect(session.comments[0]?.resolved).toBe(false);
    await session.resolve(id, true);
    expect((await open()).comments[0]?.resolved).toBe(true);
    await session.resolve(id, false);
    expect((await open()).comments[0]?.resolved).toBe(false);
  });

  test("REQ-APP-COMMENT-READ: a thread with the agent's replies is unread until read up to them, and stays read on opening again", async () => {
    const session = await open();
    const id = await comment(session, 'fix');
    // The reviewer's own comment is not unread.
    expect(session.comments.map((shown) => shown.unread)).toEqual([false]);
    await session.reply(id, 'agent', 'Fixed.');
    const shownAt = session.comments[0]?.replies.at(-1)?.at ?? 0;
    expect(session.comments.map((shown) => shown.unread)).toEqual([true]);
    // A reply that arrives after what was shown stays unread once that is read.
    env.deps.clock.time += 1000;
    await session.reply(id, 'agent', 'And tested.');
    await session.markRead([{ id, upTo: shownAt }]);
    expect(session.comments.map((shown) => shown.unread)).toEqual([true]);
    await session.markRead([{ id, upTo: shownAt + 1000 }]);
    expect(session.comments.map((shown) => shown.unread)).toEqual([false]);
    expect((await open()).comments.map((shown) => shown.unread)).toEqual([false]);
    // A comment deleted meanwhile is left out.
    await session.markRead([{ id: 'missing', upTo: shownAt }]);
  });

  test("REQ-APP-COMMENT-READ: a read goes no further than the agent's last reply, so a later one is unread", async () => {
    const session = await open();
    const id = await comment(session, 'fix');
    await session.reply(id, 'agent', 'Fixed.');
    await session.markRead([{ id, upTo: Number.MAX_SAFE_INTEGER }]);
    expect(session.comments.map((shown) => shown.unread)).toEqual([false]);
    env.deps.clock.time += 1000;
    await session.reply(id, 'agent', 'And tested.');
    expect(session.comments.map((shown) => shown.unread)).toEqual([true]);
  });

  test("REQ-APP-COMMENT-READ: replying to or resolving a thread reads the agent's replies it showed, not later ones", async () => {
    const session = await open();
    const replied = await comment(session, 'first');
    const resolved = await comment(session, 'second');
    await session.reply(replied, 'agent', 'Done.');
    await session.reply(resolved, 'agent', 'Done.');
    const shownAt = env.deps.clock.time;
    expect(session.comments.map((shown) => shown.unread)).toEqual([true, true]);
    await session.reply(replied, 'user', 'Thanks.', shownAt);
    await session.resolve(resolved, true, shownAt);
    expect((await open()).comments.map((shown) => shown.unread)).toEqual([false, false]);

    // A reply that arrived after what the Web UI showed stays unread.
    env.deps.clock.time += 1000;
    await session.reply(replied, 'agent', 'One more.');
    await session.reply(resolved, 'agent', 'One more.');
    await session.reply(replied, 'user', 'Ok.', shownAt);
    await session.resolve(resolved, true, shownAt);
    expect((await open()).comments.map((shown) => shown.unread)).toEqual([true, true]);
    // Replying without reading reads nothing.
    await session.reply(replied, 'user', 'Later.');
    expect((await open()).comments.map((shown) => shown.unread)).toEqual([true, true]);
  });

  test('REQ-APP-COMMENT-ANCHOR: a comment stays on its lines when other lines change', async () => {
    const session = await open();
    await comment(session, 'keep');
    env.repo.commit('insert above', {
      'a.ts': ['top', ...replace(replace(lines('a', 10), 1, 'A2'), 2, 'A3')],
    });
    const reopened = await open();
    const location = reopened.comments[0]?.location;
    expect(location).toMatchObject({ kind: 'current', path: 'a.ts' });
    if (location?.kind === 'current') {
      expect(reopened.files[fileIndex(reopened, 'a.ts')]?.rows[location.firstRow]?.text).toBe('a2');
    }
  });

  test('REQ-APP-COMMENT-OUTDATED: a comment whose lines were rewritten is outdated', async () => {
    const session = await open();
    await comment(session, 'rewrite');
    env.repo.commit('rewrite', { 'a.ts': replace(replace(lines('a', 10), 1, 'A2'), 2, 'B3') });
    expect((await open()).comments[0]?.location).toEqual({ kind: 'outdated' });
  });

  test('REQ-APP-COMMENT-OUTDATED: an outdated comment can still be replied to and resolved', async () => {
    const session = await open();
    const id = await comment(session, 'rewrite');
    env.repo.commit('rewrite', { 'a.ts': replace(replace(lines('a', 10), 1, 'A2'), 2, 'B3') });
    const reopened = await open();
    await reopened.reply(id, 'agent', 'Rewrote it.');
    await reopened.resolve(id, true);
    expect((await open()).comments[0]).toMatchObject({
      location: { kind: 'outdated' },
      resolved: true,
      replies: [{ author: 'agent', body: 'Rewrote it.' }],
    });
  });

  test('REQ-APP-COMMENT-DELETE: any comment, outdated or resolved, can be deleted with its replies', async () => {
    const session = await open();
    const id = await comment(session, 'delete me');
    await session.reply(id, 'agent', 'ok');
    await session.resolve(id, true);
    env.repo.commit('rewrite', { 'a.ts': replace(replace(lines('a', 10), 1, 'A2'), 2, 'B3') });
    const reopened = await open();
    expect(reopened.comments[0]).toMatchObject({ location: { kind: 'outdated' } });
    await reopened.deleteComment(id);
    expect(reopened.comments).toEqual([]);
    expect((await open()).comments).toEqual([]);
  });

  test("REQ-APP-COMMENT-DELETE: the reviewer's own reply can be deleted on its own, the agent's cannot", async () => {
    const session = await open();
    const id = await comment(session, 'thread');
    await session.reply(id, 'user', 'mine');
    // A reply is told apart by when it was written.
    env.deps.clock.time += 1000;
    await session.reply(id, 'agent', 'theirs');
    const [mine, theirs] = session.comments[0]?.replies ?? [];
    await session.deleteReply(id, theirs?.at ?? -1);
    expect(session.comments[0]?.replies.map((reply) => reply.body)).toEqual(['mine', 'theirs']);
    await session.deleteReply(id, mine?.at ?? -1);
    expect((await open()).comments[0]?.replies.map((reply) => reply.body)).toEqual(['theirs']);
  });

  test('REQ-APP-WORKSPACE, REQ-APP-COMMENT-WORKSPACE: comments belong to the branch they were written on', async () => {
    await comment(await open(), 'on feature');
    env.repo.git('checkout', '--quiet', '-b', 'other', env.base);
    expect((await open()).comments).toEqual([]);
    env.repo.git('checkout', '--quiet', 'feature');
    expect((await open()).comments.map((shown) => shown.body)).toEqual(['on feature']);
  });

  test('REQ-APP-COMMENT-WORKSPACE: comments on a working tree show on its branch, and those on a branch in its working tree', async () => {
    await comment(await open(), 'in the working tree');
    const branch = await open({ target: { kind: 'branch', name: 'feature' } });
    expect(branch.comments.map((shown) => shown.body)).toEqual(['in the working tree']);
    const { file, row } = at(branch, 'a.ts', 'add', 'A2');
    await branch.addComment(file, row, row, 'on the branch');
    expect((await open()).comments.map((shown) => shown.body)).toEqual([
      'in the working tree',
      'on the branch',
    ]);
    // A remote-tracking branch is another workspace.
    env.repo.git('update-ref', 'refs/remotes/origin/feature', 'HEAD');
    expect((await open({ target: { kind: 'branch', name: 'origin/feature' } })).comments).toEqual(
      [],
    );
  });

  test("REQ-APP-WORKSPACE: comments written on a detached HEAD show on that working tree's detached HEAD only", async () => {
    env.repo.git('checkout', '--quiet', '--detach');
    await comment(await open(), 'detached');
    env.repo.git('checkout', '--quiet', 'feature');
    expect((await open()).comments).toEqual([]);
    env.repo.git('checkout', '--quiet', '--detach', env.base);
    expect((await open()).comments.map((shown) => shown.body)).toEqual(['detached']);
  });
});

describe('reset and retention', () => {
  test('REQ-APP-RESET: clears every check of the target', async () => {
    env.repo.commit('change', { 'a.ts': replace(lines('a', 10), 1, 'A2') });
    const session = await open();
    await reviewAll(session);
    await session.reset();
    expect(isReviewedAt(session, 'a.ts', 'add', 'A2')).toBe(false);
    expect(isReviewedAt(await open(), 'a.ts', 'del', 'a2')).toBe(false);
  });

  test('REQ-APP-RETENTION: data unused for 90 days is deleted', async () => {
    env.repo.write({ 'a.ts': replace(lines('a', 10), 1, 'A2') });
    const session = await open(UNCOMMITTED);
    await reviewAll(session);
    await session.addComment(0, 0, 0, 'old');
    const refs = () => env.repo.git('for-each-ref', 'refs/stetline/');
    expect(refs()).not.toBe('');
    env.deps.clock.advanceDays(91);
    env.repo.write({ 'a.ts': replace(lines('a', 10), 1, 'B2') });
    const later = await open(UNCOMMITTED);
    expect(later.comments).toEqual([]);
    expect(env.repo.git('for-each-ref', 'refs/stetline/').split('\n')).toHaveLength(1);
    env.repo.write({ 'a.ts': replace(lines('a', 10), 1, 'A2') });
    await later.refresh();
    expect(isReviewedAt(later, 'a.ts', 'add', 'A2')).toBe(false);
  });

  test('REQ-APP-RETENTION: data used within 90 days is kept', async () => {
    env.repo.write({ 'a.ts': replace(lines('a', 10), 1, 'A2') });
    await reviewAll(await open(UNCOMMITTED));
    env.deps.clock.advanceDays(60);
    await open(UNCOMMITTED);
    env.deps.clock.advanceDays(60);
    expect(isReviewedAt(await open(UNCOMMITTED), 'a.ts', 'add', 'A2')).toBe(true);
  });

  test('REQ-APP-RETENTION: a comment on lines that stay displayed is kept', async () => {
    env.repo.write({ 'a.ts': replace(lines('a', 10), 1, 'A2') });
    const first = await open(UNCOMMITTED);
    const { file, row } = at(first, 'a.ts', 'add', 'A2');
    await first.addComment(file, row, row, 'keep me');
    for (let day = 0; day < 4; day++) {
      env.deps.clock.advanceDays(60);
      await open(UNCOMMITTED);
    }
    expect((await open(UNCOMMITTED)).comments.map((c) => c.body)).toEqual(['keep me']);
  });

  test('REQ-APP-RETENTION: an outdated comment is deleted 90 days after its lines were last displayed, even if the target is opened', async () => {
    env.repo.write({ 'a.ts': replace(lines('a', 10), 1, 'A2') });
    const first = await open(UNCOMMITTED);
    const { file, row } = at(first, 'a.ts', 'add', 'A2');
    await first.addComment(file, row, row, 'outdated soon');
    env.repo.write({ 'a.ts': replace(lines('a', 10), 1, 'B2') });
    for (let day = 0; day < 3; day++) {
      env.deps.clock.advanceDays(31);
      await open(UNCOMMITTED);
    }
    expect((await open(UNCOMMITTED)).comments).toEqual([]);
  });
});

describe('snapshots of the working tree', () => {
  const snapshotCount = async () => {
    const root = env.repo.git('rev-parse', '--show-toplevel');
    return (await env.deps.store.snapshots(root)).length;
  };
  const refCount = () =>
    env.repo
      .git('for-each-ref', 'refs/stetline/')
      .split('\n')
      .filter((line) => line !== '').length;

  test('REQ-APP-OBSERVE: a snapshot is taken when local changes are displayed, and only then', async () => {
    const head = env.repo.commit('change', { 'b.ts': ['b1'] });
    await open(commits(head, head));
    expect(await snapshotCount()).toBe(0);
    env.repo.write({ 'a.ts': replace(lines('a', 10), 0, 'A1') });
    const session = await open(UNCOMMITTED);
    expect(await snapshotCount()).toBe(1);
    env.repo.write({ 'a.ts': replace(lines('a', 10), 0, 'B1') });
    expect(await snapshotCount()).toBe(1);
    await session.refresh();
    expect(await snapshotCount()).toBe(2);
    expect(refCount()).toBe(2);
  });

  test('REQ-APP-OBSERVE: displaying unchanged contents again records no new snapshot', async () => {
    env.repo.write({ 'a.ts': replace(lines('a', 10), 0, 'A1') });
    const session = await open(UNCOMMITTED);
    await session.refresh();
    await open(WORKTREE);
    expect(await snapshotCount()).toBe(1);
    expect(refCount()).toBe(1);
  });

  test('REQ-APP-OBSERVE: local changes can be displayed from several places at once', async () => {
    env.repo.write({ 'a.ts': replace(lines('a', 10), 0, 'A1') });
    const sessions = await Promise.all([
      open(UNCOMMITTED),
      open(UNCOMMITTED),
      open(WORKTREE),
      open(WORKTREE),
    ]);
    expect(new Set(sessions.map((session) => session.files.length))).toEqual(new Set([1]));
    expect(await snapshotCount()).toBe(1);
    expect(refCount()).toBe(1);
  });
});

describe('groups of changes', () => {
  /** The title of the group that holds a changed line, or null when none does. */
  const groupAt = (
    session: ReviewSession,
    path: string,
    kind: 'add' | 'del',
    text: string,
  ): string | null => {
    const { file, row } = at(session, path, kind, text);
    const key = session.files[file]?.rows[row]?.key;
    const holder = (session.grouping?.groups ?? []).find((group) =>
      group.items.some((item) => key !== null && key !== undefined && item.keys.includes(key)),
    );
    return holder?.title ?? null;
  };

  const two = [
    { title: 'Top', summary: 'n1 and n2', items: ['a.ts:11'] },
    { title: 'Bottom', summary: '', items: ['a.ts:12'] },
  ];

  test('REQ-APP-GROUP: a grouping belongs to the workspace, stays after reopening, and posting again replaces it', async () => {
    env.repo.commit('add', { 'a.ts': [...lines('a', 10), 'n1', 'n2'] });
    await (await open()).group(two);
    const reopened = await open();
    expect(reopened.grouping?.groups.map((group) => group.title)).toEqual(['Top', 'Bottom']);
    await reopened.group([{ title: 'All', summary: '', items: ['a.ts'] }]);
    expect((await open()).grouping?.groups.map((group) => group.title)).toEqual(['All']);
    // Another branch is another workspace, without the grouping.
    env.repo.git('checkout', '--quiet', '-b', 'other');
    expect((await open()).grouping).toBeNull();
  });

  test('REQ-APP-GROUP: posting a grouping, again or refused, leaves the checked state and the progress as they are', async () => {
    env.repo.commit('add', { 'a.ts': [...lines('a', 10), 'n1', 'n2'] });
    const session = await open();
    await click(session, 'a.ts', 'add', 'n1');
    const before = { reviewed: [...session.reviewed], progress: session.progress(0) };
    await session.group(two);
    await session.group([{ title: 'Top', summary: '', items: ['a.ts:11'] }]);
    await expect(session.group([{ title: 'X', summary: '', items: ['b.ts'] }])).rejects.toThrow();
    const reopened = await open();
    expect([...reopened.reviewed]).toEqual(before.reviewed);
    expect(reopened.progress(0)).toEqual(before.progress);
  });

  test('REQ-APP-GROUP-RESOLVE: line numbers name the lines as they are when posted, edits not yet shown included', async () => {
    env.repo.commit('add', { 'a.ts': [...lines('a', 10), 'n1', 'n2'] });
    const session = await open();
    env.repo.write({ 'a.ts': ['top', ...lines('a', 10), 'n1', 'n2'] });
    await session.group([
      { title: 'Top', summary: '', items: ['a.ts:1'] },
      { title: 'Rest', summary: '', items: ['a.ts:12-13'] },
    ]);
    expect(groupAt(session, 'a.ts', 'add', 'top')).toBe('Top');
    expect(groupAt(session, 'a.ts', 'add', 'n1')).toBe('Rest');
    expect(groupAt(session, 'a.ts', 'add', 'n2')).toBe('Rest');
    expect(session.ungrouped).toEqual([]);
  });

  test('REQ-APP-GROUP-RESOLVE: a grouping that names what the diff does not have is not taken', async () => {
    env.repo.commit('add', { 'a.ts': [...lines('a', 10), 'n1', 'n2'] });
    const session = await open();
    await session.group(two);
    await expect(
      session.group([{ title: 'Missing', summary: '', items: ['b.ts'] }]),
    ).rejects.toThrow('b.ts is not a changed file of the diff');
    expect((await open()).grouping?.groups.map((group) => group.title)).toEqual(['Top', 'Bottom']);
  });

  test('REQ-APP-GROUP-RESOLVE: the changed lines no group holds are reported', async () => {
    env.repo.commit('add', { 'a.ts': [...lines('a', 10), 'n1', 'n2'] });
    const session = await open();
    await session.group([{ title: 'Top', summary: '', items: ['a.ts:11'] }]);
    expect(session.ungrouped).toEqual([
      { path: 'a.ts', newLines: [12, 12], oldLines: null, shown: null },
    ]);
  });

  test('REQ-APP-GROUP-RESOLVE: two copies of a line that a merge kept from both sides count as one line', async () => {
    const { repo } = env;
    repo.commit('line', { 'm.ts': ['attr', 'end'] });
    repo.git('checkout', '--quiet', '-b', 'side');
    const side = repo.commit('side', { 'm.ts': ['s1', 's2', 'attr', 'end'] });
    repo.git('checkout', '--quiet', 'feature');
    repo.commit('ours', { 'm.ts': ['attr', 'f1', 'f2', 'end'] });
    // Each parent has the line at another of the two copies, so both are born in the first commit.
    repo.git('merge', '--quiet', '--no-commit', '--strategy=ours', side);
    repo.commit('merge', { 'm.ts': ['attr', 'f1', 'f2', 's1', 's2', 'attr', 'end'] });
    const session = await open();
    expect(await session.group([{ title: 'All', summary: '', items: ['m.ts'] }])).toEqual([]);
    expect(session.ungrouped).toEqual([]);
    const moved = await session.group([
      { title: 'Ours', summary: '', items: ['m.ts:1-3'] },
      { title: 'Theirs', summary: '', items: ['m.ts:4-7'] },
    ]);
    expect(moved).toMatchObject([
      { from: 'Ours', runs: [{ newLines: [1, 1] }, { newLines: [6, 6] }] },
    ]);
    expect(session.listedGroups).toMatchObject([
      { title: 'Ours', items: ['m.ts:2-3'] },
      { title: 'Theirs', items: ['m.ts:1', 'm.ts:4-7'] },
    ]);
  });

  test('REQ-APP-GROUP-EDIT: an update adds lines written since and a group, and keeps the rest, also after reopening', async () => {
    env.repo.commit('add', { 'a.ts': [...lines('a', 10), 'n1', 'n2'] });
    const session = await open();
    await session.group(two);
    const [top, bottom] = session.grouping?.groups ?? [];
    env.repo.write({ 'a.ts': ['first', ...lines('a', 10), 'n1', 'between', 'n2'] });
    expect(await session.updateGroup(top?.id ?? '', { addItems: ['a.ts:13'] })).toEqual([]);
    expect(session.ungrouped).toEqual([
      { path: 'a.ts', newLines: [1, 1], oldLines: null, shown: null },
    ]);
    await session.createGroup({ title: 'First', summary: '', items: ['a.ts:1'], before: top?.id });
    const reopened = await open();
    expect(reopened.grouping?.groups.map((group) => group.title)).toEqual([
      'First',
      'Top',
      'Bottom',
    ]);
    expect(reopened.grouping?.groups[2]).toEqual(bottom);
    expect(groupAt(reopened, 'a.ts', 'add', 'n1')).toBe('Top');
    expect(groupAt(reopened, 'a.ts', 'add', 'between')).toBe('Top');
  });

  test('REQ-APP-GROUP-EDIT: a group with no line in the diff shown stays through an update, and holds its lines again', async () => {
    env.repo.commit('one', { 'a.ts': [...lines('a', 10), 'n1'] });
    env.repo.commit('two', { 'a.ts': [...lines('a', 10), 'n1', 'n2'] });
    await (await open()).group(two);
    const narrow = await open({ ...WORKTREE, base: 'HEAD~1' });
    const id = narrow.grouping?.groups[1]?.id ?? '';
    expect(narrow.listedGroups?.map((group) => group.items)).toEqual([[], ['a.ts']]);
    await narrow.updateGroup(id, { summary: 'n2' });
    expect(groupAt(await open(), 'a.ts', 'add', 'n1')).toBe('Top');
  });

  test('REQ-APP-GROUP-EDIT: lines taken from another group are reported', async () => {
    env.repo.commit('add', { 'a.ts': [...lines('a', 10), 'n1', 'n2', 'n3'] });
    const session = await open();
    await session.group(two);
    const moved = await session.updateGroup(session.grouping?.groups[0]?.id ?? '', {
      addItems: ['a.ts'],
    });
    expect(moved).toMatchObject([{ from: 'Bottom', runs: [{ path: 'a.ts', newLines: [12, 12] }] }]);
  });

  test('REQ-APP-GROUP-EDIT: a group removed leaves its lines in none, and the last one leaves no grouping', async () => {
    env.repo.commit('add', { 'a.ts': [...lines('a', 10), 'n1', 'n2'] });
    const session = await open();
    await session.group(two);
    const [top, bottom] = session.grouping?.groups ?? [];
    await session.deleteGroup(top?.id ?? '');
    expect(groupAt(await open(), 'a.ts', 'add', 'n1')).toBeNull();
    expect(groupAt(await open(), 'a.ts', 'add', 'n2')).toBe('Bottom');
    await session.deleteGroup(bottom?.id ?? '');
    expect(session.grouping).toBeNull();
    expect((await open()).grouping).toBeNull();
  });

  test('REQ-APP-GROUP-EDIT: updates by several sessions at once are all kept', async () => {
    env.repo.commit('add', { 'a.ts': [...lines('a', 10), 'n1', 'n2'] });
    const session = await open();
    await session.group(two);
    const [top, bottom] = session.grouping?.groups ?? [];
    const another = await open();
    await Promise.all([
      session.updateGroup(top?.id ?? '', { summary: 'first' }),
      another.updateGroup(bottom?.id ?? '', { summary: 'second' }),
    ]);
    expect((await open()).grouping?.groups.map((group) => group.summary)).toEqual([
      'first',
      'second',
    ]);
  });

  test('REQ-APP-GROUP-EDIT: an update made for an earlier grouping is refused, and the grouping stays', async () => {
    env.repo.commit('add', { 'a.ts': [...lines('a', 10), 'n1', 'n2'] });
    const session = await open();
    await session.group(two);
    const id = session.grouping?.groups[0]?.id ?? '';
    // Another session posts the whole again.
    await (await open()).group(two);
    await expect(session.updateGroup(id, { title: 'Stale' })).rejects.toMatchObject({
      name: 'GroupingError',
    });
    expect((await open()).grouping?.groups.map((group) => group.title)).toEqual(['Top', 'Bottom']);
  });

  test('REQ-APP-GROUP-READ: reads the groups by the lines as they are now', async () => {
    env.repo.commit('add', { 'a.ts': [...lines('a', 10), 'n1', 'n2'] });
    const session = await open();
    expect(session.listedGroups).toBeNull();
    await session.group(two);
    env.repo.write({ 'a.ts': ['first', ...lines('a', 10), 'n1', 'n2'] });
    await session.refresh();
    expect(session.listedGroups).toMatchObject([
      { title: 'Top', summary: 'n1 and n2', items: ['a.ts:12'] },
      { title: 'Bottom', items: ['a.ts:13'] },
    ]);
    expect(session.ungrouped).toMatchObject([{ path: 'a.ts', newLines: [1, 1] }]);
  });

  test('REQ-APP-GROUP-TRACK: lines stay in their group through commits, edits elsewhere and renames', async () => {
    env.repo.write({ 'a.ts': [...lines('a', 10), 'n1', 'n2'] });
    await (await open()).group(two);
    env.repo.commit('commit them', { 'a.ts': ['top', ...lines('a', 10), 'n1', 'n2'] });
    env.repo.git('mv', 'a.ts', 'b.ts');
    env.repo.commit('rename', {});
    const session = await open();
    expect(groupAt(session, 'b.ts', 'add', 'n1')).toBe('Top');
    expect(groupAt(session, 'b.ts', 'add', 'n2')).toBe('Bottom');
    expect(groupAt(session, 'b.ts', 'add', 'top')).toBeNull();
  });

  test('REQ-APP-GROUP-TRACK: a line written or rewritten after posting is in no group, even between lines of one', async () => {
    env.repo.commit('add', { 'a.ts': [...lines('a', 10), 'n1', 'n2', 'n3'] });
    await (await open()).group([{ title: 'All', summary: '', items: ['a.ts'] }]);
    env.repo.write({ 'a.ts': [...lines('a', 10), 'n1', 'between', 'n2', 'N3'] });
    const session = await open();
    expect(groupAt(session, 'a.ts', 'add', 'n1')).toBe('All');
    expect(groupAt(session, 'a.ts', 'add', 'n2')).toBe('All');
    expect(groupAt(session, 'a.ts', 'add', 'between')).toBeNull();
    expect(groupAt(session, 'a.ts', 'add', 'N3')).toBeNull();
    // Posting the file again takes in what it has now.
    await session.group([{ title: 'All', summary: '', items: ['a.ts'] }]);
    expect(groupAt(session, 'a.ts', 'add', 'between')).toBe('All');
  });

  test('REQ-APP-GROUP-REQUEST: asks the agent for a grouping and notes, and to bring them up to date with the lines in no group', async () => {
    env.repo.commit('add', { 'a.ts': [...lines('a', 10), 'n1', 'n2'] });
    const session = await open();
    expect(session.groupingAwaited).toBe(false);
    await session.requestGrouping();
    expect(session.groupingAwaited).toBe(true);
    expect(env.deps.feedback.sent.at(-1)).toMatch(
      /^The reviewer asks you to group the changes under review in Stetline.* with stetline_group, .* with stetline_annotate\.$/,
    );
    // Awaited through a refresh and a grouping that is refused, until one is taken; and only on
    // the branch it was asked for.
    await session.refresh();
    await expect(session.group([])).rejects.toMatchObject({ name: 'GroupingError' });
    expect(session.groupingAwaited).toBe(true);
    env.repo.git('checkout', '--quiet', '-b', 'elsewhere');
    await session.refresh();
    expect(session.groupingAwaited).toBe(false);
    env.repo.git('checkout', '--quiet', 'feature');
    await session.group([{ title: 'Top', summary: '', items: ['a.ts:11'] }]);
    expect(session.groupingAwaited).toBe(false);
    await session.requestGrouping();
    const [ask, ...rest] = env.deps.feedback.sent.at(-1)?.split('\n') ?? [];
    expect(ask).toMatch(
      /^The reviewer asks you to bring the grouping .* up to date with stetline_update_group and stetline_create_group, .* again with stetline_annotate\.$/,
    );
    expect(rest).toEqual(['These changed lines are in no group now:', '- a.ts:12']);
    // An update ends the wait as posting does.
    const id = session.grouping?.groups[0]?.id ?? '';
    await session.updateGroup(id, { addItems: ['a.ts:12'] });
    expect(session.groupingAwaited).toBe(false);
  });
});

describe('marks by the agent', () => {
  test('REQ-APP-MARK-AGENT: the lines named are reviewed as if the reviewer marked them, read as they are now, and can be cleared', async () => {
    const session = await open();
    env.repo.write({ 'a.ts': ['top', ...lines('a', 10), 'n1', 'n2'] });
    expect(await session.markItems(['a.ts:12', 'a.ts:12-13'], true)).toEqual({
      changed: 2,
      unchanged: 0,
    });
    const reopened = await open();
    expect(isReviewedAt(reopened, 'a.ts', 'add', 'n1')).toBe(true);
    expect(isReviewedAt(reopened, 'a.ts', 'add', 'top')).toBe(false);
    // A line rewritten afterwards is unreviewed, as after a mark of the reviewer's.
    env.repo.write({ 'a.ts': ['top', ...lines('a', 10), 'n1', 'N2'] });
    await reopened.refresh();
    expect(isReviewedAt(reopened, 'a.ts', 'add', 'n1')).toBe(true);
    expect(isReviewedAt(reopened, 'a.ts', 'add', 'N2')).toBe(false);
    expect(await reopened.markItems(['a.ts'], false)).toEqual({ changed: 1, unchanged: 2 });
    expect(isReviewedAt(await open(), 'a.ts', 'add', 'n1')).toBe(false);
  });

  test('REQ-APP-MARK-AGENT: who marked a line first is kept until it is unreviewed again', async () => {
    env.repo.commit('add', { 'a.ts': [...lines('a', 10), 'n1', 'n2'] });
    const session = await open();
    const markedBy = (shown: ReviewSession) =>
      shown.files[0]?.rows.flatMap(({ key }) =>
        key === null ? [] : [shown.reviewed.get(key) ?? null],
      );
    await click(session, 'a.ts', 'add', 'n1');
    // The reviewer's mark stays theirs.
    await session.markItems(['a.ts'], true);
    expect(markedBy(session)).toEqual(['user', 'agent']);
    expect(markedBy(await open())).toEqual(['user', 'agent']);
    // Cleared and marked again, the line is the reviewer's.
    await click(session, 'a.ts', 'add', 'n2');
    await click(session, 'a.ts', 'add', 'n2');
    expect(markedBy(await open())).toEqual(['user', 'user']);
  });

  test('REQ-APP-MARK-AGENT: nothing is marked when an item has a problem, and every problem is named', async () => {
    env.repo.commit('add', { 'a.ts': [...lines('a', 10), 'n1'] });
    const session = await open();
    await expect(session.markItems(['a.ts:11', 'b.ts', 'a.ts:1'], true)).rejects.toMatchObject({
      name: 'MarkError',
      problems: [expect.stringContaining('b.ts'), expect.stringContaining('a.ts:1')],
    });
    expect(isReviewedAt(await open(), 'a.ts', 'add', 'n1')).toBe(false);
  });
});

describe('notes on the changes', () => {
  /** The agent's notes in the diff: the lines each is on, and whether it is outdated. */
  const shown = (session: ReviewSession) =>
    session.notes.map(({ body, location }) => {
      const file = session.files[location.file];
      return {
        body,
        path: file?.path,
        lines: file?.rows.slice(location.firstRow, location.lastRow + 1).map((row) => row.text),
        outdated: location.outdated,
      };
    });

  const onN = [{ at: 'a.ts:11-12', body: 'Used by x' }];

  test('REQ-APP-NOTE: notes belong to the workspace, stay after reopening, need no grouping, and posting again replaces them all', async () => {
    env.repo.commit('add', { 'a.ts': [...lines('a', 10), 'n1', 'n2'] });
    await (await open()).annotate(onN);
    const reopened = await open();
    expect(reopened.grouping).toBeNull();
    expect(shown(reopened)).toEqual([
      { body: 'Used by x', path: 'a.ts', lines: ['n1', 'n2'], outdated: false },
    ]);
    env.repo.git('checkout', '--quiet', '-b', 'elsewhere');
    expect((await open()).notes).toEqual([]);
    env.repo.git('checkout', '--quiet', 'feature');
    const session = await open();
    await session.annotate([{ at: 'a.ts:12', body: 'Other' }]);
    expect(shown(session).map((note) => note.body)).toEqual(['Other']);
    await session.annotate([]);
    expect((await open()).notes).toEqual([]);
  });

  test('REQ-APP-NOTE: posting notes leaves the checked state and the comments as they are', async () => {
    env.repo.commit('add', { 'a.ts': [...lines('a', 10), 'n1', 'n2'] });
    const session = await open();
    const { file, row } = at(session, 'a.ts', 'add', 'n1');
    await session.mark(file, [{ first: row, last: row }], true);
    await session.annotate(onN);
    expect(session.progress(file)).toMatchObject({ reviewed: 1, total: 2 });
    expect(session.comments).toEqual([]);
  });

  test('REQ-APP-NOTE-RESOLVE: notes are read against the lines as they are when posted, edits not yet shown included', async () => {
    const session = await open();
    env.repo.write({ 'a.ts': ['top', ...lines('a', 10), 'n1'] });
    await session.annotate([
      { at: 'a.ts:12', body: 'one' },
      { at: 'a.ts', body: 'the same line too' },
    ]);
    expect(shown(session)[0]).toMatchObject({ lines: ['n1'] });
    expect(session.notes).toHaveLength(2);
  });

  test('REQ-APP-NOTE-RESOLVE: notes that name what the diff does not have are not taken, and those there were stay', async () => {
    env.repo.commit('add', { 'a.ts': [...lines('a', 10), 'n1', 'n2'] });
    const session = await open();
    await session.annotate(onN);
    await expect(
      session.annotate([
        { at: 'a.ts:11', body: 'fine' },
        { at: 'b.ts', body: 'x' },
        { at: 'a.ts:1', body: 'x' },
      ]),
    ).rejects.toMatchObject({
      name: 'NotesError',
      problems: [expect.stringContaining('b.ts'), expect.stringContaining('a.ts:1')],
    });
    expect(shown(await open()).map((note) => note.body)).toEqual(['Used by x']);
  });

  test('REQ-APP-NOTE-TRACK: a note stays on its lines through commits, edits elsewhere and renames', async () => {
    env.repo.write({ 'a.ts': [...lines('a', 10), 'n1', 'n2'] });
    await (await open()).annotate(onN);
    env.repo.commit('commit them', { 'a.ts': ['top', ...lines('a', 10), 'n1', 'n2'] });
    env.repo.git('mv', 'a.ts', 'b.ts');
    env.repo.commit('rename', {});
    expect(shown(await open())).toEqual([
      { body: 'Used by x', path: 'b.ts', lines: ['n1', 'n2'], outdated: false },
    ]);
  });

  test('REQ-APP-NOTE-TRACK: a note is outdated once a line of its own is rewritten or one is written among them, and gone once all are', async () => {
    env.repo.commit('add', { 'a.ts': [...lines('a', 10), 'n1', 'n2'] });
    const session = await open();
    await session.annotate(onN);
    env.repo.write({ 'a.ts': [...lines('a', 10), 'n1', 'between', 'n2'] });
    await session.refresh();
    expect(shown(session)).toMatchObject([{ lines: ['n1', 'between', 'n2'], outdated: true }]);
    env.repo.write({ 'a.ts': [...lines('a', 10), 'n1', 'N2'] });
    await session.refresh();
    expect(shown(session)).toMatchObject([{ lines: ['n1'], outdated: true }]);
    env.repo.write({ 'a.ts': [...lines('a', 10), 'N1', 'N2'] });
    await session.refresh();
    expect(session.notes).toEqual([]);
  });

  test('REQ-APP-GROUP-REQUEST: notes are awaited from the request until they are taken, apart from the grouping', async () => {
    env.repo.commit('add', { 'a.ts': [...lines('a', 10), 'n1', 'n2'] });
    const session = await open();
    expect(session.notesAwaited).toBe(false);
    await session.requestGrouping();
    await session.group([{ title: 'All', summary: '', items: ['a.ts'] }]);
    expect(session.notesAwaited).toBe(true);
    await expect(session.annotate([{ at: 'b.ts', body: 'x' }])).rejects.toThrow();
    expect(session.notesAwaited).toBe(true);
    await session.annotate([]);
    expect(session.notesAwaited).toBe(false);
  });
});
