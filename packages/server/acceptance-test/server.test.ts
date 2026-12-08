import { GitFixture } from '@kaiko/git/test-support';
import { startServer } from '@kaiko/server';
import type { KaikoServer } from '@kaiko/server';
import { request } from 'node:http';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';

let repo: GitFixture;
let server: KaikoServer;

beforeEach(async () => {
  repo = new GitFixture();
  server = await startServer({ cwd: repo.dir });
});

afterEach(async () => {
  await server.close();
  repo.dispose();
});

/** Sends a GET request with an explicit Host header, which fetch does not allow to set. */
const get = (url: URL, host: string): Promise<number> =>
  new Promise((resolve, reject) => {
    request(url, { headers: { host } }, (response) => {
      response.resume();
      resolve(response.statusCode ?? 0);
    })
      .on('error', reject)
      .end();
  });

describe('server', () => {
  test('REQ-SERVER-LOCAL-ONLY: listens on 127.0.0.1', async () => {
    const url = new URL(server.url);
    expect(url.hostname).toBe('127.0.0.1');
    expect((await fetch(url)).status).toBe(200);
  });

  test('REQ-SERVER-TOKEN: serves the Web UI only under the token of this launch', async () => {
    const url = new URL(server.url);
    const page = await fetch(url);
    expect(page.status).toBe(200);
    expect(page.headers.get('content-type')).toContain('text/html');
    expect((await fetch(new URL('/', url))).status).toBe(404);
    expect((await fetch(new URL(`/${crypto.randomUUID()}/`, url))).status).toBe(404);
  });

  test('REQ-SERVER-TOKEN: a new launch has a new token', async () => {
    const other = await startServer({ cwd: repo.dir });
    try {
      expect(new URL(other.url).pathname).not.toBe(new URL(server.url).pathname);
    } finally {
      await other.close();
    }
  });

  test('REQ-SERVER-HOST-CHECK: rejects requests for another host', async () => {
    const url = new URL(server.url);
    expect(await get(url, url.host)).toBe(200);
    expect(await get(url, `evil.example:${url.port}`)).toBe(403);
    expect(await get(url, `localhost:${url.port}`)).toBe(403);
  });

  test('REQ-SERVER-WEB-FROM-SOURCE: serves the Web UI from its source, with hot module replacement', async () => {
    const url = new URL(server.url);
    const page = await (await fetch(url)).text();
    expect(page).toContain(`${url.pathname}@vite/client`);
    const main = await fetch(new URL('src/main.tsx', url));
    expect(main.status).toBe(200);
    expect(main.headers.get('content-type')).toContain('javascript');
  });
});
