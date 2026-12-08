import type { Server as HttpServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import type { NodeHttp1Handler, ServerRequest } from 'srvx';
import { fetchNodeHandler } from 'srvx/node';
import { createServer } from 'vite';

/** The Web UI's source: its index.html and vite.config.ts. */
const WEB_ROOT = fileURLToPath(new URL('../../web', import.meta.url));

export type WebUi = {
  /** Answers a request for the page or one of its modules. */
  handle(request: ServerRequest): Promise<Response>;
  close(): Promise<void>;
};

/**
 * Serves the Web UI from its source with Vite, so that the page always matches the source and an
 * edit reaches an open page by hot module replacement, without a build or a restart.
 *
 * The page lives under `base` (`/<token>/`); Vite's HMR WebSocket shares `server`'s port, under the
 * same path, and checks its own token.
 */
export const startWebUi = async (server: HttpServer, base: string): Promise<WebUi> => {
  const vite = await createServer({
    root: WEB_ROOT,
    configFile: `${WEB_ROOT}/vite.config.ts`,
    // Imports the config as it is (tsx, or Node's own type stripping), instead of bundling it
    // into a temporary file next to it.
    configLoader: 'native',
    // Always the development build, also where NODE_ENV says otherwise (under Vitest, the config
    // would leave out the Solid plugin).
    mode: 'development',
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
