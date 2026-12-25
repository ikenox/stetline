import type { ServeOptions, TargetSpec } from '@stetline/server';
import { parseArgs } from 'node:util';

export type Command =
  | {
      readonly kind: 'start';
      readonly open: boolean;
      readonly serve: ServeOptions;
      /**
       * Where to open the repository, relative to the current directory: the working tree of a
       * working tree target, or where a branch target's repository is.
       */
      readonly dir: string;
      readonly spec: TargetSpec;
    }
  | { readonly kind: 'mcp'; readonly serve: ServeOptions }
  | { readonly kind: 'invalid'; readonly message: string };

export const USAGE = `usage:
  stetline [--no-open] [--base <rev>] [--worktree <path> | --branch <name>]
                      start the app server and open the Web UI on the changes of a target
                      against a base: by default, the working tree of the current directory
                      against the mainline
  stetline mcp           start the app server and serve MCP tools on stdio

options:
  --base <rev>        what to diff against: a branch, tag or commit
  --worktree <path>   review the working tree that contains <path>, with its uncommitted changes
  --branch <name>     review a branch of the repository up to its tip, local or remote-tracking
                      (e.g. feature, origin/feature)

options for developing Stetline:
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
        base: { type: 'string' },
        worktree: { type: 'string' },
        branch: { type: 'string' },
      },
    });
  } catch (error) {
    return { kind: 'invalid', message: error instanceof Error ? error.message : String(error) };
  }
  const { open, dev, port, token, base, worktree, branch } = parsed.values;
  const portNumber = port === undefined ? undefined : Number(port);
  if (
    portNumber !== undefined &&
    !(Number.isInteger(portNumber) && portNumber > 0 && portNumber < 65536)
  ) {
    return { kind: 'invalid', message: `not a port: ${port}` };
  }
  const serve: ServeOptions = {
    dev,
    ...(portNumber === undefined ? {} : { port: portNumber }),
    ...(token === undefined ? {} : { token }),
  };
  const [first, ...rest] = parsed.positionals;
  if (first === undefined) {
    if (worktree !== undefined && branch !== undefined) {
      return { kind: 'invalid', message: 'give --worktree or --branch, not both' };
    }
    const spec: TargetSpec = {
      ...(base === undefined ? {} : { base }),
      target: branch === undefined ? { kind: 'worktree' } : { kind: 'branch', name: branch },
    };
    return { kind: 'start', open, serve, dir: worktree ?? '.', spec };
  }
  if (first === 'mcp' && rest.length === 0) {
    if (base !== undefined || worktree !== undefined || branch !== undefined) {
      return { kind: 'invalid', message: 'stetline mcp takes the target from stetline_open' };
    }
    return { kind: 'mcp', serve };
  }
  return { kind: 'invalid', message: `unexpected argument: ${parsed.positionals.join(' ')}` };
};
