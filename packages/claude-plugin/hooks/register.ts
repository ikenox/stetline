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
  // (`Kaiko: <error>`, kept until the next failure replaces it), and /kaiko, which says what it is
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
    const connected = await $.mcp.connect(SERVER);
    if (!connected.isConnected) {
      $.ui.toast(`Kaiko is not connected: ${connected.message}`);
      return started;
    }
    // Waits for feedback from the Web UI (the call returns as soon as some is sent, or empty
    // after the wait) and sends it to the session, which takes it in even in the middle of a
    // turn; one call at a time.
    let waiting = false;
    $.clock.every(1000, () => {
      if (waiting) {
        return;
      }
      waiting = true;
      void (async () => {
        try {
          const result = await $.mcp.call(connected.server, 'kaiko_take_feedback', {
            wait_seconds: 20,
          });
          for (const item of feedbackOf(textOf(result))) {
            await $.prompt.submit({ text: item.text });
          }
        } catch (error) {
          loopLine = `Kaiko: ${String(error)}`;
          $.ui.status(commandLine ?? loopLine);
        } finally {
          waiting = false;
        }
      })();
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
      const opened = await $.mcp.call(connected.server, 'kaiko_open', { cwd, ...asked });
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
      } catch {
        stage('opening the default browser…');
        await $.mcp.call(connected.server, 'kaiko_open', { cwd, ...asked, open_browser: true });
        return { text: `Opened Kaiko in the default browser: ${url}` };
      }
    } finally {
      commandLine = undefined;
      $.ui.status(loopLine);
    }
  });
};
