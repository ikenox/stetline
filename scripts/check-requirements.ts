import { existsSync, globSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

/** Where requirements are written, which components their IDs may name, and which package verifies them. */
export type Source = {
  readonly file: string;
  readonly components: readonly string[];
  readonly owner: string;
};

export const SOURCES: readonly Source[] = [
  {
    file: 'packages/application/REQUIREMENTS.md',
    components: ['APP'],
    owner: 'packages/application',
  },
  { file: 'packages/git/REQUIREMENTS.md', components: ['GIT'], owner: 'packages/git' },
  { file: 'packages/sqlite/REQUIREMENTS.md', components: ['SQLITE'], owner: 'packages/sqlite' },
  { file: 'packages/server/REQUIREMENTS.md', components: ['SERVER'], owner: 'packages/server' },
  { file: 'packages/web/REQUIREMENTS.md', components: ['WEB'], owner: 'packages/web' },
  { file: 'packages/cli/REQUIREMENTS.md', components: ['CLI'], owner: 'packages/cli' },
  { file: 'packages/mcp/REQUIREMENTS.md', components: ['MCP'], owner: 'packages/mcp' },
  {
    file: 'packages/claude-plugin/REQUIREMENTS.md',
    components: ['PLUGIN'],
    owner: 'packages/claude-plugin',
  },
];

const ID = 'REQ-[A-Z0-9]+(?:-[A-Z0-9]+)*';

/** The mark after a requirement's ID that says it is not implemented yet. */
export const UNIMPLEMENTED = '(unimplemented)';

const UNIMPLEMENTED_PATTERN = ` ${UNIMPLEMENTED.replace(/[()]/g, '\\$&')}`;

export type Requirement = { readonly id: string; readonly unimplemented: boolean };

/**
 * Requirements defined in a requirements file: at the start of a `- **ID**:` item or in the first
 * column of a table, each with the mark ` (unimplemented)` after its ID while it is not implemented.
 */
export const parseRequirements = (text: string): Requirement[] =>
  [
    ...text.matchAll(
      new RegExp(
        `^\\s*(?:- \\*\\*(${ID})\\*\\*(${UNIMPLEMENTED_PATTERN})?:|\\| (${ID})(${UNIMPLEMENTED_PATTERN})? +\\|)`,
        'gm',
      ),
    ),
  ].map((match) => ({
    id: match[1] ?? match[3] ?? '',
    unimplemented: (match[2] ?? match[4]) !== undefined,
  }));

export type TestReference = { readonly id: string; readonly todo: boolean };

/**
 * IDs at the start of test names (`test('REQ-...: ...')`, or several as `test('REQ-A, REQ-B: ...')`). `test.todo` marks a requirement as not
 * implemented yet; `test.skip` does not count as a test.
 */
export const parseTestReferences = (text: string): TestReference[] =>
  [
    ...text.matchAll(
      new RegExp(
        `\\b(?:test|it)(?:\\.(todo|skip|only|fails))?\\(\\s*['"\`](${ID}(?:, ${ID})*):`,
        'g',
      ),
    ),
  ]
    .filter((match) => match[1] !== 'skip')
    .flatMap((match) =>
      (match[2] ?? '').split(', ').map((id) => ({ id, todo: match[1] === 'todo' })),
    );

export type Input = {
  readonly sources: readonly (Source & {
    readonly requirements: readonly Requirement[];
    readonly ownerBuilt: boolean;
  })[];
  readonly tests: readonly {
    readonly file: string;
    /** Whether the file is a requirement test, under a package's `acceptance-test/`. */
    readonly acceptance: boolean;
    readonly references: readonly TestReference[];
  }[];
};

/** Problems that make the check fail. */
export const findProblems = (input: Input): string[] => {
  const problems: string[] = [];
  const definedIn = new Map<string, string>();
  for (const source of input.sources) {
    for (const { id } of source.requirements) {
      const previous = definedIn.get(id);
      if (previous !== undefined) {
        problems.push(`${id} is defined twice: ${previous} and ${source.file}`);
        continue;
      }
      definedIn.set(id, source.file);
      const component = source.components.find((name) => id.startsWith(`REQ-${name}-`));
      if (component === undefined) {
        problems.push(
          `${id} in ${source.file} must start with ${source.components.map((name) => `REQ-${name}-`).join(' or ')}`,
        );
      }
    }
  }

  /** Requirements with a requirement test, and those with only `test.todo`. */
  const tested = new Set<string>();
  const referenced = new Set<string>();
  for (const test of input.tests) {
    for (const reference of test.references) {
      if (test.acceptance) {
        referenced.add(reference.id);
        if (!reference.todo) {
          tested.add(reference.id);
        }
      }
      if (!definedIn.has(reference.id)) {
        problems.push(`${test.file} refers to ${reference.id}, which no requirements file defines`);
      }
    }
  }

  for (const source of input.sources) {
    if (!source.ownerBuilt) {
      continue;
    }
    for (const { id, unimplemented } of source.requirements) {
      if (!referenced.has(id)) {
        problems.push(
          `${id} (${source.file}) has no requirement test; add one under a package's acceptance-test/, or test.todo('${id}: ...') there and mark it ${UNIMPLEMENTED} until it is implemented`,
        );
      } else if (tested.has(id) && unimplemented) {
        problems.push(
          `${id} (${source.file}) is marked ${UNIMPLEMENTED} but has a requirement test; remove the mark`,
        );
      } else if (!tested.has(id) && !unimplemented) {
        problems.push(
          `${id} (${source.file}) has only test.todo; mark it ${UNIMPLEMENTED} after its ID until it is implemented`,
        );
      }
    }
  }
  return problems;
};

const readInput = (root: string): Input => {
  const listed = new Set(SOURCES.map((source) => source.file));
  const unlisted = globSync('packages/*/REQUIREMENTS.md', { cwd: root }).filter(
    (file) => !listed.has(file),
  );
  if (unlisted.length > 0) {
    throw new Error(`add ${unlisted.join(', ')} to SOURCES in scripts/check-requirements.ts`);
  }
  return {
    sources: SOURCES.filter((source) => existsSync(join(root, source.file))).map((source) => ({
      ...source,
      requirements: parseRequirements(readFileSync(join(root, source.file), 'utf8')),
      ownerBuilt: existsSync(join(root, source.owner, 'package.json')),
    })),
    tests: globSync('packages/*/**/*.{spec,test}.{ts,tsx}', { cwd: root })
      .filter((file) => !file.split('/').includes('node_modules'))
      .map((file) => ({
        file,
        acceptance: file.split('/')[2] === 'acceptance-test',
        references: parseTestReferences(readFileSync(join(root, file), 'utf8')),
      })),
  };
};

if (import.meta.main) {
  const root = join(dirname(import.meta.filename), '..');
  const problems = findProblems(readInput(root));
  for (const problem of problems) {
    process.stderr.write(`${problem}\n`);
  }
  process.exitCode = problems.length > 0 ? 1 : 0;
}
