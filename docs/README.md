# Kaiko ドキュメント

Kaiko は、diff を行単位でレビュー済みにしながら少しずつ消化していくための、ローカルで動くレビューアプリ（[vision.md](vision.md)）。

このディレクトリは、目標とする設計と、その理由を書く。設計ドキュメントや調査メモには、設計を詰める過程で作って試した実装（Claude desktop のペイン版、GitHub 連携、MCP サーバーと Web UI の試作）が出てくるが、それらは main には入っていない。

## 構成

| ファイル                                           | 内容                                                        | ID     |
| -------------------------------------------------- | ----------------------------------------------------------- | ------ |
| [vision.md](vision.md)                             | 展望。入口・diff の取得元・コメントの送り先をどう広げたいか | なし   |
| [principles.md](principles.md)                     | 設計とテストの原則。すべての判断に優先する                  | なし   |
| [glossary.md](glossary.md)                         | 用語                                                        | なし   |
| [requirements.md](requirements.md)                 | 機能要件（何を作るか）                                      | `REQ-` |
| [design/architecture.md](design/architecture.md)   | 全体の構成・パッケージ構成・依存の向き                      | なし   |
| [design/line-identity.md](design/line-identity.md) | 行の同一性とレビューキー（コアのアルゴリズム）              | なし   |
| [design/data-sources.md](design/data-sources.md)   | データ取得と保存                                            | なし   |
| [design/hosts.md](design/hosts.md)                 | 入口（CLI・MCP・mod）と Web UI の構成、開発と配布           | なし   |
| [research/](research/)                             | 調査メモ                                                    | なし   |

## ID の規則

ID は、機能要件（[requirements.md](requirements.md)）にだけ振る。利用者から見える約束で、実装を変えても変わらないものだけが ID を持つ。設計の内部の規則（[design/line-identity.md](design/line-identity.md) など）には振らず、名前で参照する。設計は見直しで分かれたりまとまったりするので、固定した ID が重荷になるため。

- 書式は `<接頭辞>-<意味を表す大文字の英単語をハイフンでつないだもの>`。例: `REQ-RANGE-SHIFT`。
- ID は一度振ったら変えない。章の並びや番号に依存させない。
- 要件を廃止したときは、ID を再利用しない。
- ドキュメント内でほかの項目を参照するときは、章番号ではなく ID で参照する。
- テストは、検証する ID をテスト名に含める。例: `test('REQ-RANGE-SHIFT: shift+click sets every line from the anchor', ...)`。これにより、`grep` で ID からテストを辿れる。テストの置き場所と実行方法は [design/architecture.md](design/architecture.md) のテストの節。
  - `REQ-` は e2e テストで検証する（パターン数が多い要件は、主要なケース以外をユニットテストで補ってよい。[テストの原則](principles.md#テストの原則)）。

## 書き方の規則

- ドキュメントには **今の状態** だけを書く。判断を変えたら、その場で書き換える。経緯は git の履歴に残る。
- 判断には、そのそばに **理由** と、検討して **採らなかった案** を短く添える。後から「なぜこうしないのか」と問われそうなものだけでよい。
- 判断の記録を別のファイル（ADR）には分けない。置き換えの連鎖をたどらないと今の状態がわからなくなるため。
- 残っている課題（未決定の事項、今は対応しないと決めたこと、後でやる作業）は、ドキュメントには書かず、GitHub の issue に立てる。ドキュメントは今の状態を書く場所で、課題の状態（未着手・議論中・完了）はドキュメントでは追えないため。決まったことや対応したことは、その結果をドキュメントに反映して issue を閉じる。
