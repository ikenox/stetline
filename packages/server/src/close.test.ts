import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';

const root = join(import.meta.dirname, '../../..');

/**
 * Runs start-and-close.fixture.ts and resolves how its process ended: by itself, or killed after
 * `timeoutMs` because something kept it alive.
 */
const startAndClose = (args: readonly string[], timeoutMs: number) =>
  new Promise<{
    readonly endedByItself: boolean;
    readonly code: number | null;
    readonly stderr: string;
  }>((resolve) => {
    // Node.js itself, not the `tsx` command, so that `kill` reaches the process. It runs in the
    // root, where `tsx` is found.
    const child = spawn(
      process.execPath,
      ['--import', 'tsx', join(import.meta.dirname, 'start-and-close.fixture.ts'), ...args],
      { cwd: root, stdio: ['ignore', 'ignore', 'pipe'] },
    );
    let stderr = '';
    child.stderr.setEncoding('utf8').on('data', (chunk: string) => {
      stderr += chunk;
    });
    const timer = setTimeout(() => child.kill('SIGKILL'), timeoutMs);
    child.on('exit', (code, signal) => {
      clearTimeout(timer);
      resolve({ endedByItself: signal === null, code, stderr });
    });
  });

// `stetline mcp --dev` closes an app server and starts it again in the same process when its code
// changes (docs/architecture.md), so close() must leave nothing behind.
describe('close()', () => {
  test('leaves nothing that keeps the process alive', async () => {
    const ended = await startAndClose([], 30_000);
    expect(ended).toMatchObject({ endedByItself: true, code: 0 });
  }, 40_000);

  test('leaves nothing that keeps the process alive, serving the Web UI from its source', async () => {
    const ended = await startAndClose(['--dev'], 30_000);
    expect(ended).toMatchObject({ endedByItself: true, code: 0 });
  }, 40_000);
});
