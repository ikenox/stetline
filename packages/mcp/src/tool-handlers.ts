import type { McpServer, RegisteredTool } from '@modelcontextprotocol/sdk/server/mcp.js';
import { findPullRequestTarget, formatRun, listRuns } from '@stetline/server';
import type { AgentGrouping, AppServer, TargetSpec } from '@stetline/server';
import { resolve } from 'node:path';

import {
  ANNOTATE,
  CREATE_GROUP,
  DELETE_GROUP,
  FEEDBACK_FEED,
  GET_GROUPS,
  GROUP,
  MARK,
  OPEN,
  REPLY,
  UPDATE_GROUP,
} from './tools';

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
    readonly cwd: string;
    readonly worktree?: string | undefined;
    readonly branch?: string | undefined;
  },
): Promise<AppServer | undefined> => {
  const { cwd, worktree, branch } = input;
  if (worktree !== undefined && branch !== undefined) {
    return undefined;
  }
  const spec: TargetSpec = {
    target: branch === undefined ? { kind: 'worktree' } : { kind: 'branch', name: branch },
    home: cwd,
  };
  const dir = resolve(cwd, worktree ?? '.');
  return (await session.appStarted(dir, spec)) ?? (await session.appFor(dir, spec));
};

/** What `stetline_open` was asked to show, and where; or the result that says it cannot be told. */
const asked = async (
  cwd: string,
  input: {
    readonly worktree?: string | undefined;
    readonly branch?: string | undefined;
    readonly base?: string | undefined;
    readonly from_pr?: number | undefined;
    readonly remote?: boolean | undefined;
  },
): Promise<{ readonly dir: string; readonly spec: TargetSpec } | typeof TWO_TARGETS> => {
  const { worktree, branch, base, from_pr: number, remote } = input;
  if (number !== undefined) {
    return worktree === undefined && branch === undefined && base === undefined
      ? findPullRequestTarget(cwd, { number, remote: remote === true })
      : refused('Give from_pr without worktree, branch or base: it gives the target and the base.');
  }
  if (remote === true) {
    return refused('Give remote only with from_pr.');
  }
  if (worktree !== undefined && branch !== undefined) {
    return TWO_TARGETS;
  }
  return {
    dir: resolve(cwd, worktree ?? '.'),
    spec: {
      ...(base === undefined ? {} : { base }),
      target: branch === undefined ? { kind: 'worktree' } : { kind: 'branch', name: branch },
    },
  };
};

const refused = (text: string) => ({ content: [{ type: 'text' as const, text }], isError: true });

const TWO_TARGETS = refused('Give worktree or branch, not both.');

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

/**
 * The result of a tool that writes the grouping: the lines in no group, those taken from other
 * groups, and the groups by ID.
 */
const written = async (
  done: string,
  refusedAs: string,
  write: () => Promise<AgentGrouping>,
  movedFrom: (title: string) => string = (title) => `Moved here from "${title}":`,
  after: readonly string[] = [],
) => {
  try {
    const { groups, ungrouped, moved } = await write();
    const lines = [
      ...(ungrouped.length === 0
        ? [`${done} Every changed line is in a group.`]
        : [`${done} These changed lines are in no group:`, ...listRuns(ungrouped)]),
      ...moved.flatMap(({ from, runs }) => ['', movedFrom(from), ...listRuns(runs)]),
      '',
      ...(groups === null
        ? ['There are no groups now.']
        : [
            'The groups, by ID:',
            ...groups.map(
              ({ id, title, items }) =>
                `- ${id}: ${title}${items.length === 0 ? ' (no changed lines now)' : ''}`,
            ),
          ]),
      ...after,
    ];
    return { content: [{ type: 'text' as const, text: lines.join('\n') }] };
  } catch (error) {
    return refusal(error, 'GroupingError', refusedAs);
  }
};

/** What the agent is asked for once it posted a grouping: nothing else asks it after an edit. */
const KEEP_UP_TO_DATE = `When you change the code under review from now on, bring the groups up to date with ${UPDATE_GROUP.name} and ${CREATE_GROUP.name}, without being asked: once a round of changes is done and before you end your turn, not after each edit.`;

/** Registers Stetline's tools on `mcp`, working on `session`; removing them undoes it. */
export const registerTools = (mcp: McpServer, session: ToolSession): RegisteredTool[] => [
  mcp.registerTool(OPEN.name, OPEN.config, async (input) => {
    const { open_browser: openInBrowser, embedded } = input;
    const cwd = resolve(session.startedIn, input.cwd ?? '.');
    const target = await asked(cwd, input);
    if ('isError' in target) {
      return target;
    }
    // The session's own directory is its home: appFor makes it the root of its working tree.
    const app = await session.appFor(target.dir, { ...target.spec, home: cwd });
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
    return written(
      'Grouped.',
      'The grouping was not taken:',
      () => app.group(groups),
      (title) => `Named for "${title}", but in a later group that names the same lines:`,
      ['', KEEP_UP_TO_DATE],
    );
  }),

  mcp.registerTool(GET_GROUPS.name, GET_GROUPS.config, async (input) => {
    const app = await appOf(session, input);
    if (app === undefined) {
      return TWO_TARGETS;
    }
    const { groups, ungrouped } = await app.getGroups();
    const text = JSON.stringify({ groups, ungrouped: ungrouped.map(formatRun) }, null, 2);
    return { content: [{ type: 'text', text }] };
  }),

  mcp.registerTool(
    CREATE_GROUP.name,
    CREATE_GROUP.config,
    async ({ title, summary, items, before, ...input }) => {
      const app = await appOf(session, input);
      if (app === undefined) {
        return TWO_TARGETS;
      }
      return written('Created.', 'The group was not created:', () =>
        app.createGroup({ title, summary, items, before }),
      );
    },
  ),

  mcp.registerTool(
    UPDATE_GROUP.name,
    UPDATE_GROUP.config,
    async ({ id, title, summary, add_items: addItems, file_order: fileOrder, ...input }) => {
      const app = await appOf(session, input);
      if (app === undefined) {
        return TWO_TARGETS;
      }
      return written('Updated.', 'The group was not changed:', () =>
        app.updateGroup(id, { title, summary, addItems, fileOrder }),
      );
    },
  ),

  mcp.registerTool(DELETE_GROUP.name, DELETE_GROUP.config, async ({ id, ...input }) => {
    const app = await appOf(session, input);
    if (app === undefined) {
      return TWO_TARGETS;
    }
    return written('Deleted.', 'The group was not deleted:', () => app.deleteGroup(id));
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

  mcp.registerTool(MARK.name, MARK.config, async ({ items, reviewed = true, ...input }) => {
    const app = await appOf(session, input);
    if (app === undefined) {
      return TWO_TARGETS;
    }
    try {
      const { changed, unchanged } = await app.mark(items, reviewed);
      const text = [
        `Marked ${changed} changed ${changed === 1 ? 'line' : 'lines'} as ${reviewed ? 'reviewed' : 'unreviewed'}.`,
        ...(unchanged === 0 ? [] : [`${unchanged} already ${unchanged === 1 ? 'was' : 'were'}.`]),
      ].join(' ');
      return { content: [{ type: 'text', text }] };
    } catch (error) {
      return refusal(error, 'MarkError', 'Nothing was marked:');
    }
  }),
];
