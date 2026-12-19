# 開発の手順

Kaiko を開発するときの手順。Kaiko の変更は、Kaiko 自身でレビューしながら進める。

## Kaiko で Kaiko を開発する

### 最初に一度だけ

メインのチェックアウトで依存を入れ、そのチェックアウトをマーケットプレイスとして登録して、`kaiko` と開発用の `kaiko-dev` を入れる。

```sh
pnpm install
claude plugin marketplace add .
claude plugin install kaiko@kaiko
claude plugin install kaiko-dev@kaiko
```

インストールした `kaiko` は、npm で公開した最新のリリース（`@kaiko-review/claude-plugin`、[release.md](release.md)）で、リポジトリのコードでは動かない。書いているコードで動かすときは、下の `/kaiko-dev attach` を使う。`kaiko-dev` は、コピーではなくメインのチェックアウトのフォルダから読まれる。

### 新しいリリースが出たら

インストールした `kaiko` を更新する。動いているセッションには、新しく始めるまで反映されない。

```sh
claude plugin update kaiko@kaiko
```

`kaiko-dev` は、メインのチェックアウトを最新にすると、新しく始めるセッションから反映される（動いているセッションでは `/reload-plugins`）。

### 1つの作業の流れ

1. ワークツリーのセッションで作業を始める。ワークツリーには `pnpm install` をしておく（リポジトリの SessionStart フックが入れるのは、メインのチェックアウトだけ）。
2. `/kaiko-dev attach` を実行する。次のターンから、このセッションの `kaiko` が、ワークツリーの `packages/claude-plugin` に替わる（mod も MCP サーバーも、そのワークツリーのソースで動く）。
3. `/kaiko` で Web UI を開き、変更をレビューする。コメントはセッションにプロンプトとして届き、エージェントは `kaiko_reply` で返信する。
4. 書いているコードは、保存すると次のように反映される。
   - Web UI（`packages/web`）: HMR で開いている画面に反映される。
   - mod（`packages/claude-plugin/hooks`）: 読み直される。
   - アプリサーバー（`packages/server` とそれが使うパッケージ）: 同じプロセスのまま読み直され、同じ URL で起動し直す。
   - MCP のツールの契約と処理（`packages/mcp` の `tools.ts`、`tool-handlers.ts`）: 読み直され、ツールが登録し直される。すでにあるツールの説明の変更は、そのセッションのモデルには届かないことがある。
   - MCP サーバーの殻（`packages/mcp` の `mcp.ts`、`mcp-loader.ts`）と `packages/cli`: `/mcp` で `kaiko` を再接続する。URL が変わるので `/kaiko` で開き直す。
5. 終わったら `/kaiko-dev detach` でインストールした `kaiko` に戻す（セッションを閉じるなら要らない）。

気をつけること:

- `/kaiko-dev attach` は**そのブランチのコードを実行する**。自分で書いているブランチでだけ使う。他の人の変更は、ワークツリーにチェックアウトして、インストールした `kaiko` の `/kaiko` で見る。
- 比べる基準（base）は、`--base` を付けなければ mainline（`origin/HEAD`、または `git config kaiko.mainline`）。main ではないブランチから切ったブランチでは、元のブランチの変更も一緒に出る。元のブランチでレビュー済みにした行はチェックが付いて見える。

```sh
pnpm install
pnpm test    # 全テストを回す
pnpm check   # lint・フォーマット・要件とテストの対応
```

## 動作確認用のリポジトリを作る

画面で動きを確かめるための git リポジトリを、一時ディレクトリに作る。テストで使う `GitFixture`（`@kaiko/git/test-support`）で作り、消さずに残してパスを表示する。

```sh
pnpm sample
```

ブランチ `feature` が mainline（`origin/main`）に対して、次の変更を持つ。中身は `scripts/sample-repo.ts`。確かめたい種類の差分があれば、そこに足す。

- ファイル: 編集、追加、削除、中身の変わらない移動、変更を伴う移動、バイナリの変更と削除、モード変更、実行権限付きの追加、空ファイル、シンボリックリンク、3000行のファイル、生成ファイル（`linguist-generated`）、末尾の改行がなくなるファイル。
- 行: ハイライトされる TypeScript と Python、行の中の一部だけの変更、折り返す長い行、タブ、日本語。
- 履歴: 分岐のあとに進んだ mainline のマージ、まだコミットしていない編集、追跡していないファイル。
- コメント: 双方の返信、未読のエージェントの返信、解決済みのスレッド、複数行のスレッド、Outdated のスレッド。リポジトリの中のデータベース（`.git/kaiko`）に入れるので、ふだん使っている Kaiko のデータには触れない。

表示された手順のとおり、そのディレクトリで `kaiko`（ソースの `packages/cli/src/cli.ts`）を起動するか、Claude に `kaiko_open` をそのディレクトリを `cwd` にして呼ばせて開く。終わったら `rm -rf` で消す。

## Web UI とアプリサーバー

