import { micromark } from 'micromark';
import { gfm, gfmHtml } from 'micromark-extension-gfm';

/**
 * The HTML of a comment's Markdown (GitHub Flavored). HTML written in it is shown as text, and
 * links whose protocol could run code (`javascript:`) are dropped: an agent's reply may carry text
 * it read from the diff, so nothing in a comment may run on the page.
 */
export const renderMarkdown = (text: string): string =>
  micromark(text, {
    allowDangerousHtml: false,
    allowDangerousProtocol: false,
    extensions: [gfm()],
    htmlExtensions: [gfmHtml()],
  });
