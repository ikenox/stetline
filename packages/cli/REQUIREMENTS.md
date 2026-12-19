# cli requirements

The command published on npm as `kaiko`. The MCP server of `kaiko mcp` is in [packages/mcp](../mcp/REQUIREMENTS.md). For the ID rules, see [docs/README.md](../../docs/README.md).

## CLI

- **REQ-CLI-START**: `npx @kaiko-review/cli [--base <ref>] [--worktree <path> | --branch <name>]` starts the app server and opens the Web UI in the default browser. `--base` specifies base, and `--worktree` or `--branch` specifies target (REQ-APP-BASE, REQ-APP-TARGET-WORKTREE, REQ-APP-TARGET-BRANCH). When `--base` is omitted, the mainline is the base; when target is omitted, the working tree of the current directory is the target. `--branch` refers to a branch of the current directory's repository. Specifying both `--worktree` and `--branch` is an error. It ends with Ctrl+C.
- **REQ-CLI-DEV**: With `--dev`, the Web UI is served from source. This is for developing Kaiko: saving the source reflects it in the open page. The same goes for `kaiko mcp --dev`. `--port` and `--token` set the URL of the Web UI, and restarting with the same values keeps the URL unchanged.
- **REQ-CLI-STANDALONE** (unimplemented): Kaiko's features can be used without an agent through `npx @kaiko-review/cli`, and from any MCP client without the mod through `npx @kaiko-review/cli mcp`.
- **REQ-CLI-MCP**: `npx @kaiko-review/cli mcp` provides the MCP tools over standard input and output. An app server is started for each working tree opened with `kaiko_open`.
