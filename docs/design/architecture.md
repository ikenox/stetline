# アーキテクチャ

**アプリサーバー（HTTP ＋ Web UI ＋ コア）が Kaiko の本体**で、CLI・MCP・Claude Code の mod は、その入口である。UI と実行環境に依存しない部分はコアに分離し、外の世界とはポートとアダプタでつなぐ。将来の拡張の方向は [vision.md](../vision.md) を参照。

## 全体像

```
入口                                       本体
                                     ┌────────────────────────────────────────┐
CLI: kaiko  ────────────────────────▶│ アプリサーバー（packages/server）       │
                                     │  ・HTTP（127.0.0.1、トークン付き）で     │──▶ Web UI（packages/web）
MCP: kaiko mcp ─▶ MCP の層 ─────────▶│    Web UI を配信し、API を提供する      │     ブラウザペイン / 普段のブラウザ
   （packages/kaiko、標準入出力）    │  ・コア（packages/core）                │
        ▲                            │  ・diff の取得元: 手元の git            │
        │ MCP のツールの契約          │  ・コメントの送り先: 待ち行列 など      │
mod（packages/claude-plugin）        └────────────────────────────────────────┘
 Claude Code 向けのアダプタ
 ・/kaiko で Web UI を開く
 ・待ち行列のフィードバックを入力欄へ（$.prompt.fill / submit）
 ・ターン終了を伝える
```

- **CLI**: `npx kaiko` で、カレントディレクトリのリポジトリに対してアプリサーバーを起動し、既定のブラウザで Web UI を開く。エージェントがなくても使える（REQ-FORM-CLI）。
- **MCP**: `npx kaiko mcp` で、アプリサーバーを起動し、標準入出力で MCP のツールを提供する。Claude Code のプラグインは `.mcp.json` でこれを起動する。MCP の層は機能を持たず、アプリサーバーの機能をツールとして見せるだけ（REQ-FORM-MCP-STANDALONE）。
- **mod**: Claude Code 向けの任意のアダプタ。MCP のツールの契約だけに依存し、ほかのパッケージのコードは使わない。

### なぜこの形か

- **本体をアプリサーバーにする**: 入口・diff の取得元・コメントの送り先を差し替えられる形にしておけば、Claude 以外のエージェントや、他の人のコードのレビューにも、本体を変えずに広げられる。MCP はそのうちの1つの入口にすぎない。
- **mod を任意のアダプタにする**: mod にしかできないのは、フィードバックをセッションの入力欄に入れる / そのまま送ること（`$.prompt.fill` / `$.prompt.submit`）と、Claude のターンを使わずにコマンド1つで Web UI を開くことの2つだけ。mod は Claude Code に固有で新しい仕組みなので、機能はアプリサーバーと Web UI で完結させ、mod がなくても、mod の仕組みが変わっても Kaiko が動くようにする。
- **UI を Web UI にする**: 最初は Claude desktop の mod のペイン（Claude Code が用意する要素のツリー）に diff を描いた。しかし、文字のマス目単位でしか描けず、長い行が折り返されずに重なり、描ける量に上限があり、見た目を自動テストできなかった。Web UI なら見た目に制約がなく、ブラウザの選択・コピー・検索・日本語入力をそのまま使え、DOM を対象にテストできる。必要な経路（Web UI の配信、mod から MCP の呼び出し、入力欄への fill / submit、ブラウザペインで開く）は、Claude desktop とターミナルの両方で試作して確かめた（[research/mcp-web-ui-prototype.md](../research/mcp-web-ui-prototype.md)）。
- **採らなかった案**: MCP Apps は Code タブで UI は表示されるが、UI からツールを呼べず、会話へのメッセージも届かない。チャンネルは起動時のフラグが必要で、Code タブでは使えない。github.com の画面に手を入れる Chrome 拡張は、セッションにフィードバックできず、GitHub の DOM の改修で壊れる（[research/github-dom.md](../research/github-dom.md)）。

### セッションとの紐づけ

MCP で起動した場合、Claude Code がセッションごとに `kaiko mcp` を1つ起動する。アプリサーバー・mod・Web UI の URL は、どれもセッションごとに1つで、mod は `$.mcp.call` で自分のセッションのものだけを呼ぶ。そのため、Web UI からのフィードバックは、それを配信したアプリサーバーのセッションにだけ届く（REQ-SESSION-BINDING）。セッションが終わるとアプリサーバーも止まり、Web UI は接続が切れたことを表示する（REQ-SESSION-ENDED）。

## パッケージ構成

pnpm の workspace で、実行環境と依存の違いごとにパッケージを分ける。

