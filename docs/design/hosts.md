# 入口とホストの構成

アプリサーバー（`packages/server`）を本体とし、その入口となる CLI・MCP（`packages/kaiko`）・mod（`packages/claude-plugin`）と、Web UI（`packages/web`）の構成、開発・配布の方法。全体の構成とその理由は [architecture.md](architecture.md)、試作の結果は [research/mcp-web-ui-prototype.md](../research/mcp-web-ui-prototype.md) を参照。

## CLI

| コマンド                                            | 動作                                                                                                                                                                                      |
| --------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `kaiko [local [mainline] \| commits <from> [<to>]]` | カレントディレクトリのリポジトリに対してアプリサーバーを起動し、既定のブラウザで Web UI を開く。引数で最初に表示する対象を選ぶ（省略時はブランチの変更）。Ctrl+C で終わる（REQ-FORM-CLI） |
| `kaiko mcp`                                         | アプリサーバーを起動し、標準入出力で MCP のツールを提供する。MCP クライアントが起動する                                                                                                   |

利用者は `npx kaiko` で起動する。Claude Code のプラグインは `.mcp.json` で `npx -y kaiko@<固定した版> mcp` を起動する。

## MCP のツール

ツールの名前・引数・結果は、エージェントとアダプタに対する契約として扱い、変えるときは互換性に気をつける。Claude に固有の名前や前提は入れない。

| ツール                 | 使う側                       | 内容                                                                                                                                                         |
| ---------------------- | ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `kaiko_open`           | エージェント・アダプタ       | Web UI の URL を返す。引数で表示する対象を選べる。`open_browser: true` なら、アプリサーバー自身が既定のブラウザでも開く（REQ-OPEN-TOOL）                     |
| `kaiko_comments`       | エージェント                 | 下書き・送信済みのコメントを、場所と抜粋つきで返す（REQ-COMMENT-TOOL）                                                                                       |
| `kaiko_take_feedback`  | アダプタ（エージェントも可） | 待ち行列のフィードバック（本文と、fill / submit の指定）を返して空にする。呼ばれていることを、アダプタがつながっている印として扱う（REQ-COMMENT-NO-ADAPTER） |
| `kaiko_turn_completed` | アダプタ                     | ターン終了を受け取り、作業ツリーを表示中の Web UI に読み直しを知らせる（REQ-REFRESH-ON-TURN）                                                                |

アダプタ向けのツールも説明は汎用的に書き、エージェントが誤って呼んでも害がないようにする（[architecture.md](architecture.md) の未決定事項 5）。

## mod（Claude Code 向けのアダプタ）

mod は任意のアダプタで、ほかのパッケージのコードを使わず、上の MCP のツールの契約だけを使う。mod がない環境では、エージェントが `kaiko_open` と `kaiko_comments` を使えば同じことができる。

### コマンド

| コマンド                       | 動作                                                                                                                       |
| ------------------------------ | -------------------------------------------------------------------------------------------------------------------------- |
| `/kaiko`                       | Web UI を開く（REQ-OPEN-COMMAND）。前回の表示対象か、既定の対象（ブランチの変更）を表示する                                |
| `/kaiko local`                 | 未コミットの変更（HEAD との差分）を表示して開く（REQ-TARGET-LOCAL-HEAD）                                                   |
| `/kaiko local mainline`        | ブランチの変更（mainline との差分。未コミットの変更を含む）を表示して開く（REQ-TARGET-LOCAL-MAINLINE）                     |
| `/kaiko commits <from> [<to>]` | ブランチのコミット範囲（両端を含む）を表示して開く。`<to>` を省くと1コミットだけ。SHA は短縮形でよい（REQ-TARGET-COMMITS） |

Web UI の開き方:

1. `$.mcp.call` で `kaiko_open` を呼び、Web UI の URL を受け取る。
2. Claude desktop では、`$.tool.call({ tool: 'mcp__Claude_Browser__preview_start', url })` でブラウザペインに開く。ブラウザペインのツールは `/mcp` に載らないため `$.mcp.call` では呼べず、モデルと同じ経路の `$.tool.call` を使う。
3. そのツールがない環境（ターミナル）では、`kaiko_open` に `open_browser: true` を渡し、アプリサーバーに既定のブラウザで開かせる。

### フィードバックの中継

1. `session.start` で、`$.mcp.connect` でプラグインの MCP につなぐ。
2. `kaiko_take_feedback` でフィードバックを受け取り続ける（方式は [architecture.md](architecture.md) の未決定事項 4）。
3. 受け取ったフィードバックを、指定に応じて `$.prompt.fill({ text, mode })` か `$.prompt.submit({ text })` でセッションに入れる（REQ-COMMENT-FILL、REQ-COMMENT-SUBMIT）。
4. `turn.complete`（サブエージェントのものを除く）で `kaiko_turn_completed` を呼ぶ。

