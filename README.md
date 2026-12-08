# Kaiko

diff を行単位でレビュー済みにしながら少しずつ消化していくための、ローカルで動くレビューアプリ。

開発中。要件・設計は [docs/](docs/README.md) を参照。

## 開発中に Claude Code から使う

このリポジトリを開いたセッションでは、[.claude/settings.json](.claude/settings.json) が次の2つを有効にする。

- `kaiko@kaiko` プラグイン: `/kaiko` でレビュー画面を開き、コメントをセッションに届ける。
- MCP サーバー `kaiko-dev`: 開いている作業ツリーのソースをそのまま動かす。開発中の変更を試すときに使う。

プラグインは、メインのチェックアウトをマーケットプレイスとして一度だけ登録しておく。

```sh
pnpm install
claude plugin marketplace add .
claude plugin install kaiko@kaiko
```

Web UI を変えるときは、作業ツリーで `pnpm dev:web` を動かしておく。保存するとビルドし直され、開いている画面が自動で再読み込みされる。

フォルダのマーケットプレイスから入れたプラグインは、コピーではなくそのフォルダ（`packages/claude-plugin`）から読まれ、依存もその `node_modules` から解決される。そのため `/kaiko` は、メインのチェックアウトで出しているブランチのコードで動く。変更したら `/reload-plugins` で読み直す。
