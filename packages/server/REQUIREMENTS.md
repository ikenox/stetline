# server の要件

アプリサーバー。コアと取得元を組み立て、HTTP で Web UI と API を提供する。ID の規則は [docs/README.md](../../docs/README.md)。

- **REQ-SERVER-LOCAL-ONLY**: `127.0.0.1` だけで待ち受ける。
- **REQ-SERVER-TOKEN**: 起動のたびにランダムなトークンを作り、Web UI の URL に含める。トークンのない要求は拒否する。
- **REQ-SERVER-HOST-CHECK**: `Host` ヘッダーが `127.0.0.1:<ポート>` でない要求は拒否する（DNS リバインディング対策）。
- **REQ-SERVER-NOTIFY**: 表示の読み直しが必要になったこと（ターン終了、他のタブでの変更）と、アダプタがつながっているかを、Web UI に通知する。
- **REQ-SERVER-FEEDBACK-QUEUE**: Web UI から送られたフィードバックを待ち行列にため、アダプタやエージェントが受け取るまで保持する。
