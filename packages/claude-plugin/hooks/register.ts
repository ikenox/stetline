import type { Register } from 'claude-code';

import { drawFeedback, parseFeedback } from './feedback-row.tsx';

// The kaiko plugin's mod. The command is named after the plugin (`/kaiko`) and talks to the MCP
// server of the same plugin, through its tools, and to the feedback feed one of them leads to.

/** The key of Kaiko's MCP server in the plugin's .mcp.json. */
const SERVER = 'kaiko';

/** How long a read of the feed waits for feedback, and how long the request may take, at most. */
const WAIT_SECONDS = 25;
const READ_TIMEOUT_MS = (WAIT_SECONDS + 15) * 1000;

type FeedRead = {
  readonly feedback: readonly { readonly text: string; readonly cursor: string }[];
  readonly cursor: string;
};

const textOf = (result: { readonly content: readonly { readonly type: string }[] }): string => {
  for (const block of result.content) {
    if (block.type === 'text' && 'text' in block && typeof block.text === 'string') {
      return block.text;
    }
  }
  return '';
};

/** The field `key` of `value`, when it is an object that has one. */
const field = (value: unknown, key: string): unknown =>
  typeof value === 'object' && value !== null ? Reflect.get(value, key) : undefined;

/** A read of the feedback feed, as `kaiko_feedback_feed` describes it; throws on anything else. */
const feedReadOf = (text: string): FeedRead => {
  const value: unknown = JSON.parse(text);
  const cursor = field(value, 'cursor');
  const feedback = field(value, 'feedback');
  const items = Array.isArray(feedback)
    ? feedback.map((item: unknown) => ({
        text: field(item, 'text'),
        cursor: field(item, 'cursor'),
      }))
    : [];
  if (
    typeof cursor === 'string' &&
    Array.isArray(feedback) &&
    items.every(
      (item): item is FeedRead['feedback'][number] =>
        typeof item.text === 'string' && typeof item.cursor === 'string',
    )
  ) {
    return { feedback: items, cursor };
  }
  throw new Error(`the feedback feed answered what it should not: ${text.slice(0, 200)}`);
};

/** The feed's URL in a kaiko_feedback_feed result: null while nothing is open. */
const feedUrlOf = (structured: unknown): string | null => {
  const url = field(structured, 'url');
  if (typeof url === 'string' || url === null) {
    return url;
  }
  throw new Error(`kaiko_feedback_feed answered what it should not: ${JSON.stringify(structured)}`);
};

/**
 * The key in the plugin's store under which a session keeps the cursor of the feed it has read up
 * to: a reload of the mod goes on from there. The store is shared by sessions, hence the session.
 */
const cursorKey = (session: string) => `cursor:${session}`;

/** What `/kaiko` was asked to open, as kaiko_open takes it. */
type OpenArgs = { readonly base?: string; readonly worktree?: string; readonly branch?: string };

const OPTIONS = ['base', 'worktree', 'branch'] as const;

/** The words of `/kaiko`'s arguments: split at spaces, except inside double or single quotes. */
const words = (args: string): string[] =>
  [...args.matchAll(/"([^"]*)"|'([^']*)'|(\S+)/g)].map(
    (match) => match[1] ?? match[2] ?? match[3] ?? '',
  );

/**
 * `/kaiko [--base <rev>] [--worktree <path> | --branch <name>]` (REQ-PLUGIN-OPEN), or why it
 * cannot be read.
 */
const parseOpenArgs = (args: string): OpenArgs | string => {
  const parsed: Record<string, string> = {};
  const given = words(args);
  for (let index = 0; index < given.length; index++) {
    const word = given[index] ?? '';
    const [flag = '', inline] = word.split(/=(.*)/s);
    const name = OPTIONS.find((option) => flag === `--${option}`);
    if (name === undefined) {
      return `unexpected argument: ${word}`;
    }
    const value = inline ?? given[++index];
    if (value === undefined || value === '') {
      return `--${name} needs a value`;
    }
    parsed[name] = value;
  }
  if (parsed['worktree'] !== undefined && parsed['branch'] !== undefined) {
    return 'give --worktree or --branch, not both';
  }
  return parsed;
};

