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
