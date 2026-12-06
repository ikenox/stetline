# 0013. ホストのコードは hooks/ に置き、import は拡張子なしで書く

- 日付: 2026-11-30
- 状態: 採用（ホストのコードを `hooks/` に置く部分は [ADR 0015](0015-web-ui-served-by-plugin-mcp-server.md) で置き換え）

## 背景

実装の段階で、mod の仕組みについて次のことがわかった。

- `claude plugin validate` は、hooks module 自身が `register` を定義することを求め、ほかのファイルからの再エクスポート（`export { register } from '...'`）を拒否する。そのため、[ADR 0011](0011-ports-and-adapters.md) で `src/claude-mod/` としたホストのコードを、`hooks/` の hooks module から読み込むだけの構成にはできない。
- `$` は、受け取ったフックの外へ渡したり代入したりすると検証で拒否される。
- mod の実行環境で、拡張子なしの相対 import（`./x`）が `.ts` を読み込むことは、公式の mod で確かめられている。`.js` を付けた import が `.ts` を読み込むかは確かめられていない。[ADR 0012](0012-repository-root-as-plugin.md) では拡張子 `.js` で書くとしていた。

## 決定

- ホストのコード（hooks module、diff を描く `Client` のモジュール、表示用の純粋な関数）は `hooks/` に置く。`src/claude-mod/` は作らない。
- 依存の向きの lint では、`claude-mod` の代わりに `hooks` を禁止する。
- import はすべて相対パスで、拡張子を付けずに書く。TypeScript は `moduleResolution: "Bundler"` で解決する。
- `$` は各フックの中だけで使い、ポートには `$` の呼び出しを包んだ関数を渡す。

## 理由

いずれも mod の実行環境と検証が求める形であり、ほかに選べる形がない。

## 結果

- ADR 0011 のディレクトリ構成のうちホストの場所と、ADR 0012 の import の拡張子は、この ADR で置き換える。
- 詳細は [design/architecture.md](../design/architecture.md)。
