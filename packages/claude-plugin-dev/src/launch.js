import { execFileSync, spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';

// What .mcp.json starts: the kaiko-dev plugin's MCP server. Claude Code runs it from the plugin's
// folder: the copy it made when it installed the plugin (~/.claude/plugins/cache/...), or, for a
// marketplace in a local directory, that checkout itself. Neither need have the relay's
// dependencies installed, nor the code being written. So this file imports nothing, and starts the
// relay (src/relay.ts) of the working tree the MCP server is started in, from its source, with that
// tree's node_modules: never the relay beside it. A change to the relay then takes effect when the
// MCP server is reconnected.

const RELAY = 'packages/claude-plugin-dev/src/relay.ts';
const TSX = 'packages/claude-plugin-dev/node_modules/.bin/tsx';
/** A dependency of the relay, there once `pnpm install` has run in the working tree. */
const INSTALLED = 'packages/claude-plugin-dev/node_modules/@modelcontextprotocol/sdk';

const fail = (message) => {
  process.stderr.write(`kaiko-dev: ${message}\n`);
  process.exit(1);
};

let root;
try {
  root = execFileSync('git', ['rev-parse', '--show-toplevel'], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
} catch {
  fail(
    `${process.cwd()} is not in a git working tree. kaiko-dev runs Kaiko from a Kaiko working tree: start the session in one.`,
  );
}
if (!existsSync(join(root, RELAY))) {
  fail(
    `${root} is not a Kaiko working tree (it has no ${RELAY}). kaiko-dev runs Kaiko from a Kaiko working tree: start the session in one.`,
  );
}
if (!existsSync(join(root, INSTALLED))) {
  fail(
    `The dependencies of ${root} are not installed. Run pnpm install in ${root}, then reconnect the MCP server.`,
  );
}

// Through tsx, since the relay imports the working tree's packages from their source.
const relay = spawn(join(root, TSX), [join(root, RELAY)], { stdio: 'inherit' });
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
  process.on(signal, () => relay.kill(signal));
}
relay.on('error', (error) => fail(`could not start the relay: ${error.message}`));
relay.on('exit', (code, signal) => {
  if (signal !== null) {
    process.removeAllListeners(signal);
    process.kill(process.pid, signal);
  }
  process.exit(code ?? 1);
});
