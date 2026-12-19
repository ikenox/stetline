import { describe, test } from 'vitest';

// `claude plugin test`, which runs the claude-plugin's requirement tests, has no test.todo, so the
// claude-plugin's requirements not implemented yet are listed here until their tests are written in
// packages/claude-plugin/acceptance-test.
describe('the Claude Code plugin', () => {
  test.todo(
    'REQ-PLUGIN-SURFACES: feedback reaches the session both on the desktop and in the terminal',
  );
  test.todo('REQ-PLUGIN-REFRESH-ON-TURN: the Web UI reloads when a turn ends');
});
