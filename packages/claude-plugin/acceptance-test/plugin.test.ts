import type { On } from 'claude-code';
import { expect, mock, test } from 'claude-code/testing';
import type { Engine } from 'claude-code/testing';

const SERVER = 'plugin:kaiko:kaiko';
const URL = 'http://127.0.0.1:4000/token/';

type Feedback = { readonly text: string; readonly mode: 'submit' };

/**
 * Stands in for the engine beneath the plugin: Kaiko's MCP server, which hands out `feedback`
 * once, and records the plugin's calls.
 */
const engine = (
  on: On,
  options: {
    feedback?: readonly Feedback[];
    feedbackError?: string;
    browserPane?: boolean;
    cwd?: string;
  },
) => {
  const calls: { tool: string; args: Record<string, unknown> }[] = [];
  const filled: string[] = [];
  const submitted: string[] = [];
  const opened: string[] = [];
  /** The plugin's status line after each change; undefined when it is cleared. */
  const statuses: (string | undefined)[] = [];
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
    if (options.feedbackError !== undefined) {
      return { deny: options.feedbackError };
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
  on('ui.status', (_, e) => {
    statuses.push(e.text);
    return { value: undefined };
  });
  return { calls, filled, submitted, opened, statuses };
};

const start = ($: Engine) =>
  $.session.start({ cwd: '/repo', surface: 'desktop', isInteractive: true });

/** /kaiko, typed by the person in the desktop app. */
const runKaiko = ($: Engine, args = '') =>
  $.command.run({
    command: 'kaiko',
    args,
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

test('REQ-PLUGIN-OPEN: while /kaiko waits, the status line says what for, and is cleared after', async ($, on) => {
  const seen = engine(on, { browserPane: true });
  await start($);
  await runKaiko($);
  expect(seen.statuses).toEqual([
    'Kaiko: connecting…',
    'Kaiko: starting the app server…',
    'Kaiko: opening the browser pane…',
    undefined,
  ]);
});

test('REQ-PLUGIN-OPEN: /kaiko leaves the error the feedback loop put on the status line', async ($, on) => {
  const clock = mock.clock(on);
  const seen = engine(on, { browserPane: true, feedbackError: 'server gone' });
  await start($);
  await clock.advance(1000);
  const error = seen.statuses.at(-1);
  expect(error).toContain('server gone');
  await runKaiko($);
  expect(seen.statuses.at(-2)).toBe('Kaiko: opening the browser pane…');
  expect(seen.statuses.at(-1)).toBe(error);
});

test('REQ-PLUGIN-OPEN: /kaiko passes the base and the target it was given to kaiko_open', async ($, on) => {
  const seen = engine(on, { browserPane: true });
  await start($);
  await runKaiko($, '--base origin/main --branch=origin/feature');
  await runKaiko($, '--worktree "../my tree"');
  expect(seen.calls.filter((call) => call.tool === 'kaiko_open')).toEqual([
    { tool: 'kaiko_open', args: { cwd: '/repo', base: 'origin/main', branch: 'origin/feature' } },
    { tool: 'kaiko_open', args: { cwd: '/repo', worktree: '../my tree' } },
  ]);
});

test('REQ-PLUGIN-OPEN: /kaiko reports arguments it cannot read, without opening', async ($, on) => {
  const seen = engine(on, { browserPane: true });
  await start($);
  for (const args of ['main', '--base', '--worktree . --branch feature']) {
    expect(JSON.stringify(await runKaiko($, args))).toContain('Kaiko did not open');
  }
  expect(seen.calls.filter((call) => call.tool === 'kaiko_open')).toEqual([]);
});

test('REQ-PLUGIN-WORKTREE: /kaiko shows the working tree the session works in', async ($, on) => {
  const worktree = '/repo/.claude/worktrees/topic';
  const seen = engine(on, { browserPane: true, cwd: worktree });
  await start($);
  await runKaiko($);
  expect(seen.calls).toContainEqual({ tool: 'kaiko_open', args: { cwd: worktree } });
});

test('REQ-PLUGIN-SUBMIT: each piece of feedback is sent to the session as a prompt', async ($, on) => {
  const clock = mock.clock(on);
  const seen = engine(on, {
    feedback: [
      { text: 'a comment', mode: 'submit' },
      { text: 'a reply', mode: 'submit' },
    ],
  });
  await start($);
  await clock.advance(1000);
  expect(seen.calls[0]).toEqual({ tool: 'kaiko_take_feedback', args: { wait_seconds: 20 } });
  expect(seen.submitted).toEqual(['a comment', 'a reply']);
  expect(seen.filled).toEqual([]);
});
