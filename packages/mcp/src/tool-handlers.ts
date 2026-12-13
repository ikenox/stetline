import type { FeedbackQueue, KaikoServer } from '@kaiko/server';
import type { McpServer, RegisteredTool } from '@modelcontextprotocol/sdk/server/mcp.js';
import { resolve } from 'node:path';

import { OPEN, REPLY, TAKE_FEEDBACK } from './tools';

/** What the tools work on: the MCP server's own state, which outlives a reload of the tools. */
export type ToolSession = {
  /** Where a `kaiko_open` without `cwd` looks: the directory the server was started in. */
  readonly startedIn: string;
  /** The app server of the working tree that contains `cwd`, started on first use. */
  appFor(cwd: string): Promise<KaikoServer>;
  /** The app servers started so far. */
  servers(): Iterable<Promise<KaikoServer>>;
  /** Where every app server of the session sends its feedback. */
  readonly feedback: FeedbackQueue;
  /** Opens a URL in the user's default browser, for `kaiko_open` with `open_browser`. */
  openBrowser(url: string): void;
};

/** Registers Kaiko's tools on `mcp`, working on `session`; removing them undoes it. */
export const registerTools = (mcp: McpServer, session: ToolSession): RegisteredTool[] => [
  mcp.registerTool(OPEN.name, OPEN.config, async ({ cwd, open_browser: openInBrowser }) => {
    const app = await session.appFor(resolve(session.startedIn, cwd ?? '.'));
    if (openInBrowser === true) {
      session.openBrowser(app.url);
    }
    return { content: [{ type: 'text', text: app.url }] };
  }),

  mcp.registerTool(
    TAKE_FEEDBACK.name,
    TAKE_FEEDBACK.config,
    async ({ wait_seconds: waitSeconds }) => {
      const taken = await session.feedback.waitAndTake((waitSeconds ?? 20) * 1000);
      return {
        content: [{ type: 'text', text: JSON.stringify({ feedback: taken }) }],
        structuredContent: { feedback: taken.map((item) => ({ ...item })) },
      };
    },
  ),

  // Comments belong to one working tree; the reply goes to the one whose comment has the ID.
  mcp.registerTool(REPLY.name, REPLY.config, async ({ comment_id: id, body }) => {
    for (const server of session.servers()) {
      const replied = await server.then(
        async (started) => started.reply(id, body),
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
  }),
];
