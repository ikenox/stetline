#!/usr/bin/env node
import { runMcp } from './mcp';

const VERSION = '0.0.0';

const main = async (args: readonly string[]): Promise<void> => {
  if (args[0] === 'mcp') {
    await runMcp(VERSION);
    return;
  }
  process.stderr.write('usage: kaiko mcp\n');
  process.exitCode = 1;
};

await main(process.argv.slice(2));
