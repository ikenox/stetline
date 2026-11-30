# 機能要件

各要件には `REQ-` で始まる ID を振る（ID の規則は [docs/README.md](README.md)）。用語は [glossary.md](glossary.md) を参照。

## 目的

- diff を **行単位・任意範囲単位** でレビュー済みにできるようにし、差分が更新されたときは **変わった部分だけ** 未レビューに戻す。
- レビュー対象は **GitHub の PR** と **ローカルの未コミットの変更**（Claude がセッションで書いた変更など）の両方。
- diff の行にコメントを付け、まとめて **Claude のセッションにフィードバック** できるようにする。

## 提供形態

- **REQ-FORM-MOD**: Claude desktop の mod として作り、Claude desktop のペインに diff を表示してレビューする（[ADR 0005](adr/0005-claude-desktop-mod.md)）。
- **REQ-FORM-OWN-DIFF**: diff は GitHub の画面から読み取らず、git / GitHub API から取得して自前で描画する。GitHub の画面改修の影響を受けない。
- **REQ-FORM-CORE**: UI にも実行環境にも依存しない部分（行の同一性の計算、レビュー状態の操作、コメントの位置と Outdated の判定、本家 Viewed との連動の判定、フィードバック用メッセージの組み立てなど）は、コアとして分離する。将来 Claude desktop 以外の環境でも同じ仕組みを動かせるようにするため（[design/architecture.md](design/architecture.md)、[ADR 0011](adr/0011-ports-and-adapters.md)）。

## レビュー対象

| ID                        | 対象                          | 表示 diff の O             | 表示 diff の T               |
| ------------------------- | ----------------------------- | -------------------------- | ---------------------------- |
| REQ-TARGET-PR             | PR（All commits）             | GitHub が返す merge-base   | PR の head                   |
| REQ-TARGET-PR-RANGE       | PR（コミット範囲）            | 範囲の始点の親             | 範囲の終点                   |
| REQ-TARGET-LOCAL-HEAD     | ローカル（HEAD との差分）     | HEAD                       | 作業ツリーのスナップショット |
| REQ-TARGET-LOCAL-MAINLINE | ローカル（mainline との差分） | merge-base(mainline, HEAD) | 作業ツリーのスナップショット |

- **REQ-TARGET-PR-SELECT**: PR は、現在のブランチに紐づく PR を自動で選ぶか、番号を指定して開く。
- **REQ-TARGET-LOCAL-UNTRACKED**: ローカルでは、追跡されていないファイル（`.gitignore` されていないもの）も含める（[ADR 0006](adr/0006-local-changes-from-the-start.md)）。

## 行単位のレビュー済みチェック

- **REQ-LINE-TOGGLE**: 変更行ごとにレビュー済み / 未レビューを切り替えられる。
- **REQ-LINE-VISUAL**: レビュー済みの行は見た目で区別できる（薄く表示し、左端に緑のライン）。
- **REQ-LINE-UNTRACKABLE**: 追跡できない行は見た目で区別でき、チェックできない（LID-UNTRACKABLE）。

## 範囲選択

[ADR 0008](adr/0008-shift-click-range-selection.md) を参照。

- **REQ-RANGE-ANCHOR**: 行をクリックするとトグルし、その行を起点として記憶する。
- **REQ-RANGE-SHIFT**: Shift+クリックで、起点から現在の行までの変更行を一括で同じ状態にする。状態はクリックした行の新しい状態に揃える。
- **REQ-RANGE-FILE-SCOPE**: 範囲はファイル内に限る。

## ハンク一括・ファイルの進捗

- **REQ-HUNK-TOGGLE**: ハンクヘッダ行に「ハンク全体をレビュー済み / 解除」の操作を置く。
- **REQ-FILE-PROGRESS**: ファイルヘッダに `3/5` のような「レビュー済み変更行数 / 全変更行数」を表示する。

## 本家 Viewed との連動（PR のみ、双方向）

GitHub GraphQL API の `markFileAsViewed` / `unmarkFileAsViewed` と、PR のファイルの `viewerViewedState` を使う。

- **REQ-VIEWED-ON**: ペインでファイルの Viewed をオンにすると、そのファイルの全変更行をレビュー済みにし、本家 Viewed もオンにする。
- **REQ-VIEWED-AUTO**: ユーザー操作で全変更行がレビュー済みになったら、本家 Viewed を自動でオンにする。
- **REQ-VIEWED-AUTO-USER-ONLY**: 自動でオンにするのはユーザー操作の直後だけ。PR を開いただけでは変更しない。
- **REQ-VIEWED-AUTO-UNTRACKABLE**: 追跡できない行が残っている場合は自動でオンにしない。
- **REQ-VIEWED-OFF**: ペインでファイルの Viewed をオフにすると、本家 Viewed をオフにする。行のチェックは消さない（誤操作対策）。
- **REQ-VIEWED-REMOTE**: PR を開いたときに本家 Viewed がオン（github.com や他の端末で付けた）なら、そのファイルの現在の全変更行をレビュー済みとして扱う。
- **REQ-VIEWED-RANGE**: 本家 Viewed は PR の head に対する状態なので、コミット範囲の表示では連動しない。

