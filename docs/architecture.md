# Architecture

The overall picture of Stetline, and the constraints that make it hold. What each component does is written in each package's `REQUIREMENTS.md`.

## Overall picture

```
Entry points                               App
                                     ┌────────────────────────────────────────┐
CLI: stetline  ─────────────────────▶│ App server (packages/server)           │
                                     │ - Serves the Web UI and provides the   │──▶ Web UI (packages/web)
MCP: stetline mcp ─▶ MCP layer ─────▶│   API over HTTP (127.0.0.1, token)     │     browser pane / usual browser
   (packages/mcp, stdio)             │ - Review (packages/application)        │
        ▲                            │ - Diff source: local git               │
        │ MCP tool contract          │ - Comment destination: feedback log,   │
        │                            │   served as the feedback feed          │
mod (packages/claude-plugin) ───────▶└────────────────────────────────────────┘
 Adapter for Claude Code              feedback feed (HTTP)
 - /stetline opens the Web UI
 - Sends the feedback it reads from the feed to the session ($.prompt.submit)
```

| Package                  | Role                                                                                                          | Runtime                   |
| ------------------------ | ------------------------------------------------------------------------------------------------------------- | ------------------------- |
| `packages/lineage`       | Line identity. Only what can be derived from git's specification                                              | None                      |
| `packages/review`        | The review rules Stetline decides: checks, ranges, comments, and the shape of the messages it sends           | None                      |
| `packages/application`   | Use cases and ports. Connects lineage and review to the outside world                                         | None                      |
| `packages/sqlite`        | Adapter for where the review state is stored (the `node:sqlite` built into Node.js)                           | Node.js                   |
| `packages/git`           | Adapter that uses the local git as a source                                                                   | None (git through a port) |
| `packages/github`        | Adapter that uses GitHub as the source of PRs (the GitHub CLI `gh`)                                           | None (gh through a port)  |
| `packages/server`        | App server. Assembles application and the sources, and provides the Web UI and the API over HTTP              | Node.js                   |
| `packages/api`           | The API contract between the app server and the Web UI (oRPC and zod). The Web UI depends only on its types   | None                      |
| `packages/web`           | Web UI                                                                                                        | Browser                   |
| `packages/cli`           | The entry-point commands (`stetline` and `stetline mcp`). Published to npm as `stetline`                      | Node.js                   |
| `packages/mcp`           | The MCP server (what `stetline mcp` runs) and the tool contract. The only package that depends on the MCP SDK | Node.js                   |
| `packages/claude-plugin` | Adapter for Claude Code (the mod and `.mcp.json`)                                                             | Claude Code mod           |

## Constraints

### The app and its entry points

- **Features are complete within the app server and the Web UI; entry points and adapters have no features of their own.** This is so that adding an entry point (CLI, MCP) or an adapter (a mod and so on) does not require changing the app.
- **The mod depends only on Stetline's public contracts (the MCP tools, and the feedback feed that `stetline_feedback_feed` leads to), and uses no code from other packages: from `@stetline/mcp`, the package of the contract, it imports only types.** The mod is an optional adapter specific to Claude Code with no features of its own, and Stetline must work without the mod and when the mod mechanism changes.
- **What an agent uses is an MCP tool; what only an adapter uses is not taken away by an agent.** Feedback is read from a feed that every reader reads from its own cursor, so an agent that calls the adapter's tool and reads the feed by mistake does not keep feedback from the session. The mod reads the feed over HTTP, not through an MCP tool call, because Claude Code turns a long tool call that spans a sleep of the computer into a background task that wakes the model.
- **One app server is started per pair of an MCP client session and a working tree.** The MCP process belongs to a session, and has an app server for each working tree that session opened. Feedback from any of its app servers reaches only that session (REQ-MCP-SESSION-BINDING): they share one feedback log, held by the MCP process, and each serves all of it as the feedback feed, so the feed of any of them is the session's. The working tree is not determined by the directory the MCP process started in, because that directory does not change when the session moves its working directory with a worktree or `/cd`.

