import { startServer } from '@kaiko/server';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';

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
        'Returns the URL of the Kaiko Web UI, where the user reviews the diff line by line and writes comments.',
    },
    () => ({ content: [{ type: 'text', text: app.url }] }),
  );

  const transport = new StdioServerTransport();
  transport.onclose = () => {
    void app.close();
  };
  await mcp.connect(transport);
};
