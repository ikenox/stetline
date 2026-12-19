/**
 * What the published package's bundle (scripts/build-packages.ts) writes into the code in place of
 * `import.meta.kaikoBundle`. Run from the source, it is undefined.
 */
export type KaikoBundle = {
  /** The version of the package: the repository's, from the root package.json. */
  readonly version: string;
  /** The Web UI's root relative to the bundle's file, with its build in `dist/` and no source. */
  readonly webRoot: string;
};

declare global {
  interface ImportMeta {
    readonly kaikoBundle?: KaikoBundle;
  }
}
