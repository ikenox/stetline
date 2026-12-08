import type { Hook, Register } from 'claude-code';

/** What a hook gets as `$`. */
type Engine = Parameters<Hook<'command.run'>>[0];

// For developing Kaiko. The kaiko plugin runs from the checkout it was installed from, and
// Claude Code starts plugin MCP servers there even for a session in another worktree, so its
// /kaiko never shows the code being written. /kaiko-dev runs `kaiko --json` itself, from the
// working tree of the session, and relays what it prints: the URL to open and the feedback.
//
// It runs that working tree's code, so use it only on a branch whose code you trust: review
// someone else's changes with /kaiko.

type Feedback = { readonly text: string; readonly mode: 'fill' | 'submit' };

/** A line `kaiko --json` writes: `{ "url" }` or `{ "feedback": { "text", "mode" } }`. */
const parseLine = (line: string): { url: string } | { feedback: Feedback } | undefined => {
  let value: unknown;
  try {
    value = JSON.parse(line);
  } catch {
    return undefined; // tsx watch's own notices
  }
  if (typeof value !== 'object' || value === null) {
    return undefined;
  }
  if ('url' in value && typeof value.url === 'string') {
    return { url: value.url };
  }
  if ('feedback' in value) {
    const { feedback } = value;
    if (
      typeof feedback === 'object' &&
      feedback !== null &&
      'text' in feedback &&
      typeof feedback.text === 'string' &&
      'mode' in feedback &&
      (feedback.mode === 'fill' || feedback.mode === 'submit')
    ) {
      return { feedback: { text: feedback.text, mode: feedback.mode } };
    }
  }
  return undefined;
};

/** Opens `url` in the desktop app's browser pane; false where there is none. */
const openInPane = async ($: Engine, url: string): Promise<boolean> => {
  try {
    await $.tool.call({ tool: 'mcp__Claude_Browser__preview_start', url });
  } catch {
    return false;
  }
  await $.tool.call({ tool: 'mcp__ccd_view__show_pane', pane: 'preview' }).catch(() => undefined);
  return true;
};

export const register: Register = (on) => {
  /** The running `kaiko --json`; a new /kaiko-dev replaces it. */
  let running: AsyncGenerator<unknown, unknown> | undefined;

  on('session.start', async ($, e, next) => {
    const started = await next(e);
    await $.command.register({
      name: 'kaiko-dev',
      description: "Open Kaiko running from this working tree's own code (for developing Kaiko)",
    });
    return started;
  });

  on('command.run', { command: 'kaiko-dev' }, async ($) => {
    const cwd = await $.session.cwd();
    const top = await $.process.run(['git', 'rev-parse', '--show-toplevel'], { cwd });
    if (top.exitCode !== 0) {
      return { text: `kaiko-dev: not in a git working tree: ${cwd}` };
    }
    const root = top.stdout.trim();
    const tsx = `${root}/node_modules/.bin/tsx`;
    const cli = `${root}/packages/cli/src/cli.ts`;
    if ((await $.process.run(['test', '-x', tsx, '-a', '-f', cli])).exitCode !== 0) {
      return {
        text: `kaiko-dev: ${root} is not a Kaiko working tree with its dependencies installed (run pnpm install there)`,
      };
    }

    await running?.return(undefined);
    // tsx watch starts it again when the app server's code changes; the Web UI follows its
    // source by itself.
    const child = $.process.spawn({
      argv: [tsx, 'watch', '--clear-screen=false', cli, '--no-open', '--json'],
      cwd: root,
    });
    running = child;

    let shown: (url: string) => void = () => undefined;
    let failed: (error: Error) => void = () => undefined;
    const first = new Promise<string>((resolve, reject) => {
      shown = resolve;
      failed = reject;
    });
    void (async () => {
      let stdout = '';
      let stderr = '';
      try {
        for await (const { stream, text } of child) {
          if (stream === 'stderr') {
            stderr = (stderr + text).slice(-2000);
            continue;
          }
          stdout += text;
          const lines = stdout.split('\n');
          stdout = lines.pop() ?? '';
          for (const line of lines) {
            const parsed = parseLine(line);
            if (parsed === undefined) {
              continue;
            }
            if ('url' in parsed) {
              // Also after a restart, which comes with a new URL.
              await openInPane($, parsed.url);
              shown(parsed.url);
            } else if (parsed.feedback.mode === 'submit') {
              await $.prompt.submit({ text: parsed.feedback.text });
            } else {
              await $.prompt.fill({ text: parsed.feedback.text, mode: 'append' });
            }
          }
        }
        failed(new Error(stderr.trim() === '' ? 'kaiko exited' : stderr.trim()));
      } catch (error) {
        failed(error instanceof Error ? error : new Error(String(error)));
      } finally {
        if (running === child) {
          running = undefined;
        }
      }
    })();

    try {
      const url = await first;
      return { text: `Opened Kaiko from ${root}: ${url}` };
    } catch (error) {
      return { text: `kaiko-dev: Kaiko did not start: ${String(error)}` };
    }
  });
};
