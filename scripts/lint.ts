// Runs oxlint on the repository, passing on its arguments:
//
//   pnpm check:lint
//   pnpm fix:lint
//
// The Claude Code plugins import the plugin API's types from 'claude-code'. Claude Code does not
// publish them: it writes them beside packages/claude-plugin when it loads the plugin from its
// folder, as /kaiko-dev attach does (docs/development.md). Where they have not been written, as in
// CI or in a fresh clone, the plugins are left out of oxlint, which would otherwise fail on every
// import of them, and this says so.

import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';

const root = join(import.meta.dirname, '..');
const types = join(root, 'packages/claude-plugin/.claude-plugin/types/claude-code/index.d.ts');
const plugins = ['packages/claude-plugin/**', 'packages/claude-plugin-dev/**'];

const args = process.argv.slice(2);
if (!existsSync(types)) {
  process.stderr.write(
    "oxlint leaves out the Claude Code plugins: Claude Code has not written the plugin API's types " +
      'beside packages/claude-plugin yet. Loading the plugin once, with /kaiko-dev attach, writes them.\n',
  );
  args.push(...plugins.map((pattern) => `--ignore-pattern=${pattern}`));
}
const result = spawnSync(join(root, 'node_modules/.bin/oxlint'), args, {
  cwd: root,
  stdio: 'inherit',
});
process.exitCode = result.status ?? 1;
