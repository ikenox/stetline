import type { FeedbackRead } from '@stetline/mcp';
import type { Register } from 'claude-code';

import { drawFeedback, parseFeedback } from './feedback-row.tsx';

// The stetline plugin's mod. The command is named after the plugin (`/stetline`) and talks to the
// MCP server of the same plugin, through its tools, and to the feedback feed one of them leads to.

/** The key of Stetline's MCP server in the plugin's .mcp.json. */
const SERVER = 'stetline';

/** How long a read of the feed waits for feedback, and how long the request may take, at most. */
const WAIT_SECONDS = 25;
const READ_TIMEOUT_MS = (WAIT_SECONDS + 15) * 1000;

/**
 * A read that fails after longer than this spanned a sleep of the computer: awake, its timeout
 * would have ended it sooner.
 */
const SLEPT_MS = READ_TIMEOUT_MS + 5000;

const textOf = (result: { readonly content: readonly { readonly type: string }[] }): string => {
  for (const block of result.content) {
    if (block.type === 'text' && 'text' in block && typeof block.text === 'string') {
      return block.text;
    }
  }
  return '';
};

/** The feed's URL in a stetline_feedback_feed result: null while nothing is open. */
const feedUrlOf = (structured: unknown): string | null => {
  const url =
    typeof structured === 'object' && structured !== null && 'url' in structured
      ? structured.url
      : undefined;
  if (typeof url === 'string' || url === null) {
    return url;
  }
  throw new Error(
    `stetline_feedback_feed answered what it should not: ${JSON.stringify(structured)}`,
  );
};

/**
 * The key in the plugin's store under which a session keeps the cursor of the feed it has read up
 * to: a reload of the mod goes on from there. The store is shared by sessions, hence the session.
 */
const cursorKey = (session: string) => `cursor:${session}`;

/** What `/stetline` was asked to open, as stetline_open takes it. */
type OpenArgs = {
  readonly base?: string;
  readonly worktree?: string;
  readonly branch?: string;
  readonly from_pr?: number;
  readonly remote?: true;
};

/** `/stetline`'s arguments. */
type Asked = {
  readonly open: OpenArgs;
  /** Whether to open the default browser even where there is a browser pane. */
  readonly defaultBrowser: boolean;
};

const OPTIONS = ['base', 'worktree', 'branch', 'from-pr'] as const;

const ARGUMENTS =
  '[<PR number> [--remote] | [--base <rev>] [--worktree <path> | --branch <name>]] [--default-browser]';

/** The number of a pull request, as `--from-pr` takes it, or alone as its short form. */
const NUMBER = /^[1-9]\d*$/;

/** The words of `/stetline`'s arguments: split at spaces, except inside double or single quotes. */
const words = (args: string): string[] =>
  [...args.matchAll(/"([^"]*)"|'([^']*)'|(\S+)/g)].map(
    (match) => match[1] ?? match[2] ?? match[3] ?? '',
  );

/**
 * The arguments of `/stetline` (`ARGUMENTS`; REQ-PLUGIN-OPEN, REQ-PLUGIN-DEFAULT-BROWSER), or why they
 * cannot be read.
 */
const parseOpenArgs = (args: string): Asked | string => {
  const open: Record<string, string> = {};
  let defaultBrowser = false;
  let remote = false;
  const given = words(args);
  for (let index = 0; index < given.length; index++) {
    const word = given[index] ?? '';
    if (word === '--default-browser') {
      defaultBrowser = true;
      continue;
    }
    if (word === '--remote') {
      remote = true;
      continue;
    }
    if (NUMBER.test(word)) {
      if (open['from-pr'] !== undefined) {
        return 'give one pull request';
      }
      open['from-pr'] = word;
      continue;
    }
    const [flag = '', inline] = word.split(/=(.*)/s);
    const name = OPTIONS.find((option) => flag === `--${option}`);
    if (name === undefined) {
      return `unexpected argument: ${word}`;
    }
    const value = inline ?? given[++index];
    if (value === undefined || value === '') {
      return `--${name} needs a value`;
    }
    if (name === 'from-pr') {
      if (open[name] !== undefined) {
        return 'give one pull request';
      }
      if (!NUMBER.test(value)) {
        return `not the number of a pull request: ${value}`;
      }
    }
    open[name] = value;
  }
  const { 'from-pr': fromPr, ...rest } = open;
  if (fromPr !== undefined) {
    return Object.keys(rest).length > 0
      ? 'a pull request gives the target and the base: give no --base, --worktree or --branch'
      : { open: { from_pr: Number(fromPr), ...(remote ? { remote } : {}) }, defaultBrowser };
  }
  if (remote) {
    return '--remote needs a pull request';
  }
  if (open['worktree'] !== undefined && open['branch'] !== undefined) {
    return 'give --worktree or --branch, not both';
  }
  return { open: rest, defaultBrowser };
};

