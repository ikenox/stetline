import { GitRepository } from '@stetline/git';
import { GitFixture, nodeRunner } from '@stetline/git/test-support';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import { gatherChanges, MAX_WAIT_MS, QUIET_MS, watchWorkingTree } from './working-tree-watcher';
import type { WatchOptions } from './working-tree-watcher';

/** An `onChange` that records its calls, and how many ran at once. */
const recorder = () => {
  const calls: number[] = [];
  let running = 0;
  let mostAtOnce = 0;
  /** Makes each call wait until `finish` is called, instead of ending at once. */
  let held: PromiseWithResolvers<void> | undefined;
  const onChange = async () => {
    calls.push(Date.now());
    running++;
    mostAtOnce = Math.max(mostAtOnce, running);
    try {
      await held?.promise;
    } finally {
      running--;
    }
  };
  return {
    onChange,
    calls,
    mostAtOnce: () => mostAtOnce,
    hold: () => {
      held = Promise.withResolvers();
    },
    finish: () => {
      held?.resolve();
      held = undefined;
    },
  };
};

describe('gatherChanges', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  /** Runs every timer due within `ms`, and the promises they start. */
  const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms);

  test('schedules nothing while nothing changes', async () => {
    const { onChange, calls } = recorder();
    gatherChanges(onChange);
    expect(vi.getTimerCount()).toBe(0);
    await pass(60 * 60_000);
    expect(calls).toEqual([]);
  });

  test('tells many changes at once in one call, and leaves no timer after', async () => {
    const { onChange, calls } = recorder();
    const gatherer = gatherChanges(onChange);
    for (let index = 0; index < 10_000; index++) {
      gatherer.changed(`file${index}.ts`);
    }
    // One timer, however many changes.
    expect(vi.getTimerCount()).toBe(1);
    await pass(QUIET_MS - 1);
    expect(calls).toHaveLength(0);
    await pass(1);
    expect(calls).toHaveLength(1);
    expect(vi.getTimerCount()).toBe(0);
    await pass(60_000);
    expect(calls).toHaveLength(1);
  });

  test('tells changes that come closer than the quiet time in one call, once they stop', async () => {
    const { onChange, calls } = recorder();
    const gatherer = gatherChanges(onChange);
    const started = Date.now();
    for (let index = 0; index < 5; index++) {
      gatherer.changed('a.ts');
      await pass(100);
    }
    // The last change came at 400 ms; told when none came for the quiet time after it.
    await pass(QUIET_MS);
    expect(calls).toEqual([started + 400 + QUIET_MS]);
    await pass(60_000);
    expect(calls).toHaveLength(1);
  });

  test('tells changes that never stop every MAX_WAIT_MS, and no more often', async () => {
    const { onChange, calls } = recorder();
    const gatherer = gatherChanges(onChange);
    // A build in watch mode, writing every 50 ms for 20 s.
    for (let elapsed = 0; elapsed < 20_000; elapsed += 50) {
      gatherer.changed('dist/out.js');
      await pass(50);
    }
    expect(calls).toHaveLength(10);
    for (let index = 1; index < calls.length; index++) {
      expect((calls[index] ?? 0) - (calls[index - 1] ?? 0)).toBeGreaterThanOrEqual(MAX_WAIT_MS);
    }
  });

  test('tells bursts apart by the quiet time between them, once each', async () => {
    const { onChange, calls } = recorder();
    const gatherer = gatherChanges(onChange);
    for (let burst = 0; burst < 3; burst++) {
      for (let index = 0; index < 100; index++) {
        gatherer.changed(`b${burst}-${index}.ts`);
      }
      await pass(1_000);
    }
    expect(calls).toHaveLength(3);
  });

  test('runs one call at a time, and tells what came meanwhile in one more call, then stops', async () => {
    const { onChange, calls, mostAtOnce, hold, finish } = recorder();
    const gatherer = gatherChanges(onChange);
    hold();
    gatherer.changed('a.ts');
    await pass(QUIET_MS);
    expect(calls).toHaveLength(1);
    // While that call runs (5 s), changes keep coming.
    for (let elapsed = 0; elapsed < 5_000; elapsed += 10) {
      gatherer.changed(`during${elapsed}.ts`);
      await pass(10);
    }
    expect(calls).toHaveLength(1);
    finish();
    await pass(0);
    expect(calls).toHaveLength(2);
    expect(mostAtOnce()).toBe(1);
    // Nothing more to tell: no further call, and no timer left running.
    await pass(60_000);
    expect(calls).toHaveLength(2);
    expect(vi.getTimerCount()).toBe(0);
  });

  test('a call that makes a change again is told at most once per quiet time, not in a busy loop', async () => {
    // What would happen if Stetline's own writes were seen (watchWorkingTree leaves them out).
    const calls: number[] = [];
    const gatherer = gatherChanges(async () => {
      calls.push(Date.now());
      gatherer.changed('written-by-the-call');
      await Promise.resolve();
    });
    gatherer.changed('a.ts');
    await pass(10_000);
    expect(calls.length).toBeLessThanOrEqual(Math.ceil(10_000 / QUIET_MS));
    for (let index = 1; index < calls.length; index++) {
      expect((calls[index] ?? 0) - (calls[index - 1] ?? 0)).toBeGreaterThanOrEqual(QUIET_MS);
    }
    gatherer.close();
    await pass(10_000);
    expect(vi.getTimerCount()).toBe(0);
  });

  test('does not tell changes only to ignored files, asking once for the files of a batch', async () => {
    const { onChange, calls } = recorder();
    const asked: (readonly string[])[] = [];
    const options: WatchOptions = {
      ignored: (paths) => {
        asked.push(paths);
        return Promise.resolve(new Set(paths));
      },
    };
    const gatherer = gatherChanges(onChange, options);
    for (let index = 0; index < 1_000; index++) {
      gatherer.changed(`node_modules/p${index % 3}/index.js`);
    }
    await pass(QUIET_MS);
    expect(calls).toHaveLength(0);
    expect(asked).toEqual([
      ['node_modules/p0/index.js', 'node_modules/p1/index.js', 'node_modules/p2/index.js'],
    ]);
  });

  test('tells a batch with any file not ignored', async () => {
    const { onChange, calls } = recorder();
    const gatherer = gatherChanges(onChange, {
      ignored: (paths) => Promise.resolve(new Set(paths.filter((path) => path.endsWith('.log')))),
    });
    gatherer.changed('debug.log');
    gatherer.changed('a.ts');
    await pass(QUIET_MS);
    expect(calls).toHaveLength(1);
  });

  test('tells a change of HEAD or a ref without asking whether it is ignored', async () => {
    const { onChange, calls } = recorder();
    const ignored = vi.fn((paths: readonly string[]) => Promise.resolve(new Set(paths)));
    const gatherer = gatherChanges(onChange, { ignored });
    gatherer.changed(undefined);
    await pass(QUIET_MS);
    expect(calls).toHaveLength(1);
    expect(ignored).not.toHaveBeenCalled();
  });

  test('tells changes, and logs, when whether they are ignored is unknown', async () => {
    const { onChange, calls } = recorder();
    const log = vi.fn();
    const gatherer = gatherChanges(onChange, {
      ignored: () => Promise.reject(new Error('git is gone')),
      log,
    });
    gatherer.changed('a.ts');
    await pass(QUIET_MS);
    expect(calls).toHaveLength(1);
    expect(log).toHaveBeenCalledWith(expect.stringContaining('git is gone'));
  });

  test('logs a call that fails, and tells the next change all the same', async () => {
    const log = vi.fn();
    let calls = 0;
    const gatherer = gatherChanges(
      () => {
        calls++;
        return calls === 1 ? Promise.reject(new Error('a lock is held')) : Promise.resolve();
      },
      { log },
    );
    gatherer.changed('a.ts');
    await pass(QUIET_MS);
    expect(log).toHaveBeenCalledWith(expect.stringContaining('a lock is held'));
    gatherer.changed('a.ts');
    await pass(QUIET_MS);
    expect(calls).toBe(2);
  });

  test('tells nothing after it is closed, not even a change already gathered', async () => {
    const { onChange, calls } = recorder();
    const gatherer = gatherChanges(onChange);
    gatherer.changed('a.ts');
    gatherer.close();
    expect(vi.getTimerCount()).toBe(0);
    gatherer.changed('b.ts');
    expect(vi.getTimerCount()).toBe(0);
    await pass(60_000);
    expect(calls).toEqual([]);
  });

  test('does not call when closed while asking whether the files are ignored', async () => {
    const { onChange, calls } = recorder();
    const asking = Promise.withResolvers<ReadonlySet<string>>();
    const gatherer = gatherChanges(onChange, { ignored: () => asking.promise });
    gatherer.changed('a.ts');
    await pass(QUIET_MS);
    gatherer.close();
    asking.resolve(new Set());
    await pass(60_000);
    expect(calls).toEqual([]);
  });
});