## Web UI とアプリサーバーの API

- すべての要求にトークンを付ける（[architecture.md](architecture.md) の安全性の節）。
- データ: レビュー対象の切り替え、表示する diff とレビュー状態、チェック、コメントの追加・削除、フィードバックの送信（fill / submit）、リセット。
- 通知: Server-Sent Events で、読み直しの合図（ターン終了・他のタブでの変更）と、アダプタがつながっているかを送る。接続が切れたら、アプリサーバー（セッション）が終わったものとして表示する（REQ-SESSION-ENDED）。
- アダプタがつながっていないときは、フィードバックの送信の代わりに、エージェントにコメントを取りに行くよう頼む方法を表示する（REQ-COMMENT-NO-ADAPTER）。

## Web UI の見た目

ペインに描いていたときに見つかった問題（[architecture.md](architecture.md) の「なぜこの形か」）を踏まえ、次を満たす。

- 行番号は古い側と新しい側の2列。
- 追加・削除は背景色で示し、文字は通常の色にする。シンタックスハイライトをする。
- 長い行は折り返すか横スクロールにし、行が重ならない。
- ファイルはツリーかドロップダウンで選び、未レビューのファイルがわかる。
- レビュー済み・未レビュー・追跡できない、の印をはっきり区別する（REQ-LINE-VISUAL、REQ-LINE-UNTRACKABLE）。
- ハンク見出しは `@@ -a,b +c,d @@` を省略せずに出す。
- Unified / Split を切り替えられる（REQ-SHARE-LAYOUT）。

## 技術スタック

- 言語は TypeScript に統一する。コアを Rust などで書いて wasm にする案は採らない。コアの処理は区間の対応付けをグラフに沿って伝播させる程度で TS で十分扱え、wasm にするとビルドとテストが二重になるだけで利点がない。
- コア（`packages/core`）は、DOM・Node.js・mod の `$` のいずれにも依存しない。
- アプリサーバー・MCP・CLI は Node.js で動かす（版と、Bun にするかは未決定事項 1）。MCP の SDK（`@modelcontextprotocol/sdk`）を使う。
- Web UI のフレームワークは未決定（未決定事項 2）。
- 開発ツールとそのルールは [firestore-repository](https://github.com/ikenox/firestore-repository) にならう: pnpm（workspace）、oxlint、oxfmt、vitest。`pnpm check`、`pnpm fix`、`pnpm test`。CI は GitHub Actions で `pnpm check` と `pnpm test`。

## 開発

- kaiko のフォルダを marketplace として登録し（`claude plugin marketplace add <kaiko のパス>`）、`claude plugin install kaiko@kaiko` でインストールする。mod は `packages/claude-plugin` がそのまま読み込まれる（mod はビルドせずに動く）。
- 開発中は、`.mcp.json` の代わりに手元のビルドを起動する設定にする（具体的な方法は実装時に決める）。
- mod を変えたら `/reload-plugins`。**MCP は `/reload-plugins` では再起動しない**ので、アプリサーバーや MCP の層を変えたら `/mcp` で再接続する。
- `claude plugin validate packages/claude-plugin`、`claude plugin test packages/claude-plugin` で mod を確かめる。

## 配布

- npm にパッケージ `kaiko`（`packages/kaiko`）として公開し、npx で起動する。core・server・入口をバンドルしたものと、Web UI のビルド成果物を含める。公開の手順は未決定事項 6。
  - 理由: git からインストールされたプラグインには `node_modules` もビルド成果物もない。npm で配布すれば、CLI としても MCP サーバーとしても同じ方法で使え、npx は MCP サーバーの配布方法として標準的。
  - `kaiko` という名前の npm パッケージは、2026-11-29 の時点で空いていた。公開前にもう一度確かめる。
- Claude Code のプラグイン（`packages/claude-plugin`）は、リポジトリのルートの `.claude-plugin/marketplace.json` で配る。
  - ターミナル: `/plugin install kaiko --marketplace <owner>/<repo>`
  - Claude desktop: 入力欄の横の + → Plugins → Add marketplace に `<owner>/<repo>` → Add plugin
- プラグインの `.mcp.json` は npm の版を固定し、プラグインの版と一緒に上げる。mod とアプリサーバーのツールの契約がずれないようにするため。
- 利用者の環境に Node.js が必要になる。
