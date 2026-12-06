# 0010. 開発ツールとそのルールは firestore-repository にならう

- 日付: 2026-11-29
- 状態: 採用

## 決定

パッケージマネージャ・リンター・フォーマッタ・テストランナーとそのルールは、[ikenox/firestore-repository](https://github.com/ikenox/firestore-repository) にならう。pnpm、oxlint、oxfmt、vitest を使う。

## 結果

- 設定ファイル（`.oxlintrc.json`、`.oxfmtrc.json`、`.npmrc`、エディタ設定など）は同リポジトリから持ってくる。
- kaiko の実行環境に DOM がないため、`tsconfig.base.json` の `lib` から `DOM` は外す。
- 詳細は [design/hosts.md](../design/hosts.md) の技術スタックの節。
