import type { McpServer, RegisteredTool } from '@modelcontextprotocol/sdk/server/mcp.js';
import { listRuns } from '@stetline/server';
import type { AppServer, TargetSpec } from '@stetline/server';
import { resolve } from 'node:path';

import { ANNOTATE, FEEDBACK_FEED, GROUP, OPEN, REPLY } from './tools';

/** What the tools work on: the MCP server's own state, which outlives a reload of the tools. */
export type ToolSession = {
  /** Where a `stetline_open` without `cwd` looks: the directory the server was started in. */
  readonly startedIn: string;
  /**
   * The app server of a target, showing `spec`: of the working tree that contains `dir`, or of a
   * branch of the repository that contains `dir`. Started on first use; one already started is
   * made to show `spec`. `spec.home` may be any directory in the session's working tree.
   */
  appFor(dir: string, spec: TargetSpec): Promise<AppServer>;
  /**
   * The app server already started for the target of `spec` (its base aside), as `appFor` would
   * find it, without making it show `spec`; undefined when none was started.
   */
  appStarted(dir: string, spec: TargetSpec): Promise<AppServer | undefined>;
  /** The app servers started so far. */
  servers(): Iterable<Promise<AppServer>>;
  /** Opens a URL in the user's default browser, for `stetline_open` with `open_browser`. */
  openBrowser(url: string): void;
};

/**
 * The app server of the target a tool's input names, as it is, so that its base stays; one is
 * started when none is. Undefined when the input names two targets.
 */
const appOf = async (
  session: ToolSession,
  input: {
    readonly cwd?: string | undefined;
    readonly worktree?: string | undefined;
    readonly branch?: string | undefined;
  },
): Promise<AppServer | undefined> => {
  const { worktree, branch } = input;
  if (worktree !== undefined && branch !== undefined) {
    return undefined;
  }
  const cwd = resolve(session.startedIn, input.cwd ?? '.');
  const spec: TargetSpec = {
    target: branch === undefined ? { kind: 'worktree' } : { kind: 'branch', name: branch },
    home: cwd,
  };
  const dir = resolve(cwd, worktree ?? '.');
  return (await session.appStarted(dir, spec)) ?? (await session.appFor(dir, spec));
};

const TWO_TARGETS = {
  content: [{ type: 'text' as const, text: 'Give worktree or branch, not both.' }],
  isError: true,
};

/**
 * The result that names every problem of what the agent posted, for the error `name` it was
 * refused with; any other error is thrown again. By name, as the error's class comes from code that
 * may have been loaded again since.
 */
const refusal = (error: unknown, name: string, says: string) => {
  if (!(error instanceof Error) || error.name !== name) {
    throw error;
  }
  const problems = error.message.split('\n').map((problem) => `- ${problem}`);
  return {
    content: [{ type: 'text' as const, text: [says, ...problems].join('\n') }],
    isError: true,
  };
};

/** Registers Stetline's tools on `mcp`, working on `session`; removing them undoes it. */
export const registerTools = (mcp: McpServer, session: ToolSession): RegisteredTool[] => [
  mcp.registerTool(OPEN.name, OPEN.config, async (input) => {
    const { worktree, branch, base, open_browser: openInBrowser, embedded } = input;
    if (worktree !== undefined && branch !== undefined) {
      return TWO_TARGETS;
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

  mcp.registerTool(GROUP.name, GROUP.config, async ({ groups, ...input }) => {
    const app = await appOf(session, input);
    if (app === undefined) {
      return TWO_TARGETS;
    }
    try {
      const ungrouped = await app.group(groups);
      const text =
        ungrouped.length === 0
          ? 'Grouped. Every changed line is in a group.'
          : ['Grouped. These changed lines are in no group:', ...listRuns(ungrouped)].join('\n');
      return { content: [{ type: 'text', text }] };
    } catch (error) {
      return refusal(error, 'GroupingError', 'The grouping was not taken:');
    }
  }),

  mcp.registerTool(ANNOTATE.name, ANNOTATE.config, async ({ notes, ...input }) => {
    const app = await appOf(session, input);
    if (app === undefined) {
      return TWO_TARGETS;
    }
    try {
      await app.annotate(notes);
      const text =
        notes.length === 0
          ? 'There are no notes now.'
          : `Posted ${notes.length} ${notes.length === 1 ? 'note' : 'notes'}.`;
      return { content: [{ type: 'text', text }] };
    } catch (error) {
      return refusal(error, 'NotesError', 'The notes were not taken:');
    }
  }),
];
