# 0005. 提供形態を Claude desktop の mod とする

- 日付: 2026-11-29
- 状態: 採用（GitHub との連携は [ADR 0014](0014-no-github-integration.md) で見送った。ペインに diff を表示する部分は [ADR 0015](0015-web-ui-served-by-plugin-mcp-server.md) で置き換え）

## 背景

当初は、github.com の PR 画面に行単位のチェックを追加する Chrome拡張（または userscript）として作る予定だった。

## 決定

Claude desktop の mod として作り、Claude desktop のペインに diff を表示してレビューする。

## 理由

- diff の行にコメントを付けて、Claude のセッションにフィードバックする機能を入れたい。mod ならセッションにメッセージを送る API（`$.prompt.fill` / `$.prompt.submit`）がある。
- diff を git / GitHub API から取得して自前で描くので、GitHub の画面の DOM に依存せず、画面改修で壊れない。
- `gh` を使えば、ユーザーの既存の認証をそのまま使える。

## 結果

- コメントや Approve は github.com で行う必要がある（GitHub への投稿機能は作らない）。
- diff ビューアを自作する必要がある。
- Chrome拡張版を作る場合の調査結果は [research/github-dom.md](../research/github-dom.md) に残す。
