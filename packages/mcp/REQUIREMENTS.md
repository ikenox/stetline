# mcp の要件

Kaiko の MCP サーバー（`kaiko mcp` の中身）。ID の規則は [docs/README.md](../../docs/README.md)。

## MCP のツール

エージェントが使うツール。名前・引数・結果は契約で、変えるときは互換性を保つ。Claude に固有の名前や前提は入れない。

- **REQ-MCP-OPEN**: `kaiko_open` は Web UI の URL を返す。`cwd` は呼び出し元のディレクトリ（省略時は MCP サーバーの起動ディレクトリ）。`worktree` を渡したら、そのパスを含む作業ツリーを、`branch` を渡したら、`cwd` のリポジトリのそのブランチを、どちらも渡さなければ `cwd` を含む作業ツリーを target にする。両方渡したらエラーにする。`base` で base を指定でき、省略したら mainline にする。同じ target を別の base で開き直したら、開いている Web UI もその base に変わる。`open_browser: true` なら、アプリサーバー自身が既定のブラウザでも開く。`embedded: true` なら、アプリに埋め込まれたブラウザで開くための URL を返す。その URL で開いた Web UI は、ページの外へのリンクを既定のブラウザで開く（REQ-WEB-LINK）。`cwd` を含む作業ツリーを、エージェントのセッションの作業ツリーとする。それ以外の target へのコメントのメッセージには、その場所を含める（REQ-APP-COMMENT-FORMAT）。
- **REQ-MCP-REPLY**: `kaiko_reply` は、コメントの ID を指定して、エージェントの返信をそのスレッドに加える。返信は Web UI にすぐ表示される。返信してもスレッドは解決にならない。ID のコメントがなければエラーを返す。
- **REQ-MCP-SESSION-BINDING**（未実装）: `kaiko_open` で開いた Web UI から送ったフィードバックは、それを開いた MCP サーバー（そのクライアントのセッション）にだけ届く。同じ作業ツリーを複数の MCP サーバーが開いても混ざらない。
- **REQ-MCP-COMMENTS**（未実装）: `kaiko_comments` は、コメントを、場所・抜粋・返信・解決したかどうかつきで返す。

## 開発のとき

- **REQ-MCP-RELOAD**: MCP サーバーが読み込むコード（ツールの処理とアプリサーバー）が変わったら（`kaiko mcp --dev` では、Vite が読み込んだファイルが保存されたら）、ツールを新しいコードで登録し直してクライアントに一覧が変わったと知らせ、開いている作業ツリーのアプリサーバーを、新しいコードで、同じ URL のまま起動し直す。MCP の接続は切らない。