export const register: Register = (on) => {
  // The plugin has one status line, which two things write: the feedback loop, when a read fails
  // (`Kaiko: <error>`, kept until the loop works again), and /kaiko, which says what it is
  // waiting for until the Web UI opens. /kaiko's line comes first while it runs; once it is done
  // the loop's line, as it is then, comes back, so /kaiko never clears an error the loop reported.
  let loopLine: string | undefined;
  let commandLine: string | undefined;

  on('session.start', async ($, e, next) => {
    const started = await next(e);
    await $.command.register({
      name: $.plugin.name,
      description: 'Open Kaiko to review the diff line by line',
    });
    // Why feedback does not arrive goes in the transcript (REQ-PLUGIN-ERROR), where it stays
    // without --debug, and on the status line until the loop works again. A failure that
    // repeats on every turn of the loop is written once.
    const fail = (error: string) => {
      const line = `Kaiko: ${error}`;
      if (line !== loopLine) {
        $.ui.log(line);
      }
      loopLine = line;
      $.ui.status(commandLine ?? loopLine);
    };
    const recover = () => {
      if (loopLine !== undefined) {
        $.ui.log('Kaiko: receiving feedback again');
        loopLine = undefined;
        $.ui.status(commandLine);
      }
    };
    // Reads the feed of the feedback sent from the Web UI (each read answers as soon as some is
    // sent, or empty after its wait) and sends each piece to the session, which takes it in even
    // in the middle of a turn; one read at a time. The feed's URL comes from the MCP server, and is
    // asked for again after a read fails, as when an app server or the MCP server (/mcp) has
    // started again. A server it cannot connect to is tried again on the next tick, so a server
    // that was slow to start does not leave the session without feedback.
    //
    // The feed is read over HTTP, not through an MCP tool: a tool call that spans a sleep of the
    // computer is turned into a background task, which wakes the model when it ends.
    const session = await $.session.id();
    const stored: unknown = await $.store.get(cursorKey(session)).catch(() => undefined);
    let cursor = typeof stored === 'string' ? stored : undefined;
    const advance = async (to: string) => {
      if (to !== cursor) {
        cursor = to;
        await $.store.set(cursorKey(session), to);
      }
    };
    let feed: string | undefined;
    let reading = false;
    const read = async () => {
      const isAsked = feed === undefined;
      if (feed === undefined) {
        const connected = await $.mcp.connect(SERVER);
        if (!connected.isConnected) {
          if (loopLine === undefined) {
            $.ui.toast(`Kaiko is not connected: ${connected.message}`);
          }
          fail(`not connected: ${connected.message}`);
          return;
        }
        const result = await $.mcp.call(connected.server, 'kaiko_feedback_feed', {});
        if (result.isError === true) {
          fail(`kaiko_feedback_feed failed: ${textOf(result)}`);
          return;
        }
        const url = feedUrlOf(result.structuredContent);
        if (url === null) {
          // Nothing is open yet, so no feedback can come; ask again on the next tick.
          recover();
          return;
        }
        feed = url;
      }
      const query = new URLSearchParams({ wait: String(WAIT_SECONDS) });
      if (cursor !== undefined) {
        query.set('after', cursor);
      }
      let answer: FeedRead;
      try {
        const response = await $.http.fetch(`${feed}?${query.toString()}`, {
          timeoutMs: READ_TIMEOUT_MS,
        });
        if (!response.ok) {
          throw new Error(`the feedback feed answered ${response.status}: ${response.text}`);
        }
        answer = feedReadOf(response.text);
      } catch (error) {
        feed = undefined;
        // A URL kept from an earlier read may be gone with its app server (started again, or
        // closed), and is asked for again on the next tick; only one just asked for that cannot
        // be read is a failure.
        if (isAsked) {
          throw error;
        }
        return;
      }
      recover();
      // The cursor moves past each piece once it is sent, so that a reload halfway through a
      // read neither sends a piece again nor skips one.
      for (const item of answer.feedback) {
        await $.prompt.submit({ text: item.text });
        await advance(item.cursor);
      }
      await advance(answer.cursor);
    };
    $.clock.every(1000, () => {
      if (reading) {
        return;
      }
      reading = true;
      read()
        .catch((error: unknown) => fail(error instanceof Error ? error.message : String(error)))
        .finally(() => {
          reading = false;
        });
    });
    return started;
  });

  // The cursor is the session's alone, and ends with it.
  on('session.end', async ($, e, next) => {
    await $.store.delete(cursorKey(await $.session.id())).catch(() => undefined);
    return next(e);
  });

  // The rows of the messages this plugin sent: drawn as what the comment is about (REQ-PLUGIN-ROW).
  // A message it cannot read back is drawn as the engine draws it.
  on(
    'ui.render',
    { component: 'UserMessage', props: { origin: { kind: 'plugin' } } },
    async ($, e, next) => {
      const { origin } = e.props;
      const message =
        origin.kind === 'plugin' && origin.name === $.plugin.name
          ? parseFeedback(e.props.text)
          : undefined;
      return (message === undefined ? undefined : drawFeedback($, e, message)) ?? next(e);
    },
  );

  // /kaiko: opens the Web UI of a target against a base, by default the session's working tree
  // (which follows a move to a worktree and /cd, unlike the MCP server's own directory), in the
  // desktop app's browser pane, or else in the default browser.
  on('command.run', async ($, e, next) => {
    if (e.command !== $.plugin.name) {
      return next(e);
    }
    const asked = parseOpenArgs(e.args);
    if (typeof asked === 'string') {
      return {
        text: `Kaiko did not open: ${asked}\nUsage: /kaiko [--base <rev>] [--worktree <path> | --branch <name>]`,
      };
    }
    // The status line says what /kaiko waits for: the stages below, one line each.
    const stage = (text: string) => {
      commandLine = `Kaiko: ${text}`;
      $.ui.status(commandLine);
    };
    try {
      stage('connecting…');
      const connected = await $.mcp.connect(SERVER);
      if (!connected.isConnected) {
        return { text: `Kaiko is not connected: ${connected.message}` };
      }
      const cwd = await $.session.cwd();
      // Starts the app server, if it is not up (in development, Vite and a rebuild of the Web UI
      // too), and answers its URL.
      stage('starting the app server…');
      // The pane opens new tabs inside it, over the review: its URL has the Web UI open links in
      // the default browser (REQ-WEB-LINK).
      const opened = await $.mcp.call(connected.server, 'kaiko_open', {
        cwd,
        ...asked,
        embedded: true,
      });
      if (opened.isError === true) {
        return { text: `Kaiko did not open: ${textOf(opened)}` };
      }
      const url = textOf(opened);
      stage('opening the browser pane…');
      try {
        await $.tool.call({ tool: 'mcp__Claude_Browser__preview_start', url });
        // Opening a page does not bring the pane into view; show it so the person sees Kaiko.
        await $.tool
          .call({ tool: 'mcp__ccd_view__show_pane', pane: 'preview' })
          .catch(() => undefined);
        return { text: `Opened Kaiko in the browser pane: ${url}` };
      } catch (error) {
        // Expected outside the desktop app, which alone has the browser pane: written to the
        // debug log only, in case the pane was there and failed.
        $.ui.log(`Kaiko: no browser pane: ${String(error)}`, { to: 'debug' });
        stage('opening the default browser…');
        const browsed = await $.mcp.call(connected.server, 'kaiko_open', {
          cwd,
          ...asked,
          open_browser: true,
        });
        if (browsed.isError === true) {
          return { text: `Kaiko did not open the browser: ${textOf(browsed)}` };
        }
        return { text: `Opened Kaiko in the default browser: ${textOf(browsed)}` };
      }
    } finally {
      commandLine = undefined;
      $.ui.status(loopLine);
    }
  });
};
