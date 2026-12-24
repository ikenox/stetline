# Releasing

Kaiko is published to npm as two packages, both from the `kaiko-review` organization:

- `@kaiko-review/cli`: the CLI, from `packages/cli`. `npx @kaiko-review/cli` opens the review in the browser, and `npx @kaiko-review/cli mcp` serves the MCP tools to any MCP client.
- `@kaiko-review/claude-plugin`: the kaiko plugin for Claude Code, from `packages/claude-plugin`. The marketplace (`.claude-plugin/marketplace.json`) stays in this repository, and its `kaiko` entry points to this package.

`pnpm build:packages` (`scripts/build-packages.ts`) builds both into `dist/packages`. The packages of the workspace (`@kaiko/*`) are not published: they go into the bundle.

## What the packages keep to

- **They have no dependencies.** The CLI and the MCP server are bundled with their dependencies. Claude Code could install a plugin's dependencies on the user's machine, but then a newer version of a dependency, published after the release, could come in; bundled, the dependencies are the ones the lockfile had when the packages were built.
- **The plugin carries the CLI's bundle itself**, and does not depend on `@kaiko-review/cli`: so it works without Claude Code installing anything for it, and without a network when it runs.
- **They have no source.** The Web UI goes in built. The app server serves a Web UI that has no source as it is, without building it again. So `--dev` does not work with the published packages (Vite is not in them either).

## Version

A release covers the whole repository, so its version is the repository's: `version` in the root `package.json`, and nowhere else. `pnpm build:packages` writes it into both packages and into the published plugin's `plugin.json`. Claude Code decides whether a plugin has an update by that `plugin.json` version, so a release does not reach users until it goes up.

The repository's own `plugin.json` has no version: Claude Code reads it only when Kaiko is developed, and then takes the commit as the version. The marketplace entry has no `version` either (with both, `plugin.json` silently wins).

## How to release

1. Raise `version` in the root `package.json` and merge it into main.
2. On main, pulled, tag that version and push the tag:

   ```sh
   pnpm release:tag
   ```

   It tags `v<version>` (`scripts/release-tag.ts`), and refuses unless the commit is the tip of `origin/main`, nothing is left uncommitted, and the version has no tag yet. Wait for CI on main to pass first: the release workflow does not run the checks and tests again.

3. The pushed tag runs `.github/workflows/release.yml`, which builds the packages and stages both on npm (`npm stage publish`). It uploads through trusted publishing (OIDC), so the repository holds no token.
4. Audit what was staged ([below](#auditing-the-staged-packages)). A published version cannot be taken back for certain, so this comes before the approval.
5. Approve both staged versions, with 2FA: on npmjs.com, in each package's "Staged Packages" tab, or with `npm stage list` and `npm stage approve <stage-id>` (npm 11.15.0 or later). Only then do they become `latest`. The workflow cannot approve, so whoever takes over CI or GitHub still cannot publish a version on their own.

Approve the CLI and the plugin together: they carry the same bundle and are meant to go out as one release.

## Auditing the staged packages

Look for credentials and anything else that must not be public. On the commit of the release tag, with nothing uncommitted, build the packages again and scan them with [gitleaks](https://github.com/gitleaks/gitleaks):

```sh
pnpm install --frozen-lockfile
pnpm build:packages
(cd dist/packages/cli && npm pack --dry-run)
(cd dist/packages/claude-plugin && npm pack --dry-run)
gitleaks dir dist/packages --redact -v
grep -rnE '/Users/|/home/runner|_authToken|PRIVATE KEY' dist/packages
```

- **The build is what was staged**: the `shasum` that `npm pack` prints for each package is the one in the log of the release workflow. If it is not, the scan says nothing about the staged packages: find out why before approving.
- **No credentials**: gitleaks finds no leaks, and `grep` prints nothing.
- **No files that should not be there**: the list `npm pack` prints has only the bundles, the built Web UI, the plugin's hooks and manifests, `README.md` and `LICENSE`; no `.env`, `.npmrc`, source maps, logs or databases.

If something is wrong, do not approve: reject both with `npm stage reject <stage-id>`, fix it, and release a new version. A credential that got this far is to be revoked too, as it was uploaded to npm.

## The first publish, and npm's settings

Trusted publishing can be set up only for a package that is on npm. Publish each package once from your machine, the first time only.

```sh
pnpm build:packages
(cd dist/packages/cli && npm publish)
(cd dist/packages/claude-plugin && npm publish)
```

Then, in the Settings of each package on npmjs.com:

- Trusted Publisher: GitHub Actions, repository `ikenox/kaiko`, workflow `release.yml`, environment `npm`. Allowed actions: `npm stage publish` only (direct `npm publish` and `npm dist-tag` off).
- Publishing access: "Require two-factor authentication and disallow tokens", so that only trusted publishing can publish.

A new trusted publisher expires unless it publishes within two days, and it cannot be edited, only deleted and made again. Set it up right before pushing a release tag.
