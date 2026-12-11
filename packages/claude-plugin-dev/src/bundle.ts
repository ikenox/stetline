import { join } from 'node:path';
import { build } from 'rolldown';

// Claude Code runs a plugin from a copy of its folder (~/.claude/plugins/cache/...), not from the
// checkout. The copy has the packages of node_modules but not the packages they depend on, which
// pnpm keeps elsewhere, so the relay cannot run from its source there. It runs as one file instead,
// with everything it needs bundled in.

export const RELAY_BUNDLE = join(import.meta.dirname, '../dist/relay.js');
/** Bundles the relay, with everything it imports, into `outfile`. */
export const bundleRelay = async (outfile = RELAY_BUNDLE): Promise<void> => {
  await build({
    input: join(import.meta.dirname, 'relay.ts'),
    platform: 'node',
    logLevel: 'warn',
    output: { file: outfile, format: 'esm', codeSplitting: false },
  });
};

if (import.meta.main) {
  await bundleRelay();
}
