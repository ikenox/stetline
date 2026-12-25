# Vision

Stetline is a **review app that runs locally**, for working through a diff a little at a time by marking it reviewed line by line. It tracks the identity of lines through git's history, and when the diff is updated, only the lines that changed go back to unreviewed ([line-identity.md](../packages/lineage/docs/line-identity.md)).

Today it focuses on reviewing, in Claude Code, the changes Claude writes, and feeding the review back. Later we want to widen where a review is opened from, where diffs come from and where comments go, so that it serves not only changes made by AI agents but also reviews of other people's code.

## The big picture

```
                   ┌──────────── Stetline itself (npm package) ────────────┐
Entry points       │  line identity, review state, comments                │
- CLI              │  app server (HTTP + Web UI)                           │
  stetline      ──▶│                                                       │
- MCP              │  diff sources               comment destinations      │
  stetline mcp  ──▶│  - local git                - feedback log            │
- Claude mod       │  - GitHub PRs (future)      - Claude session          │
                   │                             - GitHub PRs (future)     │
                   │                             - Markdown (future)       │
                   └───────────────────────────────────────────────────────┘
```

## Entry points

| Entry point        | How it is used                                                                                  | Status  |
| ------------------ | ----------------------------------------------------------------------------------------------- | ------- |
| CLI                | `npx stetline` opens the review screen for a local repository. Works without an agent           | Planned |
| MCP                | Register `npx stetline mcp` as an MCP server. An agent opens Stetline and reads the comments    | Planned |
| Claude Code plugin | On top of MCP, a mod opens Stetline with `/stetline` and sends comments straight to the session | Planned |

## Diff sources

| Source     | What it provides                                                    | Status      |
| ---------- | ------------------------------------------------------------------- | ----------- |
| Local git  | Uncommitted changes, a branch's changes, a commit range             | Implemented |
| GitHub PRs | Fetch other people's PRs and review them. Added as a source adapter | Future      |

## Comment destinations

| Destination    | What it does                                                                                                    | Status  |
| -------------- | --------------------------------------------------------------------------------------------------------------- | ------- |
| Queue          | Comments pile up in the app server; agents and adapters come to collect them                                    | Planned |
| Claude session | A mod sends them straight in. The agent replies to comments through MCP                                         | Planned |
| GitHub PRs     | Posted as line-level review comments. Review other people's code in Stetline and send the result back to GitHub | Future  |
| Markdown       | Written out to a file or the clipboard                                                                          | Future  |

## Examples of future use

- Work through the changes Claude wrote line by line while they are still uncommitted, and send comments straight back to the session (today's focus).
- Open someone else's PR in Stetline and review a large diff by working through it line by line. When more commits arrive, only the lines that changed need another look. Comments are posted to the GitHub PR.
- Use it the same way through MCP from agents other than Claude.

## What the current design keeps in place

To keep future extensions cheap, the current design holds to the following.

- The app server (HTTP + Web UI + the behavior of a review) is Stetline itself; the CLI, MCP and the mod are entry points to it.
- Diff sources and comment destinations are ports, so they can be swapped.
- A comment carries enough to be posted as a GitHub review comment (the commit, the path, the line, and whether it is on the old or new side).
