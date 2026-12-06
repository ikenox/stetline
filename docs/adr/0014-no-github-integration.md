# 0014. GitHub との連携をいったん外し、手元の git だけで動かす

- 日付: 2026-11-30
- 状態: 採用

## 背景

最初の実装では、GitHub の PR をレビュー対象にでき、`gh` 経由で次のことをしていた。

- PR 番号から base と head を調べ、コミット一覧・merge-base・祖先関係・diff を GitHub の API で取得する
- ファイル単位の「Viewed」を GitHub と双方向に同期する

これには次の問題があった。

- GitHub の API の制限: PR のコミット一覧は 250 件までしか返らず、大きすぎる diff は返らない
- PR を開くたびにコミットの数だけ API を呼ぶ
- `gh` のインストールと認証が要る
- PR のコミットを手元の git で扱うよう切り替える案も検討したが、フォークからの PR のリモートの特定や fetch など、ややこしい部分が増える

一方で Kaiko は、レビューコメントを GitHub に書かず Claude のセッションに送る作りで、github.com でのレビューの代わりにはならない。主な使い道は、Claude が手元で書いた変更を行単位で消化していくことである。PR の範囲を見ることは、ブランチの mainline との差分やコミット範囲で代わりができる。他人の PR も `gh pr checkout` などで手元に持ってくればレビューできる。

## 決定

GitHub との連携（PR の取得、本家 Viewed の同期）をいったん外す。レビュー対象は手元の git リポジトリだけとし、次の3つにする。

- 未コミットの変更（HEAD との差分）
- ブランチの変更（mainline との差分。未コミットの変更を含む）
- 現在のブランチのコミット範囲

## 理由

- 主な使い道にとって GitHub 連携の価値が小さく、制限と複雑さのほうが大きい。
- 依存（`gh`、ネットワーク、認証）がなくなり、diff の計算元も手元の git だけになるので、[設計原則](../principles.md) の「表示と追跡で同じ diff エンジンを使う」をより単純に満たせる。

## 結果

- 要件から REQ-TARGET-PR、REQ-TARGET-PR-RANGE、REQ-TARGET-PR-SELECT、REQ-VIEWED-* を廃止し、REQ-TARGET-COMMITS を加えた。廃止した ID は再利用しない。
- GitHub のアダプタを削除した。必要になったら、アダプタとして足し直せる（[design/architecture.md](../design/architecture.md)）。
- [ADR 0005](0005-claude-desktop-mod.md) の理由のうち、`gh` で認証を使い回せる点は当てはまらなくなった。
