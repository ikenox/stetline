import { describe, expect, test } from 'vitest';

import { renderMarkdown } from './markdown';

describe('renderMarkdown', () => {
  test('renders Markdown with the GitHub extensions', () => {
    expect(renderMarkdown('**bold** and `code`')).toBe(
      '<p><strong>bold</strong> and <code>code</code></p>',
    );
    expect(renderMarkdown('- one\n- two')).toBe('<ul>\n<li>one</li>\n<li>two</li>\n</ul>');
    expect(renderMarkdown('~~gone~~')).toBe('<p><del>gone</del></p>');
    expect(renderMarkdown('see https://example.com')).toBe(
      '<p>see <a href="https://example.com">https://example.com</a></p>',
    );
  });

  test('shows HTML as text and drops links that could run code', () => {
    expect(renderMarkdown('<img src=x onerror="alert(1)">')).toBe(
      '&lt;img src=x onerror=&quot;alert(1)&quot;&gt;',
    );
    expect(renderMarkdown('[click](javascript:alert(1))')).toBe('<p><a href="">click</a></p>');
  });
});
