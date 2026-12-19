# アーキテクチャ

Kaiko の全体像と、それを成り立たせる制約。各コンポーネントが何をするかは、各パッケージの `REQUIREMENTS.md` に書く。

## 全体像

```
入口                                       本体
                                     ┌────────────────────────────────────────┐
CLI: kaiko  ────────────────────────▶│ アプリサーバー（packages/server）       │
                                     │  ・HTTP（127.0.0.1、トークン付き）で     │──▶ Web UI（packages/web）
MCP: kaiko mcp ─▶ MCP の層 ─────────▶│    Web UI を配信し、API を提供する      │     ブラウザペイン / 普段のブラウザ
   （packages/mcp、標準入出力）      │  ・レビュー（packages/application）     │
        ▲                            │  ・diff の取得元: 手元の git            │
        │ MCP のツールの契約          │  ・コメントの送り先: 待ち行列 など      │
mod（packages/claude-plugin）        └────────────────────────────────────────┘
 Claude Code 向けのアダプタ
 ・/kaiko で Web UI を開く
 ・待ち行列のフィードバックをセッションへ（$.prompt.submit）
 ・ターン終了を伝える
```

| パッケージ               | 役割                                                                                      | 実行環境                 |
| ------------------------ | ----------------------------------------------------------------------------------------- | ------------------------ |
| `packages/lineage`       | 行の同一性。git の仕様から導けることだけ                                                  | なし                     |
| `packages/review`        | Kaiko が決めたレビューのルール。チェック、範囲、コメント、送るメッセージの形              | なし                     |
| `packages/application`   | ユースケースとポート。lineage と review を外の世界とつなぐ                                | なし                     |
| `packages/sqlite`        | レビューの状態の保存先のアダプタ（Node.js 組み込みの `node:sqlite`）                      | Node.js                  |
| `packages/git`           | 手元の git を取得元にするアダプタ                                                         | なし（git はポート経由） |
| `packages/github`        | GitHub を PR の取得元にするアダプタ（GitHub CLI の `gh`）                                 | なし（gh はポート経由）  |
| `packages/server`        | アプリサーバー。application と取得元を組み立て、HTTP で Web UI と API を提供する          | Node.js                  |
| `packages/api`           | アプリサーバーと Web UI の間の API の契約（oRPC と zod）。Web UI はこれの型だけに依存する | なし                     |
| `packages/web`           | Web UI                                                                                    | ブラウザ                 |
| `packages/cli`           | 入口のコマンド（`kaiko` と `kaiko mcp`）。npm に `kaiko` として公開する                   | Node.js                  |
| `packages/mcp`           | MCP サーバー（`kaiko mcp` の中身）とツールの契約。MCP の SDK に依存するのはここだけ       | Node.js                  |
| `packages/claude-plugin` | Claude Code 向けのアダプタ（mod と `.mcp.json`）                                          | Claude Code の mod       |

## 制約

### 本体と入口

- **機能はアプリサーバーと Web UI で完結させ、入口とアダプタは機能を持たない。** 入口（CLI・MCP）やアダプタ（mod など）を足しても、本体を変えずに済むようにするため。
- **mod は MCP のツールの契約だけに依存し、ほかのパッケージのコードを使わない。** mod は Claude Code に固有の任意のアダプタで、mod がなくても、mod の仕組みが変わっても Kaiko が動くようにするため。
- **アプリサーバーは、MCP のクライアントのセッションと作業ツリーの組ごとに1つ起動される。** MCP のプロセスはセッションに属し、そのセッションが開いた作業ツリーごとにアプリサーバーを持つ。どのアプリサーバーのフィードバックも、そのセッションにだけ届く（REQ-MCP-SESSION-BINDING）。作業ツリーを MCP のプロセスの起動ディレクトリで決めないのは、セッションがワークツリーや `/cd` で作業ディレクトリを移しても、MCP のプロセスの起動ディレクトリは変わらないため。

### パッケージ

