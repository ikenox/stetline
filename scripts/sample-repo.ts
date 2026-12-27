// Makes a git repository to try Stetline by hand (`pnpm sample`): a branch with many kinds of
// changes against its mainline, committed and not. The repository is kept; the script prints where.
import { ReviewSession } from '@stetline/application';
import { GitRepository } from '@stetline/git';
import { GitFixture, lines, nodeRunner } from '@stetline/git/test-support';
import { SqliteReviewStore } from '@stetline/sqlite';
import { chmodSync, mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const repo = new GitFixture();
const path = (file: string) => join(repo.dir, file);
/** Bytes git takes for binary: they hold NUL. */
const binary = (seed: number) =>
  Buffer.from(Array.from({ length: 64 }, (_, i) => (i * seed) % 256));

// Code to read rather than numbered lines: highlighted, with words changed within lines, a line
// long enough to wrap.
const server = (changes: { readonly branch: boolean; readonly mainline: boolean }) => [
  "import { createServer } from 'node:http';",
  "import type { IncomingMessage, ServerResponse } from 'node:http';",
  '',
  '/** The type of a handler that serves a request. */',
  'type Handler = (request: IncomingMessage, response: ServerResponse) => Promise<void>;',
  '',
  ...(changes.branch
    ? [
        'const DEFAULT_PORT = 8080;',
        'const MAX_BODY_BYTES = 2 * 1024 * 1024;',
        '',
        '/** Reads the body, and fails when it is over the limit. */',
        'const readBody = async (request: IncomingMessage, limit = MAX_BODY_BYTES): Promise<string> => {',
      ]
    : [
        'const PORT = 3000;',
        'const MAX_BODY = 1024 * 1024;',
        '',
        '/** Reads the body. */',
        'const readBody = async (request: IncomingMessage): Promise<string> => {',
      ]),
  '  const chunks: Buffer[] = [];',
  '  let size = 0;',
  '  for await (const chunk of request) {',
  '    size += chunk.length;',
  ...(changes.branch
    ? [
        '    if (size > limit) {',
        '      throw new RangeError(`The body is too large: ${size} bytes, over the limit of ${limit} bytes. Send it again in smaller parts, or raise the limit.`);',
      ]
    : ['    if (size > MAX_BODY) {', "      throw new Error('The body is too large');"]),
  '    }',
  '    chunks.push(chunk);',
  '  }',
  "  return Buffer.concat(chunks).toString('utf8');",
  '};',
  '',
  ...(changes.mainline
    ? [
        '/** Responds with JSON, stating its charset. */',
        'const json = (response: ServerResponse, status: number, body: unknown): void => {',
        "  response.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });",
      ]
    : [
        '/** Responds with JSON. */',
        'const json = (response: ServerResponse, status: number, body: unknown): void => {',
        "  response.writeHead(status, { 'content-type': 'application/json' });",
      ]),
  '  response.end(JSON.stringify(body));',
  '};',
  '',
  'const handle: Handler = async (request, response) => {',
  '  const body = await readBody(request);',
  "  json(response, 200, { ok: true, length: body.length, message: 'hello' });",
  '};',
  '',
  changes.branch
    ? 'createServer((request, response) => void handle(request, response)).listen(DEFAULT_PORT);'
    : 'createServer((request, response) => void handle(request, response)).listen(PORT);',
];

// Indented with tabs: a Makefile, whose recipes must be.
const makefile = (branch: boolean) => [
  '.PHONY: build test',
  '',
  'build:',
  '\tmkdir -p dist',
  branch ? '\ttsc --build --verbose' : '\ttsc --build',
  '',
  'test: build',
  '\tif [ -n "$$CI" ]; then \\',
  branch ? '\t\tvitest run --coverage; \\' : '\t\tvitest run; \\',
  '\tfi',
];

// Another language, nested deep enough that a wrapped line hangs under its indentation.
const python = (branch: boolean) => [
  'def summarize(rows):',
  '    totals = {}',
  '    for row in rows:',
  '        for key, value in row.items():',
  branch
    ? '            if value is not None and isinstance(value, (int, float)) and not key.startswith("_"):'
    : '            if value is not None:',
  '                totals[key] = totals.get(key, 0) + value',
  '    return totals',
];

// The mainline.
mkdirSync(path('assets'));
writeFileSync(path('assets/logo.png'), binary(7));
writeFileSync(path('assets/old-icon.png'), binary(3));
// Ends with a newline here; the branch takes it away.
mkdirSync(path('config'));
writeFileSync(path('config/settings.json'), '{\n  "retries": 3,\n  "verbose": false\n}\n');
const base = repo.commit('base', {
  'src/app.ts': lines('app line ', 60),
  'src/util.ts': lines('util line ', 20),
  'src/old-name.ts': lines('renamed as it is ', 10),
  'src/to-move.ts': lines('moved and changed ', 15),
  'src/remove-me.ts': lines('removed ', 8),
  'src/server.ts': server({ branch: false, mainline: false }),
  'src/summarize.py': python(false),
  'src/generated/api.ts': lines('export const generated', 30).map((line) => `${line} = 1;`),
  '.gitattributes': ['src/generated/** linguist-generated'],
  Makefile: makefile(false),
  'scripts/run.sh': ['#!/bin/sh', 'echo run'],
  'docs/guide.md': ['# Guide', '', ...lines('guide paragraph ', 12)],
  'docs/overview.md': [
    '# Overview',
    '',
    'Stetline is a tool for reviewing the changes of an agent line by line.',
    '',
    'Click a changed line to mark it reviewed.',
  ],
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

// A third commit, of code to read: words changed within lines, a long line, tabs, prose, a
// generated file, an added executable, an empty file, a removed binary, and a file that loses its
// last newline.
writeFileSync(path('src/empty.ts'), '');
writeFileSync(path('config/settings.json'), '{\n  "retries": 5,\n  "verbose": true\n}');
repo.write({ 'scripts/deploy.sh': ['#!/bin/sh', 'set -eu', 'make build', 'echo "Deployed"'] });
chmodSync(path('scripts/deploy.sh'), 0o755);
const branchServer = server({ branch: true, mainline: false });
repo.commit('code: server, Makefile, Python, docs and generated code', {
  'src/server.ts': branchServer,
  'src/summarize.py': python(true),
  Makefile: makefile(true),
  'docs/overview.md': [
    '# Overview',
    '',
    'Stetline is a tool for reviewing the changes an agent wrote, line by line.',
    '',
    'Click a changed line to mark that line reviewed. Click it again to undo.',
    '',
    "Comments go straight to the agent's session.",
  ],
  'src/generated/api.ts': lines('export const generated', 40).map((line) => `${line} = 2;`),
  'assets/old-icon.png': null,
});

// The mainline moves on and the branch merges it in: the mainline's edit to another part of
// src/server.ts is not a change of the branch, while the branch's edits stay.
repo.git('checkout', '--quiet', '-b', 'upstream', base);
const mainline = repo.commit('mainline: state the charset of JSON responses', {
  'src/server.ts': server({ branch: false, mainline: true }),
});
repo.setMainline(mainline);
repo.git('checkout', '--quiet', 'feature');
repo.git('branch', '--quiet', '-D', 'upstream');
repo.git('merge', '--quiet', '--no-edit', mainline);

// Not committed: an edit and an untracked file.
repo.write({
  'src/util.ts': [...lines('util line ', 20), 'util line added, not committed'],
  'notes.txt': ['an untracked file'],
});

// Comments, written as the app server writes them, into the repository's own database (in
// `.git/stetline`), so that the Web UI opens with threads to look at: replies of both sides, an
// unread reply of the agent's, a resolved thread, a thread on several lines, and an outdated one.
const local = new GitRepository(nodeRunner, repo.dir);
const store = SqliteReviewStore.open(join(await local.dataDirectory(), 'stetline.db'));
// A moment apart each, so that the replies keep their order.
let time = Date.now();
const deps = {
  store,
  local,
  feedback: { send: () => Promise.resolve() },
  clock: { now: () => Promise.resolve((time += 1000)) },
  newId: () => crypto.randomUUID(),
};
const session = await ReviewSession.open(deps, { target: { kind: 'worktree' } });
/** Rows `first ..= last` of a file, by the kind and text of the first and last. */
const range = (
  path: string,
  first: { readonly kind: 'add' | 'del' | 'context'; readonly text: string },
  last = first,
) => {
  const file = session.files.findIndex((candidate) => candidate.path === path);
  const rows = session.files[file]?.rows ?? [];
  const find = (row: typeof first) =>
    rows.findIndex((candidate) => candidate.kind === row.kind && candidate.text === row.text);
  const [from, to] = [find(first), find(last)];
  if (file === -1 || from === -1 || to === -1) {
    throw new Error(`no rows ${first.text} .. ${last.text} in ${path}`);
  }
  return [file, from, to] as const;
};
const comment = (where: readonly [number, number, number], body: string) =>
  session.addComment(...where, body);

const signature = await comment(
  range('src/server.ts', {
    kind: 'add',
    text: 'const readBody = async (request: IncomingMessage, limit = MAX_BODY_BYTES): Promise<string> => {',
  }),
  'Why can the limit be passed as an argument now?\n\n- To make it small in tests?\n- To vary it per caller?',
);
await session.reply(
  signature,
  'agent',
  'To pass a small limit in tests. Callers use only the default for now.',
);
await session.reply(signature, 'user', 'I see. Then say so in the JSDoc of `readBody`.');
await session.reply(
  signature,
  'agent',
  'Done. It now says `limit` is **for tests** and production uses the default.',
);

await comment(
  range(
    'src/server.ts',
    { kind: 'add', text: 'const DEFAULT_PORT = 8080;' },
    { kind: 'add', text: 'const MAX_BODY_BYTES = 2 * 1024 * 1024;' },
  ),
  'It might be nice if these two could be overridden by environment variables.',
);

const verbose = await comment(
  range('Makefile', { kind: 'add', text: '\ttsc --build --verbose' }),
  "Isn't `--verbose` enough in CI alone?",
);
await session.reply(verbose, 'agent', 'Right, removed it.');
await session.resolve(verbose, true);

// On a line not committed yet, which then changes: its thread is outdated.
await comment(
  range('src/util.ts', { kind: 'add', text: 'util line added, not committed' }),
  'Do we really need this line?',
);
store.close();
repo.write({ 'src/util.ts': [...lines('util line ', 20), 'util line added, then rewritten'] });

process.stdout.write(`${repo.dir}
A repository to try Stetline on: branch "feature" against the mainline origin/main, with
- files: edits, an added, a removed, a moved and a moved-and-changed file, a binary change, a
  removed binary, a mode change, an added executable, an empty file, a symbolic link, a large
  file, a generated file, and a file that loses its last newline;
- lines: highlighted TypeScript and Python, words changed within lines, lines long enough to wrap,
  and tabs;
- history: a merge of the mainline, which moved on after the branch started, and changes not
  committed yet;
- comments: replies of both sides, an unread reply of the agent's, a resolved thread, a thread on
  several lines, and an outdated thread.

Open it:
  cd ${repo.dir} && ${join(import.meta.dirname, '..', 'node_modules/.bin/tsx')} ${join(import.meta.dirname, '..', 'packages/cli/src/cli.ts')} --dev
or ask Claude to call stetline_open with cwd ${repo.dir}.
Remove it with rm -rf when done.
`);
