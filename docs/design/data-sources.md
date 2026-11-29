# データ取得と保存

## PR

- `gh` コマンド（`$.process.run`）経由で GitHub API を呼ぶ。ユーザーの `gh auth login` の認証をそのまま使うので、トークンの登録は不要。
  - PR のコミット一覧（親を含む）: `GET /repos/{owner}/{repo}/pulls/{number}/commits`
  - All commits の O（merge-base）: `GET /repos/{owner}/{repo}/compare/{base}...{head}` の `merge_base_commit`
  - 表示 diff: `compare/{O}...{T}`
  - 各辺の diff: `compare/{親}...{子}`。親が子の祖先なので、三点比較は二点比較と一致する。表示と同じ diff エンジンを使うことになる（[設計原則](../principles.md)）。
  - base 側ノードの祖先関係: compare の `status`（`ahead` / `behind` / `identical` / `diverged`）。`diverged` があれば LID-GRAPH-PRECONDITION を満たさない。
  - リネーム: compare のファイル情報の `previous_filename` に従う。git はリネームを記録しないので、GitHub の判定に揃える（[設計原則](../principles.md)）。
  - 本家 Viewed: GraphQL（`gh api graphql`）。
- LID-OBSERVED-COMMIT-EDGE の辺のように、ローカルにしかない状態との diff は、ローカルの git で計算する。

## ローカル

- ローカルの git（`$.process.run`）で取得する。
  - 表示 diff・各辺の diff: `git diff`
  - スナップショット: LID-SNAPSHOT-CREATE
- diff の設定（リネーム検出・空白の扱いなど）は、表示 diff と辺の diff で必ず同じにする。

## キャッシュ

- 辺の diff は、両端の状態 ID の組で不変なので、永続キャッシュする（`$.store`）。
- 必要な辺はすべて常に取得する（失敗をきっかけに追加で取りに行く、という分岐はしない。[ADR 0003](../adr/0003-no-ad-hoc-rules.md)）。

## 保存

- `$.store` に保存する（端末内のみ。同期はしない）。
- チェック状態: 対象ごとに `{ reviewed: { <レビューキー>: 1 }, touchedAt }`
  - PR: `pr:<owner>/<repo>/<number>`
  - ローカル: `local:<リポジトリのパス>`
- コメント: 対象ごとに、位置（行の誕生の範囲）・本文・状態（下書き / 送信済み）
- スナップショットの記録: 観測の順序、ID、ref 名
- 最後に開いてから 90 日を超えた対象のデータは削除する。辺のキャッシュとスナップショットの ref も同じ期間で掃除する（[ADR 0009](../adr/0009-retention-90-days.md)）。
