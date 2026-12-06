# MCP サーバー + Web UI の試作の結果（2026-12-06）

ペイン（mod の要素のツリー）の UI は自由度が低いため、Web UI に移る前に、必要な経路が Claude desktop と Claude Code（ターミナル）で実際に動くかを確かめた。試作は `prototypes/mcp-proto/`（ブランチ `prototype/mcp`）。

## 試作の構成

- プラグイン `kaiko-mcp-proto` に、MCP サーバー（Node.js、stdio）と mod（hooks module）を同梱する。
- MCP サーバーは起動時に `127.0.0.1` のランダムなポートで HTTP サーバーを立て、トークン付きの URL で Web UI を配信する。
- Web UI からのフィードバックは MCP サーバーに溜まり、mod が `$.mcp.call` で取りに行って `$.prompt.fill` / `$.prompt.submit` でセッションに入れる。

## 結果

| 確かめたこと                                                                                                                   | Claude desktop（Code タブ）                                | Claude Code（ターミナル）                                  |
| ------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------- | ---------------------------------------------------------- |
| プラグインに同梱した MCP サーバーが、セッションの開始時に起動する                                                              | ✅                                                         | ✅                                                         |
| MCP サーバーが配信する Web UI を開いて操作できる                                                                               | ✅ ブラウザペイン                                          | ✅ 普段のブラウザ                                          |
| Web UI から送ったコメントを、Claude がツールで読める                                                                           | ✅                                                         | ✅                                                         |
| mod から、同じプラグインの MCP サーバーのツールを呼べる（`$.mcp.connect` → `$.mcp.call`。許可の確認なし）                      | ✅                                                         | ✅                                                         |
| Web UI → 入力欄に入れる（`$.prompt.fill`）                                                                                     | ✅                                                         | ✅                                                         |
| Web UI → そのまま送信してターンを始める（`$.prompt.submit`）                                                                   | ✅                                                         | ✅                                                         |
| mod のコマンドから、内蔵ブラウザ（ブラウザペイン）で開く（`$.tool.call({ tool: 'mcp__Claude_Browser__preview_start', url })`） | ✅ 許可の確認なし                                          | — ツールがない                                             |
| mod のコマンドから、普段のブラウザで開く（`$.process.run(['open', url])`）                                                     | ✅                                                         | ✅                                                         |
| MCP Apps: UI の表示                                                                                                            | ✅ 表示される                                              | 未確認                                                     |
| MCP Apps: UI からサーバーのツールを呼ぶ（`app.callServerTool`）                                                                | ❌ `MCP error -32603: IPC not available for MCP tool call` | 未確認                                                     |
| MCP Apps: UI から会話にメッセージを送る（`app.sendMessage`）                                                                   | ❌ `{}` が返るが、会話には届かない                         | 未確認                                                     |
| チャンネル（`notifications/claude/channel`）                                                                                   | ❌ 届かない。起動時のフラグが必要で、Code タブでは渡せない | 未確認（`--dangerously-load-development-channels` が必要） |

## わかったこと

- **セッションとの紐づけ**: MCP サーバー・mod・Web UI の URL は、どれもセッションごとに1つ。Web UI から送ったフィードバックは、その URL を配信した MCP サーバーのセッションにだけ届く。
- **`Claude_Browser` は `/mcp` に載らない**: Claude desktop がモデルに渡しているツールで、`$.mcp.connect` / `$.mcp.call` では呼べない。`$.tool.call` でモデルと同じ経路から呼べば動く。
- **`/reload-plugins` は MCP サーバーを再起動しない**: mod は読み直されるが、MCP サーバーは古いプロセスのまま。コードを変えたら `/mcp` で再接続する。
- **mod の定期処理**: `session.start` で始めた `$.clock.every` は、セッションの間動き続ける。MCP サーバーを再接続しても、同じ名前で呼び続けられる。
- **配布時の依存**: 試作は手元のフォルダから読み込んだので `node_modules` があった。git からインストールされたプラグインには `node_modules` がない。公式のプラグインは、起動時に依存をインストールする（iMessage: `bun install && bun server.ts`）、npm に公開して `npx` で起動する（firebase、playwright）、ほかのリポジトリから起動する（serena: `uvx --from git+…`）のいずれかで解決している。

## 参考にした情報

- Claude Code のチャンネル: https://code.claude.com/docs/en/channels 、https://code.claude.com/docs/en/channels-reference
- MCP Apps: https://modelcontextprotocol.io/extensions/apps/overview 、https://claude.com/docs/connectors/building/mcp-apps/quickstart.md（「Claude Code はツールをテキストとして呼ぶだけで、UI は描かない」とある。Code タブでは表示はされた）
