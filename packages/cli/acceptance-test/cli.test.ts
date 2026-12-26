import { createORPCClient } from '@orpc/client';
import { RPCLink } from '@orpc/client/fetch';
import type { ApiClient } from '@stetline/api';
import { GhFixture, GitFixture } from '@stetline/git/test-support';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createRequire } from 'node:module';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';

const root = join(import.meta.dirname, '../../..');
/** `tsx` as `--import` takes it from any directory: the fixture repository has no `node_modules`. */
const tsx = pathToFileURL(createRequire(import.meta.url).resolve('tsx')).href;

let repo: GitFixture;

beforeEach(() => {
  repo = new GitFixture();
});

afterEach(() => {
  repo.dispose();
});

/**
 * Starts `stetline` with the given arguments. `url` resolves the URL it prints, and `stop` ends it
 * and waits until it has ended.
 */
const start = (args: readonly string[], env: Readonly<Record<string, string>> = {}) => {
  // Node.js itself, not the `tsx` command: that is a shell script that runs Node.js as its child,
  // so `kill` would end the script and leave the server running.
  const child = spawn(
    process.execPath,
    ['--import', tsx, join(root, 'packages/cli/src/cli.ts'), ...args],
    { cwd: repo.dir, env: { ...process.env, ...env } },
  );
  const exited = once(child, 'exit');
  const url = new Promise<string>((resolve, reject) => {
    let output = '';
    child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
      output += chunk;
      const match = /https?:\/\/\S+/.exec(output);
      if (match !== null) {
        resolve(match[0]);
      }
    });
    let errors = '';
    child.stderr.setEncoding('utf8').on('data', (chunk: string) => {
      errors += chunk;
    });
    child.on('close', (code) => reject(new Error(`stetline exited with ${code}: ${errors}`)));
  });
  const stop = async (): Promise<void> => {
    child.kill();
    await exited;
  };
  return { url, stop };
};

describe('stetline', () => {
  test('REQ-CLI-START: starts the app server and shows the URL of the Web UI', async () => {
    const { url, stop } = start(['--no-open']);
    try {
      const response = await fetch(await url);
      expect(response.status).toBe(200);
      expect(response.headers.get('content-type')).toContain('text/html');
    } finally {
      await stop();
    }
  });

  test('REQ-CLI-DEV: with --dev, serves the Web UI from its source', async () => {
    const { url, stop } = start(['--no-open', '--dev']);
    try {
      const page = await (await fetch(await url)).text();
      expect(page).toContain('@vite/client');
    } finally {
      await stop();
    }
  });

  test('REQ-CLI-DEV: with --port and --token, serves the Web UI at the URL they make', async () => {
    const probe = createServer();
    await new Promise<void>((resolve) => probe.listen(0, '127.0.0.1', resolve));
    const address = probe.address();
    await new Promise((resolve) => probe.close(resolve));
    const port = typeof address === 'object' && address !== null ? address.port : 0;
    const token = crypto.randomUUID();
    const { url, stop } = start(['--no-open', '--port', String(port), '--token', token]);
    try {
      expect(await url).toBe(`http://127.0.0.1:${port}/${token}/`);
      expect((await fetch(await url)).status).toBe(200);
    } finally {
      await stop();
    }
  });

  test.todo('REQ-CLI-START: opens the Web UI in the default browser');
  test('REQ-CLI-START: chooses the base and the target with --base, --worktree and --branch', async () => {
    repo.commit('base', { 'a.ts': ['a1'] });
    repo.git('checkout', '--quiet', '-b', 'feature');
    repo.commit('change', { 'b.ts': ['b1'] });
    repo.write({ 'c.ts': ['c1'] });
    const review = async (args: readonly string[]) => {
      const { url, stop } = start(['--no-open', ...args]);
      try {
        const api: ApiClient = createORPCClient(new RPCLink({ url: `${await url}rpc` }));
        return await api.review.get();
      } finally {
        await stop();
      }
    };
    const branch = await review(['--base', 'main', '--branch', 'feature']);
    expect(branch.target).toMatchObject({ kind: 'branch', branch: 'feature' });
    expect(branch.files.map((file) => file.path)).toEqual(['b.ts']);
    const worktree = await review(['--base', 'main', '--worktree', '.']);
    expect(worktree.target).toMatchObject({ kind: 'worktree', branch: 'feature' });
    expect(worktree.files.map((file) => file.path)).toEqual(['b.ts', 'c.ts']);
  });

  test('REQ-CLI-START: takes the base and the target from a pull request', async () => {
    const gh = new GhFixture();
    try {
      const base = repo.commit('base', { 'a.ts': ['a1'] });
      repo.git('remote', 'add', 'origin', 'https://example.com/origin.git');
      repo.setMainline(base);
      repo.git('checkout', '--quiet', '-b', 'feature');
      const tip = repo.commit('change', { 'b.ts': ['b1'] });
      repo.git('update-ref', 'refs/remotes/origin/feature', tip);
      repo.write({ 'c.ts': ['c1'] });
      gh.pullRequest(12, 'feature', 'main', tip);
      const files = async (args: readonly string[]) => {
        const { url, stop } = start(['--no-open', ...args], { PATH: gh.path });
        try {
          const api: ApiClient = createORPCClient(new RPCLink({ url: `${await url}rpc` }));
          return (await api.review.get()).files.map((file) => file.path);
        } finally {
          await stop();
        }
      };
      expect(await files(['12'])).toEqual(['b.ts', 'c.ts']);
      expect(await files(['--from-pr', '12', '--remote'])).toEqual(['b.ts']);
      await expect(files(['13'])).rejects.toThrow(
        /exited with 1: could not look up pull request #13/,
      );
    } finally {
      gh.dispose();
    }
  });

  test.todo('REQ-CLI-STANDALONE: works without an agent, and from any MCP client without the mod');
});
