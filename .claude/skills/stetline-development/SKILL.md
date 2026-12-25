---
name: stetline-development
description: How to develop in the Stetline repository while reviewing the changes in Stetline itself (/stetline-dev attach, /stetline, what a save reloads and what needs /mcp to reconnect, picking up a new release). Use it when starting work on Stetline in a worktree, when asked to try or review Stetline changes you wrote, when a change does not show up in the running Stetline, or when /stetline or /stetline-dev does not behave as expected.
---

# Developing Stetline

The steps are in [docs/development.md](../../../docs/development.md). Read it and follow it. The steps change along with the code, so do not substitute what you remember.

Things to watch for while following the steps:

- You cannot run slash commands. When the steps call for `/stetline-dev attach`, `/stetline-dev detach`, `/stetline`, `/reload-plugins` or `/mcp`, tell the user which one to run and why, one line each.
- Before `/stetline-dev attach`, the worktree needs `pnpm install` (the SessionStart hook installs only in the main checkout). Run it yourself.
- `/stetline-dev attach` runs that branch's code. Suggest it only on a branch the user is writing themselves.
- When you change Stetline's code, tell the user, going by the files you changed and following the list in the steps, which changes the running Stetline picks up as it is and which need a reconnect.
- Review comments from Stetline arrive as prompts that carry the comment's ID. Reply to each with `stetline_reply` from the `stetline` plugin.
