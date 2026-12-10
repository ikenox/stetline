import { describe, expect, test } from 'vitest';

import { parseCommand } from './command';

describe('parseCommand', () => {
  test('starts the app server and opens the browser by default', () => {
    expect(parseCommand([])).toEqual({ kind: 'start', open: true, dev: false });
  });

  test('--no-open starts without opening the browser', () => {
    expect(parseCommand(['--no-open'])).toEqual({ kind: 'start', open: false, dev: false });
  });

  test('--dev serves the Web UI from its source', () => {
    expect(parseCommand(['--dev'])).toEqual({ kind: 'start', open: true, dev: true });
    expect(parseCommand(['mcp', '--dev'])).toEqual({ kind: 'mcp', dev: true });
  });

  test('mcp serves MCP tools', () => {
    expect(parseCommand(['mcp'])).toEqual({ kind: 'mcp', dev: false });
  });

  test('rejects unknown options and arguments', () => {
    expect(parseCommand(['--port', '1']).kind).toBe('invalid');
    expect(parseCommand(['mcp', 'extra']).kind).toBe('invalid');
    expect(parseCommand(['serve']).kind).toBe('invalid');
  });
});
