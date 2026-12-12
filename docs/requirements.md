# 全体の要件

コンポーネントを組み合わせて初めて成り立つ要件。各コンポーネントの要件は、各パッケージの `REQUIREMENTS.md` にある（[README.md](README.md) の構成）。ID の規則は [README.md](README.md)。

## 目的

- diff を **ブロック（空行で区切った行のまとまり）・ハンク・ファイル単位** でレビュー済みにして少しずつ消化できるようにし、差分が更新されたときは **変わった行だけ** 未レビューに戻す。レビュー済みかどうかは行ごとに持つ。
- レビュー対象は、手元の git リポジトリの **ブランチの変更・コミット範囲・未コミットの変更**（エージェントがセッションで書いた変更など）。
- diff の行にコメントを付け、まとめて **エージェントのセッションにフィードバック** できるようにする。
- 将来の展望は [vision.md](vision.md)。要件はいま作る範囲だけを書く。

## 要件

- **REQ-SYSTEM-STANDALONE**: Kaiko の機能はアプリサーバーと Web UI で完結する。`npx kaiko` でエージェントなしに使え、`npx kaiko mcp` で任意の MCP クライアントから mod なしに使える。
- **REQ-SYSTEM-CLAUDE-CODE**: Claude Code のプラグインを入れると、Claude desktop の Code タブと Claude Code（ターミナル）の両方で、`/kaiko` で開いたレビューのコメントがセッションの入力欄に届く。
- **REQ-SYSTEM-SESSION-BINDING**: Web UI は、それを開いたセッションに紐づく。Web UI から送るフィードバックは、そのセッションにだけ届く。同じリポジトリで複数のセッションを開いていても混ざらない。
- **REQ-SYSTEM-FEEDBACK-IMMEDIATE**: フィードバックを届けるアダプタがあるとき、Web UI から送ったフィードバックは、すぐにセッションに届く。
- **REQ-SYSTEM-REFRESH-ON-TURN**: Claude Code でエージェントのターンが終わったら、作業ツリーを表示している Web UI は自動で読み直す。
