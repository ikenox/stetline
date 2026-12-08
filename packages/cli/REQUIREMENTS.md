# cli の要件

npm に `kaiko` として公開する入口（CLI と MCP）。ID の規則は [docs/README.md](../../docs/README.md)。

## CLI

- **REQ-CLI-START**: `npx kaiko [local [mainline] | commits <from> [<to>]]` で、カレントディレクトリのリポジトリに対してアプリサーバーを起動し、既定のブラウザで Web UI を開く。引数で最初に表示する対象を選ぶ（省略時はブランチの変更）。Ctrl+C で終わる。
- **REQ-CLI-JSON**: `--json` を付けると、Web UI の URL と、Web UI から送られたフィードバック（本文と、入力欄に入れるかそのまま送るか）を、1行に1つの JSON で標準出力に書く。CLI を起動したプログラムが、フィードバックを受け取れる。
- **REQ-CLI-MCP**: `npx kaiko mcp` で、標準入出力で MCP のツールを提供する。アプリサーバーは、`kaiko_open` で開いた作業ツリーごとに起動する。

## MCP のツール

エージェントが使うツール。名前・引数・結果は契約で、変えるときは互換性を保つ。Claude に固有の名前や前提は入れない。

- **REQ-MCP-OPEN**: `kaiko_open` は Web UI の URL を返す。`cwd` で渡したディレクトリがある作業ツリーを表示する（省略時は MCP サーバーの起動ディレクトリ）。引数で表示する対象を選べる。`open_browser: true` なら、アプリサーバー自身が既定のブラウザでも開く。
- **REQ-MCP-COMMENTS**: `kaiko_comments` は、下書き・送信済みのコメントを、場所と抜粋つきで返す。
