/// <reference types="node" />
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { GitFixture } from './git-fixture';

/** The hooks a tripwire is set on: the ones Stetline's own git commands would run. */
const HOOKS = ['reference-transaction', 'post-index-change'] as const;

/**
 * Programs a repository could have git run, each of which, when run, writes its name to a marker
 * file outside the repository: what tells that git ran code the repository chose.
 */
export class Tripwire {
  readonly #dir = mkdtempSync(join(tmpdir(), 'stetline-tripwire-'));
  readonly #marker = join(this.#dir, 'marker');

  /** The names of the programs that ran, in order. */
  get ran(): readonly string[] {
    return existsSync(this.#marker)
      ? readFileSync(this.#marker, 'utf8')
          .split('\n')
          .filter((line) => line !== '')
      : [];
  }

  reset(): void {
    rmSync(this.#marker, { force: true });
  }

  dispose(): void {
    rmSync(this.#dir, { recursive: true, force: true });
  }

  /**
   * Commits, at `path` in `repo`'s working tree, a directory shaped like a bare repository whose
   * configuration takes the directory itself as its working tree and runs a file system monitor
   * and hooks committed beside it. Returns the directory.
   */
  plantBareRepository(repo: GitFixture, path: string): string {
    const head = repo.git('rev-parse', 'HEAD');
    const dir = join(repo.dir, path);
    repo.write({
      [`${path}/HEAD`]: ['ref: refs/heads/main'],
      // Its objects are the outer repository's, so that its HEAD is a commit.
      [`${path}/objects/info/alternates`]: ['../../.git/objects'],
      [`${path}/refs/heads/main`]: [head],
      [`${path}/config`]: [
        '[core]',
        '\trepositoryformatversion = 0',
        '\tworktree = .',
        `\tfsmonitor = ${join(dir, 'fsmonitor')}`,
        '\thooksPath = hooks',
        '[stetline]',
        '\tmainline = main',
      ],
    });
    this.#writePrograms(repo, path);
    repo.commit(`plant ${path}`);
    return dir;
  }

  /**
   * Commits a file system monitor and hooks to `repo`, and points its configuration
   * (`core.fsmonitor`, `core.hooksPath`) at them, as a repository with committed hooks does.
   */
  arm(repo: GitFixture): void {
    this.#writePrograms(repo, 'tripwire');
    repo.commit('add the tripwire');
    repo.git('config', 'core.fsmonitor', join(repo.dir, 'tripwire/fsmonitor'));
    repo.git('config', 'core.hooksPath', 'tripwire/hooks');
  }

  /** Writes the executable monitor `<path>/fsmonitor` and hooks `<path>/hooks/*`. */
  #writePrograms(repo: GitFixture, path: string): void {
    const programs = ['fsmonitor', ...HOOKS.map((hook) => `hooks/${hook}`)];
    for (const program of programs) {
      const name = program.split('/').at(-1) ?? program;
      repo.write({ [`${path}/${program}`]: ['#!/bin/sh', `echo ${name} >> '${this.#marker}'`] });
      chmodSync(join(repo.dir, path, program), 0o755);
    }
  }
}
