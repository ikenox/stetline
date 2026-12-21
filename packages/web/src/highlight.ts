import type { Source } from '@kaiko/api';
import type { HighlighterCore } from 'shiki/core';
import type { BundledLanguage } from 'shiki/langs';
import { bundledLanguages } from 'shiki/langs';

/** A highlighted piece of a line, with its color in the light and in the dark color scheme. */
export type Token = {
  readonly content: string;
  readonly color: string | undefined;
  readonly dark: string | undefined;
};

/**
 * One side of a file to highlight: lines `1 ..= lines` of a blob. A blob is named by its content,
 * so a side that did not change is the same request however the rest of the review changed.
 */
export type SourceRequest = {
  readonly blob: string;
  readonly lines: number;
  readonly language: BundledLanguage;
};

/** The tokens of each line of a source, from its first line. */
export type Highlighted = {
  readonly request: SourceRequest;
  readonly lines: readonly (readonly Token[])[];
};

const isLanguage = (name: string): name is BundledLanguage => Object.hasOwn(bundledLanguages, name);

/**
 * The language of a file, by its name: the extension (`a.ts`), or the whole name for files named
 * after their language (`Dockerfile`, `Makefile`). `undefined` when the name names no language.
 */
export const languageOf = (path: string): BundledLanguage | undefined => {
  const name = (path.split('/').at(-1) ?? '').toLowerCase();
  const dot = name.lastIndexOf('.');
  const candidate = dot === -1 ? name : dot === 0 ? '' : name.slice(dot + 1);
  return isLanguage(candidate) ? candidate : undefined;
};

/** Whether two requests read the same lines in the same language. */
export const sameRequest = (a: SourceRequest | undefined, b: SourceRequest | undefined): boolean =>
  a === b ||
  (a !== undefined &&
    b !== undefined &&
    a.blob === b.blob &&
    a.lines === b.lines &&
    a.language === b.language);

/**
 * The tokens of line `line` (from 1), if they spell out the displayed `text`. Shiki ends a line at
 * `\r\n` as git ends it at `\n`, so a displayed line may keep a `\r` its tokens do not have. Any
 * other difference means the tokens are not of this line, and the line is shown plain.
 */
export const tokensOfLine = (
  highlighted: Highlighted | undefined,
  line: number | null,
  text: string,
): readonly Token[] | undefined => {
  if (highlighted === undefined || line === null) {
    return undefined;
  }
  const tokens = highlighted.lines[line - 1];
  if (tokens === undefined) {
    return undefined;
  }
  const content = tokens.map((token) => token.content).join('');
  return content === text || `${content}\r` === text ? tokens : undefined;
};

/**
 * GitHub's themes, which the page's own backgrounds and diff colors follow: in the dark, the dimmed
 * one, lower in contrast than the default.
 */
const THEMES = { light: 'github-light-default', dark: 'github-dark-dimmed' } as const;

let highlighter: Promise<HighlighterCore> | undefined;

/**
 * One highlighter for the page, loaded when it is first used so that the diff shows before it;
 * languages are loaded the first time they are used.
 */
const getHighlighter = (): Promise<HighlighterCore> => {
  highlighter ??= (async () => {
    const [
      { createHighlighterCore },
      { createJavaScriptRegexEngine },
      { default: light },
      { default: dark },
    ] = await Promise.all([
      import('shiki/core'),
      import('shiki/engine/javascript'),
      import('shiki/themes/github-light-default.mjs'),
      import('shiki/themes/github-dark-dimmed.mjs'),
    ]);
    return createHighlighterCore({
      themes: [light, dark],
      langs: [],
      engine: createJavaScriptRegexEngine(),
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

/** How many highlighted sources are kept. A source never changes, so it is kept as it is. */
const CACHE_LIMIT = 200;
const cache = new Map<string, Promise<Highlighted | undefined>>();

/**
 * Highlights a source read with `read`, which gives `undefined` when the source could not be read
 * (e.g. the server is gone); it is read again when next asked. `undefined` when it cannot be read
 * whole (too large, missing) or highlighted (its grammar fails), so that it is shown plain.
 */
export const highlight = (
  request: SourceRequest,
  read: (request: SourceRequest) => Promise<Source | undefined>,
): Promise<Highlighted | undefined> => {
  const key = JSON.stringify([request.blob, request.lines, request.language]);
  const cached = cache.get(key);
  if (cached !== undefined) {
    return cached;
  }
  const result = (async (): Promise<Highlighted | undefined> => {
    try {
      const source = await read(request);
      if (source === undefined) {
        cache.delete(key);
        return undefined;
      }
      if (source.kind !== 'text') {
        return undefined;
      }
      return { request, lines: await tokenize(source.text, request.language) };
    } catch {
      cache.delete(key);
      return undefined;
    }
  })();
  if (cache.size >= CACHE_LIMIT) {
    const oldest = cache.keys().next();
    if (oldest.done !== true) {
      cache.delete(oldest.value);
    }
  }
  cache.set(key, result);
  return result;
};
