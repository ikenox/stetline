#!/usr/bin/env node
import { importingLoader, reloadingLoader, runMcp } from '@stetline/mcp';
import { findPullRequestTarget, startAppServer } from '@stetline/server';
import type { ServeOptions, TargetSpec } from '@stetline/server';
import { resolve } from 'node:path';

import { openBrowser } from './browser';
import { parseCommand, USAGE } from './command';

// Run from the source, the version is not known.
const VERSION = import.meta.bundleInfo?.version ?? '0.0.0';

/** Starts the app server on a target, and opens the Web UI unless told not to. */
const start = async (options: {
  readonly dir: string;
  readonly spec: TargetSpec;
  readonly serve: ServeOptions;
  readonly open: boolean;
}): Promise<void> => {
  const app = await startAppServer({
    cwd: options.dir,
    serve: options.serve,
    spec: options.spec,
    openBrowser,
  });
  process.stdout.write(`Stetline is running at ${app.url}\nPress Ctrl+C to stop.\n`);
  if (options.open) {
    openBrowser(app.url);
  }
};

const command = parseCommand(process.argv.slice(2));
switch (command.kind) {
  case 'mcp':
    await runMcp({
      version: VERSION,
      cwd: process.cwd(),
      serve: command.serve,
      openBrowser,
      // For developing Stetline, the app servers start again with the new code when it changes.
      loader: command.serve.dev === true ? await reloadingLoader() : importingLoader(),
    });
    break;
  case 'start':
    await start({ ...command, dir: resolve(command.dir) });
    break;
  case 'start-from-pr': {
    const target = await findPullRequestTarget(process.cwd(), command.from).catch(
      (error: unknown) => {
        process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
        process.exitCode = 1;
        return undefined;
      },
    );
    if (target !== undefined) {
      await start({ ...command, ...target });
    }
    break;
  }
  case 'invalid':
    process.stderr.write(`${command.message}\n${USAGE}`);
    process.exitCode = 1;
    break;
}