export const register: Register = (on) => {
  // The plugin has one status line, which two things write: the feedback loop, when a read fails
  // (`Stetline: <error>`, kept until the loop works again), and /stetline, which says what it is
  // waiting for until the Web UI opens. /stetline's line comes first while it runs; once it is done
  // the loop's line, as it is then, comes back, so /stetline never clears an error the loop
  // reported.
  let loopLine: string | undefined;
  let commandLine: string | undefined;

  on('session.start', async ($, e, next) => {
    const started = await next(e);
    await $.command.register({
      name: $.plugin.name,
      description: 'Open Stetline to review the diff line by line',
      argumentHint: ARGUMENTS,
    });
    // Why feedback does not arrive goes in the transcript (REQ-PLUGIN-ERROR), where it stays
    // without --debug, and on the status line until the loop works again. A failure that
    // repeats on every turn of the loop is written once.
    const fail = (error: string) => {
      const line = `Stetline: ${error}`;
      if (line !== loopLine) {
        $.ui.log(line);
      }
      loopLine = line;
      $.ui.status(commandLine ?? loopLine);
    };
    const recover = () => {
      if (loopLine !== undefined) {
        $.ui.log('Stetline: receiving feedback again');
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
            $.ui.toast(`Stetline is not connected: ${connected.message}`);
          }
          fail(`not connected: ${connected.message}`);
          return;
        }
        const result = await $.mcp.call(connected.server, 'stetline_feedback_feed', {});
        if (result.isError === true) {
          fail(`stetline_feedback_feed failed: ${textOf(result)}`);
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
      let answer: FeedbackRead;
      const startedAt = await $.clock.now();
      try {
        const response = await $.http.fetch(`${feed}?${query.toString()}`, {
          timeoutMs: READ_TIMEOUT_MS,
        });
        if (!response.ok) {
          throw new Error(`the feedback feed answered ${response.status}: ${response.text}`);
        }
        // The feed is Stetline's own, and answers as its contract says.
        answer = JSON.parse(response.text);
      } catch (error) {
        feed = undefined;
        // A URL kept from an earlier read may be gone with its app server (started again, or
        // closed), and is asked for again on the next tick; only one just asked for that cannot
        // be read is a failure. Nor is a read that spanned a sleep of the computer one: a sleeping
        // Mac wakes for a few seconds now and then, long enough to ask for the URL and start a read
        // that the next stretch of sleep cuts off.
        if (isAsked && (await $.clock.now()) - startedAt <= SLEPT_MS) {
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

  // /stetline: opens the Web UI of a target against a base, by default the session's working tree
  // (which follows a move to a worktree and /cd, unlike the MCP server's own directory), in the
  // desktop app's browser pane, or else (or with --default-browser) in the default browser.
  on('command.run', async ($, e, next) => {
    if (e.command !== $.plugin.name) {
      return next(e);
    }
    const asked = parseOpenArgs(e.args);
    if (typeof asked === 'string') {
      return { text: `Stetline did not open: ${asked}\nUsage: /stetline ${ARGUMENTS}` };
    }
    // The status line says what /stetline waits for: the stages below, one line each.
    const stage = (text: string) => {
      commandLine = `Stetline: ${text}`;
      $.ui.status(commandLine);
    };
    try {
      stage('connecting…');
      const connected = await $.mcp.connect(SERVER);
      if (!connected.isConnected) {
        return { text: `Stetline is not connected: ${connected.message}` };
      }
      const target = { cwd: await $.session.cwd(), ...asked.open };
      const openDefaultBrowser = async () => {
        const browsed = await $.mcp.call(connected.server, 'stetline_open', {
          ...target,
          open_browser: true,
        });
        return browsed.isError === true
          ? { text: `Stetline did not open the browser: ${textOf(browsed)}` }
          : { text: `Opened Stetline in the default browser: ${textOf(browsed)}` };
      };
      // Starts the app server, if it is not up (in development, Vite and a rebuild of the Web UI
      // too), and answers its URL.
      stage('starting the app server…');
      if (asked.defaultBrowser) {
        return await openDefaultBrowser();
      }
      // The pane opens new tabs inside it, over the review: its URL has the Web UI open links in
      // the default browser (REQ-WEB-LINK).
      const opened = await $.mcp.call(connected.server, 'stetline_open', {
        ...target,
        embedded: true,
      });
      if (opened.isError === true) {
        return { text: `Stetline did not open: ${textOf(opened)}` };
      }
      const url = textOf(opened);
      stage('opening the browser pane…');
      try {
        await $.tool.call({ tool: 'mcp__Claude_Browser__preview_start', url });
        // Opening a page does not bring the pane into view; show it so the person sees Stetline.
        await $.tool
          .call({ tool: 'mcp__ccd_view__show_pane', pane: 'preview' })
          .catch(() => undefined);
        return { text: `Opened Stetline in the browser pane: ${url}` };
      } catch (error) {
        // Expected outside the desktop app, which alone has the browser pane: written to the
        // debug log only, in case the pane was there and failed.
        $.ui.log(`Stetline: no browser pane: ${String(error)}`, { to: 'debug' });
        stage('opening the default browser…');
        return await openDefaultBrowser();
      }
    } finally {
      commandLine = undefined;
      $.ui.status(loopLine);
    }
  });
};
