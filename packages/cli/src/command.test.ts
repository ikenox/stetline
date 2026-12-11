import { describe, expect, test } from 'vitest';

import { parseCommand } from './command';

describe('parseCommand', () => {
  test('starts the app server and opens the browser by default', () => {
    expect(parseCommand([])).toEqual({ kind: 'start', open: true, serve: { dev: false } });
  });

  test('--no-open starts without opening the browser', () => {
    expect(parseCommand(['--no-open'])).toEqual({
      kind: 'start',
      open: false,
      serve: { dev: false },
    });
  });

  test('--dev serves the Web UI from its source', () => {
    expect(parseCommand(['--dev'])).toEqual({ kind: 'start', open: true, serve: { dev: true } });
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

  test('mcp serves MCP tools', () => {
    expect(parseCommand(['mcp'])).toEqual({ kind: 'mcp', serve: { dev: false } });
  });

  test('rejects unknown options and arguments', () => {
    expect(parseCommand(['--host', '1']).kind).toBe('invalid');
    expect(parseCommand(['mcp', 'extra']).kind).toBe('invalid');
    expect(parseCommand(['serve']).kind).toBe('invalid');
  });
});
