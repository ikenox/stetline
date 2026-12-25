# Stetline

English | [日本語](README.ja.md)

Stetline is a review app that runs on your machine. You work through a diff line by line, marking lines as reviewed as you go. The comments you write on lines go straight into your coding agent's session (such as Claude Code), with no copying and pasting. When a change is large, the agent can sort it into groups for you to read in order.

The name comes from _stet_, the proofreader's mark for "let it stand", said here of each line.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/review-dark.png">
  <img alt="A review in Stetline: the agent has sorted the changes into three groups, some lines and one file are marked as reviewed, and the agent has replied under a comment on a line" src="docs/images/review-light.png">
</picture>

## Where you can use it

| Where                          | How                      | The review opens in                            |
| ------------------------------ | ------------------------ | ---------------------------------------------- |
| Claude Code (terminal)         | The plugin's `/stetline` | Your default browser                           |
| The Code tab of Claude desktop | The plugin's `/stetline` | The app's built-in browser, beside the session |
| Your terminal, with no agent   | `npx stetline`           | Your default browser                           |
| Other agents and MCP clients   | `npx stetline mcp`       | Your default browser                           |

Some ways to use it:

- Review the changes Claude is writing with `/stetline`, and comment on lines for Claude to fix.
- Open a large branch, or a teammate's, with `npx stetline --branch <name>`, and read it over several sittings.
- Go through all of your branch's changes with `npx stetline` before you open a PR.

## Features

- **Review tracked line by line**: the review state is kept for each line, not for each file. One click marks a run of changed lines as reviewed, so you do not click line by line, and you can also mark a hunk or a file at once. You see each file's progress, and the state is saved.
- **Changes after your review reset as little as possible**: in tools that check off whole files, such as GitHub's "Viewed", one changed line in a file sends you back to the start of that file. Stetline tracks the review state of each line through git history, so after a commit or an edit, only the lines that changed are unreviewed again. The page follows the changes by itself, so you can review while the agent is still writing. It never guesses: a line it cannot track cannot be marked.
- **Large changes, grouped by the agent**: press a button and the agent sorts the changes into groups by what they do, each with a title and a summary, with the main changes first and the mechanical ones last. You read them in that order, and a file that serves several purposes is split between their groups. Groups follow their lines through commits and edits, and lines written later are shown as being in no group, so nothing is hidden. You can switch back to the view by file at any time.
- **Smooth back-and-forth with the agent in comments**: when you comment on lines of the diff, the comment reaches the session right away, even while the agent is working. You can also keep comments pending and send them all together. The agent replies under your comment, as on a pull request, saying what it changed or answering your question. You can reply back, and only you resolve the thread.
- **Choose the diff you want to see**: a working tree shows the whole branch's changes, committed and uncommitted together. You can also open a branch, remote-tracking ones included. The diff is against your mainline (such as main) by default, or any branch, tag or commit you name, such as the parent branch when you stack branches.
- **Runs only on your machine**: it listens only on `127.0.0.1`, and does not change your index, branches or working tree.

## Usage

### Install

Stetline needs Node.js 22.4 or later and git. Install the Claude Code plugin with these commands; `npx stetline` needs no install.

```sh
claude plugin marketplace add ikenox/stetline
claude plugin install stetline@stetline
```

### Run

```sh
/stetline [--base <ref>] [--worktree <path> | --branch <name>]      # in a Claude Code session
npx stetline [--base <ref>] [--worktree <path> | --branch <name>]   # in your terminal
```

- `--base`: the branch, tag or commit to compare with. Defaults to your mainline (such as main).
- `--worktree` / `--branch`: the working tree or branch to review. Defaults to the working tree you are in.

With `npx stetline` alone, no agent is connected, so comments are not sent anywhere.

### As an MCP server

With agents other than Claude Code, add Stetline to your MCP client's configuration as an MCP server started with `npx stetline mcp`:

```json
{ "mcpServers": { "stetline": { "command": "npx", "args": ["stetline", "mcp"] } } }
```

The agent decides which working tree or branch to open when it opens Stetline (the `stetline_open` tool).

The agent can open a review, group the changes when you ask it to, and reply to comments. Comments you write in the review do not reach the session yet, though, and neither does the button that asks for a grouping: that takes a platform integration, which for now is the plugin for Claude Code and Claude desktop.

## Documentation

- [docs/](docs/README.md): the design
- [docs/development.md](docs/development.md): developing Stetline

## Contributing

Issues are welcome, but pull requests are not accepted: see [CONTRIBUTING.md](CONTRIBUTING.md). Report vulnerabilities as [SECURITY.md](SECURITY.md) says.

## License

[MIT](LICENSE)
