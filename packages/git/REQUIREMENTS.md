# git の要件

手元の git リポジトリを、レビューの取得元にする。ID の規則は [docs/README.md](../../docs/README.md)。

- **REQ-GIT-DIFF**: diff は手元の git が計算したものを使う。利用者の git の設定（接頭辞、色、外部ツール、リネーム検出など）には左右されない。表示する diff と、行の同一性を決めるための diff は、同じ設定で計算する。
- **REQ-GIT-RENAME**: 移動・改名したファイルは、git が検出したとおり移動として表示し、ファイル全体の削除と追加にはしない。変わった行だけが変更行になる。
- **REQ-GIT-ATTRIBUTES**: ファイルの属性（`linguist-generated` など）は、作業ツリーの `.gitattributes` ではなく、その状態（コミットや作業ツリーのスナップショット）の tree にある `.gitattributes` から読む。サブディレクトリの `.gitattributes` も、git と同じ規則で効く。
- **REQ-GIT-MAINLINE**: mainline（base の既定値）は、git の設定 `kaiko.mainline` があればそれ、なければリモートの既定のブランチ（`refs/remotes/origin/HEAD`）とする。どちらもなければ推測せず、設定方法を示してエラーにする。`kaiko.mainline` の名前が複数の ref に当たるときも、推測せずにエラーにする。
- **REQ-GIT-UNTRACKED**: 作業ツリーの状態には、追跡されていないファイル（`.gitignore` されていないもの）も含める。
- **REQ-GIT-READ-ONLY**: 利用者の index・ブランチ・タグ・作業ツリーを変更しない。リポジトリに書き込むのは、作業ツリーの状態を残すための `refs/kaiko/` の ref と、一時的な index（`.git/kaiko-index`）だけ。