## 差分更新時の挙動

[design/line-identity.md](design/line-identity.md) の定義から導かれる挙動（個別の特別扱いはしない）。

- **REQ-UPDATE-CHANGED**: 新しいコミットやローカルの編集でその行が書き換えられた・消されたら、その行は別の誕生を持つ行になり、未レビューに戻る。
- **REQ-UPDATE-UNCHANGED**: 触られていない行はレビュー済みのまま残る。行番号がずれただけではチェックは外れない。
- **REQ-UPDATE-BASE-MERGE**: base ブランチ（main など）をマージしても、PR 側の行のチェックは残る。
- **REQ-UPDATE-CONFLICT**: マージでコンフリクトを解消した箇所は、未レビューから始まり、チェックできる。
- **REQ-UPDATE-LOCAL-TO-COMMIT**: ローカルでレビューした変更がそのままコミットされ、PR になっても、チェック状態は引き継がれる（LID-OBSERVED-COMMIT-EDGE）。
- **REQ-UPDATE-REWRITE**: rebase / force-push / squash / amend は救わない。その範囲の行はすべて未レビューに戻る（[ADR 0002](adr/0002-no-history-rewrite-support.md)）。

## コミット範囲・レイアウトをまたいだ共有

- **REQ-SHARE-RANGE**: 「All commits」と特定コミット（範囲）の表示で、同じ変更はチェック状態を共有する。レビューキーが表示範囲に依存しないため自然にそうなる（LID-REVIEW-KEY）。
- **REQ-SHARE-LAYOUT**: Unified 表示と Split 表示を切り替えられ、チェック状態は共有する。

## コメントとセッションへのフィードバック

- **REQ-COMMENT-RANGE**: 変更行・文脈行の任意の行範囲（ファイル内）にコメントを付けられる。
- **REQ-COMMENT-BATCH**: コメントはすぐには送らず、下書きとしてためておき、まとめて1つのメッセージで送る（GitHub の「Start a review → Submit review」と同じ流れ）。1件ずつ送ると、Claude がそのたびに作業を始めてしまうため。
- **REQ-COMMENT-FILL**: 送り方のデフォルトは、`$.prompt.fill` で入力欄に下書きとして入れる。ユーザーが確認・編集してから送る。
- **REQ-COMMENT-SUBMIT**: `$.prompt.submit` でそのまま送信してターンを始めることもできる。
- **REQ-COMMENT-FORMAT**: メッセージには、コメントごとに次を含める。Claude がファイルを開かなくても、どこについての指摘かわかるようにする。
  - ファイルパス、行範囲（新しい側・古い側の行番号）、`+`/`-` の別
  - 該当コードの抜粋
  - コメント本文
  - 対象の状態（コミット SHA、またはローカルの作業ツリーであること）
- **REQ-COMMENT-ANCHOR**: コメントの位置は、その範囲の行の誕生で記録する（LID-REVIEW-KEY と同じ同一性）。新しいコミットや編集が来ても、その行が変わっていなければ、コメントは正しい行に付いたまま残る。
- **REQ-COMMENT-OUTDATED**: 範囲内の行が表示 diff の T から消えたら（書き換えられたら）、そのコメントは「Outdated」として表示する。GitHub のレビューコメントと同じ挙動。
- **REQ-COMMENT-SENT**: 送ったコメントは「送信済み」として残し、再送できる。

## リセット

- **REQ-RESET**: 「この対象（PR / ローカル）のチェックをすべてリセット」できる。

## 対象外

- rebase / force-push / squash / amend 後のチェック状態の引き継ぎ（PR・ローカルとも）
- base ブランチの履歴が書き換えられた対象（LID-GRAPH-PRECONDITION）
- ローカルでの部分的なステージング（`git add -p` など）を意識した運用。スナップショットは常に作業ツリー全体
- ローカルでのブランチの切り替えをまたいだ引き継ぎ
- ハンクを任意の地点で分割する仕組み（範囲選択で代替する。[ADR 0008](adr/0008-shift-click-range-selection.md)）
- 範囲選択のドラッグ操作（当面。[ADR 0008](adr/0008-shift-click-range-selection.md)）
- GitHub へのコメント投稿・Approve
- GitHub Enterprise Server
- 端末間の同期
