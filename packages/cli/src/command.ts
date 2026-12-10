import { parseArgs } from 'node:util';

/** How the app servers are started: the options of `startServer` that the command line sets. */
export type Serve = { readonly dev: boolean; readonly port?: number; readonly token?: string };

export type Command =
  | { readonly kind: 'start'; readonly open: boolean; readonly serve: Serve }
  | { readonly kind: 'mcp'; readonly serve: Serve }
  | { readonly kind: 'invalid'; readonly message: string };

export const USAGE = `usage:
  kaiko [--no-open]   start the app server and open the Web UI
  kaiko mcp           start the app server and serve MCP tools on stdio

options for developing Kaiko:
  --dev               serve the Web UI from its source, so that an edit reaches an open
                      page
  --port <port>       the port of the Web UI's URL, instead of a random one
  --token <token>     the token of the Web UI's URL, instead of a random one; started
                      again with the same port and token, the URL stays the same
`;

/** Reads the command line (without the node and script paths). */
export const parseCommand = (args: readonly string[]): Command => {
  let parsed;
  try {
    parsed = parseArgs({
      args: [...args],
      allowPositionals: true,
      allowNegative: true,
      options: {
        open: { type: 'boolean', default: true },
        dev: { type: 'boolean', default: false },
        port: { type: 'string' },
        token: { type: 'string' },
      },
    });
  } catch (error) {
    return { kind: 'invalid', message: error instanceof Error ? error.message : String(error) };
  }
  const { open, dev, port, token } = parsed.values;
  const portNumber = port === undefined ? undefined : Number(port);
  if (
    portNumber !== undefined &&
    !(Number.isInteger(portNumber) && portNumber > 0 && portNumber < 65536)
  ) {
    return { kind: 'invalid', message: `not a port: ${port}` };
  }
  const serve: Serve = {
    dev,
    ...(portNumber === undefined ? {} : { port: portNumber }),
    ...(token === undefined ? {} : { token }),
  };
  const [first, ...rest] = parsed.positionals;
  if (first === undefined) {
    return { kind: 'start', open, serve };
  }
  if (first === 'mcp' && rest.length === 0) {
    return { kind: 'mcp', serve };
  }
  return { kind: 'invalid', message: `unexpected argument: ${parsed.positionals.join(' ')}` };
};
