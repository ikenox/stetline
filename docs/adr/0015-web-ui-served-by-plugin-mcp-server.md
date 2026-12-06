# 0015. UI はプラグインの MCP サーバーが配信する Web UI にし、mod は橋渡しにする

- 日付: 2026-12-06
- 状態: 採用（「MCP サーバーが本体」は [ADR 0017](0017-app-server-as-core-with-entrances.md) で置き換え）

## 背景

[ADR 0005](0005-claude-desktop-mod.md) で Claude desktop の mod として作り、ペイン（mod の要素のツリー）に diff を描いた。実際に使うと次の問題があった。

- 文字のマス目単位でしか描けず、行の高さ・背景色・余白を自由にできない
- 描画先ごとの差を吸収しきれない。長い行の折り返しが Claude desktop で効かず、行が重なってクリック位置もずれた
- 1つのペインに描ける量に上限があり、ホイールのイベントも受け取れない
- 見た目を自動テストできない

代わりとして、MCP Apps、チャンネル、ローカルの Web UI を比べ、試作で確かめた（[research/mcp-web-ui-prototype.md](../research/mcp-web-ui-prototype.md)）。

## 決定

- UI は普通の Web ページ（Web UI）にする。Claude desktop ではブラウザペイン、Claude Code（ターミナル）では普段のブラウザで開く。
- Web UI は、プラグインに同梱した MCP サーバー（Node.js）が `127.0.0.1` で配信する。MCP サーバーがコア（domain / application）と git アダプタを使い、git の実行・計算・保存を担う。起動と終了は Claude Code に任せる。
- mod は薄い橋渡しにする。
  - `/kaiko` コマンドで Web UI を開く（Claude desktop は `$.tool.call` でブラウザペインのツールを呼び、ターミナルでは `open` で普段のブラウザを開く）
  - Web UI からのフィードバックを MCP サーバーから受け取り（`$.mcp.call`）、`$.prompt.fill` / `$.prompt.submit` でセッションに入れる
  - ターン終了を MCP サーバーに伝え、Web UI を読み直させる
- Claude 向けのツール（コメントを読むなど）も MCP サーバーが公開する。
- MCP Apps とチャンネルは採らない。

## 理由

- Web UI なら見た目の自由度に制約がなく、ブラウザの選択・コピー・検索・日本語入力をそのまま使え、DOM を対象に自動テストもできる。
- 必要な経路（Web UI の配信、mod → MCP サーバー、入力欄への fill / submit、ブラウザペインを開く）は、Claude desktop とターミナルの両方で動くことを試作で確かめた。
- MCP サーバーとしてプラグインに同梱すれば、プロセスの起動・終了・セッションとの紐づけを Claude Code が管理してくれる。
- MCP Apps は Code タブで UI は表示されるが、UI からツールを呼べず、会話へのメッセージも届かない。チャンネルは起動時のフラグが必要で、Code タブでは使えない。

## 結果

- ペインの UI（`hooks/register.tsx` の描画部分、`hooks/diff-view.tsx`、`hooks/view-model.ts` の多く）は Web UI に置き換える。コアと git アダプタはそのまま使う。
- MCP サーバーの実行に Node.js が必要になる。
- MCP サーバーと Web UI が npm パッケージやビルドを必要とするため、配布時の依存の扱いを決める必要がある（[design/architecture.md](../design/architecture.md) の未決定事項）。
- [ADR 0005](0005-claude-desktop-mod.md) の「ペインに diff を表示する」と、[ADR 0013](0013-host-in-hooks-and-extensionless-imports.md) のうちホストのコードを `hooks/` に置く部分は、この ADR で置き換える。
