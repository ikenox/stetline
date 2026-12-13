# Kaiko

diff を行単位でレビュー済みにしながら少しずつ消化していくための、ローカルで動くレビューアプリ。

開発中。要件・設計は [docs/](docs/README.md) を参照。

## 開発

開発の手順（Kaiko で Kaiko をレビューしながら開発する流れ、テスト、各部分の動かし方）は [docs/development.md](docs/development.md)。

```sh
pnpm install
pnpm test    # 全テストを回す
pnpm check   # lint・フォーマット・要件とテストの対応
```

## Claude Code から使う

このリポジトリを開いたセッションでは、[.claude/settings.json](.claude/settings.json) が `kaiko@kaiko` プラグインを有効にする。`/kaiko` でレビュー画面を開き、コメントはセッションの入力欄に届く。

プラグインは、メインのチェックアウトをマーケットプレイスとして一度だけ登録しておく。

```sh
claude plugin marketplace add .
claude plugin install kaiko@kaiko
```

フォルダのマーケットプレイスから入れたプラグインは、コピーではなくそのフォルダ（`packages/claude-plugin`）から読まれ、依存もその `node_modules` から解決される。そのため `/kaiko` は、メインのチェックアウトに置いてあるコードで動き、作業ツリーでの変更は反映されない。メインのチェックアウトのコードが変わったら `/reload-plugins` で読み直す。Web UI は、アプリサーバーが起動するときに、ソースより古ければビルドし直される。
