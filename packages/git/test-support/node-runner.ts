import type { CommandOptions, CommandResult, CommandRunner } from '@kaiko/core/application/ports';
/// <reference types="node" />
import { spawn } from 'node:child_process';

/** Runs commands with Node.js, for tests. */
export const nodeRunner: CommandRunner = {
  run: (argv: readonly string[], options: CommandOptions = {}): Promise<CommandResult> =>
    new Promise((resolve, reject) => {
      const [command, ...args] = argv;
      if (command === undefined) {
        reject(new Error('empty argv'));
        return;
      }
      // Open stdin only when there is input: writing to a child that already exited (git rarely
      // reads stdin) raises EPIPE.
      const child = spawn(command, args, {
        cwd: options.cwd,
        env: { ...process.env, ...options.env },
        stdio: [options.stdin === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'],
      });
      let stdout = '';
      let stderr = '';
      child.stdout?.setEncoding('utf8').on('data', (chunk: string) => {
        stdout += chunk;
      });
      child.stderr?.setEncoding('utf8').on('data', (chunk: string) => {
        stderr += chunk;
      });
      child.on('error', reject);
      child.on('close', (code) => resolve({ exitCode: code ?? 1, stdout, stderr }));
      if (options.stdin !== undefined) {
        // The child may exit before reading its input; its exit code still tells what happened.
        child.stdin?.on('error', () => {});
        child.stdin?.end(options.stdin);
      }
    }),
};
