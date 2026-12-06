import { spawn } from 'node:child_process';

/** Opens `url` in the user's default browser without waiting for it. */
export const openBrowser = (url: string): void => {
  const [command, args] =
    process.platform === 'darwin'
      ? ['open', [url]]
      : process.platform === 'win32'
        ? ['cmd', ['/c', 'start', '', url]]
        : ['xdg-open', [url]];
  spawn(command, args, { stdio: 'ignore', detached: true })
    .on('error', () => {
      process.stderr.write(`could not open a browser; open ${url}\n`);
    })
    .unref();
};
