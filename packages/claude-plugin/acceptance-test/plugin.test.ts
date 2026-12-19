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
    /** How many times connecting fails before it succeeds. */
    connectFailures?: number;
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
  /** The lines the plugin wrote to the transcript. */
  const logs: string[] = [];
  const toasts: string[] = [];
  let connectFailures = options.connectFailures ?? 0;
  let pending = [...(options.feedback ?? [])];
  on('session.start', (_, e) => ({ cwd: e.cwd }));
  on('session.cwd', () => ({ value: options.cwd ?? '/repo' }));
  on('command.register', (_, e) => ({ value: { command: e.name } }));
  on('mcp.connect', () => {
    if (connectFailures > 0) {
      connectFailures--;
      return { value: { isConnected: false, reason: 'failed', message: 'server failed to start' } };
    }
    return { value: { isConnected: true, server: SERVER } };
  });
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
  on('ui.log', (_, e) => {
    if (e.to === 'transcript') {
      logs.push(e.text);
    }
    return { value: undefined };
  });
  on('ui.toast', (_, e) => {
    toasts.push(e.text);
    return { value: undefined };
  });
  return { calls, filled, submitted, opened, statuses, logs, toasts };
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
  // The URL for a browser embedded in an app, whose links open in the default browser.
  expect(seen.calls.filter((call) => call.tool === 'kaiko_open')).toEqual([
    { tool: 'kaiko_open', args: { cwd: '/repo', embedded: true } },
  ]);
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
    {
      tool: 'kaiko_open',
      args: { cwd: '/repo', base: 'origin/main', branch: 'origin/feature', embedded: true },
    },
    { tool: 'kaiko_open', args: { cwd: '/repo', worktree: '../my tree', embedded: true } },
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
  expect(seen.calls).toContainEqual({
    tool: 'kaiko_open',
    args: { cwd: worktree, embedded: true },
  });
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

test('REQ-PLUGIN-ERROR: a failure to take feedback is written to the transcript once while it repeats', async ($, on) => {
  const clock = mock.clock(on);
  const seen = engine(on, { feedbackError: 'server gone' });
  await start($);
  await clock.advance(1000);
  await clock.advance(1000);
  await clock.advance(1000);
  expect(seen.logs.length).toBe(1);
  expect(seen.logs[0]).toContain('server gone');
});

test('REQ-PLUGIN-ERROR: a server it cannot connect to is connected again, and the recovery is written', async ($, on) => {
  const clock = mock.clock(on);
  const seen = engine(on, {
    connectFailures: 2,
    feedback: [{ text: 'a comment', mode: 'submit' }],
  });
  await start($);
  await clock.advance(1000);
  await clock.advance(1000);
  expect(seen.toasts).toEqual(['Kaiko is not connected: server failed to start']);
  expect(seen.logs).toEqual(['Kaiko: not connected: server failed to start']);
  expect(seen.statuses.at(-1)).toBe('Kaiko: not connected: server failed to start');
  await clock.advance(1000);
  expect(seen.submitted).toEqual(['a comment']);
  expect(seen.logs.at(-1)).toBe('Kaiko: receiving feedback again');
  expect(seen.statuses.at(-1)).toBeUndefined();
});

/** A comment's message, as `formatComment` (packages/review/src/feedback.ts) writes it. */
const COMMENT = [
  '<!-- kaiko-feedback {"kind":"comment","id":"c1","path":"src/a.ts","newLines":[2,3],"oldLines":[2,2],"summary":"Rename **a**."} -->',
  'In `src/a.ts` at lines 2-3 (Kaiko comment c1):',
  '```diff',
  '-const a = 1;',
  '+const a = 2;',
  '+const b = 3;',
  '```',
  'Rename **a**.',
  '',
  'It reads as a count.',
].join('\n');

