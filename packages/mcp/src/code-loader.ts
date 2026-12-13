import { fileURLToPath } from 'node:url';

import * as loaded from './loaded';

/** The code the MCP server loads: the tools' handling and the app server (loaded.ts). */
export type LoadedCode = {
  readonly startServer: typeof loaded.startServer;
  readonly registerTools: typeof loaded.registerTools;
};

/**
 * How the MCP server gets the code it loads: imported once, or, for developing Kaiko, loaded
 * through Vite and loaded again when it changes (docs/architecture.md).
 */
export type CodeLoader = {
  /** The code as it stands now. */
  load(): Promise<LoadedCode>;
  /** Calls `listener` each time the code has changed; `load` then returns the new code. */
  onChange(listener: () => void): void;
  close(): Promise<void>;
};

/** The code as imported with this module: it never changes. */
export const importingLoader = (): CodeLoader => ({
  load: async () => loaded,
  onChange: () => undefined,
  close: async () => undefined,
});

/** Where `reloadingLoader` finds the code, and which files it watches. */
export type ReloadingLoaderOptions = {
  /** The module to load: by default, loaded.ts. */
  readonly entry?: string;
  /** The directory whose files are watched: by default, the root of Kaiko's source. */
  readonly root?: string;
};

/**
 * The code, loaded through a Vite module runner from its source, and loaded again when a file of
 * it changes. Packages from node_modules are imported as usual and not loaded again;
 * Kaiko's own packages, linked into the workspace, are.
 */
export const reloadingLoader = async (
  options: ReloadingLoaderOptions = {},
): Promise<CodeLoader> => {
  const entry = options.entry ?? fileURLToPath(new URL('loaded.ts', import.meta.url));
  const root = options.root ?? fileURLToPath(new URL('../../..', import.meta.url));
  // Vite is a development dependency: loaded only here.
  const { createServer, createServerModuleRunner } = await import('vite');
  const vite = await createServer({
    root,
    configFile: false,
    appType: 'custom',
    // The MCP server speaks on stdout; Vite logs info there, warnings and errors on stderr.
    logLevel: 'warn',
    clearScreen: false,
    optimizeDeps: { noDiscovery: true, include: [] },
    server: {
      middlewareMode: true,
      hmr: false,
      ws: false,
      // Anchored at the root: the root may itself lie under a .claude/worktrees directory.
      watch: {
        ignored: [`${root}/.claude/**`, `${root}/**/node_modules/**`, `${root}/**/dist/**`],
      },
    },
  });
  const environment = vite.environments.ssr;
  const runner = createServerModuleRunner(environment, { hmr: false });
  const listeners: (() => void)[] = [];
  vite.watcher.on('change', (file) => {
    if ((environment.moduleGraph.getModulesByFile(file)?.size ?? 0) === 0) {
      return;
    }
    environment.moduleGraph.invalidateAll();
    runner.clearCache();
    for (const listener of listeners) {
      listener();
    }
  });
  return {
    load: async () => runner.import<LoadedCode>(entry),
    onChange: (listener) => {
      listeners.push(listener);
    },
    close: async () => {
      await runner.close();
      await vite.close();
    },
  };
};
