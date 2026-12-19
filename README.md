# Kaiko

English | [日本語](README.ja.md)

Kaiko is a review app that runs on your machine. You work through a diff line by line, marking lines as reviewed as you go. The comments you write on lines go straight into your coding agent's session (such as Claude Code) as soon as you write them, with no copying and pasting.

## Where you can use it

| Where                          | How                         | The review opens in                            |
| ------------------------------ | --------------------------- | ---------------------------------------------- |
| Claude Code (terminal)         | The plugin's `/kaiko`       | Your default browser                           |
| The Code tab of Claude desktop | The plugin's `/kaiko`       | The app's built-in browser, beside the session |
| Your terminal, with no agent   | `npx @kaiko-review/cli`     | Your default browser                           |
| Other agents and MCP clients   | `npx @kaiko-review/cli mcp` | Your default browser                           |

Some ways to use it:

- Review the changes Claude is writing with `/kaiko`, and comment on lines for Claude to fix.
- Open a large branch, or a teammate's, with `npx @kaiko-review/cli --branch <name>`, and read it over several sittings.
- Go through all of your branch's changes with `npx @kaiko-review/cli` before you open a PR.

## Features

- **Review tracked line by line**: the review state is kept for each line, not for each file. One click marks a run of changed lines as reviewed, so you do not click line by line, and you can also mark a hunk or a file at once. You see each file's progress, and the state is saved.
- **Changes after your review reset as little as possible**: in tools that check off whole files, such as GitHub's "Viewed", one changed line in a file sends you back to the start of that file. Kaiko tracks the review state of each line through git history, so after a commit or an edit, only the lines that changed are unreviewed again. It never guesses: a line it cannot track cannot be marked.
- **Smooth back-and-forth with the agent in comments**: when you comment on lines of the diff, the comment reaches the session right away, even while the agent is working, with no copying and pasting. The agent replies under your comment, as on a pull request, saying what it changed or answering your question. You can reply back, and only you resolve the thread.
- **Choose the diff you want to see**: a working tree shows the whole branch's changes, committed and uncommitted together. You can also open a branch, remote-tracking ones included. The diff is against your mainline (such as main) by default, or any branch, tag or commit you name, such as the parent branch when you stack branches.
- **Runs only on your machine**: it listens only on `127.0.0.1`, and does not change your index, branches or working tree.

## Usage

### Install

Kaiko needs Node.js 22.4 or later and git. Install the Claude Code plugin with these commands; `npx @kaiko-review/cli` needs no install.

```sh
claude plugin marketplace add ikenox/kaiko
claude plugin install kaiko@kaiko
```

### Run

```sh
/kaiko [--base <ref>] [--worktree <path> | --branch <name>]      # in a Claude Code session
npx @kaiko-review/cli [--base <ref>] [--worktree <path> | --branch <name>]   # in your terminal
```

- `--base`: the branch, tag or commit to compare with. Defaults to your mainline (such as main).
- `--worktree` / `--branch`: the working tree or branch to review. Defaults to the working tree you are in.

With `npx @kaiko-review/cli` alone, no agent is connected, so comments are not sent anywhere.

### As an MCP server

With agents other than Claude Code, add Kaiko to your MCP client's configuration as an MCP server started with `npx @kaiko-review/cli mcp`:

```json
{ "mcpServers": { "kaiko": { "command": "npx", "args": ["@kaiko-review/cli", "mcp"] } } }
```

The agent decides which working tree or branch to open when it opens Kaiko (the `kaiko_open` tool).

You get mostly the same features: reviewing, comments, and the agent's replies. With the MCP server added directly, though, nothing delivers comments to the session on their own: you ask the agent to fetch them. Comments arrive on their own with a platform integration, which for now is the plugin for Claude Code and Claude desktop.

## Documentation

- [docs/](docs/README.md): the design
- [docs/development.md](docs/development.md): developing Kaiko

## License

[MIT](LICENSE)