/** A reply's message, as `formatReply` (packages/review/src/feedback.ts) writes it. */
const REPLY = [
  '<!-- kaiko-feedback {"kind":"reply","id":"c2","path":"src/b.ts","newLines":null,"oldLines":[5,5],"summary":"Never mind, it was not."} -->',
  'Reply to Kaiko comment c2 in `src/b.ts` at removed line 5:',
  '> Why remove this?',
  '',
  'Never mind, it was not.',
].join('\n');

const row = (
  $: Engine,
  surface: 'terminal' | 'desktop',
  text: string,
  options: { isExpanded?: boolean; plugin?: string } = {},
) =>
  $.ui.mount({
    plugin: 'kaiko',
    surface,
    component: 'UserMessage',
    props: {
      text,
      origin: { kind: 'plugin', name: options.plugin ?? 'kaiko' },
      isExpanded: options.isExpanded ?? false,
    },
  });

/** The card's title and its Markdown. */
const card = async (ui: Awaited<ReturnType<typeof row>>) => ({
  title: (await ui.find({ type: 'Text' }))?.text,
  body: (await ui.findAll({ type: 'Markdown' })).map((found) => found.props['text']),
});

test('REQ-PLUGIN-ROW: on the desktop, a comment is a card headed by the file and its lines, with the excerpt and the comment', async ($) => {
  const ui = await row($, 'desktop', COMMENT);
  expect(await card(ui)).toEqual({
    title: '💬 Kaiko comment · src/a.ts:2-3',
    body: [
      [
        '```diff',
        '-const a = 1;',
        '+const a = 2;',
        '+const b = 3;',
        '```',
        'Rename **a**.',
        '',
        'It reads as a count.',
      ].join('\n'),
    ],
  });
  await ui.unmount();
});

test('REQ-PLUGIN-ROW: on the desktop, a reply shows the comment it answers, then the reply', async ($) => {
  const ui = await row($, 'desktop', REPLY);
  expect(await card(ui)).toEqual({
    title: '💬 Kaiko reply · src/b.ts:5 (removed)',
    body: ['> Why remove this?\n\nNever mind, it was not.'],
  });
  await ui.unmount();
});

test('REQ-PLUGIN-ROW: the engine’s framing line before the message is not read', async ($) => {
  const ui = await row($, 'desktop', `The kaiko plugin sent a message:\n${COMMENT}`);
  expect((await card(ui)).title).toBe('💬 Kaiko comment · src/a.ts:2-3');
  await ui.unmount();
});

test('REQ-PLUGIN-ROW: in the terminal, a folded row is one line, and an unfolded one the message as sent', async ($) => {
  const folded = await row($, 'terminal', COMMENT);
  expect((await folded.find({ type: 'Text' }))?.text).toBe(
    '💬 Kaiko comment · src/a.ts:2-3 — Rename **a**.',
  );
  await folded.unmount();
  const reply = await row($, 'terminal', REPLY);
  expect((await reply.find({ type: 'Text' }))?.text).toBe(
    '💬 Kaiko reply · src/b.ts:5 (removed) — Never mind, it was not.',
  );
  await reply.unmount();
  const unfolded = await row($, 'terminal', COMMENT, { isExpanded: true });
  expect(await unfolded.find({ type: 'Text', text: /Kaiko comment/ })).toBeUndefined();
  await unfolded.unmount();
});

test('REQ-PLUGIN-ROW: a message without the marker, with a broken one, or another plugin’s, is drawn as it is', async ($) => {
  const broken = COMMENT.replace('"kind":"comment"', '"kind":"other"');
  for (const surface of ['terminal', 'desktop'] as const) {
    for (const ui of [
      await row($, surface, 'a comment'),
      await row($, surface, broken),
      await row($, surface, COMMENT, { plugin: 'other' }),
    ]) {
      expect(await ui.find({ type: 'Text', text: /Kaiko/ })).toBeUndefined();
      expect(await ui.find({ type: 'Markdown' })).toBeUndefined();
      await ui.unmount();
    }
  }
});
