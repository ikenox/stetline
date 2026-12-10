import { parseArgs } from 'node:util';

export type Command =
  | { readonly kind: 'start'; readonly open: boolean; readonly dev: boolean }
  | { readonly kind: 'mcp'; readonly dev: boolean }
  | { readonly kind: 'invalid'; readonly message: string };

export const USAGE = `usage:
  kaiko [--no-open]   start the app server and open the Web UI
  kaiko mcp           start the app server and serve MCP tools on stdio

options:
  --dev               serve the Web UI from its source, so that an edit reaches an open
                      page (for developing Kaiko)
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
      },
    });
  } catch (error) {
    return { kind: 'invalid', message: error instanceof Error ? error.message : String(error) };
  }
  const [first, ...rest] = parsed.positionals;
  if (first === undefined) {
    return { kind: 'start', open: parsed.values.open, dev: parsed.values.dev };
  }
  if (first === 'mcp' && rest.length === 0) {
    return { kind: 'mcp', dev: parsed.values.dev };
  }
  return { kind: 'invalid', message: `unexpected argument: ${parsed.positionals.join(' ')}` };
};
