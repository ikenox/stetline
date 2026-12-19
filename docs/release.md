# Releasing

The kaiko plugin is distributed as the npm package `@kaiko-review/kaiko`. The marketplace (`.claude-plugin/marketplace.json`) stays in this repository, and its `kaiko` entry points to that package. `pnpm build:package` (`scripts/build-package.ts`) builds the package into `dist/package`.

## What the package keeps to

- **It has no dependencies.** The CLI and the MCP server are bundled into it with their dependencies. Claude Code could install a plugin's dependencies on the user's machine, but then a newer version of a dependency, published after the release, could come in; bundled, the dependencies are the ones the lockfile had when the package was built.
- **It has no source.** The Web UI goes in built. The app server serves a Web UI that has no source as it is, without building it again. So `--dev` does not work with the published package (Vite is not in it either).

## Version

The version lives only in `version` of `packages/claude-plugin/.claude-plugin/plugin.json`, and the package takes its version from there. Claude Code decides whether a plugin has an update by this value, so a release does not reach users until it goes up. The marketplace entry has no `version` (with both, `plugin.json` silently wins).

## How to release

1. Raise `version` in `plugin.json` and merge it into main.
2. On main, make the tag of that version (`kaiko--v<version>`) and push it.

   ```sh
   claude plugin tag packages/claude-plugin --push
   ```

3. The pushed tag runs `.github/workflows/release.yaml`, which runs the checks and tests, builds the package, and publishes it to npm. It publishes through trusted publishing (OIDC), so the repository holds no token.

## The first publish, and npm's settings

Trusted publishing can be set up only for a package that is on npm. Publish once from your machine, the first time only.

```sh
pnpm build:package
cd dist/package
npm publish
```

Then, in the Settings of `@kaiko-review/kaiko` on npmjs.com:

- Trusted Publisher: GitHub Actions, repository `ikenox/kaiko`, workflow `release.yaml`, environment `npm`.
- Publishing access: "Require two-factor authentication and disallow tokens", so that only trusted publishing can publish.
