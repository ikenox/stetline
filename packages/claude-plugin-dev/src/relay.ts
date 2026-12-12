import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { CallToolResultSchema } from '@modelcontextprotocol/sdk/types.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { OPEN, REPLY, TAKE_FEEDBACK } from 'kaiko/src/mcp-tools.ts';
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createServer } from 'node:net';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';

// The kaiko-dev plugin's MCP server, for developing Kaiko. Claude Code starts the plugin's MCP
// server from the plugin's folder (its installed copy, or the marketplace's checkout), not from the
// session's worktree; the launcher there (src/launch.js) starts this file, from its source, in the
// working tree the MCP server is started in. It offers the same tools as `kaiko mcp` and relays them: kaiko_open starts the working
// tree's own `kaiko mcp --dev` (again on each call, so that a changed app server is picked up, at
// the same URL) and passes the call on; kaiko_take_feedback hands over the feedback of all of them;
// kaiko_reply goes to each of them until one has the comment.
//
// It runs the working tree's code: use it on a branch whose code you trust.

type Feedback = { readonly text: string; readonly mode: 'submit' };

const isFeedback = (item: unknown): item is Feedback =>
  typeof item === 'object' &&
  item !== null &&
  'text' in item &&
  typeof item.text === 'string' &&
  'mode' in item &&
  item.mode === 'submit';

const text = (value: string, isError = false): CallToolResult => ({
  content: [{ type: 'text', text: value }],
  ...(isError ? { isError } : {}),
});

/** Feedback taken from the working trees' servers, until kaiko_take_feedback hands it over. */
const pending: Feedback[] = [];
let wake: (() => void) | undefined;

const waitAndTake = async (timeoutMs: number): Promise<Feedback[]> => {
  if (pending.length === 0) {
    await new Promise<void>((resolveWait) => {
      const timer = setTimeout(done, timeoutMs);
      function done() {
        clearTimeout(timer);
        wake = undefined;
        resolveWait();
      }
      wake = done;
    });
  }
  return pending.splice(0);
};

/** The `kaiko mcp --dev` of each working tree opened, by its top-level directory. */
const servers = new Map<string, Client>();

/** Takes feedback from `client` for as long as it is the server of `root`. */
const pull = async (root: string, client: Client): Promise<void> => {
  while (servers.get(root) === client) {
    try {
      const result = await client.callTool({
        name: TAKE_FEEDBACK.name,
        arguments: { wait_seconds: 20 },
      });
      const { structuredContent } = result;
      const feedback =
        typeof structuredContent === 'object' &&
        structuredContent !== null &&
        'feedback' in structuredContent &&
        Array.isArray(structuredContent.feedback)
          ? structuredContent.feedback.filter(isFeedback)
          : [];
      if (feedback.length > 0) {
        pending.push(...feedback);
        wake?.();
      }
    } catch {
      return; // closed, or replaced by a new one
    }
  }
};

const worktreeRoot = async (cwd: string): Promise<string> => {
  const { stdout } = await promisify(execFile)('git', ['rev-parse', '--show-toplevel'], { cwd });
  return stdout.trim();
};

/** The port and token of each working tree's URL, kept across restarts so that the URL stays. */
type Address = { readonly port: number; readonly token: string };
const addresses = new Map<string, Address>();

/** A port free at the moment, and a new token. */
const freshAddress = async (): Promise<Address> => {
  const probe = createServer();
  await new Promise<void>((resolveListen) => probe.listen(0, '127.0.0.1', resolveListen));
  const address = probe.address();
  await new Promise((resolveClose) => probe.close(resolveClose));
  if (address === null || typeof address === 'string') {
    throw new Error('no TCP port to listen on');
  }
  return { port: address.port, token: crypto.randomUUID() };
};

const sleep = (ms: number) => new Promise((resolveSleep) => setTimeout(resolveSleep, ms));

type OpenArgs = { readonly cwd?: string | undefined; readonly open_browser?: boolean | undefined };

/**
 * Starts the working tree's `kaiko mcp --dev` again, closing the one before, and opens it at the
 * same port and token as before. An open page then finds the new server at its URL (Vite's client
 * reloads it). The old server may hold the port for a moment after it is closed; if the port stays
 * taken, by another program, the tree gets a new port and token.
 */
const restartAndOpen = async (root: string, args: OpenArgs): Promise<CallToolResult> => {
  const old = servers.get(root);
  servers.delete(root);
  await old?.close();
  let address = addresses.get(root) ?? (await freshAddress());
  for (let attempt = 0; ; attempt++) {
    const client = new Client({ name: 'kaiko-dev', version: '0.0.0' });
    await client.connect(
      new StdioClientTransport({
        command: join(root, 'node_modules/.bin/tsx'),
        args: [
          join(root, 'packages/cli/src/cli.ts'),
          'mcp',
          '--dev',
          '--port',
          String(address.port),
          '--token',
          address.token,
        ],
        cwd: root,
        stderr: 'inherit',
      }),
    );
    const result = CallToolResultSchema.parse(
      await client.callTool({ name: OPEN.name, arguments: args }),
    );
    if (result.isError !== true || !JSON.stringify(result.content).includes('EADDRINUSE')) {
      addresses.set(root, address);
      servers.set(root, client);
      void pull(root, client);
      return result;
    }
    await client.close();
    if (attempt < 10) {
      await sleep(300);
    } else if (attempt === 10) {
      address = await freshAddress();
    } else {
      return result;
    }
  }
};

const mcp = new McpServer({ name: 'kaiko-dev', version: '0.0.0' });

mcp.registerTool(OPEN.name, OPEN.config, async (args) => {
  try {
    const root = await worktreeRoot(resolve(process.cwd(), args.cwd ?? '.'));
    if (
      !existsSync(join(root, 'packages/cli/src/cli.ts')) ||
      !existsSync(join(root, 'node_modules/.bin/tsx'))
    ) {
      return text(
        `${root} is not a Kaiko working tree with its dependencies installed (run pnpm install there)`,
        true,
      );
    }
    // The first call starts the server; opening it in the browser too is a second call.
    const client = args.open_browser === true ? servers.get(root) : undefined;
    if (client !== undefined) {
      return CallToolResultSchema.parse(
        await client.callTool({ name: OPEN.name, arguments: args }),
      );
    }
    return await restartAndOpen(root, args);
  } catch (error) {
    return text(error instanceof Error ? error.message : String(error), true);
  }
});

mcp.registerTool(TAKE_FEEDBACK.name, TAKE_FEEDBACK.config, async (args) => {
  const taken = await waitAndTake((args.wait_seconds ?? 20) * 1000);
  return {
    content: [{ type: 'text', text: JSON.stringify({ feedback: taken }) }],
    structuredContent: { feedback: taken.map((item) => ({ ...item })) },
  };
});

mcp.registerTool(REPLY.name, REPLY.config, async (args) => {
  for (const client of servers.values()) {
    try {
      const result = CallToolResultSchema.parse(
        await client.callTool({ name: REPLY.name, arguments: args }),
      );
      if (result.isError !== true) {
        return result;
      }
    } catch {
      // closed, or replaced by a new one: try the others
    }
  }
  return text(
    `There is no comment ${args.comment_id} in the working trees opened with ${OPEN.name}.`,
    true,
  );
});

const transport = new StdioServerTransport();
transport.onclose = () => {
  const clients = [...servers.values()];
  servers.clear();
  void Promise.allSettled(clients.map((client) => client.close()));
};
await mcp.connect(transport);
