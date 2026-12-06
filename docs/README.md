# Kaiko ドキュメント

Kaiko は、diff を行単位でレビュー済みにしながら少しずつ消化していくための、ローカルで動くレビューアプリ（[vision.md](vision.md)）。

このディレクトリは、目標とする設計と、そこに至った判断を書く。ADR や調査メモには、設計を詰める過程で作って試した実装（Claude desktop のペイン版、GitHub 連携、MCP サーバーと Web UI の試作）が出てくるが、それらはまだ main に入っていない。

## 構成

| ファイル                                           | 内容                                                        | ID     |
| -------------------------------------------------- | ----------------------------------------------------------- | ------ |
| [vision.md](vision.md)                             | 展望。入口・diff の取得元・コメントの送り先をどう広げたいか | なし   |
| [principles.md](principles.md)                     | 設計とテストの原則。すべての判断に優先する                  | なし   |
| [glossary.md](glossary.md)                         | 用語                                                        | なし   |
| [requirements.md](requirements.md)                 | 機能要件（何を作るか）                                      | `REQ-` |
| [design/architecture.md](design/architecture.md)   | 層の分け方・ディレクトリ構成・依存の向き                    | なし   |
| [design/line-identity.md](design/line-identity.md) | 行の同一性とレビューキー（コアのアルゴリズム）              | `LID-` |
| [design/data-sources.md](design/data-sources.md)   | データ取得と保存                                            | なし   |
| [design/hosts.md](design/hosts.md)                 | 入口（CLI・MCP・mod）と Web UI の構成、開発と配布           | なし   |
| [adr/](adr/)                                       | 設計判断の記録（なぜそうしたか）                            | 連番   |
| [issues.md](issues.md)                             | 今は対応しないと決めた課題と、見直すきっかけ                | なし   |
| [research/](research/)                             | 調査メモ                                                    | なし   |

## ID の規則

ID は、テストで検証する単位（機能要件と、コアの規則・不変条件）にだけ振る。

- 書式は `<接頭辞>-<意味を表す大文字の英単語をハイフンでつないだもの>`。例: `REQ-RANGE-SHIFT`、`LID-BIRTH-INHERIT`。
- ID は一度振ったら変えない。章の並びや番号に依存させない。
- 要件や規則を廃止したときは、ID を再利用しない。
- ドキュメント内でほかの項目を参照するときは、章番号ではなく ID で参照する。
- テストは、検証する ID をテスト名に含める。例: `test('LID-BIRTH-INHERIT: マージコミットでは1番目の親から先に受け継ぐ', ...)`。これにより、`grep` で ID からテストを辿れる。テストの置き場所と実行方法は [design/architecture.md](design/architecture.md) のテストの節。
  - `REQ-` は e2e テスト（パターン数が多い要件は、主要なケース以外をユニットテストで補ってよい）、`LID-` はユニットテストで検証する（[テストの原則](principles.md#テストの原則)）。

## ADR の規則

- 1件の判断を1ファイルに書き、ファイル名は `NNNN-<内容を表す英語>.md` とする。
- 書いた ADR は書き換えない。判断を変えるときは新しい ADR を書き、古い ADR の状態を「〇〇で置き換え」に更新する。
