# cli の要件

npm に `kaiko` として公開するコマンド。`kaiko mcp` の MCP サーバーの中身は [packages/mcp](../mcp/REQUIREMENTS.md)。ID の規則は [docs/README.md](../../docs/README.md)。

## CLI

- **REQ-CLI-START**: `npx @kaiko-review/cli [--base <ref>] [--worktree <path> | --branch <name>]` で、アプリサーバーを起動し、既定のブラウザで Web UI を開く。`--base` で base を、`--worktree` か `--branch` で target を指定する（REQ-APP-BASE、REQ-APP-TARGET-WORKTREE、REQ-APP-TARGET-BRANCH）。`--base` を省略したら mainline を base に、target を省略したらカレントディレクトリの作業ツリーを target にする。`--branch` は、カレントディレクトリのリポジトリのブランチを指す。`--worktree` と `--branch` を両方指定したらエラーにする。Ctrl+C で終わる。
- **REQ-CLI-DEV**: `--dev` を付けると、Web UI をソースから配信する。Kaiko の開発用で、ソースを保存すると、開いている画面に反映される。`kaiko mcp --dev` も同じ。`--port` と `--token` で Web UI の URL を決められ、同じ値で起動し直せば URL は変わらない。
- **REQ-CLI-STANDALONE**（未実装）: `npx @kaiko-review/cli` ではエージェントなしで、`npx @kaiko-review/cli mcp` では任意の MCP クライアントから mod なしで、Kaiko の機能を使える。
- **REQ-CLI-MCP**: `npx @kaiko-review/cli mcp` で、標準入出力で MCP のツールを提供する。アプリサーバーは、`kaiko_open` で開いた作業ツリーごとに起動する。
