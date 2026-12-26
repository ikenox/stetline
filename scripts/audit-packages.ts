// Audits the npm packages in dist/packages before they are published (docs/release.md): fails if
// they hold a file that is not known to belong in them, a path of the machine that built them, or
// a credential. Credentials are looked for with gitleaks, which has to be installed.
//
//   pnpm build:packages && pnpm audit:packages

import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));

/** The files both packages may have. */
const COMMON: readonly RegExp[] = [
  /^LICENSE$/,
  /^README\.md$/,
  /^package\.json$/,
  /^dist\/[\w-]+\.js$/,
  /^web\/dist\/index\.html$/,
  /^web\/dist\/assets\/[\w.-]+\.(?:js|css)$/,
  /^web\/dist\/assets\/icon-[\w-]+\.svg$/,
];

/** The files each package may have, by its folder. Anything else is a problem. */
const ALLOWED: Readonly<Record<string, readonly RegExp[]>> = {
  cli: COMMON,
  'claude-plugin': [
    ...COMMON,
    /^\.claude-plugin\/plugin\.json$/,
    /^\.mcp\.json$/,
    /^hooks\/hooks\.json$/,
    /^hooks\/(?!.*\.test\.)[\w.-]+\.tsx?$/,
  ],
};

/** Text that is in no package, besides the paths of the machine. */
const FORBIDDEN: readonly string[] = ['_authToken', 'PRIVATE KEY-----'];

/**
 * Looks through the packages in `packages` (dist/packages) and returns the problems found, one
 * line each. `machinePaths` are the paths that would tell about the machine that built them.
 */
export const auditFiles = (packages: string, machinePaths: readonly string[]): string[] => {
  const problems: string[] = [];
  for (const folder of readdirSync(packages)) {
    if (!(folder in ALLOWED)) {
      problems.push(`${folder}: not a known package`);
    }
  }
  for (const [folder, allowed] of Object.entries(ALLOWED)) {
    const root = join(packages, folder);
    const entries = readdirSync(root, { recursive: true, withFileTypes: true });
    for (const entry of entries.filter((e) => !e.isDirectory())) {
      const path = join(entry.parentPath, entry.name);
      const file = relative(root, path).split(sep).join('/');
      if (!entry.isFile() || !allowed.some((pattern) => pattern.test(file))) {
        problems.push(`${folder}/${file}: not a file known to belong in the package`);
      }
      if (entry.isFile()) {
        const content = readFileSync(path, 'utf8');
        for (const text of [...machinePaths, ...FORBIDDEN]) {
          if (content.includes(text)) {
            problems.push(`${folder}/${file}: contains ${text}`);
          }
        }
      }
    }
  }
  return problems;
};

if (import.meta.main) {
  const packages = join(ROOT, 'dist/packages');
  const problems = auditFiles(packages, [ROOT, homedir()]);
  for (const problem of problems) {
    process.stderr.write(`${problem}\n`);
  }
  if (problems.length > 0) {
    process.exitCode = 1;
  }
  try {
    // An "allow" comment in a bundled dependency is not ours to trust.
    execFileSync(
      'gitleaks',
      ['dir', packages, '--no-banner', '--redact', '--verbose', '--ignore-gitleaks-allow'],
      { stdio: 'inherit' },
    );
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  }
}
