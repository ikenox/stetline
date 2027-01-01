<div align="center">

<img src="packages/web/src/icon.svg" alt="" width="96" height="96">

# Stetline

Review diffs line by line, on your machine. Read only what needs your eyes.

[![CI](https://github.com/ikenox/stetline/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/ikenox/stetline/actions/workflows/ci.yml?query=branch%3Amain)
[![npm](https://img.shields.io/npm/v/stetline)](https://www.npmjs.com/package/stetline)
[![Node.js](https://img.shields.io/node/v/stetline)](https://nodejs.org/)
[![License: MIT](https://img.shields.io/npm/l/stetline)](LICENSE)

English | [日本語](README.ja.md)

</div>

- Review less. Ask the agent to mark what you do not need to read, and look only at the rest.
- Mark lines as reviewed. They stay reviewed until they change.
- Comment on a line. The comment goes straight to your coding agent, such as Claude Code, and it replies right there.
- Let the agent sort a large change into groups.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/review-dark.png">
  <img alt="A review in Stetline: the agent has sorted the changes into three groups, marked some lines as reviewed (purple bar) next to those the reviewer marked (green bar), left a note above a new function, and replied under a comment on a line; a reviewed hunk is folded away" src="docs/images/review-light.png">
</picture>

## Quick start

You need Git and Node.js 24.15 or later.

Optional: with the [GitHub CLI](https://cli.github.com/) (`gh`) installed and signed in, the review links to the branch's pull request on GitHub.

**In Claude Code** (terminal or desktop), install the plugin:

```sh
claude plugin marketplace add ikenox/stetline
claude plugin install stetline@stetline
```

Then run `/stetline` in a session.

**Without an agent**, run this in your repository:

```sh
npx stetline
```

## Features

### 🎯 Less to review

Agents write more code than you can read closely. Ask the agent to mark what you do not need to read, in your own words: "mark the code that was only moved", or "mark all but the core logic". Those lines count as reviewed and are folded away, so what is left is what needs your eyes.

You decide what to skip, and nothing is hidden for good: lines the agent marked have a purple bar, yours a green one, and you can open them and clear the marks at any time.

### ✅ Reviewed lines stay reviewed

Stetline tracks each line, not each file. When the code changes, only the changed lines need another look. What you have reviewed is folded away. The page updates by itself, so you can review while the agent is still working.

### 💬 Comments reach the agent

Your comment arrives in the session, even while the agent is working. The agent replies under it. You can also hold comments and send them together.

### 🗂️ Large changes, in order

Press a button, and the agent groups the changes by purpose. Each group has a title and a summary. The main changes come first. The agent also notes on the lines what the diff does not show, such as where a new function is used. When it changes the code later, it brings the groups up to date.

### ↗️ Jump to your editor

Point at a line and press the `</>` button to open it in VS Code, Cursor or Zed. Set one as the default in the same menu, and Shift+click opens it right away. The default is kept per repository; to set one for all of them:

```sh
git config --global stetline.editor vscode # or cursor, zed
```

The editor's command (`code`, `cursor` or `zed`) must be on your PATH. On macOS, an app in `/Applications` works without it.

### 💻 Runs on your machine

Stetline listens only on `127.0.0.1`. It does not change your index, branches or working tree.

## Options

`/stetline` and `npx stetline` take the same options:

| Option               | What it does                                                                                                                   |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| `--base <ref>`       | Compare with this branch, tag or commit. Default: main or the like.                                                            |
| `--branch <name>`    | Review this branch.                                                                                                            |
| `--worktree <path>`  | Review this working tree. Default: the one you are in.                                                                         |
| `--from-pr <number>` | Review the branch of this pull request against its base, as you have it locally. `/stetline 123` is short for `--from-pr 123`. |
| `--remote`           | With `--from-pr`: review the branch as it is on the remote instead. Run `git fetch` first.                                     |

A working tree includes your uncommitted changes. So does `--from-pr`, when the branch is checked out in a working tree.

`--from-pr` needs the GitHub CLI, and does not take pull requests from forks.

In Claude desktop, `/stetline` opens Stetline in the browser pane. Add `--default-browser` to open it in your default browser instead.

## Other agents

Add Stetline as an MCP server:

```json
{ "mcpServers": { "stetline": { "command": "npx", "args": ["stetline", "mcp"] } } }
```

The agent can open a review, group the changes, mark lines as reviewed and reply to comments. Your comments do not reach the agent yet: for now, that works only in Claude Code.

## More

- [Design](docs/README.md) and [development](docs/development.md)
- [Contributing](CONTRIBUTING.md): issues are welcome, pull requests are not accepted
- [Reporting a vulnerability](SECURITY.md)
- [MIT License](LICENSE)

The name comes from the proofreading term "stet".
