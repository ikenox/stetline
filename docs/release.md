# Releasing

Stetline is published to npm as two packages, the second in the `stetline` organization:

- `stetline`: the CLI, from `packages/cli`. `npx stetline` opens the review in the browser, and `npx stetline mcp` serves the MCP tools to any MCP client.
- `@stetline/claude-plugin`: the stetline plugin for Claude Code, from `packages/claude-plugin`. The marketplace (`.claude-plugin/marketplace.json`) stays in this repository, and its `stetline` entry points to this package.

`pnpm build:packages` (`scripts/build-packages.ts`) builds both into `dist/packages`. The packages of the workspace (`@stetline/*`) are not published: they go into the bundle.

## What the packages keep to

- **They have no dependencies.** The CLI and the MCP server are bundled with their dependencies. Claude Code could install a plugin's dependencies on the user's machine, but then a newer version of a dependency, published after the release, could come in; bundled, the dependencies are the ones the lockfile had when the packages were built.
- **The plugin carries the CLI's bundle itself**, and does not depend on `stetline`: so it works without Claude Code installing anything for it, and without a network when it runs.
- **They have no source.** The Web UI goes in built. The app server serves a Web UI that has no source as it is, without building it again. So `--dev` does not work with the published packages (Vite is not in them either).

## Version

A release covers the whole repository, so its version is the repository's: `version` in the root `package.json`, and nowhere else. `pnpm build:packages` writes it into both packages and into the published plugin's `plugin.json`. Claude Code decides whether a plugin has an update by that `plugin.json` version, so a release does not reach users until it goes up.

The repository's own `plugin.json` has no version: Claude Code reads it only when Stetline is developed, and then takes the commit as the version. The marketplace entry has no `version` either (with both, `plugin.json` silently wins).

## How to release

1. Raise `version` in the root `package.json` and merge it into main.
2. On main, pulled, tag that version and push the tag:

   ```sh
   pnpm release:tag
   ```

   It tags `v<version>` (`scripts/release-tag.ts`), and refuses unless the commit is the tip of `origin/main`, nothing is left uncommitted, and the version has no tag yet. Wait for CI on main to pass first: the release workflow does not run the checks and tests again.

3. The pushed tag runs `.github/workflows/release.yml`, which builds the packages, audits them ([below](#auditing-the-packages)) and stages both on npm (`npm stage publish`). It uploads through trusted publishing (OIDC), so the repository holds no token.
4. Check that what was staged is what the tag builds ([below](#checking-what-was-staged)). A published version cannot be taken back for certain, so this comes before the approval.
5. Approve both staged versions, with 2FA: on npmjs.com, in each package's "Staged Packages" tab, or with `npm stage list` and `npm stage approve <stage-id>` (npm 11.15.0 or later). Only then do they become `latest`. The workflow cannot approve, so whoever takes over CI or GitHub still cannot publish a version on their own.

Approve the CLI and the plugin together: they carry the same bundle and are meant to go out as one release.

## Auditing the packages

`pnpm audit:packages` (`scripts/audit-packages.ts`) fails if `dist/packages` holds something that must not be public:

- **A file not known to belong in the packages**, e.g. `.env`, `.npmrc` or a source map. The script lists the files that belong; when a package gets a new kind of file, add it there.
- **A path of the machine that built them**: the repository's folder or the home folder.
- **A credential**, found by [gitleaks](https://github.com/gitleaks/gitleaks), which has to be installed to run the audit on your machine.

The release workflow runs it on the very files it then stages, and stages nothing if it fails. Building, auditing and staging are jobs of their own, and only the last can publish to npm: neither the dependencies the build installs nor gitleaks run where they could publish. What a dependency does to the packages while they are built is not kept out by this.

The actions of others that the workflows use are pinned to a commit, not to a tag, which can be moved. CI runs it on every pull request and on main, so that a problem shows up before a version is tagged.

## The oldest Node.js supported

`engines` in `packages/cli/package.json` names the oldest Node.js the packages support, and both published packages take it from there. `node:sqlite` sets it: 24.15.0 is the first version of Node.js 24 that has it without a warning that it is experimental.

The tests run on the Node.js of `devEngines`, so on every pull request and on main, CI also runs a smoke test that starts the built packages on that oldest version (`scripts/smoke-test-packages.ts`). When you change `engines`, change the version in `README.md` and `README.ja.md`, and the build target in `scripts/build-packages.ts`, to match.

## Checking what was staged

The audit in the workflow does not help when CI or GitHub itself is taken over. So before approving, on the commit of the release tag, with nothing uncommitted, build the packages on your machine:

```sh
pnpm install --frozen-lockfile
pnpm build:packages
(cd dist/packages/cli && npm pack --dry-run)
(cd dist/packages/claude-plugin && npm pack --dry-run)
```

The `shasum` that `npm pack` prints for each package must be that of the staged version, as npm shows it (`npm stage view <stage-id>`), not only as the workflow's log says. If it is not, find out why before approving.

If something is wrong, do not approve: reject both with `npm stage reject <stage-id>`, fix it, and release a new version. A credential that got this far is to be revoked too, as it was uploaded to npm.

## The first publish, and npm's settings

Trusted publishing can be set up only for a package that is on npm. Publish each package once from your machine, the first time only.

```sh
pnpm build:packages
(cd dist/packages/cli && npm publish)
(cd dist/packages/claude-plugin && npm publish)
```

Then, in the Settings of each package on npmjs.com:

- Trusted Publisher: GitHub Actions, repository `ikenox/stetline`, workflow `release.yml`, environment `npm`. Allowed actions: `npm stage publish` only (direct `npm publish` and `npm dist-tag` off).
- Publishing access: "Require two-factor authentication and disallow tokens", so that only trusted publishing can publish.

A new trusted publisher expires unless it publishes within two days, and it cannot be edited, only deleted and made again. Set it up right before pushing a release tag.
