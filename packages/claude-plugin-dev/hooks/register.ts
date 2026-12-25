import type { EngineInterface, Register } from 'claude-code';

// The stetline-dev plugin's mod, for developing Stetline: /stetline-dev attach has this session run
// the stetline plugin of the session's working tree (its mod, and its MCP server from source), in
// place of the installed one; /stetline-dev detach goes back. Both act from the next turn on.
//
// It links the working tree's packages/claude-plugin into the session's mods folder
// (~/.claude/dev-mods/<session ID>/), which Claude Code loads as a plugin folder of this session
// once its plugin-authoring skill has been loaded, and reloads as its files change. A plugin there
// takes the place of the installed one of the same name. This mod holds no code of Stetline's, so
// it may run from any checkout.
//
// It runs the working tree's code: use it on a branch whose code you trust.

/** The stetline plugin, relative to the root of a Stetline working tree. */
const PLUGIN = 'packages/claude-plugin';
/** A dependency of the plugin's MCP server, there once `pnpm install` has run. */
const INSTALLED = `${PLUGIN}/node_modules/.bin/tsx`;
/** The name of the link in the mods folder; also the plugin's own name. */
const LINK = 'stetline';
/**
 * Options for git, so that what the working directory holds or configures cannot have git run a
 * program: the same as GIT_SAFETY_OPTIONS of @stetline/git, which this mod does not import.
 */
const GIT_SAFETY_OPTIONS = [
  '-c',
  'safe.bareRepository=explicit',
  '-c',
  'core.fsmonitor=false',
  '-c',
  'core.hooksPath=/dev/null',
] as const;

const USAGE = [
  '/stetline-dev attach   run the stetline plugin of the working tree in this session',
  '/stetline-dev detach   go back to the installed stetline plugin',
  '/stetline-dev          show which stetline plugin this session runs',
].join('\n');

/** Runs a POSIX shell script with its arguments as $1, $2, ... */
const sh = ($: EngineInterface, script: string, args: readonly string[], cwd?: string) =>
  $.process.run(['sh', '-c', script, 'sh', ...args], cwd === undefined ? {} : { cwd });

/** The session's mods folder, from its session ID. */
const modsFolder = async ($: EngineInterface): Promise<string> => {
  const session = (await $.process.hookEnv()).CLAUDE_CODE_SESSION_ID;
  if (session === undefined || session === '') {
    throw new Error('this session has no ID to find its mods folder by');
  }
  const home = await sh($, 'printf %s "$HOME"', []);
  return `${home.stdout}/.claude/dev-mods/${session}`;
};

const attach = async ($: EngineInterface): Promise<string> => {
  const cwd = await $.session.cwd();
  const top = await $.process.run(['git', ...GIT_SAFETY_OPTIONS, 'rev-parse', '--show-toplevel'], {
    cwd,
  });
  if (top.exitCode !== 0) {
    return `stetline-dev: ${cwd} is not in a git working tree.`;
  }
  const root = top.stdout.trim();
  const plugin = `${root}/${PLUGIN}`;
  if ((await sh($, 'test -f "$1/.claude-plugin/plugin.json"', [plugin])).exitCode !== 0) {
    return `stetline-dev: ${root} is not a Stetline working tree (it has no ${PLUGIN}).`;
  }
  if ((await sh($, 'test -x "$1"', [`${root}/${INSTALLED}`])).exitCode !== 0) {
    return `stetline-dev: the dependencies of ${root} are not installed. Run pnpm install there, then /stetline-dev attach again.`;
  }
  // The skill starts Claude Code's watch on the mods folder; its text does not enter the
  // conversation.
  await $.tool.call({ tool: 'Skill', skill: 'plugin-authoring' });
  const folder = await modsFolder($);
  const linked = await sh($, 'mkdir -p "$1" && ln -sfn "$2" "$1/$3"', [folder, plugin, LINK]);
  if (linked.exitCode !== 0) {
    return `stetline-dev: could not link ${plugin} into ${folder}: ${linked.stderr.trim()}`;
  }
  return [
    `stetline-dev: this session runs the stetline plugin of ${root} from the next turn on.`,
    'Its mod reloads when saved; reconnect its MCP server with /mcp after changing the server.',
    'Then /stetline opens the Web UI.',
  ].join('\n');
};

const detach = async ($: EngineInterface): Promise<string> => {
  const folder = await modsFolder($);
  const removed = await sh($, 'rm -f "$1/$2"', [folder, LINK]);
  return removed.exitCode === 0
    ? 'stetline-dev: this session goes back to the installed stetline plugin from the next turn on.'
    : `stetline-dev: could not remove the link in ${folder}: ${removed.stderr.trim()}`;
};

const status = async ($: EngineInterface): Promise<string> => {
  const folder = await modsFolder($);
  const target = await sh($, 'readlink "$1/$2"', [folder, LINK]);
  const running =
    target.exitCode === 0
      ? `This session runs the stetline plugin of ${target.stdout.trim()}.`
      : 'This session runs the installed stetline plugin.';
  return `stetline-dev: ${running}\n${USAGE}`;
};

export const register: Register = (on) => {
  on('session.start', async ($, e, next) => {
    const started = await next(e);
    await $.command.register({
      name: $.plugin.name,
      description: "Run Stetline from this session's working tree (attach, detach)",
      argumentHint: '[attach|detach]',
    });
    return started;
  });

  on('command.run', async ($, e, next) => {
    if (e.command !== $.plugin.name) {
      return next(e);
    }
    try {
      switch (e.args.trim()) {
        case 'attach':
          return { text: await attach($) };
        case 'detach':
          return { text: await detach($) };
        case '':
          return { text: await status($) };
        default:
          return { text: `stetline-dev: unknown argument: ${e.args.trim()}\n${USAGE}` };
      }
    } catch (error) {
      return { text: `stetline-dev: ${error instanceof Error ? error.message : String(error)}` };
    }
  });
};
