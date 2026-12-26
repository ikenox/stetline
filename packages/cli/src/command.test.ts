import { describe, expect, test } from 'vitest';

import { parseCommand } from './command';

describe('parseCommand', () => {
  test('starts the app server and opens the browser by default', () => {
    expect(parseCommand([])).toEqual({
      kind: 'start',
      open: true,
      serve: { dev: false },
      dir: '.',
      spec: { target: { kind: 'worktree' } },
    });
  });

  test('--no-open starts without opening the browser', () => {
    expect(parseCommand(['--no-open'])).toMatchObject({ kind: 'start', open: false });
  });

  test('--dev serves the Web UI from its source', () => {
    expect(parseCommand(['--dev'])).toMatchObject({ kind: 'start', serve: { dev: true } });
    expect(parseCommand(['mcp', '--dev'])).toEqual({ kind: 'mcp', serve: { dev: true } });
  });

  test('--port and --token fix the URL of the Web UI', () => {
    const token = crypto.randomUUID();
    expect(parseCommand(['mcp', '--dev', '--port', '4000', '--token', token])).toEqual({
      kind: 'mcp',
      serve: { dev: true, port: 4000, token },
    });
    expect(parseCommand(['--port', 'x']).kind).toBe('invalid');
    expect(parseCommand(['--port', '70000']).kind).toBe('invalid');
  });

  test('--base, --worktree and --branch choose the base and the target', () => {
    expect(parseCommand(['--base', 'main', '--worktree', '../other'])).toMatchObject({
      kind: 'start',
      dir: '../other',
      spec: { base: 'main', target: { kind: 'worktree' } },
    });
    expect(parseCommand(['--branch', 'origin/feature'])).toMatchObject({
      kind: 'start',
      dir: '.',
      spec: { target: { kind: 'branch', name: 'origin/feature' } },
    });
    expect(parseCommand(['--worktree', '.', '--branch', 'feature']).kind).toBe('invalid');
    expect(parseCommand(['mcp', '--base', 'main']).kind).toBe('invalid');
  });

  test('--from-pr, or a number alone, takes the target from a pull request', () => {
    const from = (number: number, remote: boolean) => ({
      kind: 'start-from-pr',
      open: true,
      serve: { dev: false },
      from: { number, remote },
    });
    expect(parseCommand(['--from-pr', '123'])).toEqual(from(123, false));
    expect(parseCommand(['123'])).toEqual(from(123, false));
    expect(parseCommand(['--from-pr', '123', '--remote'])).toEqual(from(123, true));
    expect(parseCommand(['--remote', '123'])).toEqual(from(123, true));
    for (const args of [
      ['--from-pr', 'x'],
      ['--from-pr', '0'],
      ['0'],
      ['1', '2'],
      ['1', '--from-pr', '1'],
      ['1', '--base', 'main'],
      ['1', '--branch', 'feature'],
      ['--from-pr', '1', '--worktree', '.'],
      ['--remote'],
      ['mcp', '--from-pr', '1'],
      ['mcp', '--remote'],
    ]) {
      expect(parseCommand(args).kind, args.join(' ')).toBe('invalid');
    }
  });

  test('mcp serves MCP tools', () => {
    expect(parseCommand(['mcp'])).toEqual({ kind: 'mcp', serve: { dev: false } });
  });

  test('rejects unknown options and arguments', () => {
    expect(parseCommand(['--host', '1']).kind).toBe('invalid');
    expect(parseCommand(['mcp', 'extra']).kind).toBe('invalid');
    expect(parseCommand(['serve']).kind).toBe('invalid');
  });
});
