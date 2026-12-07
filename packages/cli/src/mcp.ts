import { startServer } from '@kaiko/server';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';

import { openBrowser } from './browser';

/**
 * Starts the app server and serves its tools over MCP on stdin and stdout. Nothing else may write
 * to stdout, since it carries the protocol.
 */
export const runMcp = async (version: string): Promise<void> => {
  const app = await startServer({ cwd: process.cwd() });
  const mcp = new McpServer({ name: 'kaiko', version });

  mcp.registerTool(
    'kaiko_open',
    {
      title: 'Open Kaiko',
      description:
        'Returns the URL of the Kaiko Web UI, where the user reviews the diff line by line and writes comments. With open_browser, also opens it in the default browser.',
      inputSchema: {
        open_browser: z.boolean().optional().describe('Also open the URL in the default browser.'),
      },
    },
    ({ open_browser: openInBrowser }) => {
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
        'Waits until review comments are sent from the Kaiko Web UI and returns them, with how the sender wants them delivered ("fill": put in the prompt box as a draft; "submit": send as a prompt). Returns an empty list when none arrive within the wait.',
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
      const feedback = await app.feedback.waitAndTake((waitSeconds ?? 20) * 1000);
      return {
        content: [{ type: 'text', text: JSON.stringify({ feedback }) }],
        structuredContent: { feedback: feedback.map((item) => ({ ...item })) },
      };
    },
  );

  const transport = new StdioServerTransport();
  transport.onclose = () => {
    void app.close();
  };
  await mcp.connect(transport);
};
