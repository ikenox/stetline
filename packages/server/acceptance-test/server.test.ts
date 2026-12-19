import type { ApiClient } from '@kaiko/api';
import { GitFixture, lines } from '@kaiko/git/test-support';
import { startServer } from '@kaiko/server';
import type { KaikoServer } from '@kaiko/server';
import { createORPCClient } from '@orpc/client';
import { RPCLink } from '@orpc/client/fetch';
import { statSync, utimesSync } from 'node:fs';
import { request } from 'node:http';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';

/** The Web UI's package in this checkout. */
const WEB_ROOT = join(import.meta.dirname, '../../web');

let repo: GitFixture;
let server: KaikoServer;

beforeEach(async () => {
  repo = new GitFixture();
  server = await startServer({ openBrowser: () => undefined, cwd: repo.dir });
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
    const other = await startServer({ openBrowser: () => undefined, cwd: repo.dir });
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

  test('REQ-SERVER-WEB-BUILD: serves the built Web UI, built again when its source is newer', async () => {
    const page = await (await fetch(new URL(server.url))).text();
    expect(page).not.toContain('@vite/client');
    expect(page).toMatch(/assets\/index-[\w-]+\.js/);

    const touched = Date.now() / 1000;
    utimesSync(join(WEB_ROOT, 'src/main.tsx'), touched, touched);
    const other = await startServer({ openBrowser: () => undefined, cwd: repo.dir });
    try {
      expect(statSync(join(WEB_ROOT, 'dist/index.html')).mtimeMs).toBeGreaterThanOrEqual(
        touched * 1000,
      );
    } finally {
      await other.close();
    }
  }, 60_000);

  test('REQ-SERVER-WEB-DEV: in development, serves the Web UI from its source, with hot module replacement', async () => {
    const dev = await startServer({
      openBrowser: () => undefined,
      cwd: repo.dir,
      serve: { dev: true },
    });
    try {
      const url = new URL(dev.url);
      const page = await (await fetch(url)).text();
      expect(page).toContain(`${url.pathname}@vite/client`);
      const main = await fetch(new URL('src/main.tsx', url));
      expect(main.status).toBe(200);
      expect(main.headers.get('content-type')).toContain('javascript');
    } finally {
      await dev.close();
    }
  });

  test('REQ-SERVER-WEB-DEV-WAIT: in development, a request that comes before the Web UI is up waits for it', async () => {
    // A port free now, and a token: the URL the server will serve, known before it is up, as an
    // open page knows it when the server starts again at the same URL.
    const probe = createServer();
    await new Promise<void>((resolve) => probe.listen(0, '127.0.0.1', resolve));
    const address = probe.address();
    await new Promise((resolve) => probe.close(resolve));
    const port = typeof address === 'object' && address !== null ? address.port : 0;
    const token = crypto.randomUUID();
    const url = `http://127.0.0.1:${port}/${token}/`;

    // Asks for the page from before the server listens until something answers.
    const asking = (async () => {
      for (;;) {
        const response = await fetch(url).catch(() => undefined);
        if (response !== undefined) {
          return response.status;
        }
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
    })();
    const dev = await startServer({
      openBrowser: () => undefined,
      cwd: repo.dir,
      serve: { dev: true, port, token },
    });
    try {
      expect(await asking).toBe(200);
    } finally {
      await dev.close();
    }
  });

  test('REQ-SERVER-STALE: refuses file and row numbers read from a diff that was loaded again', async () => {
    const base = repo.commit('base', { 'a.ts': lines('a', 3) });
    repo.setMainline(base);
    repo.git('checkout', '--quiet', '-b', 'feature');
    repo.commit('change', { 'a.ts': ['a1', 'A2', 'a3'] });
    const api: ApiClient = createORPCClient(new RPCLink({ url: `${server.url}rpc` }));
    const before = (await api.review.get()).revisions;

    repo.commit('more', { 'b.ts': ['b1'] });
    expect((await api.review.refresh()).revisions).not.toEqual(before);
    const stale = { revisions: before, file: 0 };
    // An error of the contract's, which a client can tell from others by its code.
    await expect(api.review.file(stale)).rejects.toMatchObject({ code: 'STALE', defined: true });
    await expect(
      api.review.mark({ ...stale, first: 0, last: 0, reviewed: true }),
    ).rejects.toMatchObject({ code: 'STALE' });
    await expect(
      api.comments.add({ ...stale, first: 0, last: 0, body: 'Why?' }),
    ).rejects.toMatchObject({ code: 'STALE' });

    // Reloading unchanged contents keeps the revisions, and the numbers stay good.
    const current = (await api.review.get()).revisions;
    expect((await api.review.refresh()).revisions).toEqual(current);
    await expect(api.review.file({ revisions: current, file: 0 })).resolves.toBeDefined();
  });

  test('REQ-SERVER-OPEN-LINK: opens http and https URLs in the default browser, and nothing else', async () => {
    const opened: string[] = [];
    const app = await startServer({
      cwd: repo.dir,
      openBrowser: (url) => {
        opened.push(url);
      },
    });
    try {
      const api: ApiClient = createORPCClient(new RPCLink({ url: `${app.url}rpc` }));
      await api.browser.open({ url: 'https://github.com/o/r/pull/1' });
      await api.browser.open({ url: 'http://example.com/docs' });
      for (const url of [
        'file:///etc/passwd',
        'javascript:alert(1)',
        'vscode://file/etc/passwd',
        'not a url',
      ]) {
        await expect(api.browser.open({ url })).rejects.toMatchObject({ code: 'BAD_REQUEST' });
      }
      expect(opened).toEqual(['https://github.com/o/r/pull/1', 'http://example.com/docs']);
    } finally {
      await app.close();
    }
  });

  test("REQ-SERVER-ERRORS: answers the API's own errors with the codes the contract declares for the call", async () => {
    const base = repo.commit('base', { 'a.ts': lines('a', 3) });
    repo.setMainline(base);
    repo.git('checkout', '--quiet', '-b', 'feature');
    repo.commit('change', { 'a.ts': ['a1', 'A2', 'a3'] });
    const api: ApiClient = createORPCClient(new RPCLink({ url: `${server.url}rpc` }));
    const { revisions } = await api.review.get();
    const declared = (code: string) => ({ code, defined: true });

    await expect(api.review.file({ revisions, file: 5 })).rejects.toMatchObject(
      declared('OUT_OF_RANGE'),
    );
    await expect(
      api.review.mark({ revisions, file: 0, first: 0, last: 99, reviewed: true }),
    ).rejects.toMatchObject(declared('OUT_OF_RANGE'));
    await expect(
      api.comments.add({ revisions, file: 0, first: 0, last: 99, body: 'Why?' }),
    ).rejects.toMatchObject(declared('OUT_OF_RANGE'));
    await expect(
      api.comments.resolve({ id: 'missing', resolved: true, readUpTo: 0 }),
    ).rejects.toMatchObject(declared('COMMENT_NOT_FOUND'));
    const unavailable = await startServer({
      openBrowser: () => undefined,
      cwd: repo.dir,
      spec: { base: 'nothing', target: { kind: 'worktree' } },
    });
    try {
      const other: ApiClient = createORPCClient(new RPCLink({ url: `${unavailable.url}rpc` }));
      await expect(other.review.get()).rejects.toMatchObject(declared('TARGET_UNAVAILABLE'));
    } finally {
      await unavailable.close();
    }
    // Input the contract refuses is not an error of the API's own.
    await expect(
      api.review.mark({ revisions, file: 0, first: 2, last: 1, reviewed: true }),
    ).rejects.toMatchObject({ code: 'BAD_REQUEST', defined: false });
  });

  test('REQ-SERVER-WATCH: tells open Web UIs when the working tree or the branch moves, and loads the review again only when asked', async () => {
    const base = repo.commit('base', { 'a.ts': lines('a', 3), '.gitignore': ['*.log'] });
    repo.setMainline(base);
    repo.git('checkout', '--quiet', '-b', 'feature');
    repo.commit('change', { 'a.ts': ['a1', 'A2', 'a3'] });
    const api: ApiClient = createORPCClient(new RPCLink({ url: `${server.url}rpc` }));
    const shown = await api.review.get();
    expect(shown.outdated).toBe(false);
    const controller = new AbortController();
    const changes = await api.review.changes(undefined, { signal: controller.signal });
    /** The next change, asked once: a change not told within a while is still waited for. */
    let told: Promise<unknown> | undefined;
    /** The next change told within `ms`, or undefined. */
    const next = async (ms: number): Promise<unknown> => {
      told ??= changes.next().then((result) => result.value);
      const timeout = new Promise<undefined>((resolve) => setTimeout(() => resolve(undefined), ms));
      const change = await Promise.race([told, timeout]);
      if (change !== undefined) {
        told = undefined;
      }
      return change;
    };
    const outdated = async () => (await api.review.get()).outdated;
    const outdatedChanged = { kind: 'outdated' };
    try {
      // An edit, uncommitted: the review is outdated, but stays as it was loaded.
      repo.write({ 'b.ts': ['b1'] });
      await expect(next(10_000)).resolves.toEqual(outdatedChanged);
      const edited = await api.review.get();
      expect(edited.outdated).toBe(true);
      expect(edited.files.map((file) => file.path)).toEqual(['a.ts']);
      expect(edited.revisions).toEqual(shown.revisions);

      // The edit undone: current again.
      repo.write({ 'b.ts': null });
      await expect(next(10_000)).resolves.toEqual(outdatedChanged);
      await expect(outdated()).resolves.toBe(false);

      // A file the repository ignores changes nothing shown.
      repo.write({ 'debug.log': ['x'] });
      await expect(next(2_000)).resolves.toBeUndefined();

      // Edits that follow one another are looked at once, after they stop.
      for (const name of ['c', 'd', 'e', 'f', 'g']) {
        repo.write({ [`${name}.ts`]: [name] });
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      await expect(next(10_000)).resolves.toEqual(outdatedChanged);
      await expect(outdated()).resolves.toBe(true);
      await expect(next(2_000)).resolves.toBeUndefined();

      // An edit is told even while an ignored file keeps being written, e.g. by a build in watch
      // mode or a log.
      await api.review.refresh();
      await expect(next(10_000)).resolves.toEqual(outdatedChanged);
      let writing = true;
      const writes = (async () => {
        for (let count = 0; writing; count++) {
          repo.write({ 'build.log': [String(count)] });
          await new Promise((resolve) => setTimeout(resolve, 100));
        }
      })();
      try {
        repo.write({ 'h.ts': ['h'] });
        await expect(next(5_000)).resolves.toEqual(outdatedChanged);
      } finally {
        writing = false;
        await writes;
      }

      // Loaded again when asked: the edits are shown, and the review is current.
      const refreshed = await api.review.refresh();
      expect(refreshed.outdated).toBe(false);
      expect(refreshed.files.map((file) => file.path)).toEqual([
        'a.ts',
        'c.ts',
        'd.ts',
        'e.ts',
        'f.ts',
        'g.ts',
        'h.ts',
      ]);
      await expect(next(10_000)).resolves.toEqual(outdatedChanged);

      // A commit of the edits moves HEAD, though the contents stay.
      repo.commit('add c to h');
      await expect(next(10_000)).resolves.toEqual(outdatedChanged);
      await expect(outdated()).resolves.toBe(true);
    } finally {
      controller.abort();
    }
  }, 30_000);

  test('REQ-SERVER-WATCH: tells when the branch under review moves, though the working tree does not', async () => {
    const base = repo.commit('base', { 'a.ts': lines('a', 3) });
    repo.setMainline(base);
    repo.git('branch', 'topic');
    repo.git('checkout', '--quiet', 'topic');
    repo.commit('on topic', { 'a.ts': ['a1', 'T2', 'a3'] });
    repo.git('checkout', '--quiet', '-');
    const branchServer = await startServer({
      openBrowser: () => undefined,
      cwd: repo.dir,
      spec: { target: { kind: 'branch', name: 'topic' } },
    });
    try {
      const api: ApiClient = createORPCClient(new RPCLink({ url: `${branchServer.url}rpc` }));
      await expect(api.review.get()).resolves.toMatchObject({ outdated: false });
      const controller = new AbortController();
      const changes = await api.review.changes(undefined, { signal: controller.signal });
      try {
        const next = changes.next();
        // Another commit on topic, made from elsewhere: the working tree stays as it is.
        const tip = repo.git('rev-parse', 'topic').trim();
        const tree = repo.git('rev-parse', `${tip}^{tree}`).trim();
        const commit = repo.git('commit-tree', tree, '-p', tip, '-m', 'more').trim();
        repo.git('update-ref', 'refs/heads/topic', commit);
        await expect(next).resolves.toEqual({ done: false, value: { kind: 'outdated' } });
        await expect(api.review.get()).resolves.toMatchObject({ outdated: true });
      } finally {
        controller.abort();
      }
    } finally {
      await branchServer.close();
    }
  }, 30_000);
});
