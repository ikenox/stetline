import { describe, expect, test } from 'vitest';

import type { Input } from './check-requirements';
import { findProblems, parseRequirementIds, parseTestReferences } from './check-requirements';

describe('parseRequirementIds', () => {
  test('reads IDs of list items and of the first table column', () => {
    const text = [
      '- **REQ-CORE-A**: text',
      '  - **REQ-CORE-B**: nested',
      '| REQ-CORE-C | target | O | T |',
      '| ID         | header |',
    ].join('\n');
    expect(parseRequirementIds(text)).toEqual(['REQ-CORE-A', 'REQ-CORE-B', 'REQ-CORE-C']);
  });

  test('ignores IDs mentioned in prose', () => {
    expect(parseRequirementIds('see REQ-CORE-A and **REQ-CORE-B** here')).toEqual([]);
  });
});

describe('parseTestReferences', () => {
  test('reads IDs at the start of test names, with any quote', () => {
    const text = `test('REQ-CORE-A: a'); it("REQ-CORE-B: b"); test(\`REQ-CORE-C: c\`); test.only('REQ-CORE-D: d');`;
    expect(parseTestReferences(text).map((reference) => reference.id)).toEqual([
      'REQ-CORE-A',
      'REQ-CORE-B',
      'REQ-CORE-C',
      'REQ-CORE-D',
    ]);
  });

  test('marks test.todo and drops test.skip', () => {
    const text = `test.todo('REQ-WEB-A: later'); test.skip('REQ-WEB-B: off');`;
    expect(parseTestReferences(text)).toEqual([{ id: 'REQ-WEB-A', todo: true }]);
  });

  test('ignores IDs that are not at the start of the name', () => {
    expect(parseTestReferences(`test('covers REQ-CORE-A: x')`)).toEqual([]);
  });
});

const source = (
  file: string,
  components: readonly string[],
  ids: readonly string[],
  ownerBuilt = true,
): Input['sources'][number] => ({ file, components, owner: 'packages/x', ids, ownerBuilt });

describe('findProblems', () => {
  test('passes when every requirement has a test or a todo', () => {
    const input: Input = {
      sources: [source('core.md', ['CORE'], ['REQ-CORE-A', 'REQ-CORE-B'])],
      tests: [
        {
          file: 'a.spec.ts',
          acceptance: true,
          references: [
            { id: 'REQ-CORE-A', todo: false },
            { id: 'REQ-CORE-B', todo: true },
          ],
        },
      ],
    };
    expect(findProblems(input)).toEqual([]);
  });

  test('reports a requirement without a test', () => {
    const input: Input = { sources: [source('core.md', ['CORE'], ['REQ-CORE-A'])], tests: [] };
    expect(findProblems(input)).toEqual([
      "REQ-CORE-A (core.md) has no requirement test; add one under a package's acceptance-test/, or test.todo('REQ-CORE-A: ...') there until it is implemented",
    ]);
  });

  test('counts only requirement tests, not unit tests', () => {
    const input: Input = {
      sources: [source('core.md', ['CORE'], ['REQ-CORE-A'])],
      tests: [
        {
          file: 'src/a.spec.ts',
          acceptance: false,
          references: [{ id: 'REQ-CORE-A', todo: false }],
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
          file: 'src/a.spec.ts',
          acceptance: false,
          references: [{ id: 'REQ-CORE-X', todo: false }],
        },
      ],
    };
    expect(findProblems(input)).toEqual([
      'src/a.spec.ts refers to REQ-CORE-X, which no requirements file defines',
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
        { file: 'a.spec.ts', acceptance: true, references: [{ id: 'REQ-CORE-X', todo: false }] },
      ],
    };
    expect(findProblems(input)).toEqual([
      'a.spec.ts refers to REQ-CORE-X, which no requirements file defines',
    ]);
  });

  test('reports an ID defined twice', () => {
    const input: Input = {
      sources: [source('a.md', ['CORE'], ['REQ-CORE-A']), source('b.md', ['CORE'], ['REQ-CORE-A'])],
      tests: [
        { file: 'a.spec.ts', acceptance: true, references: [{ id: 'REQ-CORE-A', todo: false }] },
      ],
    };
    expect(findProblems(input)).toEqual(['REQ-CORE-A is defined twice: a.md and b.md']);
  });

  test('reports an ID whose component does not match where it is written', () => {
    const input: Input = {
      sources: [source('kaiko.md', ['CLI', 'MCP'], ['REQ-CLI-A', 'REQ-WEB-A'])],
      tests: [
        {
          file: 'a.spec.ts',
          acceptance: true,
          references: [
            { id: 'REQ-CLI-A', todo: false },
            { id: 'REQ-WEB-A', todo: false },
          ],
        },
      ],
    };
    expect(findProblems(input)).toEqual([
      'REQ-WEB-A in kaiko.md must start with REQ-CLI- or REQ-MCP-',
    ]);
  });
});
