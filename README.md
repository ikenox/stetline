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

プラグイン（`packages/claude-plugin`）は、mod（`hooks/register.ts`）と、CLI を `kaiko mcp` で起動する `.mcp.json` でできている。作業ツリーのプラグインを試すときは、作業ツリーで次のようにセッションを始める。

```sh
claude --plugin-dir ./packages/claude-plugin
```

mod も MCP サーバーも作業ツリーのコードで動く。mod は保存すると読み直される。MCP サーバーは `/reload-plugins` かセッションの開き直しで起動し直す。インストール済みの `kaiko@kaiko` とぶつかるときは、そのセッションでは `kaiko@kaiko` を無効にする。

プラグインのテストは `pnpm test:plugin`（`claude plugin test`）で回す。

### 作業ツリーの Kaiko でレビューする（`/kaiko-dev`）

`/kaiko` は、作業ツリーのセッションでもメインのチェックアウトのコードで動く（下の「Claude Code から使う」）。Claude Code は、プラグインの MCP サーバーをメインのチェックアウトで起動するため。デスクトップアプリには `--plugin-dir` もない。

開発用のプラグイン `kaiko-dev`（`packages/claude-plugin-dev`）を入れると、`/kaiko-dev` で、セッションの作業ツリーのコードで動く Kaiko を開ける。

- mod は `kaiko` と同じもので、コマンド名だけがプラグイン名になる。プラグインはフォルダの外のコードを読み込めないので、`hooks/register.ts` は `packages/claude-plugin/hooks/register.ts` のコピーにしてある。変えたらコピーし直す（同じでなければテストが落ちる）。
- MCP サーバーは、同じツールを持つ中継（`src/relay.ts`）。`kaiko_open` を受けると、その作業ツリーの `kaiko mcp --dev` を起動し直して転送する。`kaiko_take_feedback` は、起動したすべての作業ツリーのフィードバックを渡す。
- Web UI は保存すると HMR で反映される。アプリサーバーなどを変えたら、もう一度 `/kaiko-dev` する。中継がワークツリーごとにポートとトークンを決めて渡す（`--port`、`--token`）ので、起動し直しても URL は変わらず、開いている画面は新しいサーバーで読み直される。
- 作業ツリーに `pnpm install` してから使う。
- Claude Code は MCP サーバーをプラグインのフォルダから起動する。インストールしたときのコピー（`~/.claude/plugins/cache/`）か、ローカルのディレクトリをマーケットプレイスにしているならそのチェックアウトそのもので、どちらにも依存が入っているとは限らず、書いているコードもない。そこで動くのは依存のない起動スクリプト（`src/launch.js`）だけで、それがセッションの作業ツリーの `src/relay.ts` をソースのまま起動する。中継を変えたら、MCP サーバーをつなぎ直せば反映される。作業ツリーが Kaiko でない、または `pnpm install` がまだなら、起動スクリプトがそう言って終わる。

**そのブランチのコードを実行する**ので、自分で書いているブランチでだけ使う。他の人の変更は、ワークツリーにチェックアウトして `/kaiko` で見る（メインのチェックアウトにはチェックアウトしない。`/kaiko` そのものが、そのコードで動くことになる）。

`kaiko-dev` は、リポジトリの設定では有効にしない。使う人が自分で入れる。

```sh
claude plugin install kaiko-dev@kaiko
```

## Claude Code から使う

このリポジトリを開いたセッションでは、[.claude/settings.json](.claude/settings.json) が `kaiko@kaiko` プラグインを有効にする。`/kaiko` でレビュー画面を開き、コメントはセッションの入力欄に届く。

プラグインは、メインのチェックアウトをマーケットプレイスとして一度だけ登録しておく。

```sh
claude plugin marketplace add .
claude plugin install kaiko@kaiko
```

フォルダのマーケットプレイスから入れたプラグインは、コピーではなくそのフォルダ（`packages/claude-plugin`）から読まれ、依存もその `node_modules` から解決される。そのため `/kaiko` は、メインのチェックアウトに置いてあるコードで動き、作業ツリーでの変更は反映されない。メインのチェックアウトのコードが変わったら `/reload-plugins` で読み直す。Web UI は、アプリサーバーが起動するときに、ソースより古ければビルドし直される。