作業ツリーで `pnpm dev` を動かしておく。出てきた URL を開けば、あとは保存するだけで反映される。

```sh
pnpm dev
```

- Web UI（`packages/web`）は、アプリサーバーが Vite でソースから配信する（`--dev`）。保存すると開いている画面に HMR で反映される。
- アプリサーバーなど（`packages/server` ほか）は、保存すると自動で起動し直す。起動し直すと URL（ポートとトークン）が変わるので、出し直された URL を開く。

`--dev` なしでは、アプリサーバーはビルドした Web UI（`packages/web/dist`）を配信する。ソースのほうが新しければ、起動するときにビルドし直す。

## MCP サーバー

MCP サーバー（`packages/cli/src/cli.ts mcp`）は標準入出力で話すので、手で起動するだけでは試せない。

- テスト: [packages/mcp/acceptance-test/mcp.test.ts](../packages/mcp/acceptance-test/mcp.test.ts) が MCP のクライアントからツールを呼ぶ。ツールを変えるときはここにテストを足して `pnpm vitest packages/mcp` で回す。MCP サーバーの中身は `packages/mcp`、`kaiko mcp` で標準入出力につなぐのは `packages/cli`。
- 手で呼ぶ: MCP Inspector の画面からツールを呼べる。
  ```sh
  npx @modelcontextprotocol/inspector node_modules/.bin/tsx packages/cli/src/cli.ts mcp
  ```

`tsx watch` では動かせない。tsx は標準入力の改行で起動し直し、ログを標準出力に出すため、MCP の通信が壊れる。変更は MCP サーバーを起動し直して反映する。

## Claude Code のプラグイン（`/kaiko`）

プラグイン（`packages/claude-plugin`）は、mod（`hooks/register.ts`）と、CLI を `kaiko mcp --dev` で起動する `.mcp.json` でできている。リポジトリの中のプラグインはソースを動かすので、いつも `--dev`（Web UI は Vite で配信）で起動する。公開するプラグインは、`pnpm build:packages` がバンドルとビルド済みの Web UI から別に組み立てる（[release.md](release.md)）。

プラグインのテストは `pnpm test:plugin`（`claude plugin test`）で回す。

mod が `'claude-code'` から import する plugin API の型は、npm では公開されていない。Claude Code がプラグインをフォルダから読み込むたびに、`packages/claude-plugin/.claude-plugin/types/` に書き出す（git には入れない）。そのため、clone したばかりのワークツリーには型がない。一度 `/kaiko-dev attach` でプラグインを読み込むと書き出される。型がないあいだは、`pnpm check` の lint が2つのプラグイン（`packages/claude-plugin` と `packages/claude-plugin-dev`）で型エラーになる。CI にも型はないので、`check:lint` は環境変数 `CI` があるとき2つのプラグインを対象から外す。プラグインの lint と型チェックは手元でだけ行われる。

## 作業ツリーの kaiko で動かす（`/kaiko-dev attach`）

何もしなければ、セッションで動くのはインストールした `kaiko`（npm で公開した最新のリリース）。書いている Kaiko を試すときは、開発用のプラグイン `kaiko-dev`（`packages/claude-plugin-dev`）を使う。

- `/kaiko-dev attach`: 次のターンから、このセッションで動く `kaiko` を、セッションの作業ツリーの `packages/claude-plugin` に替える。mod も MCP サーバーも、その作業ツリーのソースで動く。そのあと `/kaiko` で Web UI を開く。
- `/kaiko-dev detach`: インストールした `kaiko` に戻す。
- `/kaiko-dev`: このセッションで、どの `kaiko` が動いているかを表示する。

切り替えたあと、保存した変更がどう反映されるかは、上の「1つの作業の流れ」のとおり。

しくみ: `/kaiko-dev attach` は、作業ツリーの `packages/claude-plugin` へのリンクを、セッションの mods フォルダ（`~/.claude/dev-mods/<セッション ID>/kaiko`）に置く。Claude Code は、mod 作成用のスキル（plugin-authoring）が読み込まれたセッションでこのフォルダを監視し、中のプラグインをそのセッションのプラグインとして読み込む。同じ名前のインストール済みのプラグインは置き換えられる。そのため `/kaiko-dev attach` は、スキルも読み込む（本文は会話に入らない）。許可モードが auto や bypass でなければ、最初の1回、mod を有効にするかを聞かれる。

`kaiko-dev` の mod は、リンクを置くだけで Kaiko のコードを持たないので、どのチェックアウトから読まれてもよい。この仕組みが使えないときは、作業ツリーでターミナルのセッションを `claude --plugin-dir ./packages/claude-plugin` で始めても同じことになる。

**そのブランチのコードを実行する**ので、自分で書いているブランチでだけ使う。他の人の変更は、ワークツリーにチェックアウトして、インストールした `kaiko` の `/kaiko` で見る。`kaiko-dev` は、リポジトリの設定では有効にしない。使う人が自分で入れる。
