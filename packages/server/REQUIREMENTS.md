# server の要件

アプリサーバー。application と取得元を組み立て、HTTP で Web UI と API を提供する。ID の規則は [docs/README.md](../../docs/README.md)。

- **REQ-SERVER-LOCAL-ONLY**: `127.0.0.1` だけで待ち受ける。
- **REQ-SERVER-TOKEN**: 起動のたびにランダムなトークンを作り、Web UI の URL に含める。トークンのない要求は拒否する。
- **REQ-SERVER-HOST-CHECK**: `Host` ヘッダーが `127.0.0.1:<ポート>` でない要求は拒否する（DNS リバインディング対策）。
- **REQ-SERVER-WEB-BUILD**: ビルドした Web UI を配信する。Web UI のソースがあり（ソースから動かしているとき）、ビルドがソースより古いかないときは、ビルドし直してから配信する。ソースを更新した後も、古い画面は出ない。
- **REQ-SERVER-WEB-DEV**: 開発モードでは、Web UI をビルドせずソースから配信し、ソースの変更を開いている画面に反映する（HMR）。
- **REQ-SERVER-WEB-DEV-WAIT**: 開発モードでは、Web UI の準備ができる前に届いた画面のリクエストは、準備ができるまで待たせてから答える。同じ URL で起動し直したアプリサーバーに、開いている画面が読み直しに来たときに、エラーの画面にしないため。
