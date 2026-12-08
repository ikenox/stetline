import { parseArgs } from 'node:util';

export type Command =
  | { readonly kind: 'start'; readonly open: boolean; readonly json: boolean }
  | { readonly kind: 'mcp' }
  | { readonly kind: 'invalid'; readonly message: string };

export const USAGE = `usage:
  kaiko [--no-open] [--json]
                      start the app server and open the Web UI; with --json, write
                      the URL and the feedback sent from the Web UI to stdout as
                      JSON lines
  kaiko mcp           start the app server and serve MCP tools on stdio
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
        json: { type: 'boolean', default: false },
      },
    });
  } catch (error) {
    return { kind: 'invalid', message: error instanceof Error ? error.message : String(error) };
  }
  const [first, ...rest] = parsed.positionals;
  if (first === undefined) {
    return { kind: 'start', open: parsed.values.open, json: parsed.values.json };
  }
  if (first === 'mcp' && rest.length === 0) {
    return { kind: 'mcp' };
  }
  return { kind: 'invalid', message: `unexpected argument: ${parsed.positionals.join(' ')}` };
};
