import type { On } from 'claude-code';
import { expect, mock, test } from 'claude-code/testing';
import type { Engine } from 'claude-code/testing';

const WORKTREE = '/repo/.claude/worktrees/topic';
const URL = 'http://127.0.0.1:4000/token/';

/**
 * Stands in for the engine beneath the plugin: a session in `WORKTREE`, where `git` and `test`
 * answer as for a Kaiko working tree (`installed`), and `kaiko --json` prints `lines`.
 */
const engine = (on: On, options: { installed: boolean; lines: readonly unknown[] }) => {
  const spawned: { argv: readonly string[]; cwd: string | undefined }[] = [];
  const opened: string[] = [];
  const filled: string[] = [];
  const submitted: string[] = [];
  on('session.start', (_, e) => ({ cwd: e.cwd }));
  on('session.cwd', () => ({ value: WORKTREE }));
  on('command.register', (_, e) => ({ value: { command: e.name } }));
  on('process.run', (_, e) => {
    const ok = e.argv[0] === 'git' || options.installed;
    return {
      value: {
        exitCode: ok ? 0 : 1,
        stdout: e.argv[0] === 'git' ? `${WORKTREE}\n` : '',
        stderr: '',
        isStdoutTruncated: false,
        isStderrTruncated: false,
      },
    };
  });
  on('process.spawn', async function* (_, e) {
    spawned.push({ argv: e.argv, cwd: e.cwd });
    yield { stream: 'stdout' as const, text: '[tsx] watching\n' };
    for (const line of options.lines) {
      yield { stream: 'stdout' as const, text: `${JSON.stringify(line)}\n` };
    }
    return { value: { code: 0, signal: null } };
  });
  on('tool.call', { tool: 'mcp__Claude_Browser__preview_start' }, (_, e) => {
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
  return { spawned, opened, filled, submitted };
};

const start = ($: Engine) =>
  $.session.start({ cwd: WORKTREE, surface: 'desktop', isInteractive: true });

const runKaikoDev = ($: Engine) =>
  $.command.run({
    command: 'kaiko-dev',
    args: '',
    origin: { kind: 'composer' },
    presentation: { isFullscreen: false, columns: 120 },
  });

test("/kaiko-dev runs Kaiko from the session's working tree and opens it in the browser pane", async ($, on) => {
  const seen = engine(on, { installed: true, lines: [{ url: URL }] });
  await start($);
  const result = await runKaikoDev($);
  expect(seen.spawned).toEqual([
    {
      argv: [
        `${WORKTREE}/node_modules/.bin/tsx`,
        'watch',
        '--clear-screen=false',
        `${WORKTREE}/packages/cli/src/cli.ts`,
        '--no-open',
        '--json',
      ],
      cwd: WORKTREE,
    },
  ]);
  expect(seen.opened).toEqual([URL]);
  expect(JSON.stringify(result)).toContain(URL);
});

test('/kaiko-dev puts the feedback Kaiko prints into the prompt box or sends it, as asked', async ($, on) => {
  const clock = mock.clock(on);
  const seen = engine(on, {
    installed: true,
    lines: [
      { url: URL },
      { feedback: { text: 'into the box', mode: 'fill' } },
      { feedback: { text: 'send it', mode: 'submit' } },
    ],
  });
  await start($);
  await runKaikoDev($);
  // The feedback arrives after the command has answered.
  await clock.advance(100);
  expect(seen.filled).toEqual(['into the box']);
  expect(seen.submitted).toEqual(['send it']);
});

test('/kaiko-dev starts nothing in a working tree without its dependencies installed', async ($, on) => {
  const seen = engine(on, { installed: false, lines: [] });
  await start($);
  const result = await runKaikoDev($);
  expect(seen.spawned).toEqual([]);
  expect(JSON.stringify(result)).toContain('pnpm install');
});
