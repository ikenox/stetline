import type { CommandOptions, CommandResult, CommandRunner } from '@stetline/application';
import { spawn } from 'node:child_process';

/** Output beyond this is dropped and the result is marked truncated. */
const MAX_OUTPUT = 64 * 1024 * 1024;

/** Runs commands with Node.js, without a shell. */
export const nodeCommandRunner: CommandRunner = {
  run: (argv: readonly string[], options: CommandOptions = {}): Promise<CommandResult> =>
    new Promise((resolve, reject) => {
      const [command, ...args] = argv;
      if (command === undefined) {
        reject(new Error('empty argv'));
        return;
      }
      const child = spawn(command, args, {
        cwd: options.cwd,
        env: { ...process.env, ...options.env },
        stdio: [options.stdin === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'],
      });
      let stdout = '';
      let stderr = '';
      let truncated = false;
      child.stdout?.setEncoding('utf8').on('data', (chunk: string) => {
        if (stdout.length + chunk.length > MAX_OUTPUT) {
          truncated = true;
          child.kill();
          return;
        }
        stdout += chunk;
      });
      child.stderr?.setEncoding('utf8').on('data', (chunk: string) => {
        stderr += chunk;
      });
      child.on('error', reject);
      child.on('close', (code) =>
        resolve({ exitCode: truncated ? 0 : (code ?? 1), stdout, stderr, truncated }),
      );
      if (options.stdin !== undefined) {
        // The child may exit before reading its input; its exit code still tells what happened.
        child.stdin?.on('error', () => {});
        child.stdin?.end(options.stdin);
      }
    }),
};
