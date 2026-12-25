# application requirements

Review behavior that does not depend on the source, the UI or the entry point. The ID rules are in [docs/README.md](../../docs/README.md), the terms in [docs/glossary.md](../../docs/glossary.md), and the theory of line identity in [line-identity.md](../lineage/docs/line-identity.md).

## Review target

What is reviewed is decided by base and target. B is the commit that base points to.

| ID                      | target                                                                                            | O of the displayed diff          | T of the displayed diff      |
| ----------------------- | ------------------------------------------------------------------------------------------------- | -------------------------------- | ---------------------------- |
| REQ-APP-TARGET-WORKTREE | Working tree: the changes of its branch against B, uncommitted changes included                   | merge-base(B, HEAD)              | Snapshot of the working tree |
| REQ-APP-TARGET-BRANCH   | Branch: the changes of the branch against B. It may be a local branch or a remote-tracking branch | merge-base(B, tip of the branch) | Tip of the branch            |

- **REQ-APP-TARGET-UNKNOWN**: When the path of the target is not inside a working tree, when the branch name of the target does not resolve to a single ref by git's rules (it matches no ref, or matches several refs), or when the resolved ref is not a branch (local or remote-tracking), it is an error, without guessing.
- **REQ-APP-BASE**: base is given when opening, as a branch (local or remote-tracking), a tag or a commit. The name resolves to a commit by the same rules as git. When omitted, it is the mainline (REQ-GIT-MAINLINE).
- **REQ-APP-BASE-UNKNOWN**: When base cannot be resolved, when its name matches several refs (a name git warns is ambiguous; adding its kind, as in `heads/main` or `tags/main`, points to it), or when it has no common ancestor with target, it is an error, without guessing. This keeps base from being swapped for a tag or the like with the same name, which would drop the changes to be seen from the diff.
- **REQ-APP-REF-RELOAD**: A base given by a ref and a branch target are, at each refresh, the commit the ref points to at that moment. A remote-tracking branch has the contents as of when the user fetched it.
- **REQ-APP-PULL-REQUEST**: The PR for target and base is the PR whose head is the name on the remote of the target's branch and whose base is the name on the remote of the base's branch. The name on the remote of a remote-tracking branch is its name without the remote's name (`feature` for `origin/feature`). For a local branch, it is the name on the remote of its upstream if it has one, and otherwise the same name. It is the newest open PR if there is one, and otherwise the newest PR. A working tree on a detached HEAD, and a base that is not a branch (a tag or a commit), have no PR.
- **REQ-APP-UNPUSHED**: A target has unpushed commits when the tip of its local branch has commits that the branch on the remote did not have when the user last pushed or fetched it. The branch on the remote is the branch's upstream if it has one on a remote, and otherwise the branches of the same name on the remotes (a commit on any of them is pushed). When none is known locally, and for a remote-tracking branch or a detached HEAD, there are no unpushed commits to tell of.
- **REQ-APP-DISPLAY-DIFF**: Which lines are added or removed follows the diff the source returns.
- **REQ-APP-GENERATED**: A file marked `linguist-generated` (`linguist-generated=true`) in the `.gitattributes` of T of the displayed diff is a generated file. This lets files that may be skipped in review be marked the same way as on GitHub. A file without the attribute is never guessed to be generated from its path or contents. Changed lines of a generated file are checked the same as in any other file.
- **REQ-APP-OBSERVE**: For a working tree target, the review of uncommitted changes is based on the working tree as of when it was displayed (refreshed). Only lines edited after it was displayed become unreviewed at the next refresh. If the contents have not changed, a refresh records nothing. A snapshot always covers the whole working tree.

## Checking as reviewed

- **REQ-APP-MARK**: Given a range of lines of a file (a single line is fine), the changed lines in it can be marked reviewed or unreviewed together. The checked state is saved and remains after reopening. A range stays within one file.
- **REQ-APP-UNTRACKABLE**: A line whose identity cannot be determined from history is "untrackable" and cannot be checked. It is not rescued by guessing; a line that has not been looked at never appears reviewed. Lines become untrackable in the following cases.
  - A whole target, when the history of base was rewritten so that the base-side commits no longer form a single line of history
  - A file whose needed diff cannot be obtained from the source
  - A binary file
  - A line where an internal invariant is broken (a bug; reported as an error)
- **REQ-APP-FILE-PROGRESS**: For each file, counts "reviewed changed lines / changed lines".
- **REQ-APP-RESET**: All checks of the target can be reset.

## When the diff is updated

