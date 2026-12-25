import type { On } from 'claude-code';
import { expect, test } from 'claude-code/testing';
import type { Engine } from 'claude-code/testing';

const ROOT = '/repo/.claude/worktrees/topic';
const HOME = '/home/someone';
const SESSION = 'session-1';
const FOLDER = `${HOME}/.claude/dev-mods/${SESSION}`;

type Run = { readonly argv: readonly string[]; readonly cwd?: string | undefined };

/**
 * Stands in for the engine beneath the mod: a session in a working tree of Stetline
 * (`isOwnRepository`) whose dependencies may be installed, a mods folder that may hold a link
 * already, and records of the commands the mod runs and the tools it calls.
 */
const engine = (
  on: On,
  options: { isOwnRepository?: boolean; isInstalled?: boolean; linkedTo?: string } = {},
) => {
  const runs: Run[] = [];
  const tools: string[] = [];
  on('session.start', (_, e) => ({ cwd: e.cwd }));
  on('session.cwd', () => ({ value: `${ROOT}/packages` }));
  on('command.register', (_, e) => ({ value: { command: e.name } }));
  on('process.hookEnv', () => ({ value: { CLAUDE_CODE_SESSION_ID: SESSION } }));
  on('process.run', (_, e) => {
    runs.push({ argv: e.argv, cwd: e.init?.cwd });
    const [command, , script = ''] = e.argv;
    const result = (exitCode: number, stdout = '') => ({
      value: { exitCode, stdout, stderr: '', isStdoutTruncated: false, isStderrTruncated: false },
    });
    const ok = (stdout = '') => result(0, stdout);
    const failed = result(1);
    if (command === 'git') {
      return ok(`${ROOT}\n`);
    }
    if (script.includes('$HOME')) {
      return ok(HOME);
    }
    if (script.startsWith('test -f')) {
      return options.isOwnRepository === false ? failed : ok();
    }
    if (script.startsWith('test -x')) {
      return options.isInstalled === false ? failed : ok();
    }
    if (script.startsWith('readlink')) {
      return options.linkedTo === undefined ? failed : ok(`${options.linkedTo}\n`);
    }
    return ok();
  });
  on('tool.call', { tool: 'Skill' }, (_, e) => {
    tools.push(`Skill ${String(e.skill)}`);
    return { result: { content: [] } };
  });
  /** The shell scripts the mod ran that change the mods folder, with their arguments. */
  const changes = () =>
    runs
      .filter(({ argv }) => /\b(ln|rm|mkdir)\b/.test(argv[2] ?? ''))
      .map(({ argv }) => [argv[2], ...argv.slice(4)]);
  /** The git commands the mod ran, with their arguments. */
  const gits = () => runs.filter(({ argv }) => argv[0] === 'git').map(({ argv }) => argv.slice(1));
  return { tools, changes, gits };
};

const start = ($: Engine) =>
  $.session.start({ cwd: ROOT, surface: 'desktop', isInteractive: true });

const run = async ($: Engine, args: string): Promise<string> => {
  const result = await $.command.run({
    command: 'stetline-dev',
    args,
    origin: { kind: 'composer' },
    presentation: { isFullscreen: false, columns: 120 },
  });
  return JSON.stringify(result);
};

test("/stetline-dev attach loads plugin-authoring, then links the working tree's stetline plugin into the session's mods folder", async ($, on) => {
  const seen = engine(on);
  await start($);
  const said = await run($, 'attach');
  expect(seen.tools).toEqual(['Skill plugin-authoring']);
  expect(seen.changes()).toEqual([
    ['mkdir -p "$1" && ln -sfn "$2" "$1/$3"', FOLDER, `${ROOT}/packages/claude-plugin`, 'stetline'],
  ]);
  expect(said).toContain(`the stetline plugin of ${ROOT}`);
});

test('/stetline-dev attach runs git so that the working directory cannot have it run a program', async ($, on) => {
  const seen = engine(on);
  await start($);
  await run($, 'attach');
  expect(seen.gits()).toEqual([
    [
      '-c',
      'safe.bareRepository=explicit',
      '-c',
      'core.fsmonitor=false',
      '-c',
      'core.hooksPath=/dev/null',
      'rev-parse',
      '--show-toplevel',
    ],
  ]);
});

test('/stetline-dev attach refuses a working tree that is not Stetline', async ($, on) => {
  const seen = engine(on, { isOwnRepository: false });
  await start($);
  const said = await run($, 'attach');
  expect(said).toContain('is not a Stetline working tree');
  expect(seen.tools).toEqual([]);
  expect(seen.changes()).toEqual([]);
});

test('/stetline-dev attach says where to run pnpm install when the dependencies are not installed', async ($, on) => {
  const seen = engine(on, { isInstalled: false });
  await start($);
  const said = await run($, 'attach');
  expect(said).toContain(`Run pnpm install there`);
  expect(said).toContain(ROOT);
  expect(seen.changes()).toEqual([]);
});

test('/stetline-dev detach removes the link', async ($, on) => {
  const seen = engine(on, { linkedTo: `${ROOT}/packages/claude-plugin` });
  await start($);
  const said = await run($, 'detach');
  expect(seen.changes()).toEqual([['rm -f "$1/$2"', FOLDER, 'stetline']]);
  expect(said).toContain('installed stetline plugin');
});

test('/stetline-dev says which stetline plugin the session runs', async ($, on) => {
  engine(on, { linkedTo: `${ROOT}/packages/claude-plugin` });
  await start($);
  expect(await run($, '')).toContain(`the stetline plugin of ${ROOT}/packages/claude-plugin`);
});

test('/stetline-dev without a link says the session runs the installed plugin', async ($, on) => {
  engine(on);
  await start($);
  expect(await run($, '')).toContain('installed stetline plugin');
});

test('/stetline-dev rejects an unknown argument', async ($, on) => {
  const seen = engine(on);
  await start($);
  expect(await run($, 'open')).toContain('unknown argument: open');
  expect(seen.changes()).toEqual([]);
});
