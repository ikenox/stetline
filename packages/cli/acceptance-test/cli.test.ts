import { createORPCClient } from '@orpc/client';
import { RPCLink } from '@orpc/client/fetch';
import type { ApiClient } from '@stetline/api';
import { GitFixture } from '@stetline/git/test-support';
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';

const root = join(import.meta.dirname, '../../..');

let repo: GitFixture;

beforeEach(() => {
  repo = new GitFixture();
});

afterEach(() => {
  repo.dispose();
});

/** Starts `stetline` with the given arguments and resolves the URL it prints. */
const start = (args: readonly string[]) => {
  const child = spawn(
    join(root, 'node_modules/.bin/tsx'),
    [join(root, 'packages/cli/src/cli.ts'), ...args],
    { cwd: repo.dir },
  );
  const url = new Promise<string>((resolve, reject) => {
    let output = '';
    child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
      output += chunk;
      const match = /https?:\/\/\S+/.exec(output);
      if (match !== null) {
        resolve(match[0]);
      }
    });
    child.on('exit', (code) => reject(new Error(`stetline exited with ${code}`)));
  });
  return { child, url };
};

describe('stetline', () => {
  test('REQ-CLI-START: starts the app server and shows the URL of the Web UI', async () => {
    const { child, url } = start(['--no-open']);
    try {
      const response = await fetch(await url);
      expect(response.status).toBe(200);
      expect(response.headers.get('content-type')).toContain('text/html');
    } finally {
      child.kill();
    }
  });

  test('REQ-CLI-DEV: with --dev, serves the Web UI from its source', async () => {
    const { child, url } = start(['--no-open', '--dev']);
    try {
      const page = await (await fetch(await url)).text();
      expect(page).toContain('@vite/client');
    } finally {
      child.kill();
    }
  });

  test('REQ-CLI-DEV: with --port and --token, serves the Web UI at the URL they make', async () => {
    const probe = createServer();
    await new Promise<void>((resolve) => probe.listen(0, '127.0.0.1', resolve));
    const address = probe.address();
    await new Promise((resolve) => probe.close(resolve));
    const port = typeof address === 'object' && address !== null ? address.port : 0;
    const token = crypto.randomUUID();
    const { child, url } = start(['--no-open', '--port', String(port), '--token', token]);
    try {
      expect(await url).toBe(`http://127.0.0.1:${port}/${token}/`);
      expect((await fetch(await url)).status).toBe(200);
    } finally {
      child.kill();
    }
  });

  test.todo('REQ-CLI-START: opens the Web UI in the default browser');
  test('REQ-CLI-START: chooses the base and the target with --base, --worktree and --branch', async () => {
    repo.commit('base', { 'a.ts': ['a1'] });
    repo.git('checkout', '--quiet', '-b', 'feature');
    repo.commit('change', { 'b.ts': ['b1'] });
    repo.write({ 'c.ts': ['c1'] });
    const review = async (args: readonly string[]) => {
      const { child, url } = start(['--no-open', ...args]);
      try {
        const api: ApiClient = createORPCClient(new RPCLink({ url: `${await url}rpc` }));
        return await api.review.get();
      } finally {
        child.kill();
      }
    };
    const branch = await review(['--base', 'main', '--branch', 'feature']);
    expect(branch.target).toMatchObject({ kind: 'branch', branch: 'feature' });
    expect(branch.files.map((file) => file.path)).toEqual(['b.ts']);
    const worktree = await review(['--base', 'main', '--worktree', '.']);
    expect(worktree.target).toMatchObject({ kind: 'worktree', branch: 'feature' });
    expect(worktree.files.map((file) => file.path)).toEqual(['b.ts', 'c.ts']);
  });

  test.todo('REQ-CLI-STANDALONE: works without an agent, and from any MCP client without the mod');
});
