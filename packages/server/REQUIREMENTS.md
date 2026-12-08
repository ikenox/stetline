# server の要件

アプリサーバー。application と取得元を組み立て、HTTP で Web UI と API を提供する。ID の規則は [docs/README.md](../../docs/README.md)。

- **REQ-SERVER-LOCAL-ONLY**: `127.0.0.1` だけで待ち受ける。
- **REQ-SERVER-TOKEN**: 起動のたびにランダムなトークンを作り、Web UI の URL に含める。トークンのない要求は拒否する。
- **REQ-SERVER-HOST-CHECK**: `Host` ヘッダーが `127.0.0.1:<ポート>` でない要求は拒否する（DNS リバインディング対策）。
- **REQ-SERVER-WEB-FROM-SOURCE**: Web UI は、ビルドしたものではなくソースから配信する。ソースを変えれば、ビルドもサーバーの起動し直しもなしに、開いている画面に反映される（HMR）。