```
packages/
  core/           コア。実行環境に依存しない
    src/domain/       純粋なルールと値
    src/application/  ユースケースとポートの定義
    src/adapters/git/ diff の取得元: 手元の git（CommandRunner だけに依存）
    test-support/     テスト用の Node.js のポートの実装と、git の一時リポジトリ
  server/         アプリサーバー（Node.js）。HTTP、Web UI の配信、API、ポートの実装
  web/            Web UI（ブラウザ）
  kaiko/          入口（Node.js）。src/cli と src/mcp。npm に `kaiko` として公開する
  claude-plugin/  Claude Code のプラグイン（mod と .mcp.json）
.claude-plugin/marketplace.json   packages/claude-plugin を指す marketplace
```

| パッケージ      | 実行環境                          | 依存してよいもの               | 配布                                |
| --------------- | --------------------------------- | ------------------------------ | ----------------------------------- |
| `core`          | なし（DOM も Node.js も使わない） | なし                           | `kaiko` に同梱                      |
| `server`        | Node.js                           | `core`                         | `kaiko` に同梱                      |
| `web`           | ブラウザ（DOM）                   | `server` の API の型だけ       | ビルド成果物を `kaiko` に同梱       |
| `kaiko`         | Node.js                           | `server`、MCP の SDK           | npm に `kaiko` として公開           |
| `claude-plugin` | Claude Code の mod                | なし（MCP のツールの契約だけ） | marketplace から git でインストール |

- npm に公開するのは `kaiko` だけ。ほかのパッケージは workspace の中だけで使い、`kaiko` のビルドでバンドルする。
- 各パッケージの `tsconfig` で、使える型（`lib` と `types`）を実行環境に合わせる。`core` は DOM も Node.js の型も持たないので、実行環境への依存は型チェックで防げる。
- パッケージの間の依存は `package.json` に書いたものだけが解決できるので、依存の向きはパッケージの構造そのもので守られる。

### なぜパッケージで分けるか

- 層の境界は、実行環境と依存の本質的な違いにある。コアは実行環境を持たず、アプリサーバーと入口は Node.js、Web UI はブラウザ、mod は Claude Code で動く。境界をパッケージにすれば、使える型も依存も機械的に制限できる。
- mod と入口（CLI・MCP）を分けないのは、入口どうしの間には本質的な境界がないため。`kaiko mcp` は公開する `kaiko` のサブコマンドで、MCP の層を CLI なしで使うことはない。入口の中の cli と mcp の向き（cli → mcp）は lint で守る。
- 当初は、mod がプラグインのフォルダの中しか import できず、パッケージ名も解決できないことから、リポジトリ全体を1つのパッケージにし、層をディレクトリと lint で分けていた。これは配布先の制約で構造を決めた誤りで、mod がコアを使わなくなった時点で根拠がなくなった（[principles.md](../principles.md) の構造の原則）。

## 各層の責務

### domain（`packages/core/src/domain`）

外の世界を知らない、純粋なルールと値。

- 行の同一性: 追跡グラフ、誕生の割り当て、レビューキー（[line-identity.md](line-identity.md) の `LID-`）
- diff のモデル: ハンクや変更行の表現と解析
- レビュー状態: チェック状態という値と、それに対する純粋な操作
- コメント: 誕生による位置の記録、Outdated の判定。GitHub のレビューコメントとして投稿できるだけの情報（コミット、パス、行、新旧どちら側か）を持つ

### application（`packages/core/src/application`）

ユースケースと、外の世界との接点（ポート）の定義。

- ポート（`ports.ts`）
  - diff の取得元: `LocalRepository`（手元の git。将来は GitHub の PR などを足す）
  - コメントの送り先: `FeedbackSink`。コメントの集まりと送り方（入力欄に入れる / そのまま送る など）を受け取る。待ち行列、Claude のセッション、将来は GitHub などに差し替えられる
  - そのほか: `CommandRunner`、`Storage`、`Clock`
- 追跡グラフの構築、レビューのユースケース、送信用メッセージの組み立て

### アダプタ（`packages/core/src/adapters`）

ポートの実装のうち、外部のシステム（git、将来は GitHub）とやりとりするもの。`git/` は `CommandRunner` だけに依存して `git` を呼ぶので、実行環境に依存せずコアに置ける。

### アプリサーバー（`packages/server`）

Node.js で動く本体。コアとアダプタを組み立て、HTTP で Web UI と API を提供する。

- ポートの実装: `child_process` → `CommandRunner`、ファイル → `Storage`、待ち行列 → `FeedbackSink`
- HTTP: Web UI の配信、Web UI 向けの API（JSON）、変更の通知（Server-Sent Events）
- 入口（CLI・MCP）から使う操作: Web UI の URL、レビュー対象の切り替え、コメントの取得、待ち行列のフィードバックの受け取り、ターン終了の通知

