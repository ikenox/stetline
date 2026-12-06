# アーキテクチャ

**アプリサーバー（HTTP ＋ Web UI ＋ コア）が Kaiko の本体**で、CLI・MCP・Claude Code の mod は、その入口である（[ADR 0017](../adr/0017-app-server-as-core-with-entrances.md)）。UI と実行環境に依存しない部分はコアに分離し、外の世界とはポートとアダプタでつなぐ（[ADR 0011](../adr/0011-ports-and-adapters.md)）。将来の拡張の方向は [vision.md](../vision.md) を参照。

## 全体像

```
入口                                   本体（npm パッケージ kaiko）
                                 ┌──────────────────────────────────────────────┐
CLI: kaiko  ─────────────────────▶│ アプリサーバー（src/server）                  │
                                 │  ・HTTP（127.0.0.1、トークン付き）で           │──▶ Web UI（src/web）
MCP: kaiko mcp ─▶ MCP の層 ──────▶│    Web UI を配信し、API を提供する            │     ブラウザペイン / 普段のブラウザ
   （src/mcp、標準入出力）       │  ・コア（src/domain、src/application）       │
        ▲                        │  ・diff の取得元: 手元の git（src/adapters）  │
        │ MCP のツールの契約      │  ・コメントの送り先: 待ち行列 など           │
mod（hooks/）                    └──────────────────────────────────────────────┘
 Claude Code 向けのアダプタ
 ・/kaiko で Web UI を開く
 ・待ち行列のフィードバックを入力欄へ（$.prompt.fill / submit）
 ・ターン終了を伝える
```

- **CLI**: `npx kaiko` で、カレントディレクトリのリポジトリに対してアプリサーバーを起動し、既定のブラウザで Web UI を開く。エージェントがなくても使える（REQ-FORM-CLI）。
- **MCP**: `npx kaiko mcp` で、アプリサーバーを起動し、標準入出力で MCP のツールを提供する。Claude Code のプラグインは `.mcp.json` でこれを起動する。MCP の層は機能を持たず、アプリサーバーの機能をツールとして見せるだけ（REQ-FORM-MCP-STANDALONE）。
- **mod**: Claude Code 向けの任意のアダプタ。MCP のツールの契約だけに依存し、`src/` のコードは使わない（[ADR 0016](../adr/0016-mcp-server-standalone-mod-as-adapter.md)）。

### セッションとの紐づけ

MCP で起動した場合、Claude Code がセッションごとに `kaiko mcp` を1つ起動する。アプリサーバー・mod・Web UI の URL は、どれもセッションごとに1つで、mod は `$.mcp.call` で自分のセッションのものだけを呼ぶ。そのため、Web UI からのフィードバックは、それを配信したアプリサーバーのセッションにだけ届く（REQ-SESSION-BINDING）。セッションが終わるとアプリサーバーも止まり、Web UI は接続が切れたことを表示する（REQ-SESSION-ENDED）。

## ディレクトリ構成

```
.claude-plugin/        Claude Code のプラグインのマニフェストと marketplace
.mcp.json              プラグインが起動する MCP（npx -y kaiko@<版> mcp）
hooks/                 mod（Claude Code 向けのアダプタ）
src/
  domain/              純粋なルールと値（コア）
  application/         ユースケースとポートの定義（コア）
  adapters/
    git/               diff の取得元: 手元の git
  server/              アプリサーバー（HTTP、Web UI の配信、API、ポートの実装）
  mcp/                 MCP の層（アプリサーバーの機能をツールとして見せる）
  cli/                 実行ファイルの入口（kaiko、kaiko mcp）
  web/                 Web UI（ブラウザで動く）
test-support/          テスト用の Node.js のポートの実装と、git の一時リポジトリ
vendor/claude-code/    mod の API の型定義（Claude Code が書き出したものの写し）
```

- リポジトリ全体を1つのパッケージとし、層はディレクトリで分ける（[ADR 0011](../adr/0011-ports-and-adapters.md)）。npm にはこのパッケージを `kaiko` として公開する。
- mod はリポジトリのルートをプラグインとして読み込まれ、ビルドせずに動く（[ADR 0012](../adr/0012-repository-root-as-plugin.md)）。アプリサーバー・MCP・CLI・Web UI はビルドして npm で配布する（[ADR 0017](../adr/0017-app-server-as-core-with-entrances.md)）。

## 各層の責務

### domain（`src/domain`）

外の世界を知らない、純粋なルールと値。

- 行の同一性: 追跡グラフ、誕生の割り当て、レビューキー（[line-identity.md](line-identity.md) の `LID-`）
- diff のモデル: ハンクや変更行の表現と解析
- レビュー状態: チェック状態という値と、それに対する純粋な操作
- コメント: 誕生による位置の記録、Outdated の判定。GitHub のレビューコメントとして投稿できるだけの情報（コミット、パス、行、新旧どちら側か）を持つ

### application（`src/application`）

ユースケースと、外の世界との接点（ポート）の定義。

- ポート（`ports.ts`）
  - diff の取得元: `LocalRepository`（手元の git。将来は GitHub の PR などを足す）
  - コメントの送り先: `FeedbackSink`。コメントの集まりと送り方（入力欄に入れる / そのまま送る など）を受け取る。待ち行列、Claude のセッション、将来は GitHub などに差し替えられる
  - そのほか: `CommandRunner`、`Storage`、`Clock`
- 追跡グラフの構築、レビューのユースケース、送信用メッセージの組み立て

### アダプタ（`src/adapters`）

ポートの実装のうち、外部のシステム（git、将来は GitHub）とやりとりするもの。`git/` は `CommandRunner` だけに依存して `git` を呼ぶ。

