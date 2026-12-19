# Kaiko

English | [日本語](README.ja.md)

Kaiko is a review app that runs on your machine. You work through a diff line by line, marking lines as reviewed as you go, and the comments you write on lines reach your coding agent's session (such as Claude Code) right away.

It is built for reviewing changes an agent writes, while it is still writing them: review the uncommitted changes, comment on a few lines, let the agent fix them, and when the diff changes, only the lines that changed come back as unreviewed.

## Where you can use it

| Where                         | How                              | What you get                                                                                  |
| ----------------------------- | -------------------------------- | --------------------------------------------------------------------------------------------- |
| Claude Code in the terminal   | The Claude Code plugin: `/kaiko` | The review opens in your default browser, and your comments arrive in the session as prompts. |
| Claude desktop (the Code tab) | The same plugin: `/kaiko`        | The review opens in the browser pane beside the session, and your comments arrive in it.      |
| Your terminal, with no agent  | The command line: `npx kaiko`    | The review opens in your default browser. Line-by-line review state works the same.           |
| Other agents and MCP clients  | The MCP server: `npx kaiko mcp`  | The agent opens the review, waits for your comments, and replies to them, through MCP tools.  |

Some ways to use it:

- **Review an agent's work while it is still working.** Ask Claude to build something, run `/kaiko`, and read the uncommitted changes as they come in. Comment on a line and Claude gets it at once, even mid-turn, fixes it, and replies in the thread. Next time you look, only the lines Claude changed since are unreviewed.
- **Work through a large change over several sittings.** Run `npx kaiko --branch <name>` on your own branch, or a teammate's branch after `git fetch` (for example `--branch origin/feature`). Mark what you have read and stop whenever you like. When new commits come in, only the lines they changed need another look.
- **Check your own branch before you open a PR.** Run `npx kaiko` in the working tree and go through the whole diff against main, uncommitted changes included, until every file is reviewed.

With `npx kaiko` alone, no agent is connected, so comments are not sent anywhere.

## Features

### Review line by line, and keep what you have reviewed

- Click a changed line to mark its block as reviewed. Blocks are small (runs of changed lines, split again at blank lines), so even a large hunk or a new file can be worked through a function or a paragraph at a time. Shift-click marks the whole hunk, and the checkbox in a file's header marks the whole file.
- Each file shows how many of its changed lines you have reviewed, and the toolbar shows how many files you have finished (`12 / 46 files reviewed`). Files you have finished collapse to their header.
- What you have reviewed is saved and stays when you close and reopen Kaiko.

### Only the lines that changed come back

Kaiko follows each line through git history, so the review state follows the line, not its line number or content.

- When a new commit or a local edit rewrites or deletes a line, that line goes back to unreviewed. Lines that were not touched stay reviewed, even when their line numbers shift.
- Moving or renaming a file keeps the review state of the lines that did not change. Merging the base into your branch keeps the review state of your branch's lines.
- Lines you reviewed as uncommitted changes stay reviewed once they are committed as they are.
- A line deleted and written again with the same content counts as a new line. Lines rewritten by a rebase, amend, squash or force-push go back to unreviewed. Lines resolved in a merge conflict start as unreviewed.
- The same change keeps its review state whether you look at it in a working tree or on its branch.
- A line whose identity cannot be decided from history is shown as untrackable and cannot be marked. Kaiko never guesses, so a line you have not seen never looks reviewed.

### Comments go straight to the agent

- Select any range of lines (changed or not) and write a comment. It is sent to the agent's session at once, one comment at a time, even in the middle of the agent's turn.
- The message the agent gets names the file and lines and quotes them, much like a comment on a diff in Claude Code.
- Comments are threads. The agent replies in the thread, and you can reply back; your replies reach the agent the same way.
- Only you resolve a thread; an agent's reply does not. Resolved threads move out of the diff into the comment list.
- When the lines a comment is on are rewritten, the comment becomes Outdated and is shown with the lines as they were. A comment stays on its lines when other parts of the file change.
- Threads with agent replies you have not read are marked, and a new agent reply pops up as a notification while Kaiko is open.
- Comments and replies are rendered as GitHub Flavored Markdown.

### A diff view made for reading

- Every changed file on one page, in a scrollable list, with a file list in a sidebar to jump between them.
- Syntax highlighting that follows the whole file, so a hunk that starts in the middle of a block comment is still colored correctly. The changed words inside a rewritten line are highlighted.
- Renamed and moved files are shown as moves, not as a deletion and an addition. Changes in file mode are shown in the file header.
- Generated files (marked `linguist-generated` in `.gitattributes`, as on GitHub) are folded away until you open them.
- Light and dark color schemes, following your OS.
- When the working tree or the branch changes while you are reviewing, Kaiko tells you, and reloads when you ask.

### What you can review

- A working tree: its branch's changes against the base, including uncommitted changes and untracked files.
- A branch, local or remote-tracking, up to its tip.
- The base is a branch, tag or commit. It defaults to your mainline: the git setting `kaiko.mainline` if set, otherwise the remote's default branch (`origin/HEAD`).

### Stays on your machine, and out of your repository's way

- The app server listens only on `127.0.0.1`, and requires a random token made each time it starts.
- Kaiko does not change your index, branches, tags or working tree. It only writes refs under `refs/kaiko/` and its database under the repository's git directory (`.git/kaiko/`). Records that have not been used for 90 days are deleted.
- The diff comes from your own git, and does not depend on your git configuration (prefixes, colors, external diff tools and so on).

## Install and use

Kaiko needs Node.js 22.4 or later and git.

> [!NOTE]
> Kaiko is not on npm yet ([#13](https://github.com/ikenox/kaiko/issues/13)), so `npx kaiko` does not work yet. Until then, the Claude Code plugin is installed from a clone of this repository; see [From a clone](#from-a-clone).

### Claude Code plugin: `/kaiko`

The plugin is the most complete way to use Kaiko today. In a Claude Code session:

```
/kaiko [--base <ref>] [--worktree <path> | --branch <name>]
```

opens the review of the session's working tree (or the given working tree or branch) without using a turn of Claude's. In Claude desktop it opens in the browser pane; in the terminal, in your default browser. Each comment you write arrives in the session as a prompt, shown as a compact row with the file and lines, and Claude replies to it in the thread.

### Command line: `npx kaiko`

```sh
npx kaiko [--base <ref>] [--worktree <path> | --branch <name>]
```

starts Kaiko and opens the review in your default browser. Without `--worktree` or `--branch`, it reviews the working tree you run it in. Stop it with Ctrl+C.

### MCP server: `npx kaiko mcp`

Register `npx kaiko mcp` as an MCP server (it talks over stdio). It offers these tools:

- `kaiko_open`: returns the URL of the review of a working tree or branch, and can open it in the default browser.
- `kaiko_take_feedback`: waits for the comments and replies you send from Kaiko.
- `kaiko_reply`: adds the agent's reply to a comment's thread.

### From a clone

Until Kaiko is on npm, install the plugin from a clone of this repository. The plugin runs the code of the clone, so keep it on `main`.

```sh
git clone https://github.com/ikenox/kaiko.git
cd kaiko
pnpm install
claude plugin marketplace add .
claude plugin install kaiko@kaiko
```

## Documentation

- [docs/](docs/README.md): the design, and how the documentation is organized.
- [docs/development.md](docs/development.md): developing Kaiko (it is reviewed in Kaiko itself), running the tests and each part.
- `packages/*/REQUIREMENTS.md`: what each part of Kaiko does, in detail.

## License

[MIT](LICENSE)
