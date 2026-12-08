import { FeedbackQueue, startServer } from '@kaiko/server';
import type { KaikoServer } from '@kaiko/server';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { execFile } from 'node:child_process';
import { resolve } from 'node:path';
import { promisify } from 'node:util';
import { z } from 'zod';

import { openBrowser } from './browser';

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
export const runMcp = async (version: string): Promise<void> => {
  const feedback = new FeedbackQueue();
  const apps = new Map<string, Promise<KaikoServer>>();
  const appFor = async (cwd: string): Promise<KaikoServer> => {
    const root = await worktreeRoot(cwd);
    let app = apps.get(root);
    if (app === undefined) {
      app = startServer({ cwd: root, feedback });
      apps.set(root, app);
      // A failed start is not kept, so that a later call can try again.
      void app.catch(() => apps.delete(root));
    }
    return app;
  };

  const mcp = new McpServer({ name: 'kaiko', version });

  mcp.registerTool(
    'kaiko_open',
    {
      title: 'Open Kaiko',
      description:
        'Returns the URL of the Kaiko Web UI, where the user reviews the diff of a working tree line by line and writes comments. With open_browser, also opens it in the default browser.',
      inputSchema: {
        cwd: z
          .string()
          .optional()
          .describe(
            'A directory inside the working tree to review, such as the session’s working directory. Defaults to the directory the MCP server was started in.',
          ),
        open_browser: z.boolean().optional().describe('Also open the URL in the default browser.'),
      },
    },
    async ({ cwd, open_browser: openInBrowser }) => {
      const app = await appFor(resolve(process.cwd(), cwd ?? '.'));
      if (openInBrowser === true) {
        openBrowser(app.url);
      }
      return { content: [{ type: 'text', text: app.url }] };
    },
  );

  mcp.registerTool(
    'kaiko_take_feedback',
    {
      title: 'Take Kaiko feedback',
      description:
        'Waits until review comments are sent from the Kaiko Web UI of any working tree opened with kaiko_open and returns them, with how the sender wants them delivered ("fill": put in the prompt box as a draft; "submit": send as a prompt). Returns an empty list when none arrive within the wait.',
      inputSchema: {
        wait_seconds: z
          .number()
          .min(0)
          .max(55)
          .optional()
          .describe('How long to wait for feedback. Defaults to 20.'),
      },
    },
    async ({ wait_seconds: waitSeconds }) => {
      const taken = await feedback.waitAndTake((waitSeconds ?? 20) * 1000);
      return {
        content: [{ type: 'text', text: JSON.stringify({ feedback: taken }) }],
        structuredContent: { feedback: taken.map((item) => ({ ...item })) },
      };
    },
  );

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
