# 機能要件

各要件には `REQ-` で始まる ID を振る（ID の規則は [docs/README.md](README.md)）。用語は [glossary.md](glossary.md) を参照。

## 目的

- diff を **行単位・任意範囲単位** でレビュー済みにできるようにし、差分が更新されたときは **変わった部分だけ** 未レビューに戻す。
- レビュー対象は、手元の git リポジトリの **ブランチの変更・コミット範囲・未コミットの変更**（Claude がセッションで書いた変更など）。GitHub とは、いったん連携しない（理由は [design/data-sources.md](design/data-sources.md)）。
- diff の行にコメントを付け、まとめて **Claude のセッションにフィードバック** できるようにする。
- 将来の展望（他のエージェント、GitHub の PR のレビューなど）は [vision.md](vision.md) を参照。要件はいま作る範囲だけを書く。

## 提供形態

- **REQ-FORM-PLUGIN**: Claude Code のプラグインとして配布し、Claude desktop の Code タブと Claude Code（ターミナル）の両方で動く。
- **REQ-FORM-CLI**: `npx kaiko` で単独のアプリとして起動し、エージェントがなくても使える。
- **REQ-FORM-MCP-STANDALONE**: 機能はすべてアプリサーバーと Web UI で完結し、`npx kaiko mcp` で Claude 以外の MCP クライアントからも mod なしで使える。mod は Claude Code 向けの任意のアダプタで、なくても Kaiko は動く（[design/architecture.md](design/architecture.md)）。
- **REQ-FORM-WEB-UI**: diff は Web UI に表示してレビューする。Claude desktop ではブラウザペイン、ターミナルでは普段のブラウザで開く（[design/architecture.md](design/architecture.md)）。
- **REQ-FORM-OWN-DIFF**: diff は GitHub などの画面から読み取らず、手元の git から取得して自前で描画する。どの行が追加・削除かは、git が計算する diff のとおりに表示する。利用者の git の設定には左右されない。
- **REQ-FORM-CORE**: UI にも実行環境にも依存しない部分（行の同一性の計算、レビュー状態の操作、コメントの位置と Outdated の判定、フィードバック用メッセージの組み立てなど）は、コアとして分離する。将来 Claude desktop 以外の環境でも同じ仕組みを動かせるようにするため（[design/architecture.md](design/architecture.md)）。

## 開き方とセッションとの紐づけ

- **REQ-OPEN-COMMAND**: Claude Code では、`/kaiko` で Web UI を開く。Claude desktop ではブラウザペイン、ターミナルでは普段のブラウザで開く。Claude のターンは使わない（mod）。
- **REQ-OPEN-TOOL**: どの MCP クライアントからも、MCP のツールで Web UI を開ける。ツールは URL を返し、求められればアプリサーバー自身が既定のブラウザで開く。
- **REQ-SESSION-BINDING**: Web UI は、それを開いたセッションに紐づく。Web UI から送るフィードバックは、そのセッションにだけ届く。同じリポジトリで複数のセッションを開いていても混ざらない。
- **REQ-SESSION-ENDED**: 紐づいたセッションが終わったら、Web UI はその旨を表示し、操作を受け付けない。
- **REQ-REFRESH-ON-TURN**: Claude のターンが終わったら、作業ツリーを表示している Web UI は自動で読み直す（REQ-REFRESH-MANUAL と同じ読み直し）。
- **REQ-REFRESH-MANUAL**: Web UI で表示を読み直せる。未コミットの変更のレビューは、表示（読み直し）した時点の作業ツリーを基準にする。表示した後に編集された行だけが、次に読み直したときに未レビューに戻る。内容が変わっていなければ、読み直しても何も記録しない。

## レビュー対象

