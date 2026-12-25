import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';

import { releaseTag, releaseTagOf } from './release-tag';

const git = (cwd: string, ...args: string[]): string =>
  execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

let dir: string;
let remote: string;
let clone: string;

const commitVersion = (version: string) => {
  writeFileSync(join(clone, 'package.json'), JSON.stringify({ private: true, version }));
  git(clone, 'add', '.');
  git(clone, 'commit', '--quiet', '--message', version);
};

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'stetline-release-tag-'));
  remote = join(dir, 'remote.git');
  clone = join(dir, 'clone');
  git(dir, 'init', '--quiet', '--bare', '--initial-branch', 'main', remote);
  git(dir, 'clone', '--quiet', remote, clone);
  git(clone, 'switch', '--quiet', '--create', 'main');
  // releaseTag makes an annotated tag, which needs a tagger: CI has no git identity of its own.
  git(clone, 'config', 'user.name', 't');
  git(clone, 'config', 'user.email', 't@example.com');
  commitVersion('1.2.3');
  git(clone, 'push', '--quiet', 'origin', 'main');
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe('releaseTag', () => {
  test('tags the tip of origin/main with v<version> and pushes the tag', () => {
    expect(releaseTag(clone)).toBe('v1.2.3');
    expect(git(remote, 'rev-parse', 'v1.2.3^{commit}')).toBe(git(clone, 'rev-parse', 'HEAD'));
  });

  test('refuses a commit that is not the tip of origin/main', () => {
    git(clone, 'switch', '--quiet', '--create', 'feature');
    commitVersion('1.2.4');
    expect(() => releaseTag(clone)).toThrow('HEAD is not origin/main');
    expect(git(remote, 'tag', '--list')).toBe('');
  });

  test('refuses uncommitted changes', () => {
    writeFileSync(join(clone, 'other.txt'), 'x');
    expect(() => releaseTag(clone)).toThrow('uncommitted changes');
  });

  test('refuses a version that is tagged already, also when only the remote has the tag', () => {
    git(clone, 'tag', 'v1.2.3');
    git(clone, 'push', '--quiet', 'origin', 'v1.2.3');
    git(clone, 'tag', '--delete', 'v1.2.3');
    expect(() => releaseTag(clone)).toThrow('v1.2.3 is tagged already');
  });
});

describe('releaseTagOf', () => {
  test('throws when the root package.json has no version', () => {
    writeFileSync(join(clone, 'package.json'), JSON.stringify({ private: true }));
    expect(() => releaseTagOf(clone)).toThrow('no version');
  });
});
