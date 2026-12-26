import type {
  CommandRunner,
  PullRequest,
  PullRequestBranches,
  PullRequests,
} from '@stetline/application';
import { z } from 'zod';

export class GhCommandError extends Error {
  override readonly name = 'GhCommandError';
}

const STATES = { OPEN: 'open', CLOSED: 'closed', MERGED: 'merged' } as const;

/** The most pull requests asked for, from one branch into another. */
const LIMIT = 100;

/** What `gh pr list --json number,title,url,state,headRefOid` answers. */
const ghPullRequests = z.array(
  z
    .object({
      number: z.number().int(),
      title: z.string(),
      url: z.string(),
      state: z.enum(['OPEN', 'CLOSED', 'MERGED']).transform((state) => STATES[state]),
      headRefOid: z.string(),
    })
    .transform(({ headRefOid, ...rest }) => ({ ...rest, commit: headRefOid })),
);

/** What `gh pr view --json headRefName,baseRefName,headRefOid,isCrossRepository` answers. */
const ghBranches = z
  .object({
    headRefName: z.string(),
    baseRefName: z.string(),
    headRefOid: z.string(),
    isCrossRepository: z.boolean(),
  })
  .transform((pr) => ({
    head: pr.headRefName,
    base: pr.baseRefName,
    commit: pr.headRefOid,
    fromFork: pr.isCrossRepository,
  }));

/**
 * The pull requests of the repository on GitHub, looked up with the GitHub CLI (`gh`) as the user
 * signed in to it, on the repository `gh` takes for the working tree (its remotes, or the one set
 * with `gh repo set-default`).
 */
export class GhPullRequests implements PullRequests {
  readonly #runner: CommandRunner;
  readonly #cwd: string;

  constructor(runner: CommandRunner, cwd: string) {
    this.#runner = runner;
    this.#cwd = cwd;
  }

  find(head: string, base: string): Promise<readonly PullRequest[]> {
    return this.#ask(
      'list',
      [
        '--head',
        head,
        '--base',
        base,
        '--state',
        'all',
        '--limit',
        String(LIMIT),
        '--json',
        'number,title,url,state,headRefOid',
      ],
      ghPullRequests,
    );
  }

  branches(number: number): Promise<PullRequestBranches> {
    return this.#ask(
      'view',
      [String(number), '--json', 'headRefName,baseRefName,headRefOid,isCrossRepository'],
      ghBranches,
    );
  }

  /** What `gh pr <command>` answers, as `schema` reads it. */
  async #ask<T extends z.ZodType>(
    command: string,
    args: readonly string[],
    schema: T,
  ): Promise<z.output<T>> {
    const result = await this.#runner.run(
      ['gh', 'pr', command, ...args],
      // Never waits for an answer from the user, nor tells of a newer `gh`.
      { cwd: this.#cwd, env: { GH_PROMPT_DISABLED: '1', GH_NO_UPDATE_NOTIFIER: '1' } },
    );
    if (result.exitCode !== 0) {
      throw new GhCommandError(`gh pr ${command} failed: ${result.stderr.trim()}`);
    }
    const answer = schema.safeParse(JSON.parse(result.stdout));
    if (!answer.success) {
      throw new GhCommandError(
        `gh pr ${command} answered what it was not asked for: ${answer.error.message}`,
      );
    }
    return answer.data;
  }
}
