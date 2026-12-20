# mcp requirements

Kaiko's MCP server (what `kaiko mcp` runs). For the ID rules, see [docs/README.md](../../docs/README.md).

## MCP tools

The tools agents use. Their names, arguments, and results are a contract; changes keep compatibility. No names or assumptions specific to Claude go into them.

- **REQ-MCP-OPEN**: `kaiko_open` returns the URL of the Web UI. `cwd` is the caller's directory (when omitted, the directory the MCP server was started in). Given `worktree`, the target is the working tree that contains that path; given `branch`, it is that branch of the repository of `cwd`; given neither, it is the working tree that contains `cwd`. Giving both is an error. `base` specifies base; when omitted, it is the mainline. When the same target is opened again with a different base, the open Web UI also switches to that base. With `open_browser: true`, the app server itself also opens it in the default browser. With `embedded: true`, it returns a URL for opening in a browser embedded in an app. A Web UI opened at that URL opens links that lead outside the page in the default browser (REQ-WEB-LINK). The working tree that contains `cwd` is the working tree of the agent's session. Messages for comments on any other target include its location (REQ-APP-COMMENT-FORMAT).
- **REQ-MCP-REPLY**: `kaiko_reply` takes a comment ID and adds the agent's reply to that thread. The reply shows in the Web UI right away. Replying does not resolve the thread. If there is no comment with the ID, it returns an error.
- **REQ-MCP-FEEDBACK-FEED**: `kaiko_feedback_feed` returns the URL of a feed of the feedback (comments and the user's replies) sent from the Web UIs of every target this MCP server opened, in the order sent, for an adapter that sends it to the session. A read gives a cursor, and answers the feedback after it as soon as there is some, or none after the wait it asks for; each piece comes with the cursor just after it. Reading takes nothing away: every reader, an agent that calls the tool and reads the feed by mistake included, gets all of it, and a reader that goes on from its cursor misses and repeats nothing. Without a cursor, or with one of an earlier MCP server, a read starts from the first feedback. Until a target is opened there is no feed, and the tool says so. Only a holder of the URL can read the feed. A reload (REQ-MCP-RELOAD) changes neither the URL nor the cursors.
- **REQ-MCP-SESSION-BINDING** (unimplemented): Feedback sent from a Web UI opened with `kaiko_open` reaches only the MCP server that opened it (that client's session). Even when several MCP servers open the same working tree, their feedback does not mix.
- **REQ-MCP-COMMENTS** (unimplemented): `kaiko_comments` returns the comments with their location, excerpt, replies, and whether they are resolved.

## During development

- **REQ-MCP-RELOAD**: When the code the MCP server loads (the tool handlers and the app server) changes (with `kaiko mcp --dev`, when a file Vite loaded is saved), it registers the tools again with the new code and notifies the client that the list changed, and restarts the app servers of the open working trees with the new code, at the same URL. The MCP connection is not dropped.