| ID                        | 対象                                                                                | 表示 diff の O             | 表示 diff の T               |
| ------------------------- | ----------------------------------------------------------------------------------- | -------------------------- | ---------------------------- |
| REQ-TARGET-LOCAL-HEAD     | 未コミットの変更（HEAD との差分）                                                   | HEAD                       | 作業ツリーのスナップショット |
| REQ-TARGET-LOCAL-MAINLINE | ブランチの変更（mainline との差分。未コミットの変更を含む）                         | merge-base(mainline, HEAD) | 作業ツリーのスナップショット |
| REQ-TARGET-COMMITS        | コミット範囲（現在のブランチの、mainline から分かれた後のコミットの `from ..= to`） | 範囲の始点の1番目の親      | 範囲の終点                   |

- **REQ-TARGET-LOCAL-UNTRACKED**: 作業ツリーを表示するときは、追跡されていないファイル（`.gitignore` されていないもの）も含める（[design/line-identity.md](design/line-identity.md) のスナップショット）。
- **REQ-TARGET-LOCAL-READ-ONLY**: 利用者の index・ブランチ・タグ・作業ツリーを変更しない。リポジトリに書き込むのは、作業ツリーの状態を残すための `refs/kaiko/` の ref と、一時的な index（`.git/kaiko-index`）だけ。

## 行単位のレビュー済みチェック

- **REQ-LINE-TOGGLE**: 変更行ごとにレビュー済み / 未レビューを切り替えられる。
- **REQ-LINE-VISUAL**: レビュー済みの行は見た目で区別できる（薄く表示し、左端に緑のチェック印）。
- **REQ-LINE-UNTRACKABLE**: 行の同一性を git の履歴から決められない行は「追跡できない」とし、見た目で区別でき、チェックできない。推測で救わず、見ていない行がレビュー済みに見えることは決して起こさない。追跡できなくなるのは次の場合（[design/line-identity.md](design/line-identity.md) の「追跡できない行」）。
  - mainline の履歴が書き換えられ、base 側のコミットが一列に並ばない対象（全体）
  - git の出力が上限を超えて切り詰められたなど、必要な diff が得られないファイル
  - バイナリファイル
  - 内部の不変条件が破れた行（バグ。エラーとして表示する）

## 範囲選択

大きなハンクを細かくレビューするために、ハンクを分割するのではなく行範囲を選んでチェックする。操作は当面 Shift+クリックだけにする。

- **REQ-RANGE-ANCHOR**: 行をクリックするとトグルし、その行を起点として記憶する。
- **REQ-RANGE-SHIFT**: Shift+クリックで、起点から現在の行までの変更行を一括で同じ状態にする。状態はクリックした行の新しい状態に揃える。
- **REQ-RANGE-FILE-SCOPE**: 範囲はファイル内に限る。

## ハンク一括・ファイルの進捗

- **REQ-HUNK-TOGGLE**: ハンクヘッダ行に「ハンク全体をレビュー済み / 解除」の操作を置く。
- **REQ-FILE-PROGRESS**: ファイルヘッダに `3/5` のような「レビュー済み変更行数 / 全変更行数」を表示する。

## 差分更新時の挙動

[design/line-identity.md](design/line-identity.md) の定義から導かれる挙動（個別の特別扱いはしない）。

- **REQ-UPDATE-CHANGED**: 新しいコミットやローカルの編集でその行が書き換えられた・消されたら、その行は別の誕生を持つ行になり、未レビューに戻る。
- **REQ-UPDATE-UNCHANGED**: 触られていない行はレビュー済みのまま残る。行番号がずれただけではチェックは外れない。
- **REQ-UPDATE-SAME-CONTENT**: 行の同一性は内容ではなく git の履歴で決まる。一度消した行を同じ内容で書き直した場合も、別の行として未レビューに戻る。同じ内容の行が複数あっても取り違えない。
- **REQ-UPDATE-BASE-MERGE**: mainline（main など）をブランチにマージしても、ブランチ側の行のチェックは残る。
- **REQ-UPDATE-CONFLICT**: マージでコンフリクトを解消した箇所は、未レビューから始まり、チェックできる。
- **REQ-UPDATE-LOCAL-TO-COMMIT**: 未コミットの変更でレビューした行は、そのままコミットされてもチェック状態が引き継がれる（[design/line-identity.md](design/line-identity.md) の「観測からコミットへの辺」）。この引き継ぎは、レビューした端末でだけ起こる。
- **REQ-UPDATE-REWRITE**: rebase / force-push / squash / amend は救わない。その範囲の行はすべて未レビューに戻る（[design/line-identity.md](design/line-identity.md) の理由）。

