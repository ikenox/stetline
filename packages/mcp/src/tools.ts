import { z } from 'zod';

// The MCP tools' names, descriptions and arguments: the contract Kaiko's MCP server (`kaiko mcp`)
// offers.

export const OPEN = {
  name: 'kaiko_open',
  config: {
    title: 'Open Kaiko',
    description:
      'Returns the URL of the Kaiko Web UI, where the user reviews a diff line by line and writes comments: the changes of a target against a base. The target is a working tree with its uncommitted changes (by default the one that contains cwd), or a branch up to its tip. With open_browser, also opens it in the default browser.',
    inputSchema: {
      cwd: z
        .string()
        .optional()
        .describe(
          'The caller’s directory, such as the session’s working directory: its working tree is the target when neither worktree nor branch is given, and its repository is where branch is looked up. Comments on any other target name where it is. Defaults to the directory the MCP server was started in.',
        ),
      worktree: z
        .string()
        .optional()
        .describe(
          'A directory inside the working tree to review, with its uncommitted changes; relative to cwd. Not with branch.',
        ),
      branch: z
        .string()
        .optional()
        .describe(
          'A branch of cwd’s repository to review up to its tip, local or remote-tracking (e.g. feature, origin/feature), named as git names refs. Not with worktree.',
        ),
      base: z
        .string()
        .optional()
        .describe(
          'What to diff against: a branch, tag or commit, named as git names revisions. Defaults to the mainline.',
        ),
      open_browser: z.boolean().optional().describe('Also open the URL in the default browser.'),
      embedded: z
        .boolean()
        .optional()
        .describe(
          'Return the URL for a browser embedded in an app, such as a pane of an editor or an agent app, which opens new tabs inside it: the Web UI then opens its links in the default browser.',
        ),
    },
  },
} as const;

export const FEEDBACK_FEED = {
  name: 'kaiko_feedback_feed',
  config: {
    title: 'Kaiko feedback feed',
    description:
      'For an adapter that delivers review feedback to the session, not for agents: returns the URL of an HTTP feed of the review comments and replies sent from the Kaiko Web UI of every target opened with kaiko_open, in the order sent, each to be sent to the session as a prompt; url is null while no target is open, as no feedback can be sent then. GET <url>?after=<cursor>&wait=<seconds> answers JSON { "feedback": [{ "text", "cursor" }], "cursor" } as soon as there is feedback after the cursor, or an empty list after the wait (0 to 55 seconds, 25 by default). Each cursor points just after its feedback, the last one after all of it: read on from the cursor of the last feedback handled. Without a cursor, or with one from an earlier server, a read starts from the first feedback. Reading takes nothing away. When a read fails, ask for the URL again.',
    inputSchema: {},
    outputSchema: { url: z.string().nullable() },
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

/** A group as the agent posts it: child groups or items (REQ-MCP-GROUP). */
type GroupArgument = {
  title: string;
  summary: string;
  groups?: GroupArgument[] | undefined;
  items?: string[] | undefined;
};

const group: z.ZodType<GroupArgument> = z.lazy(() =>
  z.object({
    title: z.string().min(1).describe('What the group does, stated as what is now true.'),
    summary: z.string().describe('A short summary of the group, in Markdown.'),
    groups: z.array(group).optional().describe('Child groups, in reading order. Not with items.'),
    items: z
      .array(z.string().min(1))
      .optional()
      .describe(
        'The changes it holds, in reading order: a path for every changed line of a file, or path:first-last (path:line) for the changed lines from new-side line first to last, with the removed lines shown before and between them. Name a removed file by its path. Not with groups.',
      ),
  }),
);

export const GROUP = {
  name: 'kaiko_group',
  config: {
    title: 'Group the changes in Kaiko',
    description: [
      'Shows the changes under review in Kaiko in groups, each with a title and a Markdown summary, and either child groups or the files and line ranges it holds. Posting replaces the grouping there was; the reviewer’s progress is kept, as it is per line. Lines are named by line numbers as the files are now; from then on each group holds those lines by their identity in history, and a changed line no group holds is shown as ungrouped, also one written after posting. The result lists the changed lines no group holds.',
      'How to group: when the branch serves several purposes, one top-level group per purpose (with one purpose, skip that level); when one purpose builds on another, the one it builds on first. Within a purpose, first the changes that are its point at the level of concepts, then the changes that follow from them (callers updated, types threaded through), then the completely mechanical ones (generated files, formatting, renames). Put each test in the group of the code it tests. Name whole files where a file belongs to one group, and line ranges only to split a file between groups. Leave no changed line ungrouped. Post again after changing the code, so that new lines and the summaries stay right.',
    ].join('\n\n'),
    inputSchema: {
      cwd: OPEN.config.inputSchema.cwd,
      worktree: OPEN.config.inputSchema.worktree,
      branch: OPEN.config.inputSchema.branch,
      groups: z.array(group).min(1).describe('The top-level groups, in reading order.'),
    },
  },
} as const;
