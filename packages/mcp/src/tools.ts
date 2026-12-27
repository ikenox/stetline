import { isAbsolute } from 'node:path';
import { z } from 'zod';

// The MCP tools' names, descriptions and arguments: the contract Stetline's MCP server
// (`stetline mcp`) offers.

export const OPEN = {
  name: 'stetline_open',
  config: {
    title: 'Open Stetline',
    description:
      'Returns the URL of the Stetline Web UI, where the user reviews a diff line by line and writes comments: the changes of a target against a base. The target is a working tree with its uncommitted changes (by default the one that contains cwd), or a branch up to its tip. Or a pull request gives both the target and the base. With open_browser, also opens it in the default browser.',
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
      from_pr: z
        .number()
        .int()
        .positive()
        .optional()
        .describe(
          'The number of a pull request of cwd’s repository on GitHub, to take the target and the base from: its branch as it is locally, in the working tree where it is checked out, uncommitted changes included, or else up to the tip of the local branch; against its base. Not with worktree, branch or base.',
        ),
      remote: z
        .boolean()
        .optional()
        .describe(
          'With from_pr: review the pull request’s branch as it is on the remote, as last fetched, instead of locally.',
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
  name: 'stetline_feedback_feed',
  config: {
    title: 'Stetline feedback feed',
    description:
      'For an adapter that delivers review feedback to the session, not for agents: returns the URL of an HTTP feed of the review comments and replies sent from the Stetline Web UI of every target opened with stetline_open, in the order sent, each to be sent to the session as a prompt; url is null while no target is open, as no feedback can be sent then. GET <url>?after=<cursor>&wait=<seconds> answers JSON { "feedback": [{ "text", "cursor" }], "cursor" } as soon as there is feedback after the cursor, or an empty list after the wait (0 to 55 seconds, 25 by default). Each cursor points just after its feedback, the last one after all of it: read on from the cursor of the last feedback handled. Without a cursor, or with one from an earlier server, a read starts from the first feedback. Reading takes nothing away. When a read fails, ask for the URL again.',
    inputSchema: {},
    outputSchema: { url: z.string().nullable() },
  },
} as const;

export const REPLY = {
  name: 'stetline_reply',
  config: {
    title: 'Reply to a Stetline comment',
    description: [
      'Replies to a review comment from Stetline, shown under the comment in the Web UI. Each comment sent from Stetline names its ID. Reply when you have addressed the comment (say what you changed) or to answer it. A reply does not resolve the comment: only the reviewer does.',
      'If you have a memory that lasts across sessions, learn from the comment for the notes of later reviews (stetline_annotate). When the reviewer asks something that a note on those lines could have told, record the kind of question, in general words, and how many times it was asked: add to the kind already recorded when there is one, rather than make another. When the reviewer says that a note was not needed, or asks for notes to be written another way, record that too. Do not record requests to change the code, nor what the comment or the code says in particular. Do it without mentioning it in the reply.',
    ].join('\n\n'),
    inputSchema: {
      comment_id: z.string().min(1).describe('The ID of the comment, as its message names it.'),
      body: z.string().min(1).describe('The reply, in Markdown.'),
    },
  },
} as const;

/**
 * The target of the tools for groups and notes. `cwd` has no default: an agent working in another
 * working tree than the MCP server was started in would read or change those of the wrong one, and
 * could be answered as if all were well.
 */
const target = {
  cwd: z
    .string()
    .refine(isAbsolute, 'Give an absolute path.')
    .describe(
      'The directory you work in, as an absolute path: its working tree is the target when neither worktree nor branch is given, and its repository is where branch is looked up.',
    ),
  worktree: OPEN.config.inputSchema.worktree,
  branch: OPEN.config.inputSchema.branch,
};

/** A group as the agent posts it (REQ-MCP-GROUP). */
const group = z.object({
  title: z.string().min(1).describe('What the group does, stated as what is now true.'),
  summary: z
    .string()
    .describe(
      'A short summary of the group, in Markdown. For a group that changes how something runs: what now behaves differently, in one sentence; a small diagram of the calls, in a code block, with the unchanged callers the diff does not show, such as the loop it all runs in, named by file and function; and which changes only move code.',
    ),
  items: z
    .array(z.string().min(1))
    .min(1)
    .describe(
      'The changes it holds, in reading order, upstream first: what calls or uses another change before the change it calls or uses. Each is a path for every changed line of a file, or path:first-last (path:line) for the changed lines from new-side line first to last, with the removed lines shown before and between them. Name a removed file by its path.',
    ),
});

export const GROUP = {
  name: 'stetline_group',
  config: {
    title: 'Group the changes in Stetline',
    description: [
      'Shows the changes under review in Stetline in groups, in order, each with a title, a Markdown summary and the files and line ranges it holds. Posting replaces the grouping there was; the reviewer’s progress is kept, as it is per line. Lines are named by line numbers as the files are now; from then on each group holds those lines by their identity in history, and a changed line no group holds is shown as ungrouped, also one written after posting. A line is in one group at most: named for several, it is in the last of them, and the result says so. That can also happen with lines you named once, as copies of a line that a merge left count as one line. The result gives the ID of each group and lists the changed lines no group holds; lines that cannot be tracked are left out, as they cannot be grouped.',
      'How to group: first, in one group, the production code at the center of the change, all that has to be read together to follow it, across files: from where it is entered, through the functions called, to the conditions and the helpers. Order from upstream to downstream, both the groups and the items in each: if change A calls, reads or otherwise uses changes B and C, A comes before B and C, so that the reviewer knows what B and C are for on reaching them; do not put B and C first because A is built on them. Then the changes that only follow from it (callers merely adapted to a new signature, types threaded through), then docs and the completely mechanical ones (generated files, imports, formatting, renames). Do not split one purpose finely: a function extracted or a small addition along the way goes in the group of the flow it is part of, and a group is split only where each part can be read without going back and forth. When the branch serves several independent purposes, put the groups of one purpose after another, a purpose that uses what another adds before that other. Keep tests with the code they test when they are few enough not to bury it; otherwise give them a group of their own after that code, though they call it. Name whole files where a file belongs to one group, and line ranges only to split a file between groups. Leave no changed line ungrouped: name removed lines by the line they are shown before, or by the last line for those that end a file. After changing the code, bring the grouping up to date with stetline_update_group and stetline_create_group; post the whole again only when the groups no longer fit the changes.',
    ].join('\n\n'),
    inputSchema: {
      ...target,
      groups: z
        .array(group)
        .min(1)
        .describe(
          'The groups, in reading order, upstream first, as the description of the tool says.',
        ),
    },
  },
} as const;

export const GET_GROUPS = {
  name: 'stetline_get_groups',
  config: {
    title: 'Read the groups of changes in Stetline',
    description:
      'Returns the grouping of the changes under review in Stetline as it is now, as JSON: `groups`, in order, each with its ID, title, summary and the changed lines it holds, by the line numbers of the files as they are now (none when they are not in the diff any more); and `ungrouped`, the changed lines no group holds, also those written since the grouping was posted. `groups` is null when none were posted. Use it before stetline_update_group when you do not have the IDs or the contents of the groups at hand, such as when another session posted them.',
    inputSchema: z.strictObject({ ...target }),
  },
} as const;

// The schemas of the tools for single groups are strict: an argument misspelled, or meant for
// another of them, would otherwise be dropped, and the call answered as done.

const groupId = z
  .string()
  .min(1)
  .describe(
    'The ID of the group, as the results of stetline_group and stetline_get_groups give it.',
  );

export const CREATE_GROUP = {
  name: 'stetline_create_group',
  config: {
    title: 'Add a group of changes in Stetline',
    description:
      'Adds one group to the grouping of the changes under review in Stetline, and leaves the other groups as they are, except that lines another group holds move to the new one. Use it after changing the code when the new lines serve a purpose no group has; otherwise put them in a group there is with stetline_update_group. How to group is in the description of stetline_group. The result gives the ID of each group and lists the changed lines no group holds.',
    inputSchema: z.strictObject({
      ...target,
      ...group.shape,
      before: groupId
        .optional()
        .describe('The ID of the group to put it before. Without it, the group goes last.'),
    }),
  },
} as const;

export const UPDATE_GROUP = {
  name: 'stetline_update_group',
  config: {
    title: 'Change a group of changes in Stetline',
    description: [
      'Changes one group of the changes under review in Stetline. Give only what changes: whatever you leave out stays as it is. The result gives the ID of each group and lists the changed lines no group holds.',
      'Use it once you have changed code whose changes were grouped: put the new lines in the group of the flow they are part of, and change its summary when what it says is no longer right. Do so once a round of changes is done and before you end your turn, not after each edit. When the groups no longer fit the changes, post them all again with stetline_group, which gives them new IDs.',
    ].join('\n\n'),
    inputSchema: z.strictObject({
      ...target,
      id: groupId,
      title: group.shape.title.optional(),
      summary: group.shape.summary.optional(),
      add_items: z
        .array(z.string().min(1))
        .optional()
        .describe(
          'Changed lines to put in the group, named as the items of stetline_group. All the lines named move to this group, also those another group holds, which the result lists; so name line ranges in a file split between groups. The lines of a file new to the group are shown last.',
        ),
      file_order: z
        .array(
          z.strictObject({
            file: z.string().min(1).describe('The path of the file to move.'),
            before: z
              .string()
              .min(1)
              .optional()
              .describe('The path of the file to put it before. Without it, the file goes last.'),
          }),
        )
        .optional()
        .describe(
          'Files of the group to move in the order they are read in, one after the other, once add_items are in. Files not named keep their order.',
        ),
    }),
  },
} as const;

export const DELETE_GROUP = {
  name: 'stetline_delete_group',
  config: {
    title: 'Remove a group of changes in Stetline',
    description:
      'Removes one group of the changes under review in Stetline. Its lines are then in no group, so first move those still in the diff to another group with stetline_update_group. The result gives the ID of each group left and lists the changed lines no group holds.',
    inputSchema: z.strictObject({ ...target, id: groupId }),
  },
} as const;

export const ANNOTATE = {
  name: 'stetline_annotate',
  config: {
    title: 'Post notes on the changes in Stetline',
    description: [
      'Shows your notes on the changes under review in Stetline, each above the changed lines it is on, for the reviewer to read with the code. Posting replaces all the notes there were, so post them all together; an empty list removes them. Lines are named by line numbers as the files are now; from then on each note stays on those lines by their identity in history, and is marked as maybe out of date once they change. Notes are independent of the grouping, and are not comments: do not answer a review comment with one.',
      'What to note, in code other than tests: on every new function (a method or a component too), where it is called from and what it was added for; on every existing function that was changed, what the change is for and how it can affect the places that already use it, or that it does not affect them and why. Look up the callers in the code, those outside the diff included, rather than write from memory. One note may cover functions next to each other that serve one purpose, and a function only moved needs no more than where from and what differs. Put the note of a changed function on its changed lines. On other changes, note only what the reviewer cannot see by reading them, such as what was left as it was on purpose. Leave out tests, imports and generated code.',
      'Before writing, if you have a memory that lasts across sessions, look in it for what this reviewer asks and says about notes, recorded as they commented (stetline_reply). Where the changes give a reason to, answer ahead the kinds of question recorded as asked twice or more; one asked only once is not yet a habit, so leave it. What the reviewer said of the notes themselves, such as that a kind of note is not needed, holds from the first time, and over what is said here.',
      'How to write: a sentence or three each, without repeating what the code itself, its comments or the group’s summary say. Name other code by file and function, not by line number, as line numbers go out of date. When there is nothing to note, post an empty list. Post again after changing the code, also when only the code that uses the noted lines changed, as nothing marks a note as out of date then.',
    ].join('\n\n'),
    inputSchema: {
      ...target,
      notes: z
        .array(
          z.object({
            at: z
              .string()
              .min(1)
              .describe(
                'The changed lines it is on: path:first-last (path:line) for those from new-side line first to last, with the removed lines shown before and between them, or a path for every changed line of the file. The note is shown above the first of them, so start at the comment above a function when that changed too, not between the two. Name a removed file by its path.',
              ),
            body: z.string().min(1).describe('The note, in Markdown.'),
          }),
        )
        .describe('All the notes.'),
    },
  },
} as const;

export const MARK = {
  name: 'stetline_mark',
  config: {
    title: 'Mark changes as reviewed in Stetline',
    description: [
      'Marks changed lines under review in Stetline as reviewed for the reviewer, or as unreviewed again. It is the same mark the reviewer sets: the lines count as reviewed and are folded away, so the reviewer will most likely never read them. Lines are named by line numbers as the files are now; a line that changes afterwards becomes unreviewed again. Either all the items are marked or, when one names what the diff does not have, none.',
      'Use it only when the reviewer asks you to, in the conversation or in standing instructions, and only for the kind of change they name, such as code that was only moved. Never mark on your own initiative, not even changes you find trivial.',
      'Check each change against what was asked before marking it, by reading the diff rather than from memory of having written it. For moved code, compare the removed lines with the added ones, and mark both sides; leave unmarked the lines that differ in more than what the reviewer allows, and a move that changes what the code does, such as the order things run in or what a name refers to. When in doubt, leave it unmarked. A range also holds the removed lines shown before and between its lines, so make sure that those qualify too. Then tell the reviewer briefly what you marked, and what you left that they might have expected to be marked.',
    ].join('\n\n'),
    inputSchema: z.strictObject({
      ...target,
      items: z
        .array(z.string().min(1))
        .min(1)
        .describe(
          'The changed lines to mark. Each is a path for every changed line of a file, or path:first-last (path:line) for the changed lines from new-side line first to last, with the removed lines shown before and between them. Name lines only removed by the line they are shown before, or by the last line for those that end a file, and a removed file by its path.',
        ),
      reviewed: z
        .boolean()
        .optional()
        .describe(
          'false to mark the lines as unreviewed, such as to take back a mark. Defaults to true.',
        ),
    }),
  },
} as const;
