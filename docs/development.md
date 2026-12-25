# Development

How to develop Stetline. Changes to Stetline are reviewed in Stetline itself as you go.

## Developing Stetline with Stetline

### Once, at the start

In the main checkout, install the dependencies, register the checkout as a marketplace, and install `stetline` and the development plugin `stetline-dev`.

```sh
pnpm install
claude plugin marketplace add .
claude plugin install stetline@stetline
claude plugin install stetline-dev@stetline
```

The installed `stetline` is the latest release published on npm (`@stetline/claude-plugin`, [release.md](release.md)); it does not run the code in the repository. To run the code you are writing, use `/stetline-dev attach` below. `stetline-dev` is loaded from the folder of the main checkout, not from a copy.

### When a new release comes out

Update the installed `stetline`. Running sessions do not pick it up until you start a new one.

```sh
claude plugin update stetline@stetline
```

`stetline-dev` picks up changes once the main checkout is up to date, from the next new session (in a running session, use `/reload-plugins`).

### The flow of one task

1. Start the work in a session in a worktree. Run `pnpm install` in the worktree (the repository's SessionStart hook installs only in the main checkout).
2. Run `/stetline-dev attach`. From the next turn, this session's `stetline` is replaced by the worktree's `packages/claude-plugin` (both the mod and the MCP server run from that worktree's source).
3. Open the Web UI with `/stetline` and review the changes. Comments reach the session as prompts, and the agent replies with `stetline_reply`.
4. When you save the code you are writing, it takes effect as follows.
   - Web UI (`packages/web`): reflected in the open page by HMR.
   - mod (`packages/claude-plugin/hooks`): reloaded.
   - App server (`packages/server` and the packages it uses): reloaded in the same process, and restarted at the same URL.
   - MCP tool contracts and handlers (`tools.ts` and `tool-handlers.ts` in `packages/mcp`): reloaded, and the tools are registered again. A change to the description of an existing tool may not reach the session's model.
   - The MCP server shell (`mcp.ts` and `mcp-loader.ts` in `packages/mcp`) and `packages/cli`: reconnect `stetline` with `/mcp`. The URL changes, so open it again with `/stetline`.
5. When you are done, switch back to the installed `stetline` with `/stetline-dev detach` (not needed if you close the session).

Things to watch out for:

- `/stetline-dev attach` **runs the code of that branch**. Use it only on branches you are writing yourself. To look at someone else's changes, check them out in a worktree and view them with `/stetline` of the installed `stetline`.
- The base to compare against is the mainline (`origin/HEAD`, or `git config stetline.mainline`) unless you pass `--base`. On a branch cut from a branch other than main, the changes of the original branch show up too. Lines reviewed on the original branch show as checked.

```sh
pnpm install
pnpm test    # run all the tests
pnpm check   # lint, formatting, and the mapping between requirements and tests
```

## Creating a repository for manual testing

Creates a git repository in a temporary directory for checking behavior on screen. It is made with `GitFixture` (`@stetline/git/test-support`), which the tests use, and is kept rather than deleted, with its path printed.

```sh
pnpm sample
```

The branch `feature` has the following changes against the mainline (`origin/main`). The contents are in `scripts/sample-repo.ts`. If there is a kind of diff you want to check, add it there.

- Files: an edit, an addition, a deletion, a move without content changes, a move with changes, a binary change and deletion, a mode change, an addition with execute permission, an empty file, a symbolic link, a 3000-line file, a generated file (`linguist-generated`), a file that loses its trailing newline.
- Lines: highlighted TypeScript and Python, a change to only part of a line, long lines that wrap, tabs.
- History: a merge of a mainline that advanced after the fork, uncommitted edits, untracked files.
- Comments: replies from both sides, an unread agent reply, a resolved thread, a multi-line thread, an Outdated thread. They are put in the database inside the repository (`.git/stetline`), so the data of the Stetline you normally use is not touched.

As the printed instructions say, start `stetline` (the source `packages/cli/src/cli.ts`) in that directory, or have Claude call `stetline_open` with that directory as `cwd` to open it. When you are done, delete it with `rm -rf`.

## Web UI and app server

Keep `pnpm dev` running in the working tree. Open the URL it prints; after that, saving is all it takes for changes to show.

```sh
pnpm dev
```

- The app server serves the Web UI (`packages/web`) from source with Vite (`--dev`). Saving reflects changes in the open page by HMR.
- The app server and the rest (`packages/server` and others) restart automatically on save. A restart changes the URL (port and token), so open the newly printed URL.

Without `--dev`, the app server serves the built Web UI (`packages/web/dist`). If the source is newer, it rebuilds on startup.

## MCP server

The MCP server (`packages/cli/src/cli.ts mcp`) talks over standard input and output, so just starting it by hand is not enough to try it.

- Tests: [packages/mcp/acceptance-test/mcp.test.ts](../packages/mcp/acceptance-test/mcp.test.ts) calls the tools from an MCP client. When you change a tool, add a test here and run it with `pnpm vitest packages/mcp`. The MCP server itself is in `packages/mcp`; `packages/cli` connects it to standard input and output with `stetline mcp`.
- Calling by hand: you can call the tools from the MCP Inspector UI.
  ```sh
  npx @modelcontextprotocol/inspector node_modules/.bin/tsx packages/cli/src/cli.ts mcp
  ```

It cannot run under `tsx watch`. tsx restarts on a newline on standard input and writes logs to standard output, which breaks the MCP communication. To pick up changes, restart the MCP server.

## The Claude Code plugin (`/stetline`)

The plugin (`packages/claude-plugin`) consists of a mod (`hooks/register.ts`) and a `.mcp.json` that starts the CLI with `stetline mcp --dev`. The plugin in the repository runs the source, so it always starts with `--dev` (the Web UI is served by Vite). The published plugin is assembled separately by `pnpm build:packages` from bundles and the built Web UI ([release.md](release.md)).

Run the plugin tests with `pnpm test:plugin` (`claude plugin test`).

The types of the plugin API that the mod imports from `'claude-code'` are not published on npm. Claude Code writes them to `packages/claude-plugin/.claude-plugin/types/` (not in git) each time it loads the plugin from a folder. So a freshly cloned worktree has no types. Loading the plugin once with `/stetline-dev attach` writes them. While the types are missing, the lint in `pnpm check` fails with type errors in the two plugins (`packages/claude-plugin` and `packages/claude-plugin-dev`). CI has no types either, so `check:lint` leaves out the two plugins when the environment variable `CI` is set. Lint and type checking of the plugins happen only locally.

## Running the working tree's stetline (`/stetline-dev attach`)

By default, what runs in a session is the installed `stetline` (the latest release published on npm). To try the Stetline you are writing, use the development plugin `stetline-dev` (`packages/claude-plugin-dev`).

- `/stetline-dev attach`: from the next turn, replaces the `stetline` running in this session with the `packages/claude-plugin` of the session's working tree. Both the mod and the MCP server run from that working tree's source. Then open the Web UI with `/stetline`.
- `/stetline-dev detach`: switches back to the installed `stetline`.
- `/stetline-dev`: shows which `stetline` is running in this session.

After switching, saved changes take effect as described in "The flow of one task" above.

How it works: `/stetline-dev attach` puts a link to the working tree's `packages/claude-plugin` in the session's mods folder (`~/.claude/dev-mods/<session ID>/stetline`). In a session where the skill for making mods (plugin-authoring) is loaded, Claude Code watches this folder and loads the plugins in it as that session's plugins. An installed plugin with the same name is replaced. That is why `/stetline-dev attach` also loads the skill (its body does not enter the conversation). Unless the permission mode is auto or bypass, you are asked the first time whether to enable the mod.

The `stetline-dev` mod only puts a link and holds none of Stetline's code, so it can be loaded from any checkout. When this mechanism is not available, starting a terminal session in the working tree with `claude --plugin-dir ./packages/claude-plugin` does the same.

It **runs the code of that branch**, so use it only on branches you are writing yourself. To look at someone else's changes, check them out in a worktree and view them with `/stetline` of the installed `stetline`. `stetline-dev` is not enabled in the repository's settings. Each person installs it themselves.
