import type { Register } from 'claude-code';

import { drawFeedback, parseFeedback } from './feedback-row.tsx';

// The kaiko plugin's mod. The command is named after the plugin (`/kaiko`) and talks to the MCP
// server of the same plugin, through its tools alone.

/** The key of Kaiko's MCP server in the plugin's .mcp.json. */
const SERVER = 'kaiko';

type Feedback = { readonly text: string };

const textOf = (result: { readonly content: readonly { readonly type: string }[] }): string => {
  for (const block of result.content) {
    if (block.type === 'text' && 'text' in block && typeof block.text === 'string') {
      return block.text;
    }
  }
  return '';
};

/**
 * The feedback in a kaiko_take_feedback result: `{ "feedback": [{ "text", "mode" }] }`. Each is
 * sent as a prompt, so `mode` (always "submit") is not read.
 */
const feedbackOf = (text: string): Feedback[] => {
  const value: unknown = JSON.parse(text === '' ? '{}' : text);
  const list =
    typeof value === 'object' && value !== null && 'feedback' in value ? value.feedback : [];
  return Array.isArray(list)
    ? list.filter(
        (item): item is Feedback =>
          typeof item === 'object' && item !== null && typeof item.text === 'string',
      )
    : [];
};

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
  // The plugin has one status line, which two things write: the feedback loop, when a call fails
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
    // Waits for feedback from the Web UI (the call returns as soon as some is sent, or empty
    // after the wait) and sends it to the session, which takes it in even in the middle of a
    // turn; one call at a time. A server it cannot connect to is tried again on the next turn,
    // so a server that was slow to start does not leave the session without feedback.
    let server: string | undefined;
    let waiting = false;
    const take = async () => {
      if (server === undefined) {
        const connected = await $.mcp.connect(SERVER);
        if (!connected.isConnected) {
          if (loopLine === undefined) {
            $.ui.toast(`Kaiko is not connected: ${connected.message}`);
          }
          fail(`not connected: ${connected.message}`);
          return;
        }
        server = connected.server;
      }
      const result = await $.mcp.call(server, 'kaiko_take_feedback', { wait_seconds: 20 });
      if (result.isError === true) {
        fail(`kaiko_take_feedback failed: ${textOf(result)}`);
        return;
      }
      const feedback = feedbackOf(textOf(result));
      recover();
      for (const item of feedback) {
        await $.prompt.submit({ text: item.text });
      }
    };
    $.clock.every(1000, () => {
      if (waiting) {
        return;
      }
      waiting = true;
      take()
        .catch((error: unknown) => fail(String(error)))
        .finally(() => {
          waiting = false;
        });
    });
    return started;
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