- **パッケージは、独立した意味（何から導かれるか）と、実行環境・依存の違いで分ける。** 公開の入口と、使える型と依存を、パッケージごとに機械的に制限できるようにするため。各パッケージの `tsconfig.json` には、共通の設定からの実行環境の違い（`types`、`lib`）だけを書く。
- **`lineage`・`review`・`application` は、実行環境にも外部のシステムにも依存しない。** DOM・Node.js・git を知らず、外の世界とは `application` のポートでつながる。取得元や入口が増えても、これらを変えずに済むようにするため。
- **`lineage` には、git の仕様から導けることだけを置く。** 設計原則（場当たり的な対応を一切しない）が厳密に効く部分を、Kaiko が決めた振る舞い（`review`）から分けておくため。理論は [packages/lineage/docs/line-identity.md](../packages/lineage/docs/line-identity.md)。
- **各パッケージは、公開の入口（`src/index.ts`）だけを `exports` に出す。** ほかのパッケージと要件のテストは、その入口からだけ使う。
- **取得元のアダプタは、取得元ごとのパッケージにする。** アダプタは `application` のポートを実装し、`review` は使わない。
- **内部パッケージは、ビルドせずにソースのまま参照する。** エディタで依存先のソースに飛べ、パッケージをまたいで名前を変えられ、依存先を変えたら型チェック・テスト・lint がビルドなしで追従するようにするため。
- **パッケージの外のファイルを、相対パスで import しない。** `package.json` に書いた依存だけがパッケージをまたぐ経路になるようにするため。
- **レビューの状態は、リポジトリ全体で1つのデータベース（`git rev-parse --git-common-dir` の下の `kaiko/kaiko.db`）に保存する。** レビューキーはコミットと行の誕生で決まり、どの作業ツリーから見ても同じ変更は同じキーになるため。作業スペースに属するもの（コメント）は作業スペースで、作業ツリーに属するもの（スナップショットの記録）は作業ツリーの根のパスで区別する。作業ツリーを汚さず、リポジトリを消せば一緒に消える。
- **npm に公開するのは `packages/cli`（npm の名前は `kaiko`）だけで、ほかのパッケージ（`packages/mcp` を含む）はそこにバンドルする。**

### 開発のときに読み直すパッケージ

Kaiko を開発するときの `kaiko mcp --dev` は、プロセスを起動し直さずに、MCP のツールの処理とアプリサーバーのコードを読み直す（#56）。読み直す対象は、`packages/mcp/src/loaded.ts` から読み込むもの: MCP のツールの契約と処理（`tools.ts`、`tool-handlers.ts`）と、`packages/server` とそれが使うワークスペースのパッケージ（`api`・`application`・`git`・`github`・`lineage`・`review`・`sqlite`）。読み直さないのは、MCP の接続や待ち行列、アプリサーバーの URL を持ち続ける殻（`packages/mcp` の `mcp.ts`、`mcp-loader.ts`）と `packages/cli`。lint は `packages/mcp` 全体にかける。これらのパッケージは、同じプロセスで何度読み込まれ、何度アプリサーバーを起動して閉じても、前の分が残らないように書く。

- **資源（サーバー、接続、監視、タイマー）は `startServer` が作ったものの中に持ち、すべて `close()` で片付ける。** 読み直すときは古いものを `close()` してから新しいものを起動するため。`packages/server/src/close.test.ts` が、アプリサーバーを起動して `close()` したあと、プロセスが自分で終われる（何も残っていない）ことを確かめる。
- **モジュールの一番外側に状態を持たず、読み込むだけで何かをしない。** `let`・`var` や、そこで作った `Map`・`Set` など、そこでの呼び出しや代入は、読み直したあとも古いモジュールに残り、新しいモジュールとは食い違う。lint（`kaiko/no-module-state`、`scripts/oxlint-plugin.ts`）が禁じる。一番外側の `const` のオブジェクトや配列を後から書き換えるものと、`const` の値の中の呼び出しは、lint では拾えない。
- **プロセス全体に掛かるものを使わない。** `process.on` などのリスナー、`process.exit`・`process.exitCode`・`process.chdir`、`globalThis` は、読み直しをまたいで残るか、MCP サーバーごと巻き込む。lint（`no-restricted-properties`、`no-restricted-globals`）が禁じる。`process.env` や `process.pid` のように読むだけのものは使ってよい。
- **読み直しをまたいで残すもの（フィードバックの待ち行列、作業ツリーごとのポートとトークン）は、読み直さない側が持ち、引数で渡す。** 今の `FeedbackQueue` を `startServer` に渡す形と同じ。
