import type { KaikoServer, TargetSpec } from '@kaiko/server';
import type { McpServer, RegisteredTool } from '@modelcontextprotocol/sdk/server/mcp.js';
import { resolve } from 'node:path';

import { FEEDBACK_FEED, OPEN, REPLY } from './tools';

/** What the tools work on: the MCP server's own state, which outlives a reload of the tools. */
export type ToolSession = {
  /** Where a `kaiko_open` without `cwd` looks: the directory the server was started in. */
  readonly startedIn: string;
  /**
   * The app server of a target, showing `spec`: of the working tree that contains `dir`, or of a
   * branch of the repository that contains `dir`. Started on first use; one already started is
   * made to show `spec`. `spec.home` may be any directory in the session's working tree.
   */
  appFor(dir: string, spec: TargetSpec): Promise<KaikoServer>;
  /** The app servers started so far. */
  servers(): Iterable<Promise<KaikoServer>>;
  /** Opens a URL in the user's default browser, for `kaiko_open` with `open_browser`. */
  openBrowser(url: string): void;
};

/** Registers Kaiko's tools on `mcp`, working on `session`; removing them undoes it. */
export const registerTools = (mcp: McpServer, session: ToolSession): RegisteredTool[] => [
  mcp.registerTool(OPEN.name, OPEN.config, async (input) => {
    const { worktree, branch, base, open_browser: openInBrowser, embedded } = input;
    if (worktree !== undefined && branch !== undefined) {
      return {
        content: [{ type: 'text', text: 'Give worktree or branch, not both.' }],
        isError: true,
      };
    }
    const cwd = resolve(session.startedIn, input.cwd ?? '.');
    const spec: TargetSpec = {
      ...(base === undefined ? {} : { base }),
      target: branch === undefined ? { kind: 'worktree' } : { kind: 'branch', name: branch },
      // The session's own directory: appFor makes it the root of its working tree.
      home: cwd,
    };
    const app = await session.appFor(resolve(cwd, worktree ?? '.'), spec);
    if (openInBrowser === true) {
      session.openBrowser(app.url);
    }
    return { content: [{ type: 'text', text: embedded === true ? app.embeddedUrl : app.url }] };
  }),

  // Every app server serves the one log of the session, so any that runs will do.
  mcp.registerTool(FEEDBACK_FEED.name, FEEDBACK_FEED.config, async () => {
    for (const server of session.servers()) {
      const url = await server.then(
        (started) => started.feedUrl,
        () => undefined,
      );
      if (url !== undefined) {
        return { content: [{ type: 'text', text: url }], structuredContent: { url } };
      }
    }
    return {
      content: [
        {
          type: 'text',
          text: `Nothing is open: no feedback can be sent until ${OPEN.name} opens a target.`,
        },
      ],
      structuredContent: { url: null },
    };
  }),

  // Comments belong to one workspace; the reply goes to the app server whose comment has the ID.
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
          text: `There is no comment ${id} in the targets opened with ${OPEN.name}.`,
        },
      ],
      isError: true,
    };
  }),
];
