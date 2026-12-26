import type { CommandOptions, CommandResult, CommandRunner } from '@stetline/application';
import { describe, expect, test } from 'vitest';

import { GhCommandError, GhPullRequests } from './gh-pull-requests';

/** A runner that answers every command with `result`, and records what it was asked to run. */
const runner = (result: Partial<CommandResult>) => {
  const calls: { readonly argv: readonly string[]; readonly options?: CommandOptions }[] = [];
  const run: CommandRunner = {
    run: (argv, options) => {
      calls.push(options === undefined ? { argv } : { argv, options });
      return Promise.resolve({ exitCode: 0, stdout: '[]', stderr: '', ...result });
    },
  };
  return { calls, run };
};

describe('GhPullRequests', () => {
  test('lists the pull requests of every state from the head into the base, in the working tree', async () => {
    const { calls, run } = runner({
      stdout: JSON.stringify([
        {
          number: 2,
          title: 'Two',
          url: 'https://github.com/o/r/pull/2',
          state: 'OPEN',
          headRefOid: 'c2',
        },
        {
          number: 1,
          title: 'One',
          url: 'https://github.com/o/r/pull/1',
          state: 'MERGED',
          headRefOid: 'c1',
        },
        {
          number: 0,
          title: 'Zero',
          url: 'https://github.com/o/r/pull/0',
          state: 'CLOSED',
          headRefOid: 'c0',
        },
      ]),
    });
    const found = await new GhPullRequests(run, '/repo').find('feature/x', 'main');
    expect(found).toEqual([
      {
        number: 2,
        title: 'Two',
        url: 'https://github.com/o/r/pull/2',
        state: 'open',
        commit: 'c2',
      },
      {
        number: 1,
        title: 'One',
        url: 'https://github.com/o/r/pull/1',
        state: 'merged',
        commit: 'c1',
      },
      {
        number: 0,
        title: 'Zero',
        url: 'https://github.com/o/r/pull/0',
        state: 'closed',
        commit: 'c0',
      },
    ]);
    expect(calls).toHaveLength(1);
    const [call] = calls;
    expect(call?.argv).toEqual([
      'gh',
      'pr',
      'list',
      '--head',
      'feature/x',
      '--base',
      'main',
      '--state',
      'all',
      '--limit',
      '100',
      '--json',
      'number,title,url,state,headRefOid',
    ]);
    expect(call?.options?.cwd).toBe('/repo');
    expect(call?.options?.env).toMatchObject({ GH_PROMPT_DISABLED: '1' });
  });

  test('none found is an empty list', async () => {
    expect(await new GhPullRequests(runner({}).run, '/repo').find('a', 'b')).toEqual([]);
  });

  test('a failure of gh is thrown with what it said', async () => {
    const { run } = runner({
      exitCode: 1,
      stderr: 'To get started with GitHub CLI, run gh auth login\n',
    });
    await expect(new GhPullRequests(run, '/repo').find('a', 'b')).rejects.toThrow(
      new GhCommandError('gh pr list failed: To get started with GitHub CLI, run gh auth login'),
    );
  });

  test('an answer that is not the list asked for is thrown', async () => {
    for (const stdout of [
      '{}',
      JSON.stringify([{ number: 1, title: 'One', url: 'u', state: 'DRAFT', headRefOid: 'c' }]),
      JSON.stringify([{ number: '1', title: 'One', url: 'u', state: 'OPEN', headRefOid: 'c' }]),
    ]) {
      await expect(
        new GhPullRequests(runner({ stdout }).run, '/repo').find('a', 'b'),
      ).rejects.toThrow(GhCommandError);
    }
    await expect(
      new GhPullRequests(runner({ stdout: 'not json' }).run, '/repo').find('a', 'b'),
    ).rejects.toThrow(SyntaxError);
  });

  test('gh that cannot be run is thrown', async () => {
    const missing: CommandRunner = { run: () => Promise.reject(new Error('spawn gh ENOENT')) };
    await expect(new GhPullRequests(missing, '/repo').find('a', 'b')).rejects.toThrow('ENOENT');
  });

  test('gives the branches of a pull request by its number', async () => {
    const answer = {
      headRefName: 'feature/x',
      baseRefName: 'main',
      headRefOid: 'c1',
      isCrossRepository: true,
    };
    const { calls, run } = runner({ stdout: JSON.stringify(answer) });
    expect(await new GhPullRequests(run, '/repo').branches(12)).toEqual({
      head: 'feature/x',
      base: 'main',
      commit: 'c1',
      fromFork: true,
    });
    expect(calls.map((call) => call.argv)).toEqual([
      ['gh', 'pr', 'view', '12', '--json', 'headRefName,baseRefName,headRefOid,isCrossRepository'],
    ]);
    await expect(
      new GhPullRequests(runner({ exitCode: 1, stderr: 'no such\n' }).run, '/repo').branches(12),
    ).rejects.toThrow(new GhCommandError('gh pr view failed: no such'));
    await expect(
      new GhPullRequests(runner({ stdout: '{}' }).run, '/repo').branches(12),
    ).rejects.toThrow(GhCommandError);
  });
});
