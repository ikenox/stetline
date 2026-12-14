# claude-plugin の要件

Claude Code 向けのアダプタ（mod と `.mcp.json`）。MCP のツールの契約だけを使う。ID の規則は [docs/README.md](../../docs/README.md)。

- **REQ-PLUGIN-OPEN**: `/kaiko`、`/kaiko local`、`/kaiko local mainline`、`/kaiko commits <from> [<to>]` で、対象を選んで Web UI を開く。Claude desktop ではブラウザペイン、ターミナルでは既定のブラウザで開く。Claude のターンは使わない。開くまでのあいだ、何を待っているか（MCP サーバーへの接続、アプリサーバーの起動、ブラウザで開くこと）をセッションのステータス行に出し、開き終えたら（開けなかったときも）消す。
- **REQ-PLUGIN-WORKTREE**: `/kaiko` は、セッションの作業ディレクトリがある作業ツリーを表示する。ワークツリーで作業しているセッションや、`/cd` で移ったセッションでは、移った先の作業ツリーになる。
- **REQ-PLUGIN-SUBMIT**: フィードバック（コメントとユーザーの返信）を、1件ずつセッションに送る。ターンの途中なら、エージェントはそのターンの中で受け取る。そうでなければターンを始める。
