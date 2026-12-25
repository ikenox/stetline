/// <reference types="node" />
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

const ENV = {
  GIT_AUTHOR_NAME: 'Stetline Test',
  GIT_AUTHOR_EMAIL: 'test@example.com',
  GIT_COMMITTER_NAME: 'Stetline Test',
  GIT_COMMITTER_EMAIL: 'test@example.com',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_CONFIG_GLOBAL: '/dev/null',
};

/** A throwaway git repository for tests. */
export class GitFixture {
  readonly dir: string;
  #tick = 0;

  constructor() {
    this.dir = mkdtempSync(join(tmpdir(), 'stetline-test-'));
    this.git('init', '--quiet', '--initial-branch=main');
  }

  git(...args: string[]): string {
    this.#tick++;
    const date = `${1_700_000_000 + this.#tick} +0000`;
    return execFileSync('git', args, {
      cwd: this.dir,
      env: { ...process.env, ...ENV, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date },
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim();
  }

  /** Writes files given as path to lines; `null` deletes the file. */
  write(files: Record<string, readonly string[] | null>): void {
    for (const [path, lines] of Object.entries(files)) {
      const full = join(this.dir, path);
      if (lines === null) {
        rmSync(full, { force: true });
      } else {
        mkdirSync(dirname(full), { recursive: true });
        writeFileSync(full, lines.map((line) => `${line}\n`).join(''));
      }
    }
  }

  /** Writes files, commits everything and returns the commit SHA. */
  commit(message: string, files: Record<string, readonly string[] | null> = {}): string {
    this.write(files);
    this.git('add', '--all');
    this.git('commit', '--quiet', '--allow-empty', '-m', message);
    return this.git('rev-parse', 'HEAD');
  }

  /** Makes `refs/remotes/origin/main` point at `sha` and be the remote's default branch. */
  setMainline(sha: string): void {
    this.git('update-ref', 'refs/remotes/origin/main', sha);
    this.git('symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main');
  }

  dispose(): void {
    rmSync(this.dir, { recursive: true, force: true });
  }
}

/** `count` numbered lines with a prefix, e.g. `lines('a', 3)` is `a1, a2, a3`. */
export const lines = (prefix: string, count: number): string[] =>
  Array.from({ length: count }, (_, index) => `${prefix}${index + 1}`);
