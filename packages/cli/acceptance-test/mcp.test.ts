import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { GitFixture, lines } from '@stetline/git/test-support';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { z } from 'zod';

const root = join(import.meta.dirname, '../../..');

let client: Client;
let repo: GitFixture;

beforeAll(async () => {
  repo = new GitFixture();
  repo.setMainline(repo.commit('base', { 'a.ts': lines('a', 3) }));
  client = new Client({ name: 'acceptance-test', version: '0.0.0' });
  await client.connect(
    new StdioClientTransport({
      command: join(root, 'node_modules/.bin/tsx'),
      args: [join(root, 'packages/cli/src/cli.ts'), 'mcp'],
      cwd: repo.dir,
      stderr: 'pipe',
    }),
  );
});

afterAll(async () => {
  await client.close();
  repo.dispose();
});

const INITIALIZE = {
  protocolVersion: '2025-06-18',
  capabilities: {},
  clientInfo: { name: 'acceptance-test', version: '0.0.0' },
};

/** How long a server may take to end once its input ended, before the test kills it. */
const END_TIMEOUT_MS = 10_000;

const Response = z.object({ id: z.number(), result: z.unknown() });
const ToolResult = z.object({ content: z.tuple([z.object({ text: z.string() })]) });

/**
 * `stetline mcp`, spoken to over its bare standard input and output: the SDK's client signals the
 * server when it closes, which would end it whatever it does when its input ends.
 */
const startServer = (args: readonly string[]) => {
  // Node.js itself, not the `tsx` command, so that `kill` reaches the server. It runs in the
  // root, where `tsx` is found.
  const child = spawn(
    process.execPath,
    ['--import', 'tsx', join(root, 'packages/cli/src/cli.ts'), 'mcp', ...args],
    { cwd: root, stdio: ['pipe', 'pipe', 'inherit'] },
  );
  const exited = once(child, 'exit');
  const output = createInterface({ input: child.stdout });
  let lastId = 0;
  const write = (message: object) =>
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
  const send = (method: string, params: object): number => {
    lastId += 1;
    write({ id: lastId, method, params });
    return lastId;
  };
  const request = (method: string, params: object): Promise<unknown> =>
    new Promise((resolve, reject) => {
      void exited.then(() => reject(new Error('the server ended before it answered')));
      const id = send(method, params);
      const read = (line: string) => {
        const response = Response.safeParse(JSON.parse(line));
        if (response.success && response.data.id === id) {
          output.off('line', read);
          resolve(response.data.result);
        }
      };
      output.on('line', read);
    });
  return {
    send,
    request,
    notify: (method: string) => write({ method }),
    /** Calls a tool and resolves the text it answers. */
    callTool: async (name: string, input: object): Promise<string> =>
      ToolResult.parse(await request('tools/call', { name, arguments: input })).content[0].text,
    /** Ends the server's input, and resolves how the server ended: `signal` when killed. */
    endInput: async () => {
      child.stdin.end();
      const timer = setTimeout(() => child.kill('SIGKILL'), END_TIMEOUT_MS);
      const [code, signal] = await exited;
      clearTimeout(timer);
      return { code, signal };
    },
    kill: () => child.kill('SIGKILL'),
  };
};

describe('stetline mcp', () => {
  test('REQ-CLI-MCP: serves MCP tools on stdio', async () => {
    const { tools } = await client.listTools();
    expect(tools.map((tool) => tool.name)).toContain('stetline_open');
  });

  test('REQ-CLI-MCP-END: ends when its standard input ends, with nothing opened', async () => {
    const server = startServer([]);
    try {
      await server.request('initialize', INITIALIZE);
      expect(await server.endInput()).toEqual({ code: 0, signal: null });
    } finally {
      server.kill();
    }
  }, 40_000);

  test.each([{ args: [] }, { args: ['--dev'] }])(
    'REQ-CLI-MCP-END: ends when its standard input ends, with a Web UI open and its feed read ($args)',
    async ({ args }) => {
      const server = startServer(args);
      try {
        await server.request('initialize', INITIALIZE);
        server.notify('notifications/initialized');
        const url = await server.callTool('stetline_open', { cwd: repo.dir });
        expect((await fetch(url)).status).toBe(200);
        const feed = await server.callTool('stetline_feedback_feed', {});
        // A read that waits for feedback when the input ends, far longer than the test does.
        const waiting = fetch(`${feed}?wait=55`).then(
          (response) => response.text(),
          () => undefined,
        );
        await new Promise((resolve) => setTimeout(resolve, 100));
        expect(await server.endInput()).toEqual({ code: 0, signal: null });
        await waiting;
        await expect(fetch(url)).rejects.toThrow();
      } finally {
        server.kill();
      }
    },
    40_000,
  );

  test('REQ-CLI-MCP-END: ends when its standard input ends while a target is being opened', async () => {
    const server = startServer([]);
    try {
      await server.request('initialize', INITIALIZE);
      server.notify('notifications/initialized');
      server.send('tools/call', { name: 'stetline_open', arguments: { cwd: repo.dir } });
      expect(await server.endInput()).toEqual({ code: 0, signal: null });
    } finally {
      server.kill();
    }
  }, 40_000);
});