describe('watchWorkingTree', () => {
  let repo: GitFixture;
  let local: GitRepository;
  const watchers: { close(): void }[] = [];

  beforeEach(() => {
    repo = new GitFixture();
    repo.commit('base', { 'a.ts': ['a'], '.gitignore': ['node_modules/', '*.log'] });
    local = new GitRepository(nodeRunner, repo.dir);
  });
  afterEach(() => {
    for (const watcher of watchers.splice(0)) {
      watcher.close();
    }
    repo.dispose();
  });

  const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
  /** How long to wait for what the OS tells, and to be sure nothing more comes. */
  const SETTLE_MS = MAX_WAIT_MS + 1_000;

  /** Watches `cwd` as the app server does, counting the calls; `onChange` runs in each. */
  const watchCounting = async (cwd: string, onChange: () => Promise<void> = async () => {}) => {
    const counted = new GitRepository(nodeRunner, cwd);
    let calls = 0;
    const watcher = watchWorkingTree(
      await counted.directories(),
      async () => {
        calls++;
        await onChange();
      },
      { ignored: (paths) => counted.ignored(paths) },
    );
    watchers.push(watcher);
    // FSEvents may tell of what came just before the watch started.
    await sleep(500);
    calls = 0;
    return { calls: () => calls, close: () => watcher.close() };
  };

  test('tells many files written at once in one call', async () => {
    const watched = await watchCounting(repo.dir);
    for (let index = 0; index < 500; index++) {
      writeFileSync(join(repo.dir, `f${index}.ts`), `${index}\n`);
    }
    await sleep(SETTLE_MS);
    expect(watched.calls()).toBe(1);
  }, 20_000);

  test("does not tell Stetline's own writes to the git directory, so a look at a change makes no other", async () => {
    // What looking at a change does: a snapshot through Stetline's own index, kept by a ref of its
    // own, and its data next to the refs.
    const look = async () => {
      const tree = await local.snapshot();
      await local.retain({ head: await local.head(), tree });
      const data = await local.dataDirectory();
      mkdirSync(data, { recursive: true });
      writeFileSync(join(data, 'stetline.db'), String(Date.now()));
    };
    const watched = await watchCounting(repo.dir, look);
    repo.write({ 'b.ts': ['b'] });
    await sleep(SETTLE_MS * 2);
    expect(watched.calls()).toBe(1);
  }, 20_000);

  test('does not tell changes only to ignored files, nor staging alone', async () => {
    const watched = await watchCounting(repo.dir);
    mkdirSync(join(repo.dir, 'node_modules/p/lib'), { recursive: true });
    for (let index = 0; index < 200; index++) {
      writeFileSync(join(repo.dir, `node_modules/p/lib/f${index}.js`), 'x');
    }
    repo.write({ 'debug.log': ['x'] });
    repo.git('add', '--all');
    await sleep(SETTLE_MS);
    expect(watched.calls()).toBe(0);
  }, 20_000);

  test('tells a commit, a switch and packed refs', async () => {
    const watched = await watchCounting(repo.dir);
    repo.commit('more', { 'a.ts': ['A'] });
    await sleep(SETTLE_MS);
    expect(watched.calls()).toBeGreaterThanOrEqual(1);

    const before = watched.calls();
    repo.git('checkout', '--quiet', '-b', 'other');
    await sleep(SETTLE_MS);
    expect(watched.calls()).toBeGreaterThan(before);

    const packed = watched.calls();
    repo.git('pack-refs', '--all');
    await sleep(SETTLE_MS);
    expect(watched.calls()).toBeGreaterThan(packed);
  }, 30_000);

  test('watches a linked working tree, whose HEAD and refs are apart', async () => {
    const linked = join(repo.dir, '..', `${repo.dir.split('/').at(-1) ?? 'repo'}-linked`);
    repo.git('worktree', 'add', '--quiet', '-b', 'linked', linked);
    const inLinked = new GitRepository(nodeRunner, linked);
    const look = async () => {
      const tree = await inLinked.snapshot();
      await inLinked.retain({ head: await inLinked.head(), tree });
    };
    const watched = await watchCounting(linked, look);
    writeFileSync(join(linked, 'c.ts'), 'c\n');
    await sleep(SETTLE_MS * 2);
    // Told once; the look's own writes to the shared git directory are not told.
    expect(watched.calls()).toBe(1);

    repo.git('-C', linked, 'commit', '--quiet', '--all', '--allow-empty', '-m', 'in linked');
    await sleep(SETTLE_MS);
    expect(watched.calls()).toBeGreaterThan(1);
    repo.git('worktree', 'remove', '--force', linked);
  }, 30_000);

  test('tells nothing after it is closed', async () => {
    const watched = await watchCounting(repo.dir);
    watched.close();
    repo.write({ 'b.ts': ['b'] });
    repo.commit('more', { 'a.ts': ['A'] });
    await sleep(SETTLE_MS);
    expect(watched.calls()).toBe(0);
  }, 20_000);

  describe('watching each directory not ignored (as on Linux)', () => {
    /** Watches as the app server does, but a directory at a time; counts the calls. */
    const watchDirectories = async (cwd: string, maxDirectories?: number) => {
      const counted = new GitRepository(nodeRunner, cwd);
      let calls = 0;
      const log = vi.fn();
      const watcher = watchWorkingTree(
        await counted.directories(),
        async () => {
          calls++;
          await Promise.resolve();
        },
        {
          ignored: (paths) => counted.ignored(paths),
          log,
          strategy: 'directories',
          ...(maxDirectories === undefined ? {} : { maxDirectories }),
        },
      );
      watchers.push(watcher);
      await sleep(1_000);
      calls = 0;
      return { calls: () => calls, watching: () => [...watcher.watching()].sort(), log };
    };

    test('watches the directories not ignored, and none of git or ignored ones', async () => {
      repo.commit('tree', { 'src/deep/x.ts': ['x'], 'empty-later/.keep': [''] });
      mkdirSync(join(repo.dir, 'node_modules/p/lib'), { recursive: true });
      mkdirSync(join(repo.dir, 'untracked/inner'), { recursive: true });
      const watched = await watchDirectories(repo.dir);
      expect(watched.watching()).toEqual([
        '',
        'empty-later',
        'src',
        'src/deep',
        'untracked',
        'untracked/inner',
      ]);
    }, 20_000);

    test('tells an edit deep in the tree, once, and nothing in ignored directories', async () => {
      repo.commit('tree', { 'src/deep/x.ts': ['x'] });
      mkdirSync(join(repo.dir, 'node_modules/p'), { recursive: true });
      const watched = await watchDirectories(repo.dir);
      for (let index = 0; index < 200; index++) {
        writeFileSync(join(repo.dir, `node_modules/p/f${index}.js`), 'x');
      }
      await sleep(SETTLE_MS);
      expect(watched.calls()).toBe(0);
      for (let index = 0; index < 50; index++) {
        writeFileSync(join(repo.dir, 'src/deep/x.ts'), `${index}\n`);
      }
      await sleep(SETTLE_MS);
      expect(watched.calls()).toBe(1);
    }, 20_000);

    test('watches a directory made later with what is in it, and forgets one removed', async () => {
      const watched = await watchDirectories(repo.dir);
      mkdirSync(join(repo.dir, 'made/a/b'), { recursive: true });
      writeFileSync(join(repo.dir, 'made/a/b/new.ts'), 'n\n');
      await sleep(SETTLE_MS);
      expect(watched.watching()).toEqual(['', 'made', 'made/a', 'made/a/b']);
      const before = watched.calls();
      writeFileSync(join(repo.dir, 'made/a/b/new.ts'), 'changed\n');
      await sleep(SETTLE_MS);
      expect(watched.calls()).toBe(before + 1);

      // An ignored directory made later is not watched.
      mkdirSync(join(repo.dir, 'node_modules/q'), { recursive: true });
      await sleep(SETTLE_MS);
      expect(watched.watching()).not.toContain('node_modules');

      rmSync(join(repo.dir, 'made'), { recursive: true });
      await sleep(SETTLE_MS);
      expect(watched.watching()).toEqual(['']);
    }, 30_000);

    test('watches no more than the most, and logs it once', async () => {
      repo.commit('tree', { 'a/x.ts': ['x'], 'b/x.ts': ['x'], 'c/x.ts': ['x'], 'd/x.ts': ['x'] });
      const watched = await watchDirectories(repo.dir, 3);
      expect(watched.watching()).toHaveLength(3);
      expect(watched.log).toHaveBeenCalledTimes(1);
    }, 20_000);

    test("does not tell Stetline's own writes, so a look at a change makes no other", async () => {
      const counted = new GitRepository(nodeRunner, repo.dir);
      let calls = 0;
      const watcher = watchWorkingTree(
        await counted.directories(),
        async () => {
          calls++;
          const tree = await counted.snapshot();
          await counted.retain({ head: await counted.head(), tree });
          await counted.snapshotDiffers(tree);
        },
        { ignored: (paths) => counted.ignored(paths), strategy: 'directories' },
      );
      watchers.push(watcher);
      await sleep(1_000);
      calls = 0;
      repo.write({ 'b.ts': ['b'] });
      await sleep(SETTLE_MS * 2);
      expect(calls).toBe(1);
    }, 20_000);
  });
});
