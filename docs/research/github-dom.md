# GitHub の diff 画面の DOM 調査結果（2026-11 時点の新 UI）

今の構成（[design/architecture.md](../design/architecture.md)）では使わない。Chrome拡張版を作る場合の参考として残す。

| 対象                         | セレクタ・属性                                                                                  |
| ---------------------------- | ----------------------------------------------------------------------------------------------- |
| ファイルごとの diff テーブル | `table[aria-label^="Diff for: "]`（aria-label からファイルパスを取得）                          |
| ファイルのまとまり           | `div[class*="diffEntry"]`                                                                       |
| ファイル名見出し             | テーブルを囲む `[role=region]` の `aria-labelledby` が指す `h3`                                 |
| 本文セル                     | `td[data-diff-cell="text"]`（`data-diff-side` = `left` / `right`、`data-line-number` = 行番号） |
| 行種別                       | 本文セル内の `code[data-diff-type]` = `addition` / `deletion`（文脈行は属性なし）               |
| 行の内容                     | `[data-diff-text-inner]` の textContent（`+`/`-` マーカーは別要素なので含まれない）             |
| ハンクヘッダ                 | `td[data-diff-cell="hunk"]`                                                                     |
| 行番号セル                   | `td[data-diff-cell="line-number"]`                                                              |
| 本家 Viewed ボタン           | `button[data-telemetry-action="pull_requests.diff.toggle_viewed"]`（状態は `aria-pressed`）     |

- クラス名はハッシュ付き（`diffEntry__xxxx`）なので前方一致でのみ使う。
- GitHub の diff は React で描画されているため、React が管理する要素の中に子要素を差し込まず、独自の `data-*` 属性と CSS、および `document.body` 直下のフローティング要素で UI を作る。
