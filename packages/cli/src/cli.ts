#!/usr/bin/env node
import { importingLoader, reloadingLoader, runMcp } from '@stetline/mcp';
import { startAppServer } from '@stetline/server';
import { resolve } from 'node:path';

import { openBrowser } from './browser';
import { parseCommand, USAGE } from './command';

// Run from the source, the version is not known.
const VERSION = import.meta.bundleInfo?.version ?? '0.0.0';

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
  case 'start': {
    const app = await startAppServer({
      cwd: resolve(command.dir),
      serve: command.serve,
      spec: command.spec,
      openBrowser,
    });
    process.stdout.write(`Stetline is running at ${app.url}\nPress Ctrl+C to stop.\n`);
    if (command.open) {
      openBrowser(app.url);
    }
    break;
  }
  case 'invalid':
    process.stderr.write(`${command.message}\n${USAGE}`);
    process.exitCode = 1;
    break;
}
