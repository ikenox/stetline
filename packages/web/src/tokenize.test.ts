import { describe, expect, test } from 'vitest';

import { tokenize } from './tokenize';

describe('tokenize', () => {
  test('REQ-WEB-HIGHLIGHT: carries a construct across lines', async () => {
    const lines = await tokenize('/*\nconst inComment = 1;\n*/\nconst code = 1;', 'ts');
    expect(lines.map((line) => line.map((token) => token.content).join(''))).toEqual([
      '/*',
      'const inComment = 1;',
      '*/',
      'const code = 1;',
    ]);
    const colorOf = (line: number, content: string) =>
      lines[line]?.find((token) => token.content.includes(content))?.color;
    expect(colorOf(1, 'const')).toBe(colorOf(0, '/*'));
    expect(colorOf(3, 'const')).not.toBe(colorOf(0, '/*'));
  });

  test('colors each token for the light and the dark color scheme', async () => {
    const [line] = await tokenize('const a = 1;', 'ts');
    const keyword = line?.find((token) => token.content === 'const');
    expect(keyword?.color).toBeDefined();
    expect(keyword?.dark).toBeDefined();
    expect(keyword?.dark).not.toBe(keyword?.color);
  });

  test('highlights Go with braces in a comment in a struct', async () => {
    // Shiki's JavaScript regular expression engine does not finish on this.
    const text = [
      'type cachedPricesForStore struct {',
      '\t// IsOpen: !closed && store in the list of stores && status != SUSPENDED (checked before).',
      '\t// When false, prices = nil (= only the entries of this store are removed from the map).',
      '\tIsOpen bool',
      '\t// Prices: the prices wanted for each (store, shelf), computed only when IsOpen is true.',
      '\t// key = shelfSectionKey{StoreID, ShelfSectionLayoutID}. Looked up for each shelf in the transaction.',
      '\tPrices map[shelfSectionKey][]*store.Price',
      '}',
    ];
    const lines = await tokenize(text.join('\n'), 'go');
    expect(lines.map((line) => line.map((token) => token.content).join(''))).toEqual(text);
  });
});
