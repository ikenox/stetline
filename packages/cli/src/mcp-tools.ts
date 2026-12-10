import { z } from 'zod';

// The MCP tools' names, descriptions and arguments: the contract every Kaiko MCP server offers
// (`kaiko mcp`, and the kaiko-dev plugin's relay to the working tree's `kaiko mcp`).

export const OPEN = {
  name: 'kaiko_open',
  config: {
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
} as const;

export const TAKE_FEEDBACK = {
  name: 'kaiko_take_feedback',
  config: {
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
} as const;
