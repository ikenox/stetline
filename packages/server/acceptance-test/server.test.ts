import { createORPCClient } from '@orpc/client';
import { RPCLink } from '@orpc/client/fetch';
import type { ApiClient } from '@stetline/api';
import { EditorFixture, GitFixture, lines } from '@stetline/git/test-support';
import { startAppServer } from '@stetline/server';
import type { AppServer } from '@stetline/server';
import { statSync, utimesSync } from 'node:fs';
import { request } from 'node:http';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

/** The Web UI's package in this checkout. */
const WEB_ROOT = join(import.meta.dirname, '../../web');

let repo: GitFixture;
let server: AppServer;

beforeEach(async () => {
  repo = new GitFixture();
  server = await startAppServer({ openBrowser: () => undefined, cwd: repo.dir });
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
    const other = await startAppServer({ openBrowser: () => undefined, cwd: repo.dir });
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
    const other = await startAppServer({ openBrowser: () => undefined, cwd: repo.dir });
    try {
      expect(statSync(join(WEB_ROOT, 'dist/index.html')).mtimeMs).toBeGreaterThanOrEqual(
        touched * 1000,
      );
    } finally {
      await other.close();
    }
  }, 60_000);

  test('REQ-SERVER-WEB-DEV: in development, serves the Web UI from its source, with hot module replacement', async () => {
    const dev = await startAppServer({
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
    const dev = await startAppServer({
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

  test('REQ-SERVER-STALE: refuses row numbers read from a file whose diff changed since, and only those', async () => {
    const base = repo.commit('base', { 'a.ts': lines('a', 3), 'b.ts': lines('b', 3) });
    repo.setMainline(base);
    repo.git('checkout', '--quiet', '-b', 'feature');
    repo.commit('change', { 'a.ts': ['a1', 'A2', 'a3'], 'b.ts': ['b1', 'B2', 'b3'] });
    const api: ApiClient = createORPCClient(new RPCLink({ url: `${server.url}rpc` }));
    const [a, b] = (await api.review.get()).files.map((file) => file.version);
    const controller = new AbortController();
    const changes = await api.review.changes(undefined, { signal: controller.signal });
    try {
      // a.ts changes, and the review is loaded again (REQ-SERVER-WATCH).
      const loaded = changes.next();
      repo.write({ 'a.ts': ['a0', 'a1', 'A2', 'a3'] });
      await expect(loaded).resolves.toEqual({ done: false, value: { kind: 'loaded' } });
    } finally {
      controller.abort();
    }
    const stale = { version: a ?? '' };
    // An error of the contract's, which a client can tell from others by its code.
    await expect(api.review.file(stale)).rejects.toMatchObject({ code: 'STALE', defined: true });
    await expect(
      api.review.mark({ ...stale, ranges: [{ first: 0, last: 0 }], reviewed: true }),
    ).rejects.toMatchObject({ code: 'STALE' });
    await expect(
      api.comments.add({ ...stale, first: 0, last: 0, body: 'Why?' }),
    ).rejects.toMatchObject({ code: 'STALE' });

    // b.ts did not change: its version and its row numbers stay good.
    const shown = (await api.review.get()).files.map((file) => file.version);
    expect(shown).not.toContain(a);
    expect(shown).toContain(b);
    await expect(api.review.file({ version: b ?? '' })).resolves.toBeDefined();
    await expect(
      api.review.mark({ version: b ?? '', ranges: [{ first: 0, last: 0 }], reviewed: true }),
    ).resolves.toBeDefined();
  }, 30_000);

  test('REQ-SERVER-OPEN-LINK: opens http and https URLs in the default browser, and nothing else', async () => {
    const opened: string[] = [];
    const app = await startAppServer({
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

  test('REQ-SERVER-OPEN-EDITOR: opens a line of a file of the diff in the editor asked for or the default, with the working tree as its project', async () => {
    const editor = new EditorFixture();
    vi.stubEnv('PATH', editor.path);
    vi.stubEnv('GIT_CONFIG_GLOBAL', '/dev/null');
    try {
      repo.setMainline(repo.commit('base', { 'a.ts': lines('a', 3), 'gone.ts': ['g'] }));
      repo.git('checkout', '--quiet', '-b', 'feature');
      repo.commit('change', { 'a.ts': ['a1', 'A2', 'a3'], 'gone.ts': null });
      const api: ApiClient = createORPCClient(new RPCLink({ url: `${server.url}rpc` }));
      const review = await api.review.get();
      const root = review.target.kind === 'worktree' ? review.target.worktree : '';
      const versionOf = (path: string) =>
        review.files.find((file) => file.path === path)?.version ?? '';
      const version = versionOf('a.ts');
      const declared = (code: string) => ({ code, defined: true });

      await expect(api.editor.getDefault()).resolves.toBeNull();
      await expect(api.editor.open({ version })).rejects.toMatchObject(
        declared('NO_DEFAULT_EDITOR'),
      );

      for (const [chosen, command] of [
        ['vscode', 'code'],
        ['cursor', 'cursor'],
        ['zed', 'zed'],
      ] as const) {
        editor.command(command);
        await api.editor.setDefault({ editor: chosen });
        await expect(api.editor.getDefault()).resolves.toBe(chosen);
        await api.editor.open({ version, row: 3 });
      }
      const at = join(root, 'a.ts:3');
      expect(editor.runs()).toEqual([
        ['code', root, '--goto', at],
        ['cursor', root, '--goto', at],
        ['zed', root, at],
      ]);
      await api.editor.open({ version, row: 3, editor: 'vscode' });
      expect(editor.runs().at(-1)).toEqual(['code', root, '--goto', at]);

      await expect(api.editor.open({ version: 'nothing' })).rejects.toMatchObject(
        declared('STALE'),
      );
      await expect(api.editor.open({ version, row: 99 })).rejects.toMatchObject(
        declared('OUT_OF_RANGE'),
      );
      await expect(api.editor.open({ version: versionOf('gone.ts') })).rejects.toMatchObject(
        declared('OUT_OF_RANGE'),
      );
      editor.command('zed', 1);
      await expect(api.editor.open({ version })).rejects.toMatchObject(
        declared('EDITOR_UNAVAILABLE'),
      );
      await server.open({ target: { kind: 'branch', name: 'feature' } });
      await expect(api.editor.open({ version })).rejects.toMatchObject(declared('OUT_OF_RANGE'));
    } finally {
      vi.unstubAllEnvs();
      editor.dispose();
    }
  });

  test("REQ-SERVER-ERRORS: answers the API's own errors with the codes the contract declares for the call", async () => {
    const base = repo.commit('base', { 'a.ts': lines('a', 3) });
    repo.setMainline(base);
    repo.git('checkout', '--quiet', '-b', 'feature');
    repo.commit('change', { 'a.ts': ['a1', 'A2', 'a3'] });
    const api: ApiClient = createORPCClient(new RPCLink({ url: `${server.url}rpc` }));
    const version = (await api.review.get()).files[0]?.version ?? '';
    const declared = (code: string) => ({ code, defined: true });

    await expect(api.review.file({ version: 'nothing' })).rejects.toMatchObject(declared('STALE'));
    await expect(
      api.review.mark({ version, ranges: [{ first: 0, last: 99 }], reviewed: true }),
    ).rejects.toMatchObject(declared('OUT_OF_RANGE'));
    await expect(
      api.comments.add({ version, first: 0, last: 99, body: 'Why?' }),
    ).rejects.toMatchObject(declared('OUT_OF_RANGE'));
    await expect(
      api.comments.resolve({ id: 'missing', resolved: true, readUpTo: 0 }),
    ).rejects.toMatchObject(declared('COMMENT_NOT_FOUND'));
    const unavailable = await startAppServer({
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
      api.review.mark({ version, ranges: [{ first: 2, last: 1 }], reviewed: true }),
    ).rejects.toMatchObject({ code: 'BAD_REQUEST', defined: false });
  });

  test('REQ-SERVER-WATCH: loads the review again when the working tree or the branch moves, and tells open Web UIs', async () => {
    const base = repo.commit('base', { 'a.ts': lines('a', 3), '.gitignore': ['*.log'] });
    repo.setMainline(base);
    repo.git('checkout', '--quiet', '-b', 'feature');
    repo.commit('change', { 'a.ts': ['a1', 'A2', 'a3'] });
    const api: ApiClient = createORPCClient(new RPCLink({ url: `${server.url}rpc` }));
    const shown = await api.review.get();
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
    const paths = async () => (await api.review.get()).files.map((file) => file.path);
    const loaded = { kind: 'loaded' };
    try {
      // An edit, uncommitted: the review is loaded again, with the edit.
      repo.write({ 'b.ts': ['b1'] });
      await expect(next(10_000)).resolves.toEqual(loaded);
      const edited = await api.review.get();
      expect(edited.files.map((file) => file.path)).toEqual(['a.ts', 'b.ts']);
      // A file that did not change keeps its version.
      expect(edited.files[0]?.version).toBe(shown.files[0]?.version);

      // The edit undone: loaded again, as it was.
      repo.write({ 'b.ts': null });
      await expect(next(10_000)).resolves.toEqual(loaded);
      await expect(paths()).resolves.toEqual(['a.ts']);

      // A file the repository ignores changes nothing shown.
      repo.write({ 'debug.log': ['x'] });
      await expect(next(2_000)).resolves.toBeUndefined();

      // Edits that follow one another are all shown once they stop, and then nothing more is
      // loaded: loading the review again changes nothing it watches. How edits are gathered into
      // one look is checked in working-tree-watcher.test.ts; here a slow machine may take them
      // in two.
      for (const name of ['c', 'd', 'e', 'f', 'g']) {
        repo.write({ [`${name}.ts`]: [name] });
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      await expect(next(10_000)).resolves.toEqual(loaded);
      await expect
        .poll(paths, { timeout: 10_000 })
        .toEqual(['a.ts', 'c.ts', 'd.ts', 'e.ts', 'f.ts', 'g.ts']);
      while ((await next(500)) !== undefined) {
        // A look that took some of the edits, told before the last one.
      }
      await expect(next(2_000)).resolves.toBeUndefined();

      // An edit is told even while an ignored file keeps being written, e.g. by a build in watch
      // mode or a log.
      let writing = true;
      const writes = (async () => {
        for (let count = 0; writing; count++) {
          repo.write({ 'build.log': [String(count)] });
          await new Promise((resolve) => setTimeout(resolve, 100));
        }
      })();
      try {
        repo.write({ 'h.ts': ['h'] });
        await expect(next(5_000)).resolves.toEqual(loaded);
      } finally {
        writing = false;
        await writes;
      }
      await expect(paths()).resolves.toContain('h.ts');

      // A commit of the edits moves HEAD, though the contents stay: loaded again, as it was.
      const before = await paths();
      repo.commit('add c to h');
      await expect(next(10_000)).resolves.toEqual(loaded);
      await expect(paths()).resolves.toEqual(before);
    } finally {
      controller.abort();
    }
  }, 30_000);

  test('REQ-SERVER-WATCH: loads the review again when the branch under review moves, though the working tree does not', async () => {
    const base = repo.commit('base', { 'a.ts': lines('a', 3) });
    repo.setMainline(base);
    repo.git('branch', 'topic');
    repo.git('checkout', '--quiet', 'topic');
    repo.commit('on topic', { 'a.ts': ['a1', 'T2', 'a3'] });
    repo.git('checkout', '--quiet', '-');
    const branchServer = await startAppServer({
      openBrowser: () => undefined,
      cwd: repo.dir,
      spec: { target: { kind: 'branch', name: 'topic' } },
    });
    try {
      const api: ApiClient = createORPCClient(new RPCLink({ url: `${branchServer.url}rpc` }));
      await api.review.get();
      const controller = new AbortController();
      const changes = await api.review.changes(undefined, { signal: controller.signal });
      try {
        const next = changes.next();
        // Another commit on topic, made from elsewhere: the working tree stays as it is.
        const tip = repo.git('rev-parse', 'topic').trim();
        const tree = repo.git('rev-parse', `${tip}^{tree}`).trim();
        const commit = repo.git('commit-tree', tree, '-p', tip, '-m', 'more').trim();
        repo.git('update-ref', 'refs/heads/topic', commit);
        await expect(next).resolves.toEqual({ done: false, value: { kind: 'loaded' } });
        await expect(api.review.get()).resolves.toMatchObject({
          target: { kind: 'branch', commit },
        });
        // The branch on the remote, as a push or a fetch leaves it: now the commit is unpushed.
        repo.git('remote', 'add', 'origin', 'https://example.com/origin.git');
        repo.git('update-ref', 'refs/remotes/origin/topic', tip);
        await expect(changes.next()).resolves.toEqual({ done: false, value: { kind: 'loaded' } });
        await expect(api.review.get()).resolves.toMatchObject({ target: { unpushed: true } });
      } finally {
        controller.abort();
      }
    } finally {
      await branchServer.close();
    }
  }, 30_000);
});
