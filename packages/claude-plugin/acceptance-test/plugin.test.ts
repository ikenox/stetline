import type { On } from 'claude-code';
import { expect, mock, test } from 'claude-code/testing';
import type { Engine } from 'claude-code/testing';

const SERVER = 'plugin:kaiko:kaiko';
const URL = 'http://127.0.0.1:4000/token/';

type Feedback = { readonly text: string; readonly mode: 'fill' | 'submit' };

/**
 * Stands in for the engine beneath the plugin: Kaiko's MCP server, which hands out `feedback`
 * once, and records the plugin's calls.
 */
const engine = (
  on: On,
  options: { feedback?: readonly Feedback[]; browserPane?: boolean; cwd?: string },
) => {
  const calls: { tool: string; args: Record<string, unknown> }[] = [];
  const filled: string[] = [];
  const submitted: string[] = [];
  const opened: string[] = [];
  let pending = [...(options.feedback ?? [])];
  on('session.start', (_, e) => ({ cwd: e.cwd }));
  on('session.cwd', () => ({ value: options.cwd ?? '/repo' }));
  on('command.register', (_, e) => ({ value: { command: e.name } }));
  on('mcp.connect', () => ({ value: { isConnected: true, server: SERVER } }));
  on('mcp.call', (_, e) => {
    calls.push({ tool: e.tool, args: e.args });
    if (e.tool === 'kaiko_open') {
      return { value: { content: [{ type: 'text', text: URL }], isError: false } };
    }
    const feedback = pending;
    pending = [];
    return {
      value: { content: [{ type: 'text', text: JSON.stringify({ feedback }) }], isError: false },
    };
  });
  on('tool.call', { tool: 'mcp__Claude_Browser__preview_start' }, (_, e) => {
    if (options.browserPane !== true) {
      throw new Error('no such tool');
    }
    opened.push(String(e.url));
    return { result: { content: [] } };
  });
  on('tool.call', { tool: 'mcp__ccd_view__show_pane' }, () => ({ result: { content: [] } }));
  on('prompt.fill', (_, e) => {
    filled.push(e.text);
    return { isFilled: true, text: e.text, cursor: e.text.length };
  });
  on('prompt.submit', (_, e) => {
    submitted.push(e.text);
    return { text: e.text };
  });
  return { calls, filled, submitted, opened };
};

const start = ($: Engine) =>
  $.session.start({ cwd: '/repo', surface: 'desktop', isInteractive: true });

/** /kaiko, typed by the person in the desktop app. */
const runKaiko = ($: Engine) =>
  $.command.run({
    command: 'kaiko',
    args: '',
    origin: { kind: 'composer' },
    presentation: { isFullscreen: false, columns: 120 },
  });

test('REQ-PLUGIN-OPEN: /kaiko opens the Web UI in the browser pane', async ($, on) => {
  const seen = engine(on, { browserPane: true });
  await start($);
  const result = await runKaiko($);
  expect(seen.opened).toEqual([URL]);
  expect(JSON.stringify(result)).toContain(URL);
});

test('REQ-PLUGIN-OPEN: without the browser pane, /kaiko has the server open the default browser', async ($, on) => {
  const seen = engine(on, { browserPane: false });
  await start($);
  await runKaiko($);
  expect(seen.calls).toContainEqual({
    tool: 'kaiko_open',
    args: { cwd: '/repo', open_browser: true },
  });
});

test('REQ-PLUGIN-WORKTREE: /kaiko shows the working tree the session works in', async ($, on) => {
  const worktree = '/repo/.claude/worktrees/topic';
  const seen = engine(on, { browserPane: true, cwd: worktree });
  await start($);
  await runKaiko($);
  expect(seen.calls).toContainEqual({ tool: 'kaiko_open', args: { cwd: worktree } });
});

test('REQ-PLUGIN-FILL, REQ-PLUGIN-SUBMIT: feedback goes into the prompt box or is sent, as asked', async ($, on) => {
  const clock = mock.clock(on);
  const seen = engine(on, {
    feedback: [
      { text: 'into the box', mode: 'fill' },
      { text: 'send it', mode: 'submit' },
    ],
  });
  await start($);
  await clock.advance(1000);
  expect(seen.calls[0]).toEqual({ tool: 'kaiko_take_feedback', args: { wait_seconds: 20 } });
  expect(seen.filled).toEqual(['into the box']);
  expect(seen.submitted).toEqual(['send it']);
});
