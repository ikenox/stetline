#!/usr/bin/env node
import { startServer } from '@kaiko/server';

import { openBrowser } from './browser';
import { parseCommand, USAGE } from './command';
import { runMcp } from './mcp';

const VERSION = '0.0.0';

const command = parseCommand(process.argv.slice(2));
switch (command.kind) {
  case 'mcp':
    await runMcp(VERSION, { dev: command.dev });
    break;
  case 'start': {
    const app = await startServer({ cwd: process.cwd(), dev: command.dev });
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
