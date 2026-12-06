# kaiko の要件

npm に `kaiko` として公開する入口（CLI と MCP）。ID の規則は [docs/README.md](../../docs/README.md)。

## CLI

- **REQ-CLI-START**: `npx kaiko [local [mainline] | commits <from> [<to>]]` で、カレントディレクトリのリポジトリに対してアプリサーバーを起動し、既定のブラウザで Web UI を開く。引数で最初に表示する対象を選ぶ（省略時はブランチの変更）。Ctrl+C で終わる。
- **REQ-CLI-MCP**: `npx kaiko mcp` で、アプリサーバーを起動し、標準入出力で MCP のツールを提供する。

## MCP のツール

ツールの名前・引数・結果は、エージェントとアダプタに対する契約で、変えるときは互換性を保つ。Claude に固有の名前や前提は入れない。

- **REQ-MCP-OPEN**: `kaiko_open` は Web UI の URL を返す。引数で表示する対象を選べる。`open_browser: true` なら、アプリサーバー自身が既定のブラウザでも開く。
- **REQ-MCP-COMMENTS**: `kaiko_comments` は、下書き・送信済みのコメントを、場所と抜粋つきで返す。
- **REQ-MCP-TAKE-FEEDBACK**: `kaiko_take_feedback` は、待ち行列のフィードバック（本文と送り方）を返して空にする。待ち行列が空なら、フィードバックが届くまで応答を保留し、届いたらすぐに返す（ロングポーリング）。一定時間届かなければ、空で返す。保留中か、呼ばれてから一定時間以内であることを、アダプタがつながっている印として扱う。
- **REQ-MCP-TURN-COMPLETED**: `kaiko_turn_completed` は、ターン終了を受け取り、作業ツリーを表示中の Web UI に読み直しを知らせる。
- **REQ-MCP-HARMLESS**: アダプタ向けのツールをエージェントが誤って呼んでも、害がない。
