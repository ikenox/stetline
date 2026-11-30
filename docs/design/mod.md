# mod の構成

Claude desktop 用のホスト（`src/claude-mod`）と、開発・配布の構成。全体の層の分け方は [architecture.md](architecture.md) を参照。

## UI

- ペイン（`$.ui.open`）に、ファイル一覧と diff を表示する。
- diff 本体は `Client`（描画処理を自分で書ける領域）で描く。Shift+クリックの範囲選択に必要なマウス操作の修飾キーと、キー入力を受け取れる。
- シンタックスハイライトは `Code` 部品を使う。
- 描画できる要素数に上限（ノード数 2万・文字数 10万）があるので、表示範囲の行だけを描く（仮想スクロール）。
- コマンド（例 `/kaiko pr [番号]`、`/kaiko local`）でペインを開く。

## 技術スタック

- 言語は TypeScript に統一する（コア・mod とも。[ADR 0007](../adr/0007-typescript-only.md)）。
- コア（`src/domain` と `src/application`）は、DOM・Node.js・mod の `$` のいずれにも依存しない純粋な TypeScript で書く。外の世界とのやりとりはポート経由にする（[architecture.md](architecture.md)）。
- mod は TSX で書く。`$.process.run` などをポートの実装としてコアに渡し、UI は mod の要素（`Box`, `Text`, `Code`, `Client` など）で描く。
- テストの分担は [architecture.md](architecture.md) のテストの節。mod 側は `claude plugin test` で UI とポートの配線を確認する。
- 開発ツールとそのルールは [firestore-repository](https://github.com/ikenox/firestore-repository) にならう（[ADR 0010](../adr/0010-tooling-follows-firestore-repository.md)）。
  - パッケージマネージャ: pnpm（workspace と catalog でバージョンを一元管理。`minimumReleaseAge` は 7 日）
  - リンター: oxlint（型情報を使うルールと型チェックを有効にする。`.oxlintrc.json`）
  - フォーマッタ: oxfmt（`.oxfmtrc.json`）
  - テスト: vitest
  - スクリプト: `pnpm check`（lint と format の確認）、`pnpm fix`（自動修正）、`pnpm test`
  - CI: GitHub Actions で `pnpm check` と `pnpm test` を実行する

## プラグインの構成

- リポジトリのルートをそのままプラグインにする。ルートに `.claude-plugin/plugin.json` と `hooks/hooks.json` を置き、`hooks/` の hooks module から `src/` 以下のソースを相対パスで import する。ビルドはしない（[ADR 0012](../adr/0012-repository-root-as-plugin.md)）。
- 実行時のコードは npm の実行時依存を持たず、import をすべて相対パス（拡張子 `.js`）で書く。

## 配布

- リポジトリのルートに `.claude-plugin/marketplace.json` を置き、リポジトリ自体を marketplace にする。
- 利用者は次の1行でインストールできる。
  - ターミナル: `/plugin install kaiko --marketplace <owner>/<repo>`
  - Claude desktop: 入力欄の横の + → Plugins → Add marketplace に `<owner>/<repo>` → Add plugin
