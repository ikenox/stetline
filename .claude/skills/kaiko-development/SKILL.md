---
name: kaiko-development
description: Kaiko のリポジトリで、変更を Kaiko 自身でレビューしながら開発する手順（/kaiko-dev attach、/kaiko、保存で何が読み直され何に /mcp の再接続が要るか、main が進んだあとの反映）。ワークツリーで Kaiko の作業を始めるとき、書いた Kaiko の変更を試したい・レビューしたいと言われたとき、変更が動いている Kaiko に出ないとき、/kaiko や /kaiko-dev が思ったとおりに動かないときに使う。
---

# Kaiko の開発

手順は [docs/development.md](../../../docs/development.md) にある。読んで、そのとおりに進める。手順はコードと一緒に変わるので、覚えている内容で代えない。

手順に沿って動くときに気をつけること:

- スラッシュコマンドは実行できない。手順が `/kaiko-dev attach`、`/kaiko-dev detach`、`/kaiko`、`/reload-plugins`、`/mcp` を求めるときは、どれをなぜ実行するかを、それぞれ1行でユーザーに伝える。
- `/kaiko-dev attach` の前に、ワークツリーに `pnpm install` が要る（SessionStart フックが入れるのはメインのチェックアウトだけ）。これは自分で実行する。
- `/kaiko-dev attach` はそのブランチのコードを実行する。ユーザーが自分で書いているブランチでだけ勧める。
- Kaiko のコードを変えたら、動いている Kaiko がそのまま拾うものと再接続が要るものを、変えたファイルに沿って、手順の一覧のとおりに伝える。
- Kaiko からのレビューコメントは、コメントの ID 付きのプロンプトとして届く。それぞれ `kaiko` プラグインの `kaiko_reply` で返信する。
