import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';

import { reloadingLoader } from './app-server-loader';
import type { AppServerLoader } from './app-server-loader';

let root: string;
let loader: AppServerLoader | undefined;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'kaiko-app-server-loader-'));
});

afterEach(async () => {
  await loader?.close();
  rmSync(root, { recursive: true, force: true });
});

/** Writes a module whose `startServer` answers `version`, imported by the entry. */
const writeVersion = (version: string) => {
  writeFileSync(join(root, 'version.ts'), `export const version = ${JSON.stringify(version)};\n`);
};

/** What the loaded code's `startServer` answers: here, a version string, not a server. */
const versionOf = async (loaded: AppServerLoader): Promise<unknown> => {
  const { startServer } = await loaded.load();
  return Reflect.apply(startServer, undefined, []);
};

test('loads the code, and loads it again once a file of it changes', async () => {
  writeVersion('v1');
  writeFileSync(
    join(root, 'entry.ts'),
    "import { version } from './version';\nexport const startServer = () => version;\n",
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
