# Kaiko

diff を行単位でレビュー済みにしながら少しずつ消化していくための、ローカルで動くレビューアプリ。

開発中。要件・設計は [docs/](docs/README.md) を参照。

## 開発

変更を試すときは、作業ツリーで次の2つを動かしておく。

```sh
pnpm dev      # アプリサーバーを起動し、URL を出す。サーバーのコードを変えると起動し直す
pnpm dev:web  # Web UI をビルドし直す。開いている画面は自動で再読み込みされる
```

サーバーが起動し直すと URL（ポートとトークン）が変わるので、出し直された URL を開く。

## Claude Code から使う

このリポジトリを開いたセッションでは、[.claude/settings.json](.claude/settings.json) が `kaiko@kaiko` プラグインを有効にする。`/kaiko` でレビュー画面を開き、コメントはセッションの入力欄に届く。

プラグインは、メインのチェックアウトをマーケットプレイスとして一度だけ登録しておく。

```sh
pnpm install
claude plugin marketplace add .
claude plugin install kaiko@kaiko
```

フォルダのマーケットプレイスから入れたプラグインは、コピーではなくそのフォルダ（`packages/claude-plugin`）から読まれ、依存もその `node_modules` から解決される。そのため `/kaiko` は、メインのチェックアウトに置いてあるコードで動く。作業ツリーでの変更は `/kaiko` には反映されないので、`pnpm dev` で試す。mod を変えたら `/reload-plugins` で読み直す。
