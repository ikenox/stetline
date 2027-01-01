/// <reference types="node" />
import { execFileSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';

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

/**
 * A directory with a `gh` that answers `gh pr view <number>` with the pull requests it is given and
 * fails for any other, for tests of what runs the GitHub CLI.
 */
export class GhFixture {
  readonly #dir = mkdtempSync(join(tmpdir(), 'stetline-gh-'));

  /** `PATH` with this `gh` before any other. */
  get path(): string {
    return `${this.#dir}${delimiter}${process.env['PATH'] ?? ''}`;
  }

  /** Has pull request `number` be from `head`, at `commit`, into `base`. */
  pullRequest(number: number, head: string, base: string, commit: string): void {
    const answer = {
      headRefName: head,
      baseRefName: base,
      headRefOid: commit,
      isCrossRepository: false,
    };
    writeFileSync(join(this.#dir, `${number}.json`), JSON.stringify(answer));
    const gh = join(this.#dir, 'gh');
    writeFileSync(gh, '#!/bin/sh\n[ "$2" = view ] && exec cat "$(dirname "$0")/$3.json"\nexit 1\n');
    chmodSync(gh, 0o755);
  }

  dispose(): void {
    rmSync(this.#dir, { recursive: true, force: true });
  }
}

/** `count` numbered lines with a prefix, e.g. `lines('a', 3)` is `a1, a2, a3`. */
export const lines = (prefix: string, count: number): string[] =>
  Array.from({ length: count }, (_, index) => `${prefix}${index + 1}`);

/**
 * A directory with an editor's command that records the arguments it is run with, for tests of what
 * opens an editor.
 */
export class EditorFixture {
  readonly #dir = mkdtempSync(join(tmpdir(), 'stetline-editor-'));
  readonly #log = join(this.#dir, 'log');

  /** `PATH` with the commands made before any other. */
  get path(): string {
    return `${this.#dir}${delimiter}${process.env['PATH'] ?? ''}`;
  }

  /** Makes a command, which ends with `exitCode`. */
  command(name: string, exitCode = 0): void {
    const file = join(this.#dir, name);
    writeFileSync(
      file,
      `#!/bin/sh\n{ printf '%s' ${name}; printf '|%s' "$@"; echo; } >> '${this.#log}'\nexit ${exitCode}\n`,
    );
    chmodSync(file, 0o755);
  }

  /** What was run, each as the command and its arguments. */
  runs(): string[][] {
    return existsSync(this.#log)
      ? readFileSync(this.#log, 'utf8')
          .trimEnd()
          .split('\n')
          .map((line) => line.split('|'))
      : [];
  }

  dispose(): void {
    rmSync(this.#dir, { recursive: true, force: true });
  }
}
