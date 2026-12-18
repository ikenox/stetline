# claude-plugin の要件

Claude Code 向けのアダプタ（mod と `.mcp.json`）。MCP のツールの契約だけを使う。ID の規則は [docs/README.md](../../docs/README.md)。

- **REQ-PLUGIN-OPEN**: `/kaiko [--base <ref>] [--worktree <path> | --branch <name>]` で、base と target を選んで Web UI を開く。`--base` を省略したら mainline を base にする。Claude desktop ではブラウザペイン、ターミナルでは既定のブラウザで開く。Claude のターンは使わない。開くまでのあいだ、何を待っているか（MCP サーバーへの接続、アプリサーバーの起動、ブラウザで開くこと）をセッションのステータス行に出し、開き終えたら（開けなかったときも）消す。
- **REQ-PLUGIN-WORKTREE**: `--worktree` と `--branch` を省略した `/kaiko` は、セッションの作業ディレクトリがある作業ツリーを表示する。ワークツリーで作業しているセッションや、`/cd` で移ったセッションでは、移った先の作業ツリーになる。`--worktree` の相対パスと `--branch` のリポジトリも、セッションの作業ディレクトリから決める。
- **REQ-PLUGIN-SUBMIT**: フィードバック（コメントとユーザーの返信）を、1件ずつセッションに送る。ターンの途中なら、エージェントはそのターンの中で受け取る。そうでなければターンを始める。
