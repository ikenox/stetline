import type {
  CommandOptions,
  CommandResult,
  CommandRunner,
  FileContent,
  LocalBranch,
  LocalRepository,
  CommitLookup,
  Mainline,
  RefLookup,
} from '@stetline/application';
import { parseUnifiedDiff } from '@stetline/lineage';
import type { Ancestry, Commit, SnapshotRef } from '@stetline/lineage';
import type { EdgeDiff } from '@stetline/lineage';

export class GitCommandError extends Error {
  override readonly name = 'GitCommandError';
}

/** Thrown when the mainline cannot be determined; never guessed. */
export class MainlineUnknownError extends Error {
  override readonly name = 'MainlineUnknownError';
}

/**
 * Options every git that Stetline starts takes, so that what a repository holds or configures
 * cannot have git run a program: no hooks, no file system monitor, and no bare repository found by
 * looking up from the working directory, which a committed directory shaped like one would be (a
 * bare repository named by `GIT_DIR` or `--git-dir` is still used).
 */
export const GIT_SAFETY_OPTIONS = [
  '-c',
  'safe.bareRepository=explicit',
  '-c',
  'core.fsmonitor=false',
  '-c',
  'core.hooksPath=/dev/null',
] as const;

/** The command line that runs git with `args`, with the options every git Stetline starts takes. */
export const gitCommand = (args: readonly string[]): readonly string[] => [
  'git',
  ...GIT_SAFETY_OPTIONS,
  ...args,
];

/**
 * Options that make `git diff` output the same regardless of the user's configuration: `a/` and
 * `b/` prefixes, no colors or external tools, rename detection, unquoted UTF-8 paths, paths
 * relative to the repository root, and the full names of the sides' blobs.
 */
export const DIFF_ARGS = [
  '-c',
  'core.quotePath=false',
  'diff',
  '--no-color',
  '--no-ext-diff',
  '--no-textconv',
  '--no-relative',
  '--find-renames',
  '--src-prefix=a/',
  '--dst-prefix=b/',
  '--unified=3',
  '--full-index',
] as const;

/**
 * The name that what Stetline keeps in a repository goes by: its data directory, its index, its
 * refs (`refs/<name>/`) and its section of the git configuration.
 */
export const REPOSITORY_NAMESPACE = 'stetline';

const INDEX_NAME = `${REPOSITORY_NAMESPACE}-index`;
const MAINLINE_CONFIG = `${REPOSITORY_NAMESPACE}.mainline`;
const EDITOR_CONFIG = `${REPOSITORY_NAMESPACE}.editor`;

/**
 * How long a snapshot waits, in milliseconds between attempts, while another process holds the
 * lock of Stetline's index. A lock still held after that is reported, as it may be left behind.
 */
const INDEX_LOCK_RETRY_DELAYS = [50, 100, 200, 400, 800] as const;

const isIndexLocked = (stderr: string): boolean =>
  [`${INDEX_NAME}.lock: File exists`, `${INDEX_NAME}.lock': File exists`].some((message) =>
    stderr.includes(message),
  );

const SNAPSHOT_REF_PREFIX = `refs/${REPOSITORY_NAMESPACE}/snapshots`;

/** The ref that keeps a snapshot reachable. */
export const snapshotRef = (snapshot: SnapshotRef): string =>
  `${SNAPSHOT_REF_PREFIX}/${snapshot.head}/${snapshot.tree}`;

const LOCAL_BRANCH = 'refs/heads/';
const REMOTE_BRANCH = 'refs/remotes/';

/** Messages in English, so that git's warnings can be read whatever the user's language. */
const ENGLISH = { LC_ALL: 'C' } as const;

/** Whether git warned that a name matches several refs. */
const isAmbiguous = (stderr: string): boolean => /refname '.*' is ambiguous/.test(stderr);

