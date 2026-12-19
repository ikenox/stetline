# リリース

kaiko プラグインは npm のパッケージ `@kaiko-review/kaiko` として配る。マーケットプレイス（`.claude-plugin/marketplace.json`）はこのリポジトリに置き、`kaiko` のエントリがそのパッケージを指す。パッケージは `pnpm build:package`（`scripts/build-package.ts`）が `dist/package` に作る。

## パッケージが満たすこと

- **依存を持たない。** CLI と MCP サーバーは依存ごと1つにバンドルする。Claude Code はプラグインの依存を利用者の手元でインストールできるが、そのときに公開された依存の新しい版を取り込まないよう、依存はビルドした時点の lockfile のものに固める。
- **ソースを持たない。** Web UI はビルドしたものを入れる。アプリサーバーはソースのない Web UI をビルドし直さず、そのまま配る。そのため公開したパッケージでは `--dev` は使えない（Vite も入れない）。

## バージョン

バージョンは `packages/claude-plugin/.claude-plugin/plugin.json` の `version` だけで持ち、パッケージのバージョンもそこから取る。Claude Code はこの値でプラグインの更新を判定するので、上げないかぎり利用者には届かない。marketplace.json のエントリには `version` を書かない（両方にあると `plugin.json` が黙って優先される）。

## リリースの手順

1. `plugin.json` の `version` を上げて main にマージする。
2. main で、そのバージョンのタグ（`kaiko--v<version>`）を作って push する。

   ```sh
   claude plugin tag packages/claude-plugin --push
   ```

3. タグの push で `.github/workflows/release.yaml` が、チェックとテストのあとパッケージを作って npm に publish する。npm へは trusted publishing（OIDC）で publish するので、リポジトリにトークンは置かない。

## 最初の publish と npm の設定

trusted publishing は、npm にパッケージがあるときにしか設定できない。最初の1回だけ手元から publish する。

```sh
pnpm build:package
cd dist/package
npm publish
```

そのあと npmjs.com の `@kaiko-review/kaiko` の Settings で次を設定する。

- Trusted Publisher: GitHub Actions、リポジトリ `ikenox/kaiko`、workflow `release.yaml`、environment `npm`。
- Publishing access: 「Require two-factor authentication and disallow tokens」。trusted publishing でしか publish できないようにする。
