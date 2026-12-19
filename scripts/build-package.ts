// Builds the npm package of the kaiko plugin into dist/package (docs/release.md): the plugin's files,
// the CLI with all its dependencies bundled, and the built Web UI. The package has no dependencies,
// so that installing it fetches nothing else. Its version is the plugin's, from plugin.json.
//
//   node scripts/build-package.ts

import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';

import type { KaikoBundle } from '../packages/server/src/bundle.ts';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const PLUGIN = join(ROOT, 'packages/claude-plugin');
const OUT = join(ROOT, 'dist/package');

export const PACKAGE_NAME = '@kaiko-review/kaiko';

const readJson = (path: string): Record<string, unknown> => {
  const value: unknown = JSON.parse(readFileSync(path, 'utf8'));
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error(`${path} is not a JSON object`);
  }
  return Object.fromEntries(Object.entries(value));
};

const writeJson = (path: string, value: unknown) => {
  mkdirSync(join(path, '..'), { recursive: true });
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);
};

const manifest = readJson(join(PLUGIN, '.claude-plugin/plugin.json'));
const { version, description } = manifest;
if (typeof version !== 'string' || typeof description !== 'string') {
  throw new Error('plugin.json has no version or description');
}
const cli = readJson(join(ROOT, 'packages/cli/package.json'));

rmSync(OUT, { recursive: true, force: true });

// The Web UI, where the bundle finds it: web/dist beside dist/cli.js.
await build({
  root: join(ROOT, 'packages/web'),
  configFile: join(ROOT, 'packages/web/vite.config.ts'),
  configLoader: 'native',
  mode: 'production',
  logLevel: 'warn',
  build: { outDir: join(OUT, 'web/dist'), emptyOutDir: true },
});

const bundle: KaikoBundle = { version, webRoot: '../web' };
await build({
  root: ROOT,
  configFile: false,
  mode: 'production',
  logLevel: 'warn',
  define: { 'import.meta.kaikoBundle': JSON.stringify(bundle) },
  // Everything goes into the bundle, but Vite: only `--dev` loads it, which serves Kaiko from its
  // source for developing it.
  ssr: { noExternal: true, external: ['vite'], target: 'node' },
  build: {
    ssr: join(ROOT, 'packages/cli/src/cli.ts'),
    outDir: join(OUT, 'dist'),
    emptyOutDir: true,
    target: 'node22',
    minify: false,
    rolldownOptions: { output: { entryFileNames: 'cli.js', chunkFileNames: '[name]-[hash].js' } },
  },
});

// The plugin: its manifest, its mod, and its MCP server, run from the bundle.
writeJson(join(OUT, '.claude-plugin/plugin.json'), manifest);
cpSync(join(PLUGIN, 'hooks'), join(OUT, 'hooks'), { recursive: true });
writeJson(join(OUT, '.mcp.json'), {
  mcpServers: { kaiko: { command: 'node', args: ['${CLAUDE_PLUGIN_ROOT}/dist/cli.js', 'mcp'] } },
});

writeJson(join(OUT, 'package.json'), {
  name: PACKAGE_NAME,
  version,
  description,
  license: 'MIT',
  author: 'Naoto Ikeno',
  repository: { type: 'git', url: 'git+https://github.com/ikenox/kaiko.git' },
  homepage: 'https://github.com/ikenox/kaiko',
  keywords: ['claude-code', 'claude-code-plugin', 'code-review', 'git', 'diff'],
  type: 'module',
  bin: { kaiko: 'dist/cli.js' },
  engines: cli['engines'],
  publishConfig: { access: 'public' },
});

cpSync(join(ROOT, 'LICENSE'), join(OUT, 'LICENSE'));
writeFileSync(
  join(OUT, 'README.md'),
  `# Kaiko

${description}

This package is the Kaiko plugin for Claude Code. Install it through the marketplace in Kaiko's
repository:

\`\`\`sh
claude plugin install kaiko --marketplace ikenox/kaiko
\`\`\`

Then \`/kaiko\` opens the review screen. See https://github.com/ikenox/kaiko.
`,
);
