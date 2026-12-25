import { existsSync, mkdirSync, readdirSync, renameSync, rmSync, statSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize, sep } from 'node:path';

const CONTENT_TYPES: Readonly<Record<string, string>> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.json': 'application/json',
  '.woff2': 'font/woff2',
};

const placeholder = `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>Stetline</title></head>
<body><h1>Stetline</h1><p>The Web UI is not built. Run <code>pnpm --filter @stetline/web build</code>.</p></body>
</html>
`;

/** Serves a file of the built Web UI in `webDir`, or its index.html for any other path. */
export const serveBuilt = async (webDir: string, path: string): Promise<Response> => {
  const relative = normalize(path === '' ? 'index.html' : path);
  const file = join(webDir, relative);
  if (relative.startsWith('..') || !file.startsWith(webDir + sep)) {
    return new Response('Not Found', { status: 404 });
  }
  for (const candidate of [file, join(webDir, 'index.html')]) {
    try {
      const body = await readFile(candidate);
      return new Response(body, {
        headers: {
          'content-type': CONTENT_TYPES[extname(candidate)] ?? 'application/octet-stream',
          // Built assets carry a content hash in their names; index.html must always be fresh.
          'cache-control': candidate.endsWith('index.html')
            ? 'no-cache'
            : 'public, max-age=31536000, immutable',
        },
      });
    } catch {
      // Not there: fall back to index.html, then to the placeholder.
    }
  }
  return new Response(placeholder, { headers: { 'content-type': 'text/html; charset=utf-8' } });
};

/** The newest modification time among `path` and, for a directory, everything under it. */
const newest = (path: string): number => {
  const stat = statSync(path);
  if (!stat.isDirectory()) {
    return stat.mtimeMs;
  }
  return readdirSync(path).reduce(
    (latest, name) => Math.max(latest, newest(join(path, name))),
    stat.mtimeMs,
  );
};

/** What the build is made from, beside `src/`. */
const INPUTS = ['src', 'index.html', 'vite.config.ts', 'package.json'];

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Builds the Web UI of `webRoot` into `webRoot/dist` when its source is there and is newer than
 * the build, so that a checkout run from its source never serves a build older than its code.
 * Without the source (a published package), the shipped build is served as it is.
 *
 * App servers in other processes may build the same directory at the same moment: one builds
 * under a lock while the others wait for it, and the build replaces `dist` in one rename.
 */
export const ensureBuilt = async (webRoot: string): Promise<void> => {
  const dist = join(webRoot, 'dist');
  const index = join(dist, 'index.html');
  const inputs = INPUTS.map((name) => join(webRoot, name)).filter((path) => existsSync(path));
  if (!existsSync(join(webRoot, 'src'))) {
    return;
  }
  const isFresh = () =>
    existsSync(index) && statSync(index).mtimeMs >= Math.max(...inputs.map(newest));
  const lock = join(webRoot, '.dist-building');
  for (;;) {
    if (isFresh()) {
      return;
    }
    try {
      mkdirSync(lock);
      break;
    } catch {
      // Another process is building; a lock older than a minute is from one that died.
      const held = statSync(lock, { throwIfNoEntry: false });
      if (held !== undefined && Date.now() - held.mtimeMs > 60_000) {
        rmSync(lock, { recursive: true, force: true });
      }
      await sleep(200);
    }
  }
  try {
    if (isFresh()) {
      return;
    }
    const staging = join(webRoot, `.dist-${process.pid}`);
    const { build } = await import('vite');
    await build({
      root: webRoot,
      configFile: existsSync(join(webRoot, 'vite.config.ts'))
        ? join(webRoot, 'vite.config.ts')
        : false,
      configLoader: 'native',
      mode: 'production',
      logLevel: 'warn',
      build: { outDir: staging, emptyOutDir: true },
    });
    const old = join(webRoot, `.dist-old-${process.pid}`);
    if (existsSync(dist)) {
      renameSync(dist, old);
    }
    renameSync(staging, dist);
    rmSync(old, { recursive: true, force: true });
  } finally {
    rmSync(lock, { recursive: true, force: true });
  }
};
