# mod の構成

## UI

- ペイン（`$.ui.open`）に、ファイル一覧と diff を表示する。
- diff 本体は `Client`（描画処理を自分で書ける領域）で描く。Shift+クリックの範囲選択に必要なマウス操作の修飾キーと、キー入力を受け取れる。
- シンタックスハイライトは `Code` 部品を使う。
- 描画できる要素数に上限（ノード数 2万・文字数 10万）があるので、表示範囲の行だけを描く（仮想スクロール）。
- コマンド（例 `/kaiko pr [番号]`、`/kaiko local`）でペインを開く。

## 技術スタック

- 言語は TypeScript に統一する（コア・mod とも。[ADR 0007](../adr/0007-typescript-only.md)）。
- コア（`packages/core`）は、DOM・Node.js・mod の `$` のいずれにも依存しない純粋な TypeScript で書く。git / GitHub とのやりとりは、呼び出し側から渡すインターフェース（例: 辺の diff を取得する関数）として受け取る。
- mod は TSX で書き、mod の実行環境（`$`）経由で `gh` / `git` を呼ぶ。UI は mod の要素（`Box`, `Text`, `Code`, `Client` など）で描く。
- テストはコアに集中させる（[line-identity.md](line-identity.md) の規則）。mod 側は `claude plugin test` で UI と連携部分を確認する。
- 開発ツールとそのルールは [firestore-repository](https://github.com/ikenox/firestore-repository) にならう（[ADR 0010](../adr/0010-tooling-follows-firestore-repository.md)）。
  - パッケージマネージャ: pnpm（workspace と catalog でバージョンを一元管理。`minimumReleaseAge` は 7 日）
  - リンター: oxlint（型情報を使うルールと型チェックを有効にする。`.oxlintrc.json`）
  - フォーマッタ: oxfmt（`.oxfmtrc.json`）
  - テスト: vitest（ワークスペースの各パッケージを project として実行）
  - スクリプト: `pnpm check`（lint と format の確認）、`pnpm fix`（自動修正）、`pnpm test`
  - CI: GitHub Actions で `pnpm check` と `pnpm test` を実行する

## コアの同梱（未決定）

mod は実行時に npm パッケージを読めず、プラグインのフォルダ内のファイルしか import できない。Claude Code は `.ts` / `.tsx` をそのまま読み込むので、mod 自身のコードにビルドは要らない。コアをプラグインに含める方法は次のどちらかで、まだ決めていない。

- **A. リポジトリのルートをプラグインにする**: mod の hooks module からコアのソースを相対パスで import する。ビルドは不要。コアが npm の実行時依存を持たず、import がすべて相対パスであることが条件。
- **B. mod のパッケージをプラグインにし、コアをバンドルして同梱する**: esbuild などでコアを1ファイルにまとめる。インストールは git リポジトリからなので、生成物をコミットし、ソースとずれないよう CI で確認する必要がある。

## 配布

- GitHub リポジトリに `.claude-plugin/marketplace.json` を置き、リポジトリ自体を marketplace にする。
- 利用者は次の1行でインストールできる。
  - ターミナル: `/plugin install kaiko --marketplace <owner>/<repo>`
  - Claude desktop: 入力欄の横の + → Plugins → Add marketplace に `<owner>/<repo>` → Add plugin
- リポジトリは monorepo とする。`packages/core` に追跡グラフ・レビューキーを置く。
