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
      'Waits until review comments or replies are sent from the Kaiko Web UI of any working tree opened with kaiko_open and returns them, each to be sent to the session as a prompt (mode is always "submit"). Returns an empty list when none arrive within the wait.',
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

export const REPLY = {
  name: 'kaiko_reply',
  config: {
    title: 'Reply to a Kaiko comment',
    description:
      'Replies to a review comment from Kaiko, shown under the comment in the Web UI. Each comment sent from Kaiko names its ID. Reply when you have addressed the comment (say what you changed) or to answer it. A reply does not resolve the comment: only the reviewer does.',
    inputSchema: {
      comment_id: z.string().min(1).describe('The ID of the comment, as its message names it.'),
      body: z.string().min(1).describe('The reply, in Markdown.'),
    },
  },
} as const;
