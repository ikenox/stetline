# アーキテクチャ

Kaiko の全体像と、それを成り立たせる制約。各コンポーネントが何をするかは、各パッケージの `REQUIREMENTS.md` に書く。

## 全体像

```
入口                                       本体
                                     ┌────────────────────────────────────────┐
CLI: kaiko  ────────────────────────▶│ アプリサーバー（packages/server）       │
                                     │  ・HTTP（127.0.0.1、トークン付き）で     │──▶ Web UI（packages/web）
MCP: kaiko mcp ─▶ MCP の層 ─────────▶│    Web UI を配信し、API を提供する      │     ブラウザペイン / 普段のブラウザ
   （packages/cli、標準入出力）      │  ・レビュー（packages/application）     │
        ▲                            │  ・diff の取得元: 手元の git            │
        │ MCP のツールの契約          │  ・コメントの送り先: 待ち行列 など      │
mod（packages/claude-plugin）        └────────────────────────────────────────┘
 Claude Code 向けのアダプタ
 ・/kaiko で Web UI を開く
 ・待ち行列のフィードバックを入力欄へ（$.prompt.fill / submit）
 ・ターン終了を伝える
```

| パッケージ               | 役割                                                                                      | 実行環境                 |
| ------------------------ | ----------------------------------------------------------------------------------------- | ------------------------ |
| `packages/lineage`       | 行の同一性。git の仕様から導けることだけ                                                  | なし                     |
| `packages/review`        | Kaiko が決めたレビューのルール。チェック、範囲、コメント、送るメッセージの形              | なし                     |
| `packages/application`   | ユースケースとポート。lineage と review を外の世界とつなぐ                                | なし                     |
| `packages/sqlite`        | レビューの状態の保存先のアダプタ（Node.js 組み込みの `node:sqlite`）                      | Node.js                  |
| `packages/git`           | 手元の git を取得元にするアダプタ                                                         | なし（git はポート経由） |
| `packages/server`        | アプリサーバー。application と取得元を組み立て、HTTP で Web UI と API を提供する          | Node.js                  |
| `packages/api`           | アプリサーバーと Web UI の間の API の契約（oRPC と zod）。Web UI はこれの型だけに依存する | なし                     |
| `packages/web`           | Web UI                                                                                    | ブラウザ                 |
| `packages/cli`           | 入口（CLI と MCP）。npm に `kaiko` として公開する                                         | Node.js                  |
| `packages/claude-plugin` | Claude Code 向けのアダプタ（mod と `.mcp.json`）                                          | Claude Code の mod       |

## 制約

### 本体と入口

- **機能はアプリサーバーと Web UI で完結させ、入口とアダプタは機能を持たない。** 入口（CLI・MCP）やアダプタ（mod など）を足しても、本体を変えずに済むようにするため。
- **mod は MCP のツールの契約だけに依存し、ほかのパッケージのコードを使わない。** mod は Claude Code に固有の任意のアダプタで、mod がなくても、mod の仕組みが変わっても Kaiko が動くようにするため。
- **アプリサーバーは、MCP のクライアントのセッションごとに1つ起動される。** Web UI の URL もセッションごとに1つになり、フィードバックがそのセッションにだけ届く（REQ-SYSTEM-SESSION-BINDING）。

### パッケージ

- **パッケージは、独立した意味（何から導かれるか）と、実行環境・依存の違いで分ける。** 公開の入口と、使える型と依存を、パッケージごとに機械的に制限できるようにするため。各パッケージの `tsconfig.json` には、共通の設定からの実行環境の違い（`types`、`lib`）だけを書く。
- **`lineage`・`review`・`application` は、実行環境にも外部のシステムにも依存しない。** DOM・Node.js・git を知らず、外の世界とは `application` のポートでつながる。取得元や入口が増えても、これらを変えずに済むようにするため。
- **`lineage` には、git の仕様から導けることだけを置く。** 設計原則（場当たり的な対応を一切しない）が厳密に効く部分を、Kaiko が決めた振る舞い（`review`）から分けておくため。理論は [packages/lineage/docs/line-identity.md](../packages/lineage/docs/line-identity.md)。
- **各パッケージは、公開の入口（`src/index.ts`）だけを `exports` に出す。** ほかのパッケージと要件のテストは、その入口からだけ使う。
- **取得元のアダプタは、取得元ごとのパッケージにする。** アダプタは `application` のポートを実装し、`review` は使わない。
- **内部パッケージは、ビルドせずにソースのまま参照する。** エディタで依存先のソースに飛べ、パッケージをまたいで名前を変えられ、依存先を変えたら型チェック・テスト・lint がビルドなしで追従するようにするため。
- **パッケージの外のファイルを、相対パスで import しない。** `package.json` に書いた依存だけがパッケージをまたぐ経路になるようにするため。
- **レビューの状態は、リポジトリ全体で1つのデータベース（`git rev-parse --git-common-dir` の下の `kaiko/kaiko.db`）に保存する。** レビューキーはコミットと行の誕生で決まり、どの作業ツリーから見ても同じ変更は同じキーになるため。作業ツリーに属するもの（コメント、スナップショットの記録）は、作業ツリーの根のパスで区別する。作業ツリーを汚さず、リポジトリを消せば一緒に消える。
- **npm に公開するのは `packages/cli`（npm の名前は `kaiko`）だけで、ほかのパッケージはそこにバンドルする。**
