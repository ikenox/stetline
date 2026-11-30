# アーキテクチャ

Claude desktop 以外の環境（VS Code 拡張、CLI、Chrome拡張など）でも同じ仕組みを動かせるように、ポートとアダプタの構成で、UI と実行環境に依存しない部分をコアに分離する（[ADR 0011](../adr/0011-ports-and-adapters.md)）。

## ディレクトリ構成

```
.claude-plugin/        プラグインのマニフェストと marketplace（リポジトリのルートがプラグイン）
hooks/                 mod の hooks module の入口（src/claude-mod を読み込む）
src/
  domain/              純粋なルールと値（コア）
  application/         ユースケースとポートの定義（コア）
  adapters/
    github/            GitHub から PR のデータを取るアダプタ
    git/               ローカルの git からデータを取るアダプタ
  claude-mod/          Claude desktop 用のホスト（UI と配線）
```

- リポジトリ全体を1つのパッケージとし、層はディレクトリで分ける。パッケージを分けても相対パスで import する以上は境界を守る効果がないため（境界は lint で守る）。別の環境向けに配布するなど、必要になったときにパッケージに分ける。
- リポジトリのルートをそのままプラグインにし、ビルドせずに相対パスで import する（[ADR 0012](../adr/0012-repository-root-as-plugin.md)）。

## 各層の責務

### domain（`src/domain`）

外の世界を知らない、純粋なルールと値。

- 行の同一性: 追跡グラフ、誕生の割り当て、レビューキー（[line-identity.md](line-identity.md) の `LID-`）
- diff のモデル: ハンクや変更行の表現と解析
- レビュー状態: チェック状態という値と、それに対する純粋な操作（行のトグル、範囲適用、ハンク一括、進捗の計算）
- コメント: 誕生による位置の記録、Outdated の判定

### application（`src/application`）

ユースケースと、外の世界との接点の定義。

- ポートの定義（コアが外に求めるインターフェース）
  - `CommandRunner`: コマンドを実行して出力を返す
  - `Storage`: キーと値の保存
  - `FeedbackSink`: フィードバックのメッセージを送る先
  - PR やローカルのデータ（コミット一覧、辺の diff、スナップショット、本家 Viewed）を取得・更新するポート
- ユースケース: PR やローカルのレビューを開く（データ取得 → 追跡グラフの構築 → 保存済みの状態の読み込み）、行をトグルして保存する、スナップショットを取る、本家 Viewed と同期する、コメントをまとめて送る
- 操作の流れに関わる方針の判断: 例えば「本家 Viewed を自動でオンにするのはユーザー操作の直後だけ」（REQ-VIEWED-AUTO-USER-ONLY）
- 送信用メッセージの組み立て（REQ-COMMENT-FORMAT）

### アダプタ（`src/adapters/github`, `src/adapters/git`）

application のポートを実装する。

- `CommandRunner` だけに依存して `gh` や `git` を呼ぶ。コマンドの実行方法はホストから渡されるので、Claude desktop の `$.process.run` でも Node.js の `child_process` でも同じコードが動く。

### ホスト（`src/claude-mod`）

Claude desktop に固有の部分だけを置く。

- UI: ペイン、`Client` での diff 描画、仮想スクロール、ホバーなどの見た目の状態（[mod.md](mod.md)）
- ポートの実装と配線: `$.process.run` → `CommandRunner`、`$.store` → `Storage`、`$.prompt.fill` / `$.prompt.submit` → `FeedbackSink`

## 依存の向き

```
claude-mod ──→ adapters/github, adapters/git ──→ application ──→ domain
     └───────────────────────────────────────────→ application
```

- domain はどこにも依存しない。
- application は domain にだけ依存する。
- アダプタは domain と application にだけ依存する。アダプタどうしは依存しない。
- ホストは domain・application・アダプタに依存する。
- 逆向きの import は oxlint の `no-restricted-imports` で禁止する（`.oxlintrc.json` の overrides）。

### lint の判定の制限

`no-restricted-imports` は、import の文字列にディレクトリ名が含まれるかで判定する（例: `src/domain` のファイルでは `**/application/**` を禁止）。そのため、各層の中に次の名前のサブディレクトリを作らない。作ると、同じ層の中の import が誤ってエラーになる。

- `application`、`adapters`、`claude-mod`、`git`、`github`

プロジェクトのルートからのパスで判定するには独自の lint ルール（oxlint の JS プラグイン）が必要になるが、そこまではしない。

## 実行時の依存

mod は実行時に npm パッケージを読めないため、`hooks/` と `src/` 以下の実行時のコードは次を守る（[ADR 0012](../adr/0012-repository-root-as-plugin.md)）。

- npm の実行時依存を持たない（`dependencies` を空にする。`devDependencies` は開発用なので構わない）。
- import はすべて相対パスで書き、拡張子は `.js` とする（例: `../domain/review-key.js`）。

## テスト

[テストの原則](../principles.md#テストの原則) に従い、次のように分担する。

- domain: 公開関数と `LID-` の規則をユニットテストで網羅する。
- application: ポートを偽物に差し替えて、機能要件（`REQ-`）の e2e テストを書く。ホストに依存しないので、別の環境のホストを作っても使い回せる。
- アダプタ: `CommandRunner` を偽物に差し替えて、コマンドの組み立てと出力の解析をユニットテストで確認する。
- claude-mod: `claude plugin test` で、UI とポートの配線を確認する。

## ほかの環境で動かすとき

- VS Code 拡張や CLI: UI（ホスト）とポートの実装だけを書けばよい。アダプタはそのまま使える。
- Chrome拡張: ブラウザからは `gh` や `git` を実行できないため、GitHub API を `fetch` で直接呼ぶアダプタが必要になる。そのときは HTTP 用のポートを application に足す。ローカルの変更のレビューは対象外になる。