### Packages

- **Packages are split by independent meaning (what they are derived from) and by differences in runtime and dependencies.** This is so that the public entry point, the types that can be used and the dependencies can be restricted mechanically per package. Each package's `tsconfig.json` contains only how its runtime differs from the shared settings (`types`, `lib`).
- **`lineage`, `review` and `application` depend on no runtime and no external system.** They know nothing of the DOM, Node.js or git, and connect to the outside world through the ports of `application`. This is so that adding sources or entry points does not require changing them.
- **`lineage` holds only what can be derived from git's specification.** This keeps the part where the design principle (no ad hoc handling at all) applies strictly apart from the behavior Stetline decides (`review`). The theory is in [packages/lineage/docs/line-identity.md](../packages/lineage/docs/line-identity.md).
- **Each package puts only its public entry point (`src/index.ts`) in `exports`.** Other packages and requirement tests use it only through that entry point.
- **Each source adapter is its own package, one per source.** An adapter implements the ports of `application` and does not use `review`.
- **Internal packages are referenced as source, without building.** This is so that the editor can jump to the source of a dependency, names can be changed across packages, and type checking, tests and lint follow a change in a dependency without a build.
- **Files outside a package are not imported by relative path.** This is so that the dependencies written in `package.json` are the only paths across packages.
- **The review state is stored in one database for the whole repository (`stetline/stetline.db` under `git rev-parse --git-common-dir`).** A review key is determined by the commit and the birth of the line, so the same change has the same key from any working tree. What belongs to a workspace (comments) is told apart by workspace, and what belongs to a working tree (the record of snapshots) by the path of the working tree's root. It does not dirty the working tree, and it goes away with the repository.
- **Only `packages/cli` (named `stetline` on npm) is published to npm; the other packages (`packages/mcp` included) are bundled into it.**

### Packages reloaded during development

When developing Stetline, `stetline mcp --dev` reloads the MCP tool handling and the app server code without restarting the process (#56). What it reloads is what `packages/mcp/src/loaded.ts` imports: the MCP tool contract and handling (`tools.ts`, `tool-handlers.ts`), and `packages/server` with the workspace packages it uses (`api`, `application`, `git`, `github`, `lineage`, `review`, `sqlite`). What it does not reload is the shell that keeps the MCP connection, the feedback log, and the app server URLs (`mcp.ts` and `mcp-loader.ts` in `packages/mcp`), and `packages/cli`. Lint covers all of `packages/mcp`. These packages are written so that nothing from earlier loads remains, however many times they are loaded in the same process and however many times an app server is started and closed.

- **Resources (servers, connections, watchers, timers) are held in what `startAppServer` creates, and are all cleaned up by `close()`.** This is because reloading calls `close()` on the old one before starting the new one. `packages/server/src/close.test.ts` checks that after starting an app server and calling `close()`, the process can exit on its own (nothing is left).
- **Modules hold no state at the top level, and loading them does nothing.** A `let` or `var`, a `Map` or `Set` created there, and calls or assignments there remain in the old module after a reload and disagree with the new module. Lint (`local/no-module-state`, `scripts/oxlint-plugin.ts`) forbids them. Lint cannot catch later mutation of a top-level `const` object or array, or calls inside the value of a `const`.
- **Nothing that affects the whole process is used.** Listeners such as `process.on`, `process.exit`, `process.exitCode`, `process.chdir` and `globalThis` either remain across reloads or take down the whole MCP server. Lint (`no-restricted-properties`, `no-restricted-globals`) forbids them. Read-only things such as `process.env` and `process.pid` may be used.
- **What remains across reloads (the feedback log, the port and token per working tree) is held by the side that is not reloaded and passed in as arguments.** This is how the `FeedbackLog` is passed to `startAppServer`. So a reload keeps the feed's URL and the cursors its readers hold.
