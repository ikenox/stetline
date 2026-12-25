# cli requirements

The command published on npm as `stetline`. The MCP server of `stetline mcp` is in [packages/mcp](../mcp/REQUIREMENTS.md). For the ID rules, see [docs/README.md](../../docs/README.md).

## CLI

- **REQ-CLI-START**: `npx stetline [--base <ref>] [--worktree <path> | --branch <name>]` starts the app server and opens the Web UI in the default browser. `--base` specifies base, and `--worktree` or `--branch` specifies target (REQ-APP-BASE, REQ-APP-TARGET-WORKTREE, REQ-APP-TARGET-BRANCH). When `--base` is omitted, the mainline is the base; when target is omitted, the working tree of the current directory is the target. `--branch` refers to a branch of the current directory's repository. Specifying both `--worktree` and `--branch` is an error. It ends with Ctrl+C.
- **REQ-CLI-DEV**: With `--dev`, the Web UI is served from source. This is for developing Stetline: saving the source reflects it in the open page. The same goes for `stetline mcp --dev`. `--port` and `--token` set the URL of the Web UI, and restarting with the same values keeps the URL unchanged.
- **REQ-CLI-STANDALONE** (unimplemented): Stetline's features can be used without an agent through `npx stetline`, and from any MCP client without the mod through `npx stetline mcp`.
- **REQ-CLI-MCP**: `npx stetline mcp` provides the MCP tools over standard input and output. An app server is started for each working tree opened with `stetline_open`.
- **REQ-CLI-MCP-END**: When the client of `npx stetline mcp` is gone (its standard input ends), the command ends by itself soon after, whether or not a target was opened, and the Web UIs and the feedback feed it served are no longer served.
