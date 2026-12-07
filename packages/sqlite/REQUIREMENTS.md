# sqlite の要件

レビューの状態を SQLite のデータベースに保存する。ID の規則は [docs/README.md](../../docs/README.md)。

- **REQ-SQLITE-CONCURRENT**: 同じデータベースを複数のセッション（プロセス）が同時に使っても、互いの更新が失われない。
- **REQ-SQLITE-PERSIST**: 保存した状態は、プロセスを終えて開き直しても残る。
- **REQ-SQLITE-COMPATIBLE**: 版の違う Kaiko が同じデータベースを使っても、互いのデータを壊さず、どちらも動く。
