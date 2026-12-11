import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';

test("the kaiko-dev mod is the kaiko plugin's mod", () => {
  const read = (plugin: string) =>
    readFileSync(join(import.meta.dirname, '../..', plugin, 'hooks/register.ts'), 'utf8');
  // Copy packages/claude-plugin/hooks/register.ts over packages/claude-plugin-dev/hooks/register.ts.
  expect(read('claude-plugin-dev')).toBe(read('claude-plugin'));
});
