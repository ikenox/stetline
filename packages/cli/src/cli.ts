#!/usr/bin/env node
import { importedServerCode, reloadingServerCode, runMcp } from '@kaiko/mcp';
import { startServer } from '@kaiko/server';

import { openBrowser } from './browser';
import { parseCommand, USAGE } from './command';

const VERSION = '0.0.0';

const command = parseCommand(process.argv.slice(2));
switch (command.kind) {
  case 'mcp':
    await runMcp({
      version: VERSION,
      cwd: process.cwd(),
      serve: command.serve,
      openBrowser,
      // For developing Kaiko, the app servers start again with the new code when it changes.
      serverCode: command.serve.dev === true ? await reloadingServerCode() : importedServerCode(),
    });
    break;
  case 'start': {
    const app = await startServer({ cwd: process.cwd(), serve: command.serve });
    process.stdout.write(`Kaiko is running at ${app.url}\nPress Ctrl+C to stop.\n`);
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