Behavior that follows from the definitions in [line-identity.md](../lineage/docs/line-identity.md), with no special cases.

- **REQ-APP-UPDATE-CHANGED**: When a line is rewritten or removed by a new commit or a local edit, the line becomes unreviewed again.
- **REQ-APP-UPDATE-UNCHANGED**: Untouched lines stay reviewed. A shift in line numbers alone does not clear a check.
- **REQ-APP-UPDATE-RENAME**: When a file is moved or renamed, the checks of its unchanged lines remain.
- **REQ-APP-UPDATE-SAME-CONTENT**: The identity of a line is decided by history, not by content. A line once removed and written again with the same content is a different line, and becomes unreviewed again. Several lines with the same content are not mixed up.
- **REQ-APP-UPDATE-BASE-MERGE**: Merging base into the branch keeps the checks of the lines on the branch side.
- **REQ-APP-UPDATE-CONFLICT**: Places where a conflict was resolved in a merge start unreviewed and can be checked.
- **REQ-APP-UPDATE-LOCAL-TO-COMMIT**: Lines reviewed as uncommitted changes keep their checked state when they are committed as they are. This carry-over happens only on the machine where they were reviewed.
- **REQ-APP-UPDATE-REWRITE**: Every line in the range rewritten by rebase, force-push, squash or amend becomes unreviewed again.
- **REQ-APP-SHARE-RANGE**: Within the same repository, the same change shares its checked state between review targets that differ in base, target or workspace. For example, a line reviewed on the working tree stays reviewed when its branch is the target (once it is committed). A line reviewed on `origin/feature` stays reviewed on the local `feature`. The checked state is not shared with another repository (another clone included). This is because a check is a fact about history, "the line with that birth was looked at", which is the same from wherever it is seen.

## Comments

- **REQ-APP-COMMENT-RANGE**: A comment can be attached to any range of lines (within a file) of changed lines and context lines.
- **REQ-APP-COMMENT-SEND**: Comments to be sent at once are sent to the session one by one, each as one message, as soon as they are written. This is because the agent can receive a message that arrives even in the middle of its work, and the sooner it arrives, the less work is redone. Those kept pending follow REQ-APP-COMMENT-PENDING.
- **REQ-APP-COMMENT-PENDING**: A comment or a user reply can be kept pending when it is written, instead of being sent at once. Pending ones are not sent to the session; they are saved and stay pending after reopening. Pending ones can be sent one by one, or all together. When they are sent together, the individual messages (REQ-APP-COMMENT-FORMAT) are sent at once, in the order written. When something in a thread is sent (a reply sent at once included), the pending ones (comments and replies) written before it in that thread are sent first, in the order written. When a pending comment is sent on its own, all the pending replies of its thread are sent too. This keeps a reply from arriving before what it continues. This lets several points be written up and then handed to the agent together.
- **REQ-APP-COMMENT-FORMAT**: The message of a comment carries about as much information as Claude's comments on a diff. It contains the file path and the lines (the lines on the new side, or on the old side when only removed lines are in it), an excerpt of the code in question that tells `+` from `-`, the comment body, and the ID of the comment to use in a reply (REQ-MCP-REPLY). It does not explain how to reply (the tool description conveys that). The location of the target is included only when it is not the working tree of the agent's session: for a working tree target, its path and its branch (or that HEAD is detached); for a branch target, the branch name and its tip commit, plus the path of the repository when the repository is not the session's. When the working tree of the session is unknown, the location is included even for a working tree target. This keeps the conversation short, while one session that opens several working trees or branches does not mix up which one a point is about.
- **REQ-APP-COMMENT-MARKER**: The messages of comments and replies start with a marker line, so that an adapter can show them on screen without reading the text. The marker is JSON inside an HTML comment, holding the kind of message (comment or reply), the comment ID, the file path, the line ranges (new side and old side), and the first line of the body the reviewer wrote. The line after the marker says what the message is, and after that comes only what the reviewer wrote (the excerpt and the body; for a reply, the original comment and the reply). This lets an adapter show which lines of which file a message is about without relying on the format of the text (REQ-PLUGIN-ROW).
- **REQ-APP-COMMENT-ANCHOR**: The position of a comment is recorded by the births of the lines in its range. When new commits or edits come, the comment stays on the right lines as long as those lines have not changed.
- **REQ-APP-COMMENT-THREAD**: A comment becomes a thread of replies. Both the agent and the user can reply. A user's reply is sent to the session at once, with which comment it replies to and the body of the original comment (those kept pending follow REQ-APP-COMMENT-PENDING). The agent's replies are not sent.
- **REQ-APP-COMMENT-RESOLVE**: Only the user resolves a thread or unresolves it. A reply does not resolve it.
- **REQ-APP-COMMENT-READ**: For each thread, how far the reviewer has read the agent's replies is recorded. A thread with an agent reply written after that point is unread. Marking as read covers the replies displayed at that moment; replies that arrive after that stay unread. When the reviewer replies or resolves a thread, the replies displayed at that moment also count as read. In every case, what is recorded goes no further than the agent's last reply in that thread, and a reply not yet written is never marked read. The read state is saved and remains after reopening. This keeps the reviewer from missing the agent's replies they have not read.
- **REQ-APP-COMMENT-OUTDATED**: When a line in the range disappears from T of the displayed diff (is rewritten), the comment becomes Outdated. An Outdated thread can still be replied to and resolved. This lets a thread whose lines the agent rewrote to fix the point be resolved after reading the "fixed" reply.
- **REQ-APP-COMMENT-DELETE**: Any thread, Outdated and resolved ones included, can be deleted along with its replies. User replies can also be deleted one by one. The agent's replies cannot be deleted. They remain in the agent's session, so deleting them would make the screen and the agent's account disagree.
- **REQ-APP-COMMENT-WORKSPACE**: A comment belongs to the workspace of the target it was written on, and is shown only when a target of the same workspace is opened. A comment written on a working tree is also shown when the same branch is the target (if the lines of its range are not in T, it becomes Outdated; REQ-APP-COMMENT-OUTDATED).