### 入口（`packages/kaiko`）

- `src/mcp`: アプリサーバーの操作を MCP のツールとして見せるだけの薄い層。ツールの一覧と契約は [hosts.md](hosts.md)。Claude に固有の前提は入れない。
- `src/cli`: 実行ファイルの入口。`kaiko` はアプリサーバーを起動して既定のブラウザを開き、`kaiko mcp` はアプリサーバーと MCP の層を起動する。

### Web UI（`packages/web`）

ブラウザで動く UI。アプリサーバーの API だけを通じてデータをやりとりし、git やファイルには触れない。

### mod（`packages/claude-plugin`）

Claude Code 向けの任意のアダプタ。MCP のツールの契約だけを使う。役割は [hosts.md](hosts.md)。

## 依存の向き

```
kaiko（cli → mcp）──→ server ──→ core（adapters ──→ application ──→ domain）
web ──→ server の API の型（型だけ）
claude-plugin ──→（なし。MCP のツールの契約だけ）
```

- パッケージの間の向きは、`package.json` の依存で決まる。
- パッケージの中の向き（core の domain ← application ← adapters、kaiko の mcp ← cli）は、oxlint の `no-restricted-imports` で守る（`.oxlintrc.json` の overrides）。実際のアダプタを組み合わせて検証する e2e テスト（`*.e2e.spec.ts`）だけは対象外とする。
- `no-restricted-imports` は import の文字列にディレクトリ名が含まれるかで判定するため、core の中に `application`・`adapters` という名前のサブディレクトリを、kaiko の中に `cli` という名前のサブディレクトリを作らない。

## 安全性

アプリサーバーの HTTP は、git の実行や ref の書き込みをするため、次を守る。

- `127.0.0.1` だけで待ち受ける。
- 起動のたびにランダムなトークンを作り、Web UI の URL に含める。トークンのない要求は拒否する。
- `Host` ヘッダーが `127.0.0.1:<ポート>` であることを確かめる（DNS リバインディング対策）。

## テスト

[テストの原則](../principles.md#テストの原則) に従い、次のように分担する。テスト名には検証する ID を含める。

| 対象                | テスト                                                                             | 実行                 |
| ------------------- | ---------------------------------------------------------------------------------- | -------------------- |
| core の domain      | 公開関数と `LID-` の規則のユニットテスト                                           | vitest               |
| core の application | 一時的な git リポジトリを使った、機能要件の e2e テストと、公開関数のユニットテスト | vitest               |
| core の adapters    | 一時的な git リポジトリでのテスト                                                  | vitest               |
| server・kaiko       | 一時的な git リポジトリに対して実際に起動し、HTTP API と MCP のツールを確かめる    | vitest               |
| web                 | ブラウザで実際に描いて操作する e2e テスト。見た目も DOM を対象に確かめる           | Playwright（予定）   |
| claude-plugin       | `$.mcp.call` などを差し替えた、アダプタとしてのテスト                              | `claude plugin test` |

- vitest のテストは `*.spec.ts`、`claude plugin test` のテストは `*.test.tsx` とする。
- `claude plugin test` には Claude Code が必要なので、CI では実行しない。ローカルで実行する。

## 未決定事項

次は、実装に入る前に決める。

1. **実行環境**: Node.js（版の下限）か Bun か。`kaiko` のバンドラーもあわせて決める。
2. **Web UI のフレームワーク**: React、Preact、Solid、Svelte など。
3. **保存先と同時書き込み**: 保存先のファイルの場所（リポジトリの `.git/kaiko/` か、ユーザーの設定フォルダか）と、同じリポジトリの複数のセッションが同時に書き込むときの扱い。
4. **フィードバックの中継の方式**: 試作は1秒ごとの問い合わせ。応答を保留して届いたら返す方式（ロングポーリング）にすれば、即時に届き無駄な呼び出しもなくなる。mod の1回の処理にかけられる時間の上限を確かめる必要がある。
5. **アダプタ向けツールの見え方**: MCP のツールはエージェントにも見える。アダプタ向けのツールを、エージェントが誤って呼んでも害がないようにする方法。
6. **npm への公開の手順**: CI でのリリースの流れと、プラグインの版と npm の版を揃える方法。

## 拡張するとき

- Claude 以外の MCP クライアント: `npx kaiko mcp` を登録すれば使える。フィードバックを自動で届けたい場合は、そのクライアントの仕組みでアダプタを作る（mod と同じツールの契約を使う）。
- GitHub の PR をレビューする: diff の取得元のアダプタ（PR のコミットと diff の取得）と、コメントの送り先のアダプタ（レビューコメントの投稿）を足す。いったん連携しないことにした理由は [data-sources.md](data-sources.md)。
