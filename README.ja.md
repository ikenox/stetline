# Kaiko

[English](README.md) | 日本語

Kaiko は、手元のマシンで動くレビューアプリです。diff を行単位でレビュー済みにしながら少しずつ消化できます。行に付けたコメントは、コーディングエージェント（Claude Code など）のセッションにすぐ届きます。

## 使える場所

| 場所                                  | 使い方                |
| ------------------------------------- | --------------------- |
| Claude Code（ターミナル）             | プラグインの `/kaiko` |
| Claude desktop（Code タブ）           | プラグインの `/kaiko` |
| エージェントなしで、ターミナルから    | `npx kaiko`           |
| ほかのエージェントや MCP クライアント | `npx kaiko mcp`       |

使い方の例:

- Claude が書いている最中の変更を `/kaiko` でレビューし、行にコメントして直してもらう。
- 大きなブランチやチームメイトのブランチを `npx kaiko --branch <name>` で開き、何回かに分けて読み進める。
- PR を出す前に、自分のブランチの変更を `npx kaiko` で全部見直す。

## 特徴

- **行単位のレビュー**: 変更行をクリックしてレビュー済みにします。ファイルごとの進み具合が見え、状態は保存されます。
- **変わった行だけが未レビューに戻る**: 行を git の履歴で追跡するので、コミットや編集のあとも、変わった行だけを見直せば済みます。追跡できない行は推測せず、レビュー済みにできません。
- **コメントがすぐエージェントに届く**: 行範囲に書いたコメントは、エージェントのターンの途中でもすぐ届きます。エージェントはスレッドに返信し、解決にするのはあなたです。
- **作業ツリーもブランチも**: 未コミットの変更を含む作業ツリーか、ブランチを、mainline（または指定したブランチ・タグ・コミット）と比べます。
- **手元だけで動く**: `127.0.0.1` だけで待ち受け、リポジトリの index・ブランチ・作業ツリーは変更しません。

## インストールと使い方

Node.js 22.4 以降と git が必要です。

> [!NOTE]
> Kaiko はまだ npm に公開していません（[#13](https://github.com/ikenox/kaiko/issues/13)）。それまでは、プラグインをこのリポジトリの clone から入れてください。
>
> ```sh
> git clone https://github.com/ikenox/kaiko.git && cd kaiko && pnpm install
> claude plugin marketplace add .
> claude plugin install kaiko@kaiko
> ```

```sh
/kaiko [--base <ref>] [--worktree <path> | --branch <name>]      # Claude Code のセッションで
npx kaiko [--base <ref>] [--worktree <path> | --branch <name>]   # ターミナルで
npx kaiko mcp                                                     # MCP サーバーとして登録する
```

`--base` を省くと mainline と、`--worktree` と `--branch` を省くと今いる作業ツリーと比べます。`npx kaiko` だけで使うときは、コメントはどこにも送られません。

## ドキュメント

- [docs/](docs/README.md): 設計
- [docs/development.md](docs/development.md): 開発の手順

## ライセンス

[MIT](LICENSE)