### アプリサーバー（`src/server`）

Node.js で動く本体。コアとアダプタを組み立て、HTTP で Web UI と API を提供する。

- ポートの実装: `child_process` → `CommandRunner`、ファイル → `Storage`、待ち行列 → `FeedbackSink`
- HTTP: Web UI の配信、Web UI 向けの API（JSON）、変更の通知（Server-Sent Events）
- 入口（CLI・MCP）から使う操作: Web UI の URL、レビュー対象の切り替え、コメントの取得、待ち行列のフィードバックの受け取り、ターン終了の通知

### MCP の層（`src/mcp`）

アプリサーバーの操作を MCP のツールとして見せるだけの薄い層。ツールの一覧と契約は [hosts.md](hosts.md)。Claude に固有の前提は入れない。

### CLI（`src/cli`）

実行ファイルの入口。`kaiko` はアプリサーバーを起動して既定のブラウザを開き、`kaiko mcp` はアプリサーバーと MCP の層を起動する。

### Web UI（`src/web`）

ブラウザで動く UI。アプリサーバーの API だけを通じてデータをやりとりし、git やファイルには触れない。

### mod（`hooks/`）

Claude Code 向けの任意のアダプタ。MCP のツールの契約だけを使い、`src/` のコードは使わない。役割は [hosts.md](hosts.md)。

## 依存の向き

```
cli ──→ mcp ──→ server ──→ adapters ──→ application ──→ domain
 └─────────────→ server        └──────────────────────→ application
web ──→ server の API の型（型だけ）
hooks ──→（なし。MCP のツールの契約だけ）
```

- domain はどこにも依存しない。application は domain にだけ依存する。adapters は domain と application にだけ依存する。
- server は domain・application・adapters に依存する。mcp は server に、cli は mcp と server に依存する。
- web は、server が定める API の型だけを参照する。実行時のコードは共有しない。
- hooks は src のどこにも依存しない。
- 逆向きの import は oxlint の `no-restricted-imports` で禁止する（`.oxlintrc.json` の overrides）。実際のアダプタを組み合わせて検証する e2e テスト（`*.e2e.spec.ts`）だけは対象外とする。

### lint の判定の制限

`no-restricted-imports` は、import の文字列にディレクトリ名が含まれるかで判定する。そのため、各層の中に `application`、`adapters`、`server`、`mcp`、`cli`、`web`、`hooks` という名前のサブディレクトリを作らない。

## 安全性

アプリサーバーの HTTP は、git の実行や ref の書き込みをするため、次を守る。

- `127.0.0.1` だけで待ち受ける。
- 起動のたびにランダムなトークンを作り、Web UI の URL に含める。トークンのない要求は拒否する。
- `Host` ヘッダーが `127.0.0.1:<ポート>` であることを確かめる（DNS リバインディング対策）。

## テスト

[テストの原則](../principles.md#テストの原則) に従い、次のように分担する。テスト名には検証する ID を含める。

| 対象             | テスト                                                                             | 実行                 |
| ---------------- | ---------------------------------------------------------------------------------- | -------------------- |
| domain           | 公開関数と `LID-` の規則のユニットテスト                                           | vitest               |
| application      | 一時的な git リポジトリを使った、機能要件の e2e テストと、公開関数のユニットテスト | vitest               |
| adapters         | 一時的な git リポジトリでのテスト                                                  | vitest               |
| server・mcp・cli | 一時的な git リポジトリに対して実際に起動し、HTTP API と MCP のツールを確かめる    | vitest               |
| web              | ブラウザで実際に描いて操作する e2e テスト。見た目も DOM を対象に確かめる           | Playwright（予定）   |
| hooks            | `$.mcp.call` などを差し替えた、アダプタとしてのテスト                              | `claude plugin test` |

- vitest のテストは `*.spec.ts`、`claude plugin test` のテストは `*.test.tsx` とする。`claude plugin test` はプラグインのフォルダの `*.test.ts(x)` をすべて実行するため、名前で分ける。
- `claude plugin test` には Claude Code が必要なので、CI では実行しない。ローカルで実行する。

## 未決定事項

次は、実装に入る前に決める。配布の方法は ADR 0017 で決めた（npm に公開し npx で起動する）。

1. **実行環境**: Node.js（版の下限）か Bun か。
2. **Web UI のフレームワーク**: React、Preact、Solid、Svelte など。
3. **保存先と同時書き込み**: 保存先のファイルの場所（リポジトリの `.git/kaiko/` か、ユーザーの設定フォルダか）と、同じリポジトリの複数のセッションが同時に書き込むときの扱い。
4. **フィードバックの中継の方式**: 試作は1秒ごとの問い合わせ。応答を保留して届いたら返す方式（ロングポーリング）にすれば、即時に届き無駄な呼び出しもなくなる。mod の1回の処理にかけられる時間の上限を確かめる必要がある。
5. **アダプタ向けツールの見え方**: MCP のツールはエージェントにも見える。アダプタ向けのツールを、エージェントが誤って呼んでも害がないようにする方法。
6. **npm への公開の手順**: CI でのリリースの流れと、プラグインの版と npm の版を揃える方法。

## 拡張するとき

- Claude 以外の MCP クライアント: `npx kaiko mcp` を登録すれば使える。フィードバックを自動で届けたい場合は、そのクライアントの仕組みでアダプタを作る（mod と同じツールの契約を使う）。
- GitHub の PR をレビューする: diff の取得元のアダプタ（PR のコミットと diff の取得）と、コメントの送り先のアダプタ（レビューコメントの投稿）を足す。[ADR 0014](../adr/0014-no-github-integration.md) で見送ったものを、この形で戻す。
