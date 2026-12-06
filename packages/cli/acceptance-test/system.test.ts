import { describe, test } from 'vitest';

describe('the whole system', () => {
  test.todo(
    'REQ-SYSTEM-STANDALONE: works without an agent and from any MCP client without the mod',
  );
  test.todo('REQ-SYSTEM-CLAUDE-CODE: comments reach the session from /kaiko in Claude Code');
  test.todo('REQ-SYSTEM-SESSION-BINDING: feedback reaches only the session that opened the Web UI');
  test.todo('REQ-SYSTEM-FEEDBACK-IMMEDIATE: feedback reaches the session at once');
  test.todo('REQ-SYSTEM-REFRESH-ON-TURN: the Web UI reloads when a turn ends');
});
