<div align="center">

<img src="packages/web/src/icon.svg" alt="" width="96" height="96">

# Stetline

diff を手元で1行ずつレビューするためのアプリです。

[![CI](https://github.com/ikenox/stetline/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/ikenox/stetline/actions/workflows/ci.yml?query=branch%3Amain)
[![npm](https://img.shields.io/npm/v/stetline)](https://www.npmjs.com/package/stetline)
[![Node.js](https://img.shields.io/node/v/stetline)](https://nodejs.org/)
[![License: MIT](https://img.shields.io/npm/l/stetline)](LICENSE)

[English](README.md) | 日本語

</div>

読んだ行をレビュー済みにしていき、気になった行にはコメントを付けられます。コメントは Claude Code などのコーディングエージェントに直接届き、エージェントからそのコメントに返信が来ます。変更が大きいときは、エージェントにグループ分けしてもらったり、読まなくてよい行をレビュー済みにしてもらったりすることもできます。

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/review-dark.png">
  <img alt="Stetline でのレビュー。エージェントが変更を3つのグループに分け、一部の行と1つのファイルがレビュー済みになっていて、行へのコメントの下にエージェントが返信している" src="docs/images/review-light.png">
</picture>

## はじめかた

Git と Node.js 24.15 以降が必要です。

任意: [GitHub CLI](https://cli.github.com/)（`gh`）をインストールしてログインしておくと、レビュー画面にそのブランチの GitHub のプルリクエストへのリンクが表示されます。

**Claude Code**（ターミナル、デスクトップ）では、プラグインをインストールします。

```sh
claude plugin marketplace add ikenox/stetline
claude plugin install stetline@stetline
```

インストールしたら、セッションで `/stetline` を実行してください。

**エージェントなし**で使う場合は、リポジトリで次のコマンドを実行します。

```sh
npx stetline
```

## 特徴

### ✅ 行ごとのレビュー管理

レビュー済みかどうかを、ファイル単位ではなく行ごとに記録します。コードが変わると、変わった行だけが未レビューに戻ります。レビュー済みの箇所は折りたたまれます。画面は自動で更新されるので、エージェントの作業中でもレビューできます。

### 💬 エージェントとのコメントのやり取り

書いたコメントは、エージェントの作業中でもセッションに届き、エージェントがその下に返信します。コメントをためておいて、まとめて送ることもできます。

### 🗂️ 変更のグループ分け

ボタンを押すと、エージェントが変更を目的ごとのグループに分け、題名と要約を付けます。主な変更から順に並ぶので、大きな変更でも読みやすくなります。新しい関数がどこで使われるかなど、差分だけでは分からないことも、エージェントが行に注釈として付けます。その後エージェントがコードを変更したときは、グループも合わせて更新します。

### 🤖 読まなくてよい変更はエージェントに任せる

「移動しただけのコードをレビュー済みにして」「コアロジック以外をレビュー済みにして」のようにエージェントに頼むと、代わりに行をレビュー済みにします。何を任せるかは自分で決められます。行の左端のバーは、エージェントが付けたものは紫、自分で付けたものは緑なので、見分けられます。エージェントが付けたものも、自分で付けたものと同じように取り消せます。

### 💻 ローカルで動作

サーバーは `127.0.0.1` だけで待ち受けます。リポジトリの index やブランチ、作業ツリーを変更することはありません。

## オプション

`/stetline` と `npx stetline` のどちらでも、同じオプションを使えます。

| オプション           | 内容                                                                                                                          |
| -------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| `--base <ref>`       | 比べる相手のブランチ、タグ、コミット。省略すると main など                                                                    |
| `--branch <name>`    | レビューするブランチ                                                                                                          |
| `--worktree <path>`  | レビューする作業ツリー。省略すると今いる場所                                                                                  |
| `--from-pr <number>` | このプルリクエストのブランチを、手元にある状態で、プルリクエストのベースと比べる。`/stetline 123` は `--from-pr 123` の短縮形 |
| `--remote`           | `--from-pr` と一緒に指定すると、手元ではなくリモートの状態をレビューする。先に `git fetch` が必要                             |

作業ツリーのレビューには、未コミットの変更も含まれます。`--from-pr` でも、そのブランチを作業ツリーでチェックアウトしていれば含まれます。

`--from-pr` には GitHub CLI が必要です。フォークからのプルリクエストには使えません。

Claude デスクトップでは、`/stetline` はブラウザペインで開きます。`--default-browser` を付けると、デフォルトブラウザで開きます。

## ほかのエージェントで使う

MCP サーバーとして追加すると、ほかのエージェントでも使えます。

```json
{ "mcpServers": { "stetline": { "command": "npx", "args": ["stetline", "mcp"] } } }
```

エージェントは、レビューを開いたり、変更をグループ分けしたり、行をレビュー済みにしたり、コメントに返信したりできます。ただし、書いたコメントがエージェントに届くのは、今のところ Claude Code だけです。

## その他

- [設計](docs/README.md)と[開発の手順](docs/development.md)
- [コントリビューション](CONTRIBUTING.md): issue は歓迎しますが、プルリクエストは受け付けていません
- [脆弱性の報告](SECURITY.md)
- [MIT ライセンス](LICENSE)

名前は、校正用語の stet から取っています。
