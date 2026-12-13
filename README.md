# Kaiko

diff を行単位でレビュー済みにしながら少しずつ消化していくための、ローカルで動くレビューアプリ。

開発中。要件・設計は [docs/](docs/README.md) を参照。

## 開発

```sh
pnpm install
pnpm test    # 全テストを回す
pnpm check   # lint・フォーマット・要件とテストの対応
```

### Web UI とアプリサーバー

作業ツリーで `pnpm dev` を動かしておく。出てきた URL を開けば、あとは保存するだけで反映される。

```sh
pnpm dev
```

- Web UI（`packages/web`）は、アプリサーバーが Vite でソースから配信する（`--dev`）。保存すると開いている画面に HMR で反映される。
- アプリサーバーなど（`packages/server` ほか）は、保存すると自動で起動し直す。起動し直すと URL（ポートとトークン）が変わるので、出し直された URL を開く。

`--dev` なしでは、アプリサーバーはビルドした Web UI（`packages/web/dist`）を配信する。ソースのほうが新しければ、起動するときにビルドし直す。

### MCP サーバー

MCP サーバー（`packages/cli/src/cli.ts mcp`）は標準入出力で話すので、手で起動するだけでは試せない。

- テスト: [packages/mcp/acceptance-test/mcp.test.ts](packages/mcp/acceptance-test/mcp.test.ts) が MCP のクライアントからツールを呼ぶ。ツールを変えるときはここにテストを足して `pnpm vitest packages/mcp` で回す。MCP サーバーの中身は `packages/mcp`、`kaiko mcp` で標準入出力につなぐのは `packages/cli`。
- 手で呼ぶ: MCP Inspector の画面からツールを呼べる。
  ```sh
  npx @modelcontextprotocol/inspector node_modules/.bin/tsx packages/cli/src/cli.ts mcp
  ```

`tsx watch` では動かせない。tsx は標準入力の改行で起動し直し、ログを標準出力に出すため、MCP の通信が壊れる。変更は MCP サーバーを起動し直して反映する。

### Claude Code のプラグイン（`/kaiko`）

プラグイン（`packages/claude-plugin`）は、mod（`hooks/register.ts`）と、CLI を `kaiko mcp --dev` で起動する `.mcp.json` でできている。リポジトリの中のプラグインはソースを動かすので、いつも `--dev`（Web UI は Vite で配信）で起動する。

プラグインのテストは `pnpm test:plugin`（`claude plugin test`）で回す。

### 作業ツリーの kaiko で動かす（`/kaiko-dev attach`）

何もしなければ、セッションで動くのはインストールした `kaiko`（ローカルのマーケットプレイスなら、メインのチェックアウトのコード）。書いている Kaiko を試すときは、開発用のプラグイン `kaiko-dev`（`packages/claude-plugin-dev`）を使う。

```sh
claude plugin install kaiko-dev@kaiko
```

- `/kaiko-dev attach`: 次のターンから、このセッションで動く `kaiko` を、セッションの作業ツリーの `packages/claude-plugin` に替える。mod も MCP サーバーも、その作業ツリーのソースで動く。そのあと `/kaiko` で Web UI を開く。
- `/kaiko-dev detach`: インストールした `kaiko` に戻す。
- `/kaiko-dev`: このセッションで、どの `kaiko` が動いているかを表示する。

切り替えたあと:

- mod は、保存すると読み直される。Web UI は、保存すると HMR で反映される。
- アプリサーバー（`packages/server` とそれが使うパッケージ）は、保存すると同じプロセスのまま読み直され、同じ URL で起動し直す。開いている画面は新しいサーバーで読み直される。
- MCP のツールの契約と処理（`packages/mcp` の `tools.ts`、`tool-handlers.ts`）も、保存すると読み直される。ツールは登録し直され、MCP のクライアントに一覧が変わったと知らせる。ただし、すでにあるツールの説明を変えても、そのセッションのモデルには届かないことがある（新しいツールは届く）。
- MCP サーバーの殻（`packages/mcp` の `mcp.ts`、`code-loader.ts`）と `packages/cli` を変えたら、`/mcp` で `kaiko` の MCP サーバーをつなぎ直す。URL は変わるので、`/kaiko` で開き直す。
- 作業ツリーに `pnpm install` してから使う。

しくみ: `/kaiko-dev attach` は、作業ツリーの `packages/claude-plugin` へのリンクを、セッションの mods フォルダ（`~/.claude/dev-mods/<セッション ID>/kaiko`）に置く。Claude Code は、mod 作成用のスキル（plugin-authoring）が読み込まれたセッションでこのフォルダを監視し、中のプラグインをそのセッションのプラグインとして読み込む。同じ名前のインストール済みのプラグインは置き換えられる。そのため `/kaiko-dev attach` は、スキルも読み込む（本文は会話に入らない）。許可モードが auto や bypass でなければ、最初の1回、mod を有効にするかを聞かれる。

`kaiko-dev` の mod は、リンクを置くだけで Kaiko のコードを持たないので、どのチェックアウトから読まれてもよい。この仕組みが使えないときは、作業ツリーでターミナルのセッションを `claude --plugin-dir ./packages/claude-plugin` で始めても同じことになる。

**そのブランチのコードを実行する**ので、自分で書いているブランチでだけ使う。他の人の変更は、ワークツリーにチェックアウトして、インストールした `kaiko` の `/kaiko` で見る。`kaiko-dev` は、リポジトリの設定では有効にしない。使う人が自分で入れる。

## Claude Code から使う

このリポジトリを開いたセッションでは、[.claude/settings.json](.claude/settings.json) が `kaiko@kaiko` プラグインを有効にする。`/kaiko` でレビュー画面を開き、コメントはセッションの入力欄に届く。

プラグインは、メインのチェックアウトをマーケットプレイスとして一度だけ登録しておく。

```sh
claude plugin marketplace add .
claude plugin install kaiko@kaiko
```

フォルダのマーケットプレイスから入れたプラグインは、コピーではなくそのフォルダ（`packages/claude-plugin`）から読まれ、依存もその `node_modules` から解決される。そのため `/kaiko` は、メインのチェックアウトに置いてあるコードで動き、作業ツリーでの変更は反映されない。メインのチェックアウトのコードが変わったら `/reload-plugins` で読み直す。Web UI は、アプリサーバーが起動するときに、ソースより古ければビルドし直される。
