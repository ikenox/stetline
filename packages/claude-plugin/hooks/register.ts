import type { Register } from 'claude-code';

/** The key of Kaiko's MCP server in this plugin's .mcp.json. */
const SERVER = 'kaiko';

type Feedback = { readonly text: string; readonly mode: 'fill' | 'submit' };

const textOf = (result: { readonly content: readonly { readonly type: string }[] }): string => {
  for (const block of result.content) {
    if (block.type === 'text' && 'text' in block && typeof block.text === 'string') {
      return block.text;
    }
  }
  return '';
};

/** The feedback in a kaiko_take_feedback result: `{ "feedback": [{ "text", "mode" }] }`. */
const feedbackOf = (text: string): Feedback[] => {
  const value: unknown = JSON.parse(text === '' ? '{}' : text);
  const list =
    typeof value === 'object' && value !== null && 'feedback' in value ? value.feedback : [];
  return Array.isArray(list)
    ? list.filter(
        (item): item is Feedback =>
          typeof item === 'object' &&
          item !== null &&
          typeof item.text === 'string' &&
          (item.mode === 'fill' || item.mode === 'submit'),
      )
    : [];
};

export const register: Register = (on) => {
  on('session.start', async ($, e, next) => {
    const started = await next(e);
    await $.command.register({
      name: 'kaiko',
      description: 'Open Kaiko to review the diff line by line',
    });
    const connected = await $.mcp.connect(SERVER);
    if (!connected.isConnected) {
      $.ui.toast(`Kaiko is not connected: ${connected.message}`);
      return started;
    }
    // Waits for feedback from the Web UI (the call returns as soon as some is sent, or empty
    // after the wait) and puts it into the session; one call at a time.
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
            if (item.mode === 'submit') {
              await $.prompt.submit({ text: item.text });
            } else {
              await $.prompt.fill({ text: item.text, mode: 'append' });
            }
          }
        } catch (error) {
          $.ui.status(`Kaiko: ${String(error)}`);
        } finally {
          waiting = false;
        }
      })();
    });
    return started;
  });

  // /kaiko: opens the Web UI of the session's working tree (which follows a move to a worktree
  // and /cd, unlike the MCP server's own directory) in the desktop app's browser pane, or else in
  // the default browser.
  on('command.run', { command: 'kaiko' }, async ($) => {
    const connected = await $.mcp.connect(SERVER);
    if (!connected.isConnected) {
      return { text: `Kaiko is not connected: ${connected.message}` };
    }
    const cwd = await $.session.cwd();
    const url = textOf(await $.mcp.call(connected.server, 'kaiko_open', { cwd }));
    try {
      await $.tool.call({ tool: 'mcp__Claude_Browser__preview_start', url });
      // Opening a page does not bring the pane into view; show it so the person sees Kaiko.
      await $.tool
        .call({ tool: 'mcp__ccd_view__show_pane', pane: 'preview' })
        .catch(() => undefined);
      return { text: `Opened Kaiko in the browser pane: ${url}` };
    } catch {
      await $.mcp.call(connected.server, 'kaiko_open', { cwd, open_browser: true });
      return { text: `Opened Kaiko in the default browser: ${url}` };
    }
  });
};
