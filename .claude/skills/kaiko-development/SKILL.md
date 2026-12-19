---
name: kaiko-development
description: How to develop in the Kaiko repository while reviewing the changes in Kaiko itself (/kaiko-dev attach, /kaiko, what a save reloads and what needs /mcp to reconnect, picking up a new release). Use it when starting work on Kaiko in a worktree, when asked to try or review Kaiko changes you wrote, when a change does not show up in the running Kaiko, or when /kaiko or /kaiko-dev does not behave as expected.
---

# Developing Kaiko

The steps are in [docs/development.md](../../../docs/development.md). Read it and follow it. The steps change along with the code, so do not substitute what you remember.

Things to watch for while following the steps:

- You cannot run slash commands. When the steps call for `/kaiko-dev attach`, `/kaiko-dev detach`, `/kaiko`, `/reload-plugins` or `/mcp`, tell the user which one to run and why, one line each.
- Before `/kaiko-dev attach`, the worktree needs `pnpm install` (the SessionStart hook installs only in the main checkout). Run it yourself.
- `/kaiko-dev attach` runs that branch's code. Suggest it only on a branch the user is writing themselves.
- When you change Kaiko's code, tell the user, going by the files you changed and following the list in the steps, which changes the running Kaiko picks up as it is and which need a reconnect.
- Review comments from Kaiko arrive as prompts that carry the comment's ID. Reply to each with `kaiko_reply` from the `kaiko` plugin.
