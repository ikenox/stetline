import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';

import { reloadingLoader } from './mcp-loader';
import type { McpLoader } from './mcp-loader';

let root: string;
let loader: McpLoader | undefined;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'stetline-mcp-loader-'));
});

afterEach(async () => {
  await loader?.close();
  rmSync(root, { recursive: true, force: true });
});

/** Writes a module whose `startAppServer` answers `version`, imported by the entry. */
const writeVersion = (version: string) => {
  writeFileSync(join(root, 'version.ts'), `export const version = ${JSON.stringify(version)};\n`);
};

/** What the loaded code's `startAppServer` answers: here, a version string, not a server. */
const versionOf = async (loaded: McpLoader): Promise<unknown> => {
  const { startAppServer } = await loaded.load();
  return Reflect.apply(startAppServer, undefined, []);
};

test('loads the code, and loads it again once a file of it changes', async () => {
  writeVersion('v1');
  writeFileSync(
    join(root, 'entry.ts'),
    "import { version } from './version';\nexport const startAppServer = () => version;\n",
  );
  loader = await reloadingLoader({ entry: join(root, 'entry.ts'), root });
  expect(await versionOf(loader)).toBe('v1');

  const changed = new Promise<void>((resolve) => loader?.onChange(resolve));
  // The watcher may still be starting: write until it tells.
  const writing = setInterval(() => writeVersion('v2'), 200);
  try {
    await changed;
  } finally {
    clearInterval(writing);
  }
  expect(await versionOf(loader)).toBe('v2');
}, 30_000);
