# cli の要件

npm に `kaiko` として公開するコマンド。`kaiko mcp` の MCP サーバーの中身は [packages/mcp](../mcp/REQUIREMENTS.md)。ID の規則は [docs/README.md](../../docs/README.md)。

## CLI

- **REQ-CLI-START**: `npx kaiko [local [mainline] | commits <from> [<to>]]` で、カレントディレクトリのリポジトリに対してアプリサーバーを起動し、既定のブラウザで Web UI を開く。引数で最初に表示する対象を選ぶ（省略時はブランチの変更）。Ctrl+C で終わる。
- **REQ-CLI-DEV**: `--dev` を付けると、Web UI をソースから配信する。Kaiko の開発用で、ソースを保存すると、開いている画面に反映される。`kaiko mcp --dev` も同じ。`--port` と `--token` で Web UI の URL を決められ、同じ値で起動し直せば URL は変わらない。
- **REQ-CLI-MCP**: `npx kaiko mcp` で、標準入出力で MCP のツールを提供する。アプリサーバーは、`kaiko_open` で開いた作業ツリーごとに起動する。