## Groups of changes

The agent that wrote the changes can show them in groups, to be read in that order. Stetline only shows the groups; how to group is up to the agent.

- **REQ-APP-GROUP**: The agent posts a grouping of the changes: groups in order, each with a title, a summary in Markdown, and items in order. An item is a file (every changed line of it) or a range of its lines. A grouping belongs to the workspace of the target (REQ-APP-WORKSPACE) and stays after reopening. Posting again replaces the grouping there was. The checked state is not touched by a grouping, and no group hides lines or leaves them out of the progress.
- **REQ-APP-GROUP-RESOLVE**: The line numbers of a range are the new-side lines as the target is when the grouping is posted, uncommitted edits not yet shown included. A range holds the changed lines from its first line to its last, with the removed lines shown before and between them, and after them when they end the file. A path is the file that has it now, or else the one that had it before a move. A grouping that names a file the diff does not have, a range without changed lines, an item whose changed lines are all untrackable, a changed line in two items, or an empty group is not taken, every problem is named, and the grouping there was stays. When it is taken, the trackable changed lines that no group holds are reported.
- **REQ-APP-GROUP-TRACK**: A group holds the lines it named when posted by their identity, not by their position. A changed line stays in its group through commits, edits elsewhere and renames, as long as it is not rewritten. Any other changed line is in no group: one written or rewritten after posting, even between lines of one group, one the agent left out, and an untrackable one. Stetline never puts a line in a group by its position or its content. Posting again takes the lines as they are then.
- **REQ-APP-GROUP-REQUEST**: The reviewer can ask the agent to group the changes. The request is sent to the session at once. When a grouping exists, it asks to post the grouping again and lists the changed lines that no group holds, as they are when it is sent, each named so that the agent can post it: a run that only removes lines by the line it is shown before, or after the file's last line. Untrackable lines are not listed. The message does not say how to group.

## Workspaces

The unit that keeps attachments to a review target, such as comments, apart. The unit of work is the branch, and a working tree is only a place where it is checked out, so workspaces are separated by branch. The checked state does not belong to a workspace (REQ-APP-SHARE-RANGE).

- **REQ-APP-WORKSPACE**: A target belongs to one workspace. A branch target, and the target of a working tree that has the branch checked out, belong to the workspace of that branch (the full name of its ref). The local `feature` and the remote-tracking branch `origin/feature` are different workspaces. The target of a working tree on a detached HEAD belongs to the workspace of that working tree. When another branch is checked out in a working tree, the target of that working tree moves to the workspace of that branch. Recreating a worktree, or checking the branch out again in another worktree, gives the same workspace as long as the branch is the same.

## Storage

- **REQ-APP-RETENTION**: Each record of checked state, comments, groupings and working tree states is deleted once more than 90 days have passed since it was last used. Used means that its line was displayed, or that it was operated on. Even while the target keeps being opened, what is no longer displayed (such as a comment that became Outdated) disappears after 90 days.
