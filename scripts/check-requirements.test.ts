import { describe, expect, test } from 'vitest';

import { findProblems, parseRequirements, parseTestReferences } from './check-requirements';
import type { Input } from './check-requirements';

const ids = (text: string) => parseRequirements(text).map((requirement) => requirement.id);

describe('parseRequirements', () => {
  test('reads IDs of list items and of the first table column', () => {
    const text = [
      '- **REQ-APP-A**: text',
      '  - **REQ-APP-B**: nested',
      '| REQ-APP-C | target | O | T |',
      '| ID         | header |',
    ].join('\n');
    expect(ids(text)).toEqual(['REQ-APP-A', 'REQ-APP-B', 'REQ-APP-C']);
  });

  test('ignores IDs mentioned in prose', () => {
    expect(ids('see REQ-APP-A and **REQ-APP-B** here')).toEqual([]);
  });

  test('reads the mark of a requirement not implemented yet, in a list and in a table', () => {
    const text = [
      '- **REQ-APP-A** (unimplemented): later',
      '- **REQ-APP-B**: now',
      '| REQ-APP-C (unimplemented) | target |',
    ].join('\n');
    expect(parseRequirements(text)).toEqual([
      { id: 'REQ-APP-A', unimplemented: true },
      { id: 'REQ-APP-B', unimplemented: false },
      { id: 'REQ-APP-C', unimplemented: true },
    ]);
  });
});

describe('parseTestReferences', () => {
  test('reads IDs at the start of test names, with any quote', () => {
    const text = `test('REQ-APP-A: a'); it("REQ-APP-B: b"); test(\`REQ-APP-C: c\`); test.only('REQ-APP-D: d');`;
    expect(parseTestReferences(text).map((reference) => reference.id)).toEqual([
      'REQ-APP-A',
      'REQ-APP-B',
      'REQ-APP-C',
      'REQ-APP-D',
    ]);
  });

  test('reads several IDs separated by commas', () => {
    expect(
      parseTestReferences(`test('REQ-GIT-A, REQ-APP-B: x')`).map((reference) => reference.id),
    ).toEqual(['REQ-GIT-A', 'REQ-APP-B']);
  });

  test('marks test.todo and drops test.skip', () => {
    const text = `test.todo('REQ-WEB-A: later'); test.skip('REQ-WEB-B: off');`;
    expect(parseTestReferences(text)).toEqual([{ id: 'REQ-WEB-A', todo: true }]);
  });

  test('ignores IDs that are not at the start of the name', () => {
    expect(parseTestReferences(`test('covers REQ-APP-A: x')`)).toEqual([]);
  });
});

/** A requirements file; an ID ending in `?` is marked not implemented. */
const source = (
  file: string,
  components: readonly string[],
  ids: readonly string[],
  ownerBuilt = true,
): Input['sources'][number] => ({
  file,
  components,
  owner: 'packages/x',
  requirements: ids.map((id) => ({ id: id.replace(/\?$/, ''), unimplemented: id.endsWith('?') })),
  ownerBuilt,
});

describe('findProblems', () => {
  test('passes when every requirement has a test, or a todo and the mark', () => {
    const input: Input = {
      sources: [source('app.md', ['APP'], ['REQ-APP-A', 'REQ-APP-B?'])],
      tests: [
        {
          file: 'a.test.ts',
          acceptance: true,
          references: [
            { id: 'REQ-APP-A', todo: false },
            { id: 'REQ-APP-B', todo: true },
          ],
        },
      ],
    };
    expect(findProblems(input)).toEqual([]);
  });

  test('reports a requirement with only a todo that is not marked', () => {
    const input: Input = {
      sources: [source('app.md', ['APP'], ['REQ-APP-A'])],
      tests: [
        { file: 'a.test.ts', acceptance: true, references: [{ id: 'REQ-APP-A', todo: true }] },
      ],
    };
    expect(findProblems(input)).toEqual([
      'REQ-APP-A (app.md) has only test.todo; mark it (unimplemented) after its ID until it is implemented',
    ]);
  });

  test('reports a requirement marked not implemented that has a test', () => {
    const input: Input = {
      sources: [source('app.md', ['APP'], ['REQ-APP-A?'])],
      tests: [
        {
          file: 'a.test.ts',
          acceptance: true,
          references: [
            { id: 'REQ-APP-A', todo: false },
            { id: 'REQ-APP-A', todo: true },
          ],
        },
      ],
    };
    expect(findProblems(input)).toEqual([
      'REQ-APP-A (app.md) is marked (unimplemented) but has a requirement test; remove the mark',
    ]);
  });

  test('reports a requirement without a test', () => {
    const input: Input = { sources: [source('app.md', ['APP'], ['REQ-APP-A'])], tests: [] };
    expect(findProblems(input)).toEqual([
      "REQ-APP-A (app.md) has no requirement test; add one under a package's acceptance-test/, or test.todo('REQ-APP-A: ...') there and mark it (unimplemented) until it is implemented",
    ]);
  });

  test('counts only requirement tests, not unit tests', () => {
    const input: Input = {
      sources: [source('app.md', ['APP'], ['REQ-APP-A'])],
      tests: [
        {
          file: 'src/a.test.ts',
          acceptance: false,
          references: [{ id: 'REQ-APP-A', todo: false }],
        },
      ],
    };
    expect(findProblems(input)).toHaveLength(1);
  });

  test('reports a unit test that refers to an undefined ID', () => {
    const input: Input = {
      sources: [],
      tests: [
        {
          file: 'src/a.test.ts',
          acceptance: false,
          references: [{ id: 'REQ-APP-X', todo: false }],
        },
      ],
    };
    expect(findProblems(input)).toEqual([
      'src/a.test.ts refers to REQ-APP-X, which no requirements file defines',
    ]);
  });

  test('does not require tests for a package that is not built yet', () => {
    const input: Input = { sources: [source('web.md', ['WEB'], ['REQ-WEB-A'], false)], tests: [] };
    expect(findProblems(input)).toEqual([]);
  });

  test('reports a test that refers to an undefined ID', () => {
    const input: Input = {
      sources: [],
      tests: [
        { file: 'a.test.ts', acceptance: true, references: [{ id: 'REQ-APP-X', todo: false }] },
      ],
    };
    expect(findProblems(input)).toEqual([
      'a.test.ts refers to REQ-APP-X, which no requirements file defines',
    ]);
  });

  test('reports an ID defined twice', () => {
    const input: Input = {
      sources: [source('a.md', ['APP'], ['REQ-APP-A']), source('b.md', ['APP'], ['REQ-APP-A'])],
      tests: [
        { file: 'a.test.ts', acceptance: true, references: [{ id: 'REQ-APP-A', todo: false }] },
      ],
    };
    expect(findProblems(input)).toEqual(['REQ-APP-A is defined twice: a.md and b.md']);
  });

  test('reports an ID whose component does not match where it is written', () => {
    const input: Input = {
      sources: [source('stetline.md', ['CLI', 'MCP'], ['REQ-CLI-A', 'REQ-WEB-A'])],
      tests: [
        {
          file: 'a.test.ts',
          acceptance: true,
          references: [
            { id: 'REQ-CLI-A', todo: false },
            { id: 'REQ-WEB-A', todo: false },
          ],
        },
      ],
    };
    expect(findProblems(input)).toEqual([
      'REQ-WEB-A in stetline.md must start with REQ-CLI- or REQ-MCP-',
    ]);
  });
});