/** A ref's name without the prefix of its kind, e.g. `origin/main` for `refs/remotes/origin/main`. */
const shortName = (ref: string): string => ref.replace(/^refs\/(?:heads|remotes|tags)\//, '');

/** A local repository accessed through the `git` command. */
export class GitRepository implements LocalRepository {
  readonly #runner: CommandRunner;
  readonly #cwd: string;
  #snapshotting: Promise<unknown> = Promise.resolve();
  #root: (() => Promise<string>) | undefined;
  #indexPath: (() => Promise<string>) | undefined;

  constructor(runner: CommandRunner, cwd: string) {
    this.#runner = runner;
    this.#cwd = cwd;
  }

  /** Asked of git once: the working directory never moves to another working tree. */
  root(): Promise<string> {
    this.#root ??= this.#once(async () =>
      (await this.#git(['rev-parse', '--show-toplevel'])).trim(),
    );
    return this.#root();
  }

  /** Keeps the answer of a call that always has the same; a failed call is made again. */
  #once<T>(call: () => Promise<T>): () => Promise<T> {
    let kept: Promise<T> | undefined;
    return () => {
      kept ??= call().catch((error: unknown) => {
        kept = undefined;
        throw error;
      });
      return kept;
    };
  }

  /** The default editor to open lines in, `stetline.editor` of the git configuration, or null when unset. */
  async editor(): Promise<string | null> {
    const { exitCode, stdout } = await this.#run(['config', '--get', EDITOR_CONFIG]);
    return exitCode === 0 ? stdout.trim() : null;
  }

  /** Sets `stetline.editor` in the repository's configuration, which its working trees share. */
  async setEditor(editor: string): Promise<void> {
    await this.#git(['config', '--local', EDITOR_CONFIG, editor]);
  }

  async branch(): Promise<string | null> {
    const result = await this.#run(['symbolic-ref', '--quiet', 'HEAD']);
    const ref = result.stdout.trim();
    return result.exitCode === 0 && ref.startsWith(LOCAL_BRANCH)
      ? ref.slice(LOCAL_BRANCH.length)
      : null;
  }

  /**
   * The directories of the working tree: its root, its own git directory (which has its HEAD),
   * and the git directory every working tree of the repository shares (which has the refs). The
   * two git directories are one but in a linked working tree (`git worktree`).
   */
  async directories(): Promise<{
    readonly worktree: string;
    readonly gitDir: string;
    readonly commonDir: string;
  }> {
    // One call each, so that a path with a line break in it is read whole; only git's own line
    // break is taken off.
    const path = async (option: string) =>
      (await this.#git(['rev-parse', '--path-format=absolute', option])).replace(/\n$/, '');
    return {
      worktree: await path('--show-toplevel'),
      gitDir: await path('--git-dir'),
      commonDir: await path('--git-common-dir'),
    };
  }

  /**
   * The paths among `paths` (from the working tree's root) that the repository ignores, or whose
   * contents git does not track: inside a submodule, or beyond a symbolic link.
   */
  async ignored(paths: readonly string[]): Promise<ReadonlySet<string>> {
    if (paths.length === 0) {
      return new Set();
    }
    // Paths are read and written unquoted, separated by NUL (`-z --stdin`), and from `./`, so
    // that a name like `:(top)x` is not read as pathspec magic. Exit code 1: none ignored.
    const result = await this.#run(['check-ignore', '-z', '--stdin'], {
      cwd: await this.root(),
      stdin: paths.map((path) => `./${path}\0`).join(''),
    });
    if (result.exitCode === 0 || result.exitCode === 1) {
      return new Set(
        result.stdout
          .split('\0')
          .filter((path) => path !== '')
          .map((path) => path.replace(/^\.\//, '')),
      );
    }
    // One path git does not take (in a submodule, beyond a symbolic link) fails them all: the
    // paths are asked again in halves, and a path git does not take alone is as good as ignored.
    if (/^fatal: pathspec .* (?:is in submodule|is beyond a symbolic link)/im.test(result.stderr)) {
      if (paths.length === 1) {
        return new Set(paths);
      }
      const half = Math.ceil(paths.length / 2);
      const [first, second] = await Promise.all([
        this.ignored(paths.slice(0, half)),
        this.ignored(paths.slice(half)),
      ]);
      return new Set([...first, ...second]);
    }
    throw new GitCommandError(`git check-ignore failed: ${result.stderr.trim()}`);
  }

  /** The directory for Stetline's data, shared by every working tree of the repository. */
  async dataDirectory(): Promise<string> {
    const common = await this.#git(['rev-parse', '--path-format=absolute', '--git-common-dir']);
    return `${common.trim()}/${REPOSITORY_NAMESPACE}`;
  }

  async head(): Promise<string> {
    return (await this.#git(['rev-parse', '--verify', 'HEAD^{commit}'])).trim();
  }

  /**
   * The mainline is `stetline.mainline` from the git configuration, or else the remote's default
   * branch `refs/remotes/origin/HEAD`.
   */
  async mainline(): Promise<Mainline> {
    const configured = await this.#run(['config', '--get', MAINLINE_CONFIG]);
    let ref = configured.exitCode === 0 ? configured.stdout.trim() : '';
    if (ref === '') {
      const remoteHead = await this.#run(['symbolic-ref', '--quiet', 'refs/remotes/origin/HEAD']);
      ref = remoteHead.exitCode === 0 ? remoteHead.stdout.trim() : '';
    }
    if (ref === '') {
      throw new MainlineUnknownError(
        `The mainline is unknown. Run \`git remote set-head origin --auto\`, or set it with \`git config ${MAINLINE_CONFIG} <ref>\`.`,
      );
    }
    const commit = await this.commit(ref);
    if (commit.kind !== 'commit') {
      throw new MainlineUnknownError(
        commit.kind === 'ambiguous'
          ? `The mainline ${ref} matches several refs. Name it in full in \`git config ${MAINLINE_CONFIG}\`, e.g. refs/heads/${ref} or refs/remotes/${ref}.`
          : `The mainline ${ref} is not a commit.`,
      );
    }
    return { name: shortName(ref), commit: commit.sha };
  }

  /**
   * The commit a name stands for, as `git rev-parse` resolves it; a name that git warns matches
   * several refs is reported as ambiguous rather than taken as the first of them.
   */
  async commit(name: string): Promise<CommitLookup> {
    if (name.startsWith('-')) {
      return { kind: 'missing' };
    }
    const result = await this.#run(
      ['-c', 'core.warnAmbiguousRefs=true', 'rev-parse', '--verify', `${name}^{commit}`],
      { env: ENGLISH },
    );
    if (result.exitCode !== 0) {
      return { kind: 'missing' };
    }
    return isAmbiguous(result.stderr)
      ? { kind: 'ambiguous' }
      : { kind: 'commit', sha: result.stdout.trim() };
  }

  /** The ref a name stands for, as `git rev-parse --symbolic-full-name` resolves it. */
  async ref(name: string): Promise<RefLookup> {
    if (name.startsWith('-')) {
      return { kind: 'missing' };
    }
    const result = await this.#run(
      ['-c', 'core.warnAmbiguousRefs=true', 'rev-parse', '--verify', '--symbolic-full-name', name],
      { env: ENGLISH },
    );
    const ref = result.stdout.trim();
    if (result.exitCode !== 0) {
      return { kind: 'missing' };
    }
    if (ref !== '') {
      return { kind: 'ref', ref };
    }
    return isAmbiguous(result.stderr) ? { kind: 'ambiguous' } : { kind: 'not-a-ref' };
  }

  /**
   * The branch's name on its remote. A local branch's is the remote ref of its upstream
   * (`branch.<name>.merge`), when the upstream is on a remote rather than in the repository itself
   * (`.`). A remote-tracking branch's is its name after the remote's, the remote being the
   * configured remote whose name its ref starts with. A remote's name may hold a slash; git keeps
   * one remote's name from being a part of another's, so there is at most one.
   */
  async remoteBranch(ref: string): Promise<string | null> {
    if (ref.startsWith(LOCAL_BRANCH)) {
      const remoteRef = (await this.#upstream(ref))?.remoteRef;
      return remoteRef?.startsWith(LOCAL_BRANCH) === true
        ? remoteRef.slice(LOCAL_BRANCH.length)
        : null;
    }
    if (ref.startsWith(REMOTE_BRANCH)) {
      const remotes = await this.#remotes();
      const remote = remotes.find((name) => ref.startsWith(`${REMOTE_BRANCH}${name}/`));
      const name = remote === undefined ? '' : ref.slice(`${REMOTE_BRANCH}${remote}/`.length);
      return name === '' || name === 'HEAD' ? null : name;
    }
    return null;
  }

  async localBranches(name: string): Promise<readonly LocalBranch[]> {
    const output = await this.#git([
      'for-each-ref',
      '--format=%(refname)%00%(upstream:remotename)%00%(upstream:remoteref)',
      LOCAL_BRANCH,
    ]);
    const refs = output
      .split('\n')
      .filter((line) => line !== '')
      .map((line) => {
        const [ref = '', remote = '', remoteRef = ''] = line.split('\0');
        const isOnRemote = remote !== '' && remote !== '.' && remoteRef.startsWith(LOCAL_BRANCH);
        return { ref, remoteRef: isOnRemote ? remoteRef : ref };
      })
      .filter(({ remoteRef }) => remoteRef === `${LOCAL_BRANCH}${name}`);
    if (refs.length === 0) {
      return [];
    }
    const worktrees = await this.#worktrees();
    return refs.map(({ ref }) => ({
      ref,
      worktrees: worktrees.filter((each) => each.branch === ref).map((each) => each.path),
    }));
  }

  /**
   * The working trees of the repository with the full ref of the branch checked out in each, those
   * whose directory is gone (`prunable`) left out.
   */
  async #worktrees(): Promise<
    readonly { readonly path: string; readonly branch: string | undefined }[]
  > {
    // With `-z`, each attribute ends with a NUL, and each working tree with one more.
    const output = await this.#git(['worktree', 'list', '--porcelain', '-z']);
    return output
      .split('\0\0')
      .map((entry) => entry.split('\0'))
      .filter((attributes) => !attributes.some((each) => /^prunable(?: |$)/.test(each)))
      .flatMap((attributes) => {
        const valueOf = (key: string) =>
          attributes.find((each) => each.startsWith(`${key} `))?.slice(key.length + 1);
        const path = valueOf('worktree');
        return path === undefined ? [] : [{ path, branch: valueOf('branch') }];
      });
  }

  async trackingBranches(name: string): Promise<readonly string[]> {
    const refs = new Set(
      (await this.#remotes()).map((remote) => `${REMOTE_BRANCH}${remote}/${name}`),
    );
    return this.#existing(refs);
  }

  /** The refs among `refs` that there are. */
  async #existing(refs: ReadonlySet<string>): Promise<readonly string[]> {
    // Without a pattern, git would list every ref.
    if (refs.size === 0) {
      return [];
    }
    // A pattern also matches the refs under it: only the refs asked for are kept.
    return (await this.#git(['for-each-ref', '--format=%(refname)', ...refs]))
      .split('\n')
      .filter((found) => refs.has(found));
  }

  /**
   * A local branch's upstream when it is on a remote: its ref there, and the remote-tracking ref
   * that follows it (empty when none does).
   */
  async #upstream(
    ref: string,
  ): Promise<{ readonly remoteRef: string; readonly tracking: string } | null> {
    const output = await this.#git([
      'for-each-ref',
      '--format=%(refname)%00%(upstream:remotename)%00%(upstream:remoteref)%00%(upstream)',
      ref,
    ]);
    for (const line of output.split('\n')) {
      const [name, remote = '', remoteRef = '', tracking = ''] = line.split('\0');
      if (name === ref && remote !== '' && remote !== '.') {
        return { remoteRef, tracking };
      }
    }
    return null;
  }

  async #remotes(): Promise<readonly string[]> {
    return (await this.#git(['remote'])).split('\n').filter((name) => name !== '');
  }

  /**
   * Told from the remote-tracking refs alone, which git updates at a push and a fetch: nothing is
   * asked of the remote.
   */
  async unpushed(ref: string, commit: string): Promise<boolean> {
    if (!ref.startsWith(LOCAL_BRANCH)) {
      return false;
    }
    const upstream = await this.#upstream(ref);
    const name = ref.slice(LOCAL_BRANCH.length);
    const candidates = new Set(
      upstream === null
        ? (await this.#remotes()).map((remote) => `${REMOTE_BRANCH}${remote}/${name}`)
        : [upstream.tracking].filter((tracking) => tracking !== ''),
    );
    const tracking = await this.#existing(candidates);
    if (tracking.length === 0) {
      return false;
    }
    const ahead = await this.#git([
      'rev-list',
      '--max-count=1',
      commit,
      ...tracking.map((found) => `^${found}`),
    ]);
    return ahead.trim() !== '';
  }

  async mergeBase(a: string, b: string): Promise<string | null> {
    const result = await this.#run(['merge-base', a, b]);
    if (result.exitCode === 1) {
      return null;
    }
    if (result.exitCode !== 0) {
      throw new GitCommandError(`git merge-base ${a} ${b} failed: ${result.stderr.trim()}`);
    }
    return result.stdout.trim();
  }

  async commits(from: string, to: string): Promise<readonly Commit[]> {
    const output = await this.#git([
      'rev-list',
      '--parents',
      '--topo-order',
      '--reverse',
      `${from}..${to}`,
    ]);
    return output
      .split('\n')
      .filter((line) => line !== '')
      .map((line) => {
        const [sha = '', ...parents] = line.split(' ');
        return { sha, parents };
      });
  }

  /**
   * Writes the working tree as a tree object through an index of its own, so the person's index,
   * branches and files stay untouched. That index starts from HEAD, so that `git add --all` keeps
   * the files HEAD has though `.gitignore` matches them, as git does, while leaving out the
   * untracked files it matches; with no commit yet, it starts empty. Snapshots are taken one at a
   * time, since they share that index; when another process holds its lock, the snapshot waits
   * for it a little.
   */
  snapshot(): Promise<string> {
    const taken = this.#snapshotting.then(() => this.#snapshot());
    this.#snapshotting = taken.catch(() => undefined);
    return taken;
  }

  async #snapshot(): Promise<string> {
    const [options, head] = await Promise.all([
      this.#snapshotIndex(),
      this.#run(['rev-parse', '--verify', '--quiet', 'HEAD^{commit}']),
    ]);
    // `--reset` keeps the stats of the files whose contents match HEAD's, so that `git add --all`
    // reads only the files that differ, and replaces the others whatever the working tree holds.
    await this.#gitWaitingForIndex(
      head.exitCode === 0 ? ['read-tree', '--reset', head.stdout.trim()] : ['read-tree', '--empty'],
      options,
    );
    await this.#gitWaitingForIndex(['add', '--all', '--', '.'], options);
    return (await this.#gitWaitingForIndex(['write-tree'], options)).trim();
  }

  /** Where Stetline's own index is used from: the root, with `GIT_INDEX_FILE` set to it. */
  async #snapshotIndex(): Promise<{
    readonly cwd: string;
    readonly env: Readonly<Record<string, string>>;
  }> {
    this.#indexPath ??= this.#once(async () =>
      (await this.#git(['rev-parse', '--path-format=absolute', '--git-path', INDEX_NAME])).trim(),
    );
    const [cwd, indexPath] = await Promise.all([this.root(), this.#indexPath()]);
    return { cwd, env: { GIT_INDEX_FILE: indexPath } };
  }

  /**
   * Whether a snapshot taken now would differ from the snapshot `tree`, found without writing any
   * object: Stetline's own index is set to `tree` (if another snapshot left it elsewhere), its file
   * stats refreshed, and asked what `git add --all` would change.
   */
  snapshotDiffers(tree: string): Promise<boolean> {
    const told = this.#snapshotting.then(() => this.#snapshotDiffers(tree));
    this.#snapshotting = told.catch(() => undefined);
    return told;
  }

  async #snapshotDiffers(tree: string): Promise<boolean> {
    const options = await this.#snapshotIndex();
    const git = (args: readonly string[]) => this.#gitWaitingForIndex(args, options);
    if ((await git(['write-tree'])).trim() !== tree) {
      await git(['read-tree', tree]);
    }
    // Exit code 1 says that some files differ; the stats of the others are refreshed all the same,
    // so that the next look reads only what changed.
    const refreshed = await this.#run(['update-index', '-q', '--refresh'], options);
    if (refreshed.exitCode !== 0 && refreshed.exitCode !== 1) {
      throw new GitCommandError(`git update-index --refresh failed: ${refreshed.stderr.trim()}`);
    }
    return (await git(['add', '--all', '--dry-run', '--', '.'])).trim() !== '';
  }

  async #gitWaitingForIndex(
    args: readonly string[],
    options: { readonly cwd: string; readonly env: Readonly<Record<string, string>> },
  ): Promise<string> {
    for (const delay of INDEX_LOCK_RETRY_DELAYS) {
      const result = await this.#run(args, options);
      if (result.exitCode === 0) {
        return result.stdout;
      }
      if (!isIndexLocked(result.stderr)) {
        throw new GitCommandError(`git ${args.join(' ')} failed: ${result.stderr.trim()}`);
      }
      await new Promise((resolve) => setTimeout(resolve, delay));
    }
    return this.#git(args, options);
  }

  async retain(snapshot: SnapshotRef): Promise<void> {
    await this.#git(['update-ref', snapshotRef(snapshot), snapshot.tree]);
  }

  async release(snapshot: SnapshotRef): Promise<void> {
    await this.#git(['update-ref', '-d', snapshotRef(snapshot)]);
  }

  async diff(from: string, to: string): Promise<EdgeDiff> {
    const result = await this.#run([...DIFF_ARGS, from, to]);
    if (result.exitCode !== 0) {
      return {
        kind: 'unknown',
        reason: result.stderr.trim() || `git diff exited with ${result.exitCode}`,
      };
    }
    if (result.truncated === true) {
      return { kind: 'unknown', reason: 'the diff is too large' };
    }
    return { kind: 'known', files: parseUnifiedDiff(result.stdout) };
  }

  async ancestry(a: string, b: string): Promise<Ancestry> {
    const [left, right] = await Promise.all([this.#resolve(a), this.#resolve(b)]);
    if (left === right) {
      return 'identical';
    }
    if ((await this.#run(['merge-base', '--is-ancestor', left, right])).exitCode === 0) {
      return 'ancestor';
    }
    if ((await this.#run(['merge-base', '--is-ancestor', right, left])).exitCode === 0) {
      return 'descendant';
    }
    return 'diverged';
  }

  async hasCommit(sha: string): Promise<boolean> {
    return (await this.#run(['cat-file', '-e', `${sha}^{commit}`])).exitCode === 0;
  }

  async readBlob(blob: string, maxBytes: number): Promise<FileContent> {
    // The type first: `-s` and `blob` would take another object, or a name git expands.
    const type = await this.#run(['cat-file', '-t', '--end-of-options', blob]);
    if (type.exitCode !== 0 || type.stdout.trim() !== 'blob') {
      return { kind: 'missing' };
    }
    if (Number(await this.#git(['cat-file', '-s', '--end-of-options', blob])) > maxBytes) {
      return { kind: 'too-large' };
    }
    return { kind: 'text', text: await this.#git(['cat-file', 'blob', '--end-of-options', blob]) };
  }

  /**
   * Reads `linguist-generated` from the `.gitattributes` files of the revision itself, not of the
   * working tree, so that a file is judged by the attributes of the state under review. Set or
   * `true` marks a file as generated; anything else does not.
   */
  async generated(revision: string, paths: readonly string[]): Promise<ReadonlySet<string>> {
    if (paths.length === 0) {
      return new Set();
    }
    // `check-attr` reads no attributes, without failing, from a revision it cannot find.
    const tree = (await this.#git(['rev-parse', '--verify', `${revision}^{tree}`])).trim();
    // Paths are read from the root, unquoted and separated by NUL (`-z --stdin`).
    const output = await this.#git(
      ['check-attr', `--source=${tree}`, '-z', '--stdin', 'linguist-generated'],
      { cwd: await this.root(), stdin: paths.map((path) => `${path}\0`).join('') },
    );
    const fields = output.split('\0');
    const generated = new Set<string>();
    for (let index = 0; index + 2 < fields.length; index += 3) {
      const value = fields[index + 2];
      if (value === 'set' || value === 'true') {
        generated.add(fields[index] ?? '');
      }
    }
    return generated;
  }

  async #resolve(revision: string): Promise<string> {
    return (await this.#git(['rev-parse', '--verify', `${revision}^{commit}`])).trim();
  }

  async #git(args: readonly string[], options: CommandOptions = {}): Promise<string> {
    const result = await this.#run(args, options);
    if (result.exitCode !== 0) {
      throw new GitCommandError(`git ${args.join(' ')} failed: ${result.stderr.trim()}`);
    }
    return result.stdout;
  }

  #run(args: readonly string[], options: CommandOptions = {}): Promise<CommandResult> {
    return this.#runner.run(gitCommand(args), { ...options, cwd: options.cwd ?? this.#cwd });
  }
}
