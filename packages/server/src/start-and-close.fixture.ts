// Run by close.test.ts in a process of its own: starts an app server on a new repository, uses
// it, closes it, and returns. If anything the server made outlives close(), the process does not
// end by itself.
import { GitFixture, lines } from '@stetline/git/test-support';

import { startAppServer } from './index';

const repo = new GitFixture();
repo.setMainline(repo.commit('base', { 'a.ts': lines('a', 3) }));
try {
  const app = await startAppServer({
    openBrowser: () => undefined,
    cwd: repo.dir,
    serve: { dev: process.argv[2] === '--dev' },
  });
  await (await fetch(app.url)).text();
  // A read of the feedback feed still waiting must not keep the process alive.
  const waiting = fetch(`${app.feedUrl}?after=${app.feedback.read().cursor}&wait=55`).catch(
    () => undefined,
  );
  await new Promise((resolve) => setTimeout(resolve, 100));
  await app.close();
  await waiting;
} finally {
  repo.dispose();
}
