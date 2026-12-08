# claude-plugin の要件

Claude Code 向けのアダプタ（mod と `.mcp.json`）。MCP のツールの契約だけを使う。ID の規則は [docs/README.md](../../docs/README.md)。

- **REQ-PLUGIN-OPEN**: `/kaiko`、`/kaiko local`、`/kaiko local mainline`、`/kaiko commits <from> [<to>]` で、対象を選んで Web UI を開く。Claude desktop ではブラウザペイン、ターミナルでは既定のブラウザで開く。Claude のターンは使わない。
- **REQ-PLUGIN-WORKTREE**: `/kaiko` は、セッションの作業ディレクトリがある作業ツリーを表示する。ワークツリーで作業しているセッションや、`/cd` で移ったセッションでは、移った先の作業ツリーになる。
- **REQ-PLUGIN-FILL**: 入力欄に入れる指定のフィードバックを、セッションの入力欄に下書きとして入れる。
- **REQ-PLUGIN-SUBMIT**: そのまま送る指定のフィードバックを、セッションに送ってターンを始める。