## コミット範囲・レイアウトをまたいだ共有

- **REQ-SHARE-RANGE**: ブランチ全体の表示とコミット範囲の表示で、同じ変更はチェック状態を共有する。レビューキーが表示範囲に依存しないため自然にそうなる（[design/line-identity.md](design/line-identity.md) のレビューキー）。
- **REQ-SHARE-LAYOUT**: Unified 表示と Split 表示を切り替えられ、チェック状態は共有する。

## コメントとセッションへのフィードバック

- **REQ-COMMENT-RANGE**: 変更行・文脈行の任意の行範囲（ファイル内）にコメントを付けられる。
- **REQ-COMMENT-BATCH**: コメントはすぐには送らず、下書きとしてためておき、まとめて1つのメッセージで送る（GitHub の「Start a review → Submit review」と同じ流れ）。1件ずつ送ると、Claude がそのたびに作業を始めてしまうため。
- **REQ-COMMENT-FILL**: Claude Code では、送り方のデフォルトは、セッションの入力欄に下書きとして入れる（mod の `$.prompt.fill`）。ユーザーが確認・編集してから送る。
- **REQ-COMMENT-SUBMIT**: Claude Code では、そのまま送信してターンを始めることもできる（mod の `$.prompt.submit`）。
- **REQ-COMMENT-TOOL**: エージェントは、MCP のツールでコメントを読める。ユーザーが「レビューに対応して」と頼んだときや、mod のない環境で、エージェントの側から取りに行けるようにするため。
- **REQ-COMMENT-NO-ADAPTER**: フィードバックを自動で届けるアダプタ（mod）がつながっていないとき、Web UI はその旨と、エージェントにコメントを取りに行くよう頼む方法を表示する。
- **REQ-COMMENT-FORMAT**: メッセージには、コメントごとに次を含める。Claude がファイルを開かなくても、どこについての指摘かわかるようにする。
  - ファイルパス、行範囲（新しい側・古い側の行番号）、`+`/`-` の別
  - 該当コードの抜粋
  - コメント本文
  - 対象の状態（コミット SHA、またはローカルの作業ツリーであること）
- **REQ-COMMENT-ANCHOR**: コメントの位置は、その範囲の行の誕生で記録する（レビューキーと同じ、行の誕生による同一性）。新しいコミットや編集が来ても、その行が変わっていなければ、コメントは正しい行に付いたまま残る。
- **REQ-COMMENT-OUTDATED**: 範囲内の行が表示 diff の T から消えたら（書き換えられたら）、そのコメントは「Outdated」として表示する。GitHub のレビューコメントと同じ挙動。
- **REQ-COMMENT-SENT**: 送ったコメントは「送信済み」として残し、再送できる。

## リセットと保存

- **REQ-RESET**: 「この対象のチェックをすべてリセット」できる。
- **REQ-DATA-RETENTION**: 最後に使ってから 90 日を超えたデータ（チェック状態・コメント・作業ツリーの状態の記録と ref）は削除する。90 日以内に使ったものは残す。

## 対象外

- rebase / force-push / squash / amend 後のチェック状態の引き継ぎ
- mainline の履歴が書き換えられた対象（REQ-LINE-UNTRACKABLE）
- ローカルでの部分的なステージング（`git add -p` など）を意識した運用。スナップショットは常に作業ツリー全体
- ローカルでのブランチの切り替えをまたいだ引き継ぎ
- ハンクを任意の地点で分割する仕組み（行範囲の選択で任意の粒度をカバーでき、分割点という別の概念を持たずに済む）
- 範囲選択のドラッグ操作（当面は Shift+クリックで十分）
- GitHub との連携: PR の取得、本家 Viewed の同期、コメントの投稿・Approve（[design/data-sources.md](design/data-sources.md)）。他人の PR は `gh pr checkout` などで手元に持ってくればレビューできる
- 端末間の同期
