// Tags a release (docs/release.md): makes v<version of the root package.json> on the commit at
// the tip of origin/main, and pushes it to origin, which runs .github/workflows/release.yaml.
//
//   pnpm release:tag

import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/** The branch releases are made from. */
const MAIN = 'origin/main';

const git = (cwd: string, ...args: string[]): string =>
  execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

/** The release tag of the version in the root package.json of `root`. */
export const releaseTagOf = (root: string): string => {
  const manifest: unknown = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  const version =
    typeof manifest === 'object' && manifest !== null && 'version' in manifest
      ? manifest.version
      : undefined;
  if (typeof version !== 'string') {
    throw new Error('the root package.json has no version');
  }
  return `v${version}`;
};

/**
 * Tags the working tree's commit as the release of its version and pushes the tag, if the commit
 * is the tip of origin/main, nothing is left uncommitted, and the version has no tag yet. Returns
 * the tag; throws with the reason otherwise.
 */
export const releaseTag = (root: string): string => {
  const tag = releaseTagOf(root);
  git(root, 'fetch', '--quiet', '--tags', 'origin');
  if (git(root, 'status', '--porcelain') !== '') {
    throw new Error('the working tree has uncommitted changes');
  }
  if (git(root, 'rev-parse', 'HEAD') !== git(root, 'rev-parse', MAIN)) {
    throw new Error(`HEAD is not ${MAIN}: switch to main and pull it first`);
  }
  if (git(root, 'tag', '--list', tag) !== '') {
    throw new Error(`${tag} is tagged already: raise the version in package.json first`);
  }
  git(root, 'tag', '--annotate', tag, '--message', tag);
  git(root, 'push', '--quiet', 'origin', `refs/tags/${tag}`);
  return tag;
};

if (import.meta.main) {
  try {
    const tag = releaseTag(git(process.cwd(), 'rev-parse', '--show-toplevel'));
    process.stdout.write(`Pushed ${tag}: the release workflow stages it on npm.\n`);
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  }
}
