import type { Server as HttpServer } from 'node:http';
import type { NodeHttp1Handler, ServerRequest } from 'srvx';
import { fetchNodeHandler } from 'srvx/node';
import { createServer } from 'vite';

export type WebUi = {
  /** Answers a request for the page or one of its modules. */
  handle(request: ServerRequest): Promise<Response>;
  close(): Promise<void>;
};

/**
 * Serves the Web UI from its source in `webRoot` with Vite, for developing Stetline: an edit
 * reaches an open page by hot module replacement, without a build or a restart.
 *
 * The page lives under `base` (`/<token>/`); Vite's HMR WebSocket shares `server`'s port, under the
 * same path, and checks its own token.
 *
 * Vite keeps the dependencies it has optimized in `webRoot/node_modules/.vite`, and optimizes them
 * again there when it finds one more (syntax highlighting imports its themes and engine lazily).
 * Two servers on the same checkout would each replace the other's, and the page of the first would
 * fail to load them (`504 Outdated Optimize Dep`). The tests, which start servers of their own next
 * to a Stetline in use, name another directory in `STETLINE_VITE_CACHE_DIR`
 * (scripts/vitest-global-setup.ts).
 */
export const startWebUi = async (
  webRoot: string,
  server: HttpServer,
  base: string,
): Promise<WebUi> => {
  const cacheDir = process.env['STETLINE_VITE_CACHE_DIR'];
  const vite = await createServer({
    root: webRoot,
    configFile: `${webRoot}/vite.config.ts`,
    // Imports the config as it is (tsx, or Node's own type stripping), instead of bundling it
    // into a temporary file next to it.
    configLoader: 'native',
    // Always the development build, also where NODE_ENV says otherwise (under Vitest, the config
    // would leave out the Solid plugin).
    mode: 'development',
    ...(cacheDir === undefined ? {} : { cacheDir }),
    base,
    appType: 'spa',
    // The MCP server speaks on stdout; Vite logs info there, warnings and errors on stderr.
    logLevel: 'warn',
    clearScreen: false,
    server: { middlewareMode: true, hmr: { server } },
  });
  // Under `base` with appType 'spa', Vite answers every request; anything it passes on is not part
  // of the Web UI. The handler settles once the response is written.
  const handler: NodeHttp1Handler = (req, res) =>
    new Promise<void>((resolve, reject) => {
      res.once('close', resolve);
      res.once('finish', resolve);
      vite.middlewares(req, res, (error?: unknown) => {
        if (error !== undefined) {
          reject(
            error instanceof Error ? error : new Error('Vite failed to answer', { cause: error }),
          );
          return;
        }
        res.statusCode = 404;
        res.end();
      });
    });
  return { handle: (request) => fetchNodeHandler(handler, request), close: () => vite.close() };
};
