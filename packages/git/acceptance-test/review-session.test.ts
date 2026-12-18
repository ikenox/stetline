import type { Dependencies, TargetSpec } from '@kaiko/application';
import { CommentNotFoundError, ReviewSession } from '@kaiko/application';
import { GitRepository } from '@kaiko/git';
import type { EdgeDiff } from '@kaiko/lineage';
import { SqliteReviewStore } from '@kaiko/sqlite';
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

const open = (spec: TargetSpec = { kind: 'local', mode: 'mainline' }) =>
  ReviewSession.open(env.deps, spec);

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
  await session.mark(file, row, row, !isReviewedAt(session, path, kind, text));
};

const changes = (session: ReviewSession, path: string) =>
  session.files[fileIndex(session, path)]?.rows
    .filter((row) => row.kind !== 'context')
    .map((row) => `${row.kind === 'add' ? '+' : '-'}${row.text}`);

const reviewAll = async (session: ReviewSession) => {
  for (const [file, displayed] of session.files.entries()) {
    for (const [row, candidate] of displayed.rows.entries()) {
      if (candidate.key !== null && !session.reviewed.has(candidate.key)) {
        await session.mark(file, row, row, true);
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
    expect(generated(await open({ kind: 'commits', from: one, to: one }))).toEqual([]);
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
  test('REQ-APP-TARGET-COMMITS: shows the changes of a commit range of the branch', async () => {
    const one = env.repo.commit('one', { 'a.ts': replace(lines('a', 10), 0, 'A1') });
    const two = env.repo.commit('two', { 'b.ts': ['b1'] });
    const single = await open({ kind: 'commits', from: two, to: two });
    expect(single.files.map((file) => file.path)).toEqual(['b.ts']);
    expect(single.label).toBe(`commit ${two.slice(0, 7)}`);
    const both = await open({ kind: 'commits', from: one.slice(0, 7), to: two.slice(0, 7) });
    expect(both.files.map((file) => file.path)).toEqual(['a.ts', 'b.ts']);
    expect(changes(both, 'a.ts')).toEqual(['-a1', '+A1']);
  });

  test('REQ-APP-TARGET-COMMITS: only commits of the branch can be opened', async () => {
    env.repo.commit('one', { 'b.ts': ['b1'] });
    await expect(open({ kind: 'commits', from: env.base, to: env.base })).rejects.toThrow(
      'not a commit of the current branch',
    );
  });

  test('REQ-APP-TARGET-LOCAL-HEAD: shows uncommitted changes against HEAD', async () => {
    env.repo.commit('committed', { 'b.ts': ['b1'] });
    env.repo.write({ 'a.ts': replace(lines('a', 10), 2, 'A3') });
    const session = await open({ kind: 'local', mode: 'head' });
    expect(session.files.map((file) => file.path)).toEqual(['a.ts']);
    expect(changes(session, 'a.ts')).toEqual(['-a3', '+A3']);
  });

  test('REQ-APP-TARGET-LOCAL-MAINLINE: shows the branch changes and uncommitted changes against the mainline', async () => {
    env.repo.commit('committed', { 'b.ts': ['b1'] });
    env.repo.write({ 'a.ts': replace(lines('a', 10), 2, 'A3') });
    const session = await open({ kind: 'local', mode: 'mainline' });
    expect(session.files.map((file) => file.path)).toEqual(['a.ts', 'b.ts']);
  });

  test('REQ-GIT-UNTRACKED: includes untracked files', async () => {
    env.repo.write({ 'new.ts': ['n1', 'n2'] });
    const session = await open({ kind: 'local', mode: 'head' });
    expect(changes(session, 'new.ts')).toEqual(['+n1', '+n2']);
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
    await session.mark(file, row, row, true);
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
    await session.mark(file, first, third, true);
    expect(states(session, ['x1', 'x2', 'x3', 'x4'])).toEqual([true, true, true, false]);
    await session.mark(file, first + 1, third, false);
    expect(states(session, ['x1', 'x2', 'x3'])).toEqual([true, false, false]);
    expect(isReviewedAt(session, 'b.ts', 'add', 'b1')).toBe(false);
    expect(states(await open(), ['x1', 'x2', 'x3'])).toEqual([true, false, false]);
  });

  test('REQ-APP-MARK: rejects a range outside the file', async () => {
    const session = await open();
    const file = fileIndex(session, 'b.ts');
    await expect(session.mark(file, 0, 99, true)).rejects.toThrow();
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
    await reviewAll(await open({ kind: 'local', mode: 'head' }));
    env.repo.commit('commit the reviewed changes');
    const session = await open();
    expect(isReviewedAt(session, 'a.ts', 'add', 'A4')).toBe(true);
    expect(isReviewedAt(session, 'a.ts', 'del', 'a4')).toBe(true);
    expect(isReviewedAt(session, 'new.ts', 'add', 'n1')).toBe(true);
  });

  test('REQ-APP-UPDATE-LOCAL-TO-COMMIT: lines edited after the review become unreviewed', async () => {
    env.repo.write({ 'a.ts': replace(lines('a', 10), 3, 'A4'), 'new.ts': ['n1', 'n2'] });
    await reviewAll(await open({ kind: 'local', mode: 'head' }));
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
    const first = await open({ kind: 'local', mode: 'head' });
    await click(first, 'a.ts', 'add', 'x2');
    env.repo.write({ 'a.ts': ['X1', ...lines('a', 10), 'x2'] });
    await first.refresh();
    expect(isReviewedAt(first, 'a.ts', 'add', 'x2')).toBe(true);
    expect(isReviewedAt(first, 'a.ts', 'add', 'X1')).toBe(false);
  });
});

describe('sharing review state', () => {
  test('REQ-APP-SHARE-RANGE: a review in a commit range view is shared with the branch view', async () => {
    const one = env.repo.commit('one', { 'a.ts': replace(lines('a', 10), 1, 'A2') });
    env.repo.commit('two', { 'b.ts': ['b1'] });
    await reviewAll(await open({ kind: 'commits', from: one, to: one }));
    const all = await open();
    expect(isReviewedAt(all, 'a.ts', 'add', 'A2')).toBe(true);
    expect(isReviewedAt(all, 'a.ts', 'del', 'a2')).toBe(true);
    expect(isReviewedAt(all, 'b.ts', 'add', 'b1')).toBe(false);
  });
});

describe('comments', () => {
  beforeEach(() => {
    env.repo.commit('change', { 'a.ts': replace(replace(lines('a', 10), 1, 'A2'), 2, 'A3') });
  });

  const comment = async (session: ReviewSession, body: string) => {
    const first = at(session, 'a.ts', 'del', 'a2');
    const last = at(session, 'a.ts', 'add', 'A3');
    return session.addComment(first.file, first.row, last.row, body);
  };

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

  test('REQ-APP-COMMENT-FORMAT: the message names the comment, working tree, branch, file, lines, signs, excerpt, state and comment, and asks for a reply', async () => {
    const head = env.repo.git('rev-parse', 'HEAD');
    const session = await open({ kind: 'commits', from: head, to: head });
    const id = await comment(session, 'Why rename these?');
    const message = env.deps.feedback.sent[0] ?? '';
    expect(message).toContain(`Review comment ${id} `);
    expect(message).toContain(
      `in the working tree ${env.repo.git('rev-parse', '--show-toplevel')} (branch feature)`,
    );
    expect(message).toContain('a.ts (new L2-L3, old L2-L3)');
    expect(message).toContain(['```diff', '-a2', '-a3', '+A2', '+A3', '```'].join('\n'));
    expect(message).toContain(`commit ${head}`);
    expect(message).toContain('Why rename these?');
    expect(message).toContain(`kaiko_reply tool (comment_id "${id}")`);
  });

  test('REQ-APP-COMMENT-FORMAT: comments on uncommitted changes name the working tree', async () => {
    env.repo.write({ 'a.ts': ['local', ...replace(replace(lines('a', 10), 1, 'A2'), 2, 'A3')] });
    const session = await open({ kind: 'local', mode: 'head' });
    const { file, row } = at(session, 'a.ts', 'add', 'local');
    await session.addComment(file, row, row, 'remove');
    expect(env.deps.feedback.sent[0]).toContain('the working tree (uncommitted changes)');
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
    expect(env.deps.feedback.sent[1]).toContain(`A reply to review comment ${id} `);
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

  test("REQ-APP-COMMENT-READ: replying to or resolving a thread reads the agent's replies before it", async () => {
    const session = await open();
    const replied = await comment(session, 'first');
    const resolved = await comment(session, 'second');
    await session.reply(replied, 'agent', 'Done.');
    await session.reply(resolved, 'agent', 'Done.');
    env.deps.clock.time += 1000;
    expect(session.comments.map((shown) => shown.unread)).toEqual([true, true]);
    await session.reply(replied, 'user', 'Thanks.');
    await session.resolve(resolved, true);
    expect((await open()).comments.map((shown) => shown.unread)).toEqual([false, false]);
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

  test('REQ-APP-COMMENT-BRANCH: comments belong to the branch they were written on', async () => {
    await comment(await open(), 'on feature');
    env.repo.git('checkout', '--quiet', '-b', 'other', env.base);
    expect((await open()).comments).toEqual([]);
    env.repo.git('checkout', '--quiet', 'feature');
    expect((await open()).comments.map((shown) => shown.body)).toEqual(['on feature']);
  });

  test('REQ-APP-COMMENT-BRANCH: comments written on a detached HEAD show on a detached HEAD only', async () => {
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
    const session = await open({ kind: 'local', mode: 'head' });
    await reviewAll(session);
    await session.addComment(0, 0, 0, 'old');
    const refs = () => env.repo.git('for-each-ref', 'refs/kaiko/');
    expect(refs()).not.toBe('');
    env.deps.clock.advanceDays(91);
    env.repo.write({ 'a.ts': replace(lines('a', 10), 1, 'B2') });
    const later = await open({ kind: 'local', mode: 'head' });
    expect(later.comments).toEqual([]);
    expect(env.repo.git('for-each-ref', 'refs/kaiko/').split('\n')).toHaveLength(1);
    env.repo.write({ 'a.ts': replace(lines('a', 10), 1, 'A2') });
    await later.refresh();
    expect(isReviewedAt(later, 'a.ts', 'add', 'A2')).toBe(false);
  });

  test('REQ-APP-RETENTION: data used within 90 days is kept', async () => {
    env.repo.write({ 'a.ts': replace(lines('a', 10), 1, 'A2') });
    await reviewAll(await open({ kind: 'local', mode: 'head' }));
    env.deps.clock.advanceDays(60);
    await open({ kind: 'local', mode: 'head' });
    env.deps.clock.advanceDays(60);
    expect(isReviewedAt(await open({ kind: 'local', mode: 'head' }), 'a.ts', 'add', 'A2')).toBe(
      true,
    );
  });

  test('REQ-APP-RETENTION: a comment on lines that stay displayed is kept', async () => {
    env.repo.write({ 'a.ts': replace(lines('a', 10), 1, 'A2') });
    const first = await open({ kind: 'local', mode: 'head' });
    const { file, row } = at(first, 'a.ts', 'add', 'A2');
    await first.addComment(file, row, row, 'keep me');
    for (let day = 0; day < 4; day++) {
      env.deps.clock.advanceDays(60);
      await open({ kind: 'local', mode: 'head' });
    }
    expect((await open({ kind: 'local', mode: 'head' })).comments.map((c) => c.body)).toEqual([
      'keep me',
    ]);
  });

  test('REQ-APP-RETENTION: an outdated comment is deleted 90 days after its lines were last displayed, even if the target is opened', async () => {
    env.repo.write({ 'a.ts': replace(lines('a', 10), 1, 'A2') });
    const first = await open({ kind: 'local', mode: 'head' });
    const { file, row } = at(first, 'a.ts', 'add', 'A2');
    await first.addComment(file, row, row, 'outdated soon');
    env.repo.write({ 'a.ts': replace(lines('a', 10), 1, 'B2') });
    for (let day = 0; day < 3; day++) {
      env.deps.clock.advanceDays(31);
      await open({ kind: 'local', mode: 'head' });
    }
    expect((await open({ kind: 'local', mode: 'head' })).comments).toEqual([]);
  });
});

describe('snapshots of the working tree', () => {
  const snapshotCount = async () => {
    const root = env.repo.git('rev-parse', '--show-toplevel');
    return (await env.deps.store.snapshots(root)).length;
  };
  const refCount = () =>
    env.repo
      .git('for-each-ref', 'refs/kaiko/')
      .split('\n')
      .filter((line) => line !== '').length;

  test('REQ-APP-OBSERVE: a snapshot is taken when local changes are displayed, and only then', async () => {
    const head = env.repo.commit('change', { 'b.ts': ['b1'] });
    await open({ kind: 'commits', from: head, to: head });
    expect(await snapshotCount()).toBe(0);
    env.repo.write({ 'a.ts': replace(lines('a', 10), 0, 'A1') });
    const session = await open({ kind: 'local', mode: 'head' });
    expect(await snapshotCount()).toBe(1);
    env.repo.write({ 'a.ts': replace(lines('a', 10), 0, 'B1') });
    expect(await snapshotCount()).toBe(1);
    await session.refresh();
    expect(await snapshotCount()).toBe(2);
    expect(refCount()).toBe(2);
  });

  test('REQ-APP-OBSERVE: displaying unchanged contents again records no new snapshot', async () => {
    env.repo.write({ 'a.ts': replace(lines('a', 10), 0, 'A1') });
    const session = await open({ kind: 'local', mode: 'head' });
    await session.refresh();
    await open({ kind: 'local', mode: 'mainline' });
    expect(await snapshotCount()).toBe(1);
    expect(refCount()).toBe(1);
  });

  test('REQ-APP-OBSERVE: local changes can be displayed from several places at once', async () => {
    env.repo.write({ 'a.ts': replace(lines('a', 10), 0, 'A1') });
    const sessions = await Promise.all([
      open({ kind: 'local', mode: 'head' }),
      open({ kind: 'local', mode: 'head' }),
      open({ kind: 'local', mode: 'mainline' }),
      open({ kind: 'local', mode: 'mainline' }),
    ]);
    expect(new Set(sessions.map((session) => session.files.length))).toEqual(new Set([1]));
    expect(await snapshotCount()).toBe(1);
    expect(refCount()).toBe(1);
  });
});
