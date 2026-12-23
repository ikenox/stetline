import type { HighlighterCore } from 'shiki/core';
import type { BundledLanguage } from 'shiki/langs';
import { bundledLanguages } from 'shiki/langs';

import type { Token } from './highlight';

/**
 * GitHub's themes, which the page's own backgrounds and diff colors follow: in the dark, the dimmed
 * one, lower in contrast than the default.
 */
const THEMES = { light: 'github-light-default', dark: 'github-dark-dimmed' } as const;

let highlighter: Promise<HighlighterCore> | undefined;

/**
 * One highlighter, loaded when it is first used; languages are loaded the first time they are used.
 *
 * The grammars are written for Oniguruma, so it matches them here too. Translated to JavaScript's
 * regular expressions, some backtrack without end: Go's, on braces in a comment in a struct.
 */
const getHighlighter = (): Promise<HighlighterCore> => {
  highlighter ??= (async () => {
    const [
      { createHighlighterCore },
      { createOnigurumaEngine },
      { default: light },
      { default: dark },
    ] = await Promise.all([
      import('shiki/core'),
      import('shiki/engine/oniguruma'),
      import('shiki/themes/github-light-default.mjs'),
      import('shiki/themes/github-dark-dimmed.mjs'),
    ]);
    return createHighlighterCore({
      themes: [light, dark],
      langs: [],
      engine: createOnigurumaEngine(import('shiki/wasm')),
    });
  })();
  return highlighter;
};

/** The tokens of each line of `text`, highlighted as `language`. */
export const tokenize = async (
  text: string,
  language: BundledLanguage,
): Promise<readonly (readonly Token[])[]> => {
  const instance = await getHighlighter();
  await instance.loadLanguage(bundledLanguages[language]);
  return instance
    .codeToTokensWithThemes(text, { lang: language, themes: THEMES })
    .map((line) =>
      line.map((token) => ({
        content: token.content,
        color: token.variants['light']?.color,
        dark: token.variants['dark']?.color,
      })),
    );
};
