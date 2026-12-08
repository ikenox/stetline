#!/usr/bin/env node
import { startServer } from '@kaiko/server';

import { openBrowser } from './browser';
import { parseCommand, USAGE } from './command';
import { runMcp } from './mcp';

const VERSION = '0.0.0';

const command = parseCommand(process.argv.slice(2));
switch (command.kind) {
  case 'mcp':
    await runMcp(VERSION);
    break;
  case 'start': {
    const app = await startServer({ cwd: process.cwd() });
    if (command.open) {
      openBrowser(app.url);
    }
    if (!command.json) {
      process.stdout.write(`Kaiko is running at ${app.url}\nPress Ctrl+C to stop.\n`);
      break;
    }
    // One JSON object per line: the URL first, then each feedback as it is sent.
    const writeLine = (value: unknown) => process.stdout.write(`${JSON.stringify(value)}\n`);
    writeLine({ url: app.url });
    for (;;) {
      for (const feedback of await app.feedback.waitAndTake(60_000)) {
        writeLine({ feedback });
      }
    }
  }
  case 'invalid':
    process.stderr.write(`${command.message}\n${USAGE}`);
    process.exitCode = 1;
    break;
}
