// Smoke test of the built packages: starts the CLI of each package in dist/packages on the oldest
// Node.js the packages say they support (`engines` in packages/cli/package.json), with a real
// repository. It fails if the CLI does not serve the Web UI, or if it warns, e.g. of a feature of
// Node.js that is still experimental there. The other tests run on the Node.js of devEngines, so
// they do not tell when `engines` is wrong.
//
// Run it with that oldest version; it needs no dependencies:
//
//   pnpm build:packages && node scripts/smoke-test-packages.ts

import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const START_TIMEOUT_MS = 30_000;

/** Starts `cli` in `repo`, and throws unless it serves the Web UI and says nothing on stderr. */
const smokeTest = async (cli: string, repo: string): Promise<void> => {
  const child = spawn(process.execPath, [cli, '--no-open'], {
    cwd: repo,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const closed = once(child, 'close');
  const timer = setTimeout(() => child.kill('SIGKILL'), START_TIMEOUT_MS);
  let stdout = '';
  let stderr = '';
  child.stderr.setEncoding('utf8').on('data', (text: string) => (stderr += text));
  try {
    const url = await new Promise<string>((resolve, reject) => {
      child.stdout.setEncoding('utf8').on('data', (text: string) => {
        stdout += text;
        const found = /running at (\S+)\s/.exec(stdout)?.[1];
        if (found !== undefined) {
          resolve(found);
        }
      });
      void closed.then(() => reject(new Error(`it ended before it served anything:\n${stderr}`)));
    });
    const response = await fetch(url, { signal: AbortSignal.timeout(START_TIMEOUT_MS) });
    const page = await response.text();
    if (!response.ok || !page.includes('<html')) {
      throw new Error(`${response.status} instead of the Web UI:\n${page}`);
    }
  } finally {
    clearTimeout(timer);
    child.kill();
    await closed;
  }
  if (stderr !== '') {
    throw new Error(`it wrote to stderr:\n${stderr}`);
  }
};

const { engines } = JSON.parse(readFileSync(join(ROOT, 'packages/cli/package.json'), 'utf8'));
if (engines.node !== `>=${process.versions.node}`) {
  throw new Error(`run this with the oldest of ${engines.node}, not ${process.versions.node}`);
}

const repo = mkdtempSync(join(tmpdir(), 'stetline-smoke-test-'));
try {
  const git = (...args: readonly string[]) => execFileSync('git', args, { cwd: repo });
  git('init', '--quiet', '--initial-branch=main');
  writeFileSync(join(repo, 'a.txt'), 'a\n');
  git('add', '.');
  git('-c', 'user.name=smoke', '-c', 'user.email=smoke@example.com', 'commit', '-qm', 'base');
  writeFileSync(join(repo, 'a.txt'), 'b\n');
  for (const folder of ['cli', 'claude-plugin']) {
    await smokeTest(join(ROOT, 'dist/packages', folder, 'dist/cli.js'), repo);
    process.stdout.write(`${folder}: starts on Node.js ${process.versions.node}\n`);
  }
} finally {
  rmSync(repo, { recursive: true, force: true });
}
