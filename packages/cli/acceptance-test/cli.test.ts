import type { ApiClient } from '@kaiko/api';
import { GitFixture, lines } from '@kaiko/git/test-support';
import { createORPCClient } from '@orpc/client';
import { RPCLink } from '@orpc/client/fetch';
import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';

const root = join(import.meta.dirname, '../../..');

let repo: GitFixture;

beforeEach(() => {
  repo = new GitFixture();
});

afterEach(() => {
  repo.dispose();
});

/** Starts `kaiko` with the given arguments and resolves the URL it prints. */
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
    child.on('exit', (code) => reject(new Error(`kaiko exited with ${code}`)));
  });
  return { child, url };
};

describe('kaiko', () => {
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

  test('REQ-CLI-JSON: writes the URL, then each feedback sent from the Web UI, as JSON lines', async () => {
    repo.setMainline(repo.commit('base', { 'a.ts': lines('a', 3) }));
    repo.git('checkout', '--quiet', '-b', 'feature');
    repo.commit('change', { 'a.ts': ['a1', 'A2', 'a3'] });
    const child = spawn(
      join(root, 'node_modules/.bin/tsx'),
      [join(root, 'packages/cli/src/cli.ts'), '--no-open', '--json'],
      { cwd: repo.dir },
    );
    try {
      const output = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
      const next = async (): Promise<string> => String((await output.next()).value);
      const first = await next();
      const url = /^\{"url":"(http:\/\/127\.0\.0\.1:\d+\/[^"]+)"\}$/.exec(first)?.[1];
      expect(url).toBeDefined();
      const api: ApiClient = createORPCClient(new RPCLink({ url: `${url}rpc` }));
      await api.comments.add({ file: 0, first: 1, last: 1, body: 'Why this change?' });
      await api.comments.submit({ mode: 'submit' });
      const second: unknown = JSON.parse(await next());
      expect(second).toMatchObject({ feedback: { mode: 'submit' } });
      expect(JSON.stringify(second)).toContain('Why this change?');
    } finally {
      child.kill();
    }
  });

  test.todo('REQ-CLI-START: opens the Web UI in the default browser');
  test.todo('REQ-CLI-START: chooses the target to show with local, local mainline or commits');
});
