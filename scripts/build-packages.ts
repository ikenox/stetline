// Builds the npm packages into dist/packages (docs/release.md):
// - cli: the CLI (`stetline`, `stetline mcp`) with all its dependencies bundled, and the built Web
// UI;
// - claude-plugin: the stetline plugin for Claude Code, with the same bundle and Web UI in it.
// Neither has dependencies, so that installing one fetches nothing else. Both take the version of
// the repository, from the root package.json, which is also written into the plugin's plugin.json.
//
//   node scripts/build-packages.ts

import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';

import type { BundleInfo } from '../packages/server/src/bundle.ts';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const PLUGIN = join(ROOT, 'packages/claude-plugin');
const OUT = join(ROOT, 'dist/packages');
/** The bundle and the Web UI, before they are copied into each package. */
const BUILT = join(OUT, '.built');

export const PACKAGES = { cli: 'stetline', 'claude-plugin': '@stetline/claude-plugin' } as const;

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

const { version } = readJson(join(ROOT, 'package.json'));
if (typeof version !== 'string') {
  throw new Error('the root package.json has no version');
}
const manifest = readJson(join(PLUGIN, '.claude-plugin/plugin.json'));
const { description } = manifest;
if (typeof description !== 'string') {
  throw new Error('plugin.json has no description');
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
  build: { outDir: join(BUILT, 'web/dist'), emptyOutDir: true },
});

const bundle: BundleInfo = { version, webRoot: '../web' };
await build({
  root: ROOT,
  configFile: false,
  mode: 'production',
  logLevel: 'warn',
  define: { 'import.meta.bundleInfo': JSON.stringify(bundle) },
  // Everything goes into the bundle, but Vite: only `--dev` loads it, which serves Stetline from
  // its source for developing it.
  ssr: { noExternal: true, external: ['vite'], target: 'node' },
  build: {
    ssr: join(ROOT, 'packages/cli/src/cli.ts'),
    outDir: join(BUILT, 'dist'),
    emptyOutDir: true,
    target: 'node24.15',
    minify: false,
    rolldownOptions: { output: { entryFileNames: 'cli.js', chunkFileNames: '[name]-[hash].js' } },
  },
});

/** Starts a package with the bundle, the Web UI, the license, its package.json and its README. */
const writePackage = (
  folder: keyof typeof PACKAGES,
  fields: { readonly description: string; readonly keywords: readonly string[] } & Record<
    string,
    unknown
  >,
  readme: string,
): string => {
  const out = join(OUT, folder);
  cpSync(BUILT, out, { recursive: true });
  cpSync(join(ROOT, 'LICENSE'), join(out, 'LICENSE'));
  writeJson(join(out, 'package.json'), {
    name: PACKAGES[folder],
    version,
    license: 'MIT',
    author: 'Naoto Ikeno',
    repository: { type: 'git', url: 'git+https://github.com/ikenox/stetline.git' },
    homepage: 'https://github.com/ikenox/stetline',
    type: 'module',
    engines: cli['engines'],
    publishConfig: { access: 'public' },
    ...fields,
  });
  writeFileSync(join(out, 'README.md'), readme);
  return out;
};

writePackage(
  'cli',
  {
    description:
      'Review a diff line by line in a local Web UI, and send the comments to a coding agent over MCP.',
    keywords: ['code-review', 'git', 'diff', 'mcp'],
    bin: { stetline: 'dist/cli.js' },
  },
  `# Stetline

Review a diff line by line in a local Web UI, and send the comments to a coding agent.

\`\`\`sh
npx ${PACKAGES.cli}         # open the review of this working tree in your browser
npx ${PACKAGES.cli} mcp     # serve Stetline's MCP tools on stdio, for an MCP client
\`\`\`

See https://github.com/ikenox/stetline.
`,
);

// The plugin: its manifest, its mod, and its MCP server, run from the bundle.
const plugin = writePackage(
  'claude-plugin',
  { description, keywords: ['claude-code', 'claude-code-plugin', 'code-review', 'git', 'diff'] },
  `# Stetline for Claude Code

${description}

Install it through the marketplace in Stetline's repository:

\`\`\`sh
claude plugin install stetline --marketplace ikenox/stetline
\`\`\`

Then \`/stetline\` opens the review screen. See https://github.com/ikenox/stetline.
`,
);
// Claude Code tells an update of the plugin by this version.
writeJson(join(plugin, '.claude-plugin/plugin.json'), { ...manifest, version });
cpSync(join(PLUGIN, 'hooks'), join(plugin, 'hooks'), { recursive: true });
writeJson(join(plugin, '.mcp.json'), {
  mcpServers: { stetline: { command: 'node', args: ['${CLAUDE_PLUGIN_ROOT}/dist/cli.js', 'mcp'] } },
});

rmSync(BUILT, { recursive: true, force: true });
