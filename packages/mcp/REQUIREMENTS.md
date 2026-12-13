# mcp の要件

Kaiko の MCP サーバー（`kaiko mcp` の中身）。ID の規則は [docs/README.md](../../docs/README.md)。

## MCP のツール

エージェントが使うツール。名前・引数・結果は契約で、変えるときは互換性を保つ。Claude に固有の名前や前提は入れない。

- **REQ-MCP-OPEN**: `kaiko_open` は Web UI の URL を返す。`cwd` で渡したディレクトリがある作業ツリーを表示する（省略時は MCP サーバーの起動ディレクトリ）。引数で表示する対象を選べる。`open_browser: true` なら、アプリサーバー自身が既定のブラウザでも開く。
- **REQ-MCP-REPLY**: `kaiko_reply` は、コメントの ID を指定して、エージェントの返信をそのスレッドに加える。返信は Web UI にすぐ表示される。返信してもスレッドは解決にならない。ID のコメントがなければエラーを返す。
- **REQ-MCP-COMMENTS**: `kaiko_comments` は、コメントを、場所・抜粋・返信・解決したかどうかつきで返す。

## 開発のとき

- **REQ-MCP-RELOAD**: アプリサーバーのコードが変わったら（`kaiko mcp --dev` では、Vite が読み込んだファイルが保存されたら）、開いている作業ツリーのアプリサーバーを、新しいコードで、同じ URL のまま起動し直す。MCP の接続は切らない。
