import type { On } from 'claude-code';
import { expect, mock, test } from 'claude-code/testing';
import type { Engine } from 'claude-code/testing';

const SERVER = 'plugin:stetline:stetline';
const URL = 'http://127.0.0.1:4000/token/';
const FEED = 'http://127.0.0.1:5000/feed-token/feedback';
const SESSION = 'session-1';

/**
 * Stands in for the engine beneath the plugin: Stetline's MCP server, whose feedback feed holds
 * `feedback` (a cursor `log.<n>` points after the n-th piece), the plugin's store, and records of
 * the plugin's calls and reads.
 */
const engine = (
  on: On,
  options: {
    feedback?: readonly string[];
    /** Why every read of the feed fails, if it does. */
    feedError?: string;
    /** Which reads of the feed fail, counted from 0. */
    failingReads?: readonly number[];
    /** Holds back the answer to each read of the feed until it resolves. */
    holdRead?: () => Promise<void>;
    /** How many times the server answers that nothing is open before it answers the feed. */
    unopened?: number;
    /** How many times connecting fails before it succeeds. */
    connectFailures?: number;
    browserPane?: boolean;
    cwd?: string;
    /** The plugin's store as the session starts. */
    store?: Readonly<Record<string, unknown>>;
  },
) => {
  const calls: { tool: string; args: Record<string, unknown> }[] = [];
  /** The reads of the feed: their URLs. */
  const reads: URL[] = [];
  const filled: string[] = [];
  const submitted: string[] = [];
  const opened: string[] = [];
  /** The plugin's status line after each change; undefined when it is cleared. */
  const statuses: (string | undefined)[] = [];
  /** The lines the plugin wrote to the transcript. */
  const logs: string[] = [];
  const toasts: string[] = [];
  const store = new Map(Object.entries(options.store ?? {}));
  let connectFailures = options.connectFailures ?? 0;
  let unopened = options.unopened ?? 0;
  on('session.start', (_, e) => ({ cwd: e.cwd }));
  on('session.cwd', () => ({ value: options.cwd ?? '/repo' }));
  on('session.id', () => ({ value: SESSION }));
  on('session.end', () => ({ sessionId: SESSION }));
  on('command.register', (_, e) => ({ value: { command: e.name } }));
  on('store.get', (_, e) => ({ value: store.get(e.key) }));
  on('store.set', (_, e) => {
    store.set(e.key, e.value);
    return { value: undefined };
  });
  on('store.delete', (_, e) => {
    store.delete(e.key);
    return { value: undefined };
  });
  on('mcp.connect', () => {
    if (connectFailures > 0) {
      connectFailures--;
      return { value: { isConnected: false, reason: 'failed', message: 'server failed to start' } };
    }
    return { value: { isConnected: true, server: SERVER } };
  });
  on('mcp.call', (_, e) => {
    calls.push({ tool: e.tool, args: e.args });
    if (e.tool === 'stetline_open') {
      return { value: { content: [{ type: 'text', text: URL }], isError: false } };
    }
    if (e.tool === 'stetline_feedback_feed') {
      const url = unopened > 0 ? null : FEED;
      unopened = Math.max(0, unopened - 1);
      return {
        value: {
          content: [{ type: 'text', text: url ?? 'Nothing is open' }],
          structuredContent: { url },
          isError: false,
        },
      };
    }
    return { value: { content: [], isError: true } };
  });
  on('http.fetch', async (_, e) => {
    const url = new globalThis.URL(e.url);
    reads.push(url);
    const index = reads.length - 1;
    await options.holdRead?.();
    if (options.feedError !== undefined) {
      return { deny: options.feedError };
    }
    if (options.failingReads?.includes(index) === true) {
      return { deny: 'connection refused' };
    }
    const feedback = options.feedback ?? [];
    const after = /^log\.(\d+)$/.exec(url.searchParams.get('after') ?? '')?.[1];
    const from = after === undefined ? 0 : Number(after);
    const answer = {
      feedback: feedback
        .slice(from)
        .map((text, index) => ({ text, cursor: `log.${from + index + 1}` })),
      cursor: `log.${feedback.length}`,
    };
    return { value: { status: 200, ok: true, headers: {}, text: JSON.stringify(answer) } };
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
  return { calls, reads, filled, submitted, opened, statuses, logs, toasts, store };
};

const start = ($: Engine) =>
  $.session.start({ cwd: '/repo', surface: 'desktop', isInteractive: true });

/** /stetline, typed by the person in the desktop app. */
const runOpenCommand = ($: Engine, args = '') =>
  $.command.run({
    command: 'stetline',
    args,
    origin: { kind: 'composer' },
    presentation: { isFullscreen: false, columns: 120 },
  });

test('REQ-PLUGIN-OPEN: /stetline opens the Web UI in the browser pane', async ($, on) => {
  const seen = engine(on, { browserPane: true });
  await start($);
  const result = await runOpenCommand($);
  expect(seen.opened).toEqual([URL]);
  expect(JSON.stringify(result)).toContain(URL);
  // The URL for a browser embedded in an app, whose links open in the default browser.
  expect(seen.calls.filter((call) => call.tool === 'stetline_open')).toEqual([
    { tool: 'stetline_open', args: { cwd: '/repo', embedded: true } },
  ]);
});

test('REQ-PLUGIN-OPEN: without the browser pane, /stetline has the server open the default browser', async ($, on) => {
  const seen = engine(on, { browserPane: false });
  await start($);
  await runOpenCommand($);
  expect(seen.calls).toContainEqual({
    tool: 'stetline_open',
    args: { cwd: '/repo', open_browser: true },
  });
});

test('REQ-PLUGIN-OPEN: while /stetline waits, the status line says what for, and is cleared after', async ($, on) => {
  const seen = engine(on, { browserPane: true });
  await start($);
  await runOpenCommand($);
  expect(seen.statuses).toEqual([
    'Stetline: connecting…',
    'Stetline: starting the app server…',
    'Stetline: opening the browser pane…',
    undefined,
  ]);
});

test('REQ-PLUGIN-OPEN: /stetline leaves the error the feedback loop put on the status line', async ($, on) => {
  const clock = mock.clock(on);
  const seen = engine(on, { browserPane: true, feedError: 'server gone' });
  await start($);
  await clock.advance(1000);
  const error = seen.statuses.at(-1);
  expect(error).toContain('server gone');
  await runOpenCommand($);
  expect(seen.statuses.at(-2)).toBe('Stetline: opening the browser pane…');
  expect(seen.statuses.at(-1)).toBe(error);
});

test('REQ-PLUGIN-OPEN: /stetline passes the base and the target it was given to stetline_open', async ($, on) => {
  const seen = engine(on, { browserPane: true });
  await start($);
  await runOpenCommand($, '--base origin/main --branch=origin/feature');
  await runOpenCommand($, '--worktree "../my tree"');
  expect(seen.calls.filter((call) => call.tool === 'stetline_open')).toEqual([
    {
      tool: 'stetline_open',
      args: { cwd: '/repo', base: 'origin/main', branch: 'origin/feature', embedded: true },
    },
    { tool: 'stetline_open', args: { cwd: '/repo', worktree: '../my tree', embedded: true } },
  ]);
});

test('REQ-PLUGIN-OPEN: /stetline takes a pull request, by --from-pr or its number alone', async ($, on) => {
  const seen = engine(on, { browserPane: true });
  await start($);
  await runOpenCommand($, '123');
  await runOpenCommand($, '--from-pr 123 --remote');
  await runOpenCommand($, '--remote 123');
  expect(seen.calls.filter((call) => call.tool === 'stetline_open')).toEqual([
    { tool: 'stetline_open', args: { cwd: '/repo', from_pr: 123, embedded: true } },
    { tool: 'stetline_open', args: { cwd: '/repo', from_pr: 123, remote: true, embedded: true } },
    { tool: 'stetline_open', args: { cwd: '/repo', from_pr: 123, remote: true, embedded: true } },
  ]);
});

test('REQ-PLUGIN-OPEN: /stetline reports arguments it cannot read, without opening', async ($, on) => {
  const seen = engine(on, { browserPane: true });
  await start($);
  for (const args of [
    'main',
    '--base',
    '--worktree . --branch feature',
    '--default-browser=yes',
    '0',
    '1 2',
    '1 --from-pr 1',
    '--from-pr x',
    '1 --base main',
    '--remote',
  ]) {
    expect(JSON.stringify(await runOpenCommand($, args))).toContain('Stetline did not open');
  }
  expect(seen.calls.filter((call) => call.tool === 'stetline_open')).toEqual([]);
});

test('REQ-PLUGIN-DEFAULT-BROWSER: --default-browser opens the default browser, also where there is a browser pane', async ($, on) => {
  const seen = engine(on, { browserPane: true });
  await start($);
  const result = await runOpenCommand($, '--default-browser --base origin/main');
  expect(JSON.stringify(result)).toContain('in the default browser');
  expect(seen.opened).toEqual([]);
  expect(seen.calls.filter((call) => call.tool === 'stetline_open')).toEqual([
    { tool: 'stetline_open', args: { cwd: '/repo', base: 'origin/main', open_browser: true } },
  ]);
  expect(seen.statuses.at(-1)).toBeUndefined();
});

test('REQ-PLUGIN-WORKTREE: /stetline shows the working tree the session works in', async ($, on) => {
  const worktree = '/repo/.claude/worktrees/topic';
  const seen = engine(on, { browserPane: true, cwd: worktree });
  await start($);
  await runOpenCommand($);
  expect(seen.calls).toContainEqual({
    tool: 'stetline_open',
    args: { cwd: worktree, embedded: true },
  });
});

test('REQ-PLUGIN-SUBMIT: each piece of feedback is sent to the session as a prompt, once', async ($, on) => {
  const clock = mock.clock(on);
  const seen = engine(on, { feedback: ['a comment', 'a reply'] });
  await start($);
  await clock.advance(1000);
  expect(seen.calls).toEqual([{ tool: 'stetline_feedback_feed', args: {} }]);
  expect(`${seen.reads[0]?.origin}${seen.reads[0]?.pathname}`).toBe(FEED);
  expect(seen.reads[0]?.searchParams.get('after')).toBeNull();
  expect(seen.submitted).toEqual(['a comment', 'a reply']);
  expect(seen.filled).toEqual([]);
  // The next read goes on after what was sent, from the same feed.
  await clock.advance(1000);
  expect(seen.reads[1]?.searchParams.get('after')).toBe('log.2');
  expect(seen.calls).toHaveLength(1);
  expect(seen.submitted).toEqual(['a comment', 'a reply']);
});

test('REQ-PLUGIN-SUBMIT: the mod, loaded again, goes on after the feedback it sent', async ($, on) => {
  const clock = mock.clock(on);
  const seen = engine(on, {
    feedback: ['sent before the reload', 'sent after'],
    store: { [`cursor:${SESSION}`]: 'log.1' },
  });
  await start($);
  await clock.advance(1000);
  expect(seen.reads[0]?.searchParams.get('after')).toBe('log.1');
  expect(seen.submitted).toEqual(['sent after']);
  expect(seen.store.get(`cursor:${SESSION}`)).toBe('log.2');
});

test('REQ-PLUGIN-SUBMIT: the cursor kept for the session goes when the session ends', async ($, on) => {
  const clock = mock.clock(on);
  const seen = engine(on, { feedback: ['a comment'] });
  await start($);
  await clock.advance(1000);
  expect(seen.store.get(`cursor:${SESSION}`)).toBe('log.1');
  await $.session.end({ reason: 'other', sessionId: SESSION, resume: { id: SESSION } });
  expect(seen.store.has(`cursor:${SESSION}`)).toBe(false);
});

test('REQ-PLUGIN-ERROR: a feed that cannot be read is written to the transcript once while it repeats, and its URL asked for again', async ($, on) => {
  const clock = mock.clock(on);
  const seen = engine(on, { feedError: 'server gone' });
  await start($);
  await clock.advance(1000);
  await clock.advance(1000);
  await clock.advance(1000);
  expect(seen.logs.length).toBe(1);
  expect(seen.logs[0]).toContain('server gone');
  expect(seen.calls.filter((call) => call.tool === 'stetline_feedback_feed')).toHaveLength(3);
});

test('REQ-PLUGIN-SUBMIT, REQ-PLUGIN-ERROR: while nothing is open, it asks again quietly, and reads once something is', async ($, on) => {
  const clock = mock.clock(on);
  const seen = engine(on, { unopened: 2, feedback: ['a comment'] });
  await start($);
  await clock.advance(1000);
  await clock.advance(1000);
  expect(seen.reads).toEqual([]);
  expect(seen.logs).toEqual([]);
  await clock.advance(1000);
  expect(seen.submitted).toEqual(['a comment']);
  expect(seen.calls.filter((call) => call.tool === 'stetline_feedback_feed')).toHaveLength(3);
});

test('REQ-PLUGIN-SUBMIT, REQ-PLUGIN-ERROR: a feed URL gone with its app server is asked for again, without a failure written', async ($, on) => {
  const clock = mock.clock(on);
  const seen = engine(on, { failingReads: [1], feedback: ['a comment'] });
  await start($);
  await clock.advance(1000);
  await clock.advance(1000);
  await clock.advance(1000);
  expect(seen.logs).toEqual([]);
  expect(seen.statuses.filter((status) => status !== undefined)).toEqual([]);
  expect(seen.calls.filter((call) => call.tool === 'stetline_feedback_feed')).toHaveLength(2);
  expect(seen.reads[2]?.searchParams.get('after')).toBe('log.1');
  expect(seen.submitted).toEqual(['a comment']);
});

test('REQ-PLUGIN-ERROR: reads cut off by sleeps of the computer are read again, without a failure written', async ($, on) => {
  const clock = mock.clock(on);
  let asleep = true;
  const seen = engine(on, {
    failingReads: [0, 1, 2],
    feedback: ['a comment'],
    holdRead: async () => {
      if (asleep) {
        await clock.sleep(60_000);
      }
    },
  });
  await start($);
  // Each read starts in a short wake, and fails in the next one.
  await clock.advance(3 * 60_000 + 3000);
  expect(seen.reads.length).toBeGreaterThanOrEqual(3);
  asleep = false;
  await clock.advance(60_000 + 1000);
  expect(seen.logs).toEqual([]);
  expect(seen.statuses.filter((status) => status !== undefined)).toEqual([]);
  expect(seen.submitted).toEqual(['a comment']);
});

test('REQ-PLUGIN-ERROR: a feed that does not answer within the timeout while the computer is awake is written', async ($, on) => {
  const clock = mock.clock(on);
  const seen = engine(on, { feedError: 'timed out', holdRead: () => clock.sleep(40_000) });
  await start($);
  await clock.advance(42_000);
  expect(seen.logs.length).toBe(1);
  expect(seen.logs[0]).toContain('timed out');
});

test('REQ-PLUGIN-ERROR: a server it cannot connect to is connected again, and the recovery is written', async ($, on) => {
  const clock = mock.clock(on);
  const seen = engine(on, { connectFailures: 2, feedback: ['a comment'] });
  await start($);
  await clock.advance(1000);
  await clock.advance(1000);
  expect(seen.toasts).toEqual(['Stetline is not connected: server failed to start']);
  expect(seen.logs).toEqual(['Stetline: not connected: server failed to start']);
  expect(seen.statuses.at(-1)).toBe('Stetline: not connected: server failed to start');
  await clock.advance(1000);
  expect(seen.submitted).toEqual(['a comment']);
  expect(seen.logs.at(-1)).toBe('Stetline: receiving feedback again');
  expect(seen.statuses.at(-1)).toBeUndefined();
});

/** A comment's message, as `formatComment` (packages/review/src/feedback.ts) writes it. */
const COMMENT = [
  '<!-- stetline-feedback {"kind":"comment","id":"c1","path":"src/a.ts","newLines":[2,3],"oldLines":[2,2],"summary":"Rename **a**."} -->',
  'In `src/a.ts` at lines 2-3 (Stetline comment c1):',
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
  '<!-- stetline-feedback {"kind":"reply","id":"c2","path":"src/b.ts","newLines":null,"oldLines":[5,5],"summary":"Never mind, it was not."} -->',
  'Reply to Stetline comment c2 in `src/b.ts` at removed line 5:',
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
    plugin: 'stetline',
    surface,
    component: 'UserMessage',
    props: {
      text,
      origin: { kind: 'plugin', name: options.plugin ?? 'stetline' },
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
    title: '💬 Stetline comment · src/a.ts:2-3',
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
    title: '💬 Stetline reply · src/b.ts:5 (removed)',
    body: ['> Why remove this?\n\nNever mind, it was not.'],
  });
  await ui.unmount();
});

