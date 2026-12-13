// Makes a git repository to try Kaiko by hand (`pnpm sample`): a branch with many kinds of
// changes against its mainline, committed and not. The repository is kept; the script prints where.
import { GitFixture, lines } from '@kaiko/git/test-support';
import { chmodSync, mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const repo = new GitFixture();
const path = (file: string) => join(repo.dir, file);
/** Bytes git takes for binary: they hold NUL. */
const binary = (seed: number) =>
  Buffer.from(Array.from({ length: 64 }, (_, i) => (i * seed) % 256));

// The mainline.
mkdirSync(path('assets'));
writeFileSync(path('assets/logo.png'), binary(7));
const base = repo.commit('base', {
  'src/app.ts': lines('app line ', 60),
  'src/util.ts': lines('util line ', 20),
  'src/old-name.ts': lines('renamed as it is ', 10),
  'src/to-move.ts': lines('moved and changed ', 15),
  'src/remove-me.ts': lines('removed ', 8),
  'scripts/run.sh': ['#!/bin/sh', 'echo run'],
  'docs/guide.md': ['# Guide', '', ...lines('guide paragraph ', 12)],
});
repo.setMainline(base);

// The branch: one commit with edits, an added, a removed and moved files.
repo.git('checkout', '--quiet', '-b', 'feature');
repo.git('mv', 'src/old-name.ts', 'src/new-name.ts');
mkdirSync(path('src/lib'));
repo.git('mv', 'src/to-move.ts', 'src/lib/moved.ts');
const app = lines('app line ', 60);
app.splice(4, 1, 'app line 5, changed');
app.splice(20, 2, 'app line 21 and 22, joined');
app.splice(40, 0, 'app line inserted after 40', 'another inserted line');
const moved = lines('moved and changed ', 15);
moved.splice(7, 1, 'moved and changed 8, changed');
repo.commit('edit, add, remove and move files', {
  'src/app.ts': app,
  'src/lib/moved.ts': moved,
  'src/added.ts': lines('added ', 12),
  'src/remove-me.ts': null,
});

// A second commit: a binary change, a mode change, a symbolic link and a large file.
writeFileSync(path('assets/logo.png'), binary(11));
chmodSync(path('scripts/run.sh'), 0o755);
symlinkSync('src/app.ts', path('app-link.ts'));
repo.commit('binary, mode, symlink and a large file', {
  'docs/guide.md': [
    '# Guide',
    '',
    ...lines('guide paragraph ', 12),
    '',
    'A new closing paragraph.',
  ],
  'data/large.txt': lines('large line ', 3000),
});

// Not committed: an edit and an untracked file.
repo.write({
  'src/util.ts': [...lines('util line ', 20), 'util line added, not committed'],
  'notes.txt': ['an untracked file'],
});

process.stdout.write(`${repo.dir}
A repository to try Kaiko on: branch "feature" against the mainline origin/main, with edits, an
added, a removed, a moved and a moved-and-changed file, a binary change, a mode change, a symbolic
link, a large file, and changes not committed yet.

Open it:
  cd ${repo.dir} && ${join(import.meta.dirname, '..', 'node_modules/.bin/tsx')} ${join(import.meta.dirname, '..', 'packages/cli/src/cli.ts')} --dev
or ask Claude to call kaiko_open with cwd ${repo.dir}.
Remove it with rm -rf when done.
`);
