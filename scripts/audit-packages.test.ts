import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';

import { auditFiles } from './audit-packages';

const MACHINE = '/home/builder';

let packages: string;

const write = (path: string, content = '') => {
  const full = join(packages, path);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, content);
};

beforeEach(() => {
  packages = mkdtempSync(join(tmpdir(), 'stetline-audit-packages-'));
  for (const folder of ['cli', 'claude-plugin']) {
    for (const file of [
      'LICENSE',
      'README.md',
      'package.json',
      'dist/cli.js',
      'dist/node-DuvKEUfL.js',
      'web/dist/index.html',
      'web/dist/assets/index-a-xFPCMF.css',
      'web/dist/assets/actionscript-3-Cs6JJXT5.js',
      'web/dist/assets/icon-Bc7W-WP3.svg',
    ]) {
      write(`${folder}/${file}`);
    }
  }
  for (const file of [
    '.claude-plugin/plugin.json',
    '.mcp.json',
    'hooks/hooks.json',
    'hooks/register.ts',
    'hooks/feedback-row.tsx',
  ]) {
    write(`claude-plugin/${file}`);
  }
});

afterEach(() => {
  rmSync(packages, { recursive: true, force: true });
});

describe('auditFiles', () => {
  test('finds nothing in packages with only the files that belong in them', () => {
    expect(auditFiles(packages, [MACHINE])).toEqual([]);
  });

  test.each([
    'cli/.env',
    'cli/.npmrc',
    'cli/dist/cli.js.map',
    'cli/web/dist/assets/index.js.map',
    'cli/web/dist/assets/drawing-Bc7W-WP3.svg',
    'cli/stetline.sqlite',
    'cli/hooks/register.ts',
    'claude-plugin/hooks/register.test.ts',
    'claude-plugin/hooks/nested/register.ts',
  ])('reports %s, which does not belong in the package', (file) => {
    write(file);
    expect(auditFiles(packages, [MACHINE])).toEqual([
      `${file}: not a file known to belong in the package`,
    ]);
  });

  test('reports a symbolic link, also under the name of a file that belongs', () => {
    rmSync(join(packages, 'cli/LICENSE'));
    symlinkSync(join(packages, 'cli/README.md'), join(packages, 'cli/LICENSE'));
    expect(auditFiles(packages, [MACHINE])).toEqual([
      'cli/LICENSE: not a file known to belong in the package',
    ]);
  });

  test('reports a folder that is not a package', () => {
    write('.built/dist/cli.js');
    expect(auditFiles(packages, [MACHINE])).toEqual(['.built: not a known package']);
  });

  test.each([
    `${MACHINE}/stetline`,
    '//registry.npmjs.org/:_authToken=x',
    '-----BEGIN PRIVATE KEY-----',
  ])('reports a file that contains %s', (content) => {
    write('cli/dist/cli.js', `const x = "${content}";`);
    expect(auditFiles(packages, [MACHINE])).toEqual([
      expect.stringMatching(/^cli\/dist\/cli\.js: contains /),
    ]);
  });

  test('throws when a package is missing', () => {
    rmSync(join(packages, 'cli'), { recursive: true });
    expect(() => auditFiles(packages, [MACHINE])).toThrow('ENOENT');
  });
});