test('REQ-PLUGIN-ROW: the engine’s framing line before the message is not read', async ($) => {
  const ui = await row($, 'desktop', `The stetline plugin sent a message:\n${COMMENT}`);
  expect((await card(ui)).title).toBe('💬 Stetline comment · src/a.ts:2-3');
  await ui.unmount();
});

test('REQ-PLUGIN-ROW: in the terminal, a folded row is one line, and an unfolded one the message as sent', async ($) => {
  const folded = await row($, 'terminal', COMMENT);
  expect((await folded.find({ type: 'Text' }))?.text).toBe(
    '💬 Stetline comment · src/a.ts:2-3 — Rename **a**.',
  );
  await folded.unmount();
  const reply = await row($, 'terminal', REPLY);
  expect((await reply.find({ type: 'Text' }))?.text).toBe(
    '💬 Stetline reply · src/b.ts:5 (removed) — Never mind, it was not.',
  );
  await reply.unmount();
  const unfolded = await row($, 'terminal', COMMENT, { isExpanded: true });
  expect(await unfolded.find({ type: 'Text', text: /Stetline comment/ })).toBeUndefined();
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
      expect(await ui.find({ type: 'Text', text: /Stetline/ })).toBeUndefined();
      expect(await ui.find({ type: 'Markdown' })).toBeUndefined();
      await ui.unmount();
    }
  }
});
