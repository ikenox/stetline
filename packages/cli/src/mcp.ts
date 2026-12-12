import { FeedbackQueue, startServer } from '@kaiko/server';
import type { KaikoServer } from '@kaiko/server';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { execFile } from 'node:child_process';
import { resolve } from 'node:path';
import { promisify } from 'node:util';

import { openBrowser } from './browser';
import type { Serve } from './command';
import { OPEN, REPLY, TAKE_FEEDBACK } from './mcp-tools';

/** The top-level directory of the working tree that contains `cwd`. */
const worktreeRoot = async (cwd: string): Promise<string> => {
  const { stdout } = await promisify(execFile)('git', ['rev-parse', '--show-toplevel'], { cwd });
  return stdout.trim();
};

/**
 * Serves Kaiko's tools over MCP on stdin and stdout, with one app server per working tree that
 * `kaiko_open` was asked for. Nothing else may write to stdout, since it carries the protocol.
 *
 * One MCP process belongs to one agent session, so every app server sends its feedback into the
 * one queue that `kaiko_take_feedback` reads.
 */
export const runMcp = async (version: string, serve: Serve): Promise<void> => {
  const feedback = new FeedbackQueue();
  const apps = new Map<string, Promise<KaikoServer>>();
  const appFor = async (cwd: string): Promise<KaikoServer> => {
    const root = await worktreeRoot(cwd);
    let app = apps.get(root);
    if (app === undefined) {
      app = startServer({ cwd: root, feedback, ...serve });
      apps.set(root, app);
      // A failed start is not kept, so that a later call can try again.
      void app.catch(() => apps.delete(root));
    }
    return app;
  };

  const mcp = new McpServer({ name: 'kaiko', version });

  mcp.registerTool(OPEN.name, OPEN.config, async ({ cwd, open_browser: openInBrowser }) => {
    const app = await appFor(resolve(process.cwd(), cwd ?? '.'));
    if (openInBrowser === true) {
      openBrowser(app.url);
    }
    return { content: [{ type: 'text', text: app.url }] };
  });

  mcp.registerTool(
    TAKE_FEEDBACK.name,
    TAKE_FEEDBACK.config,
    async ({ wait_seconds: waitSeconds }) => {
      const taken = await feedback.waitAndTake((waitSeconds ?? 20) * 1000);
      return {
        content: [{ type: 'text', text: JSON.stringify({ feedback: taken }) }],
        structuredContent: { feedback: taken.map((item) => ({ ...item })) },
      };
    },
  );

  // Comments belong to one working tree; the reply goes to the one whose comment has the ID.
  mcp.registerTool(REPLY.name, REPLY.config, async ({ comment_id: id, body }) => {
    for (const app of apps.values()) {
      const replied = await app.then(
        async (server) => server.reply(id, body),
        () => false,
      );
      if (replied) {
        return { content: [{ type: 'text', text: `Replied to comment ${id}.` }] };
      }
    }
    return {
      content: [
        {
          type: 'text',
          text: `There is no comment ${id} in the working trees opened with ${OPEN.name}.`,
        },
      ],
      isError: true,
    };
  });

  const transport = new StdioServerTransport();
  transport.onclose = () => {
    void Promise.allSettled(
      [...apps.values()].map(async (app) => {
        await (await app).close();
      }),
    );
  };
  await mcp.connect(transport);
};
