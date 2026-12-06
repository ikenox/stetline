# claude-plugin の要件

Claude Code 向けのアダプタ（mod と `.mcp.json`）。MCP のツールの契約だけを使う。ID の規則は [docs/README.md](../../docs/README.md)。

- **REQ-PLUGIN-INSTALL**: リポジトリの marketplace からインストールでき、Claude desktop の Code タブと Claude Code（ターミナル）の両方で動く。`.mcp.json` は `npx -y kaiko@<固定した版> mcp` を起動し、版はプラグインの版と一緒に上げる。
- **REQ-PLUGIN-OPEN**: `/kaiko`、`/kaiko local`、`/kaiko local mainline`、`/kaiko commits <from> [<to>]` で、対象を選んで Web UI を開く。Claude desktop ではブラウザペイン、ターミナルでは既定のブラウザで開く。Claude のターンは使わない。
- **REQ-PLUGIN-FILL**: 入力欄に入れる指定のフィードバックを、セッションの入力欄に下書きとして入れる。
- **REQ-PLUGIN-SUBMIT**: そのまま送る指定のフィードバックを、セッションに送ってターンを始める。
- **REQ-PLUGIN-TURN-COMPLETED**: メインのエージェントのターンが終わったら（サブエージェントのものを除く）、アプリサーバーに知らせる。
