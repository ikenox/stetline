import { GitFixture, lines } from '@kaiko/git/test-support';
import { startServer } from '@kaiko/server';
import type { KaikoServer } from '@kaiko/server';
import { chromium } from 'playwright';
import type { Browser, Locator, Page } from 'playwright';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from 'vitest';

// The Web UI's requirements, checked in a real browser against a real app server.

let browser: Browser;
let repo: GitFixture;
let server: KaikoServer;
let page: Page;

beforeAll(async () => {
  browser = await chromium.launch();
  // The first app server builds the Web UI when its source is newer than the build; start one
  // here so that each test starts from a quick load.
  const warm = new GitFixture();
  const warmServer = await startServer({ cwd: warm.dir });
  const warmPage = await browser.newPage();
  await warmPage.goto(warmServer.url);
  await warmPage.getByRole('button', { name: 'File tree' }).waitFor();
  await warmPage.close();
  await warmServer.close();
  warm.dispose();
}, 60_000);

afterAll(async () => {
  await browser.close();
});

beforeEach(async () => {
  repo = new GitFixture();
  repo.setMainline(repo.commit('base', { 'a.ts': lines('a', 10) }));
  repo.git('checkout', '--quiet', '-b', 'feature');
  repo.commit('change', { 'a.ts': ['a1', 'A2', ...lines('a', 10).slice(2)], 'b.ts': ['b1'] });
  server = await startServer({ cwd: repo.dir });
  page = await browser.newPage();
  await page.goto(server.url);
  // The file tree starts closed; the tests use it to see each file's progress.
  await page.getByRole('button', { name: 'File tree' }).click();
  await page.locator('nav.files').getByText('a.ts').waitFor();
});

afterEach(async () => {
  await page.close();
  await server.close();
  repo.dispose();
});

const row = (kind: 'add' | 'del' | 'context', text: string): Locator =>
  page.locator(`tr.${kind}`, { hasText: text });

const backgroundOf = (locator: Locator): Promise<unknown> =>
  locator.evaluate((element) => getComputedStyle(element).backgroundColor);

/** Opens a file that collapsed once all of it was reviewed (REQ-WEB-FILE-COLLAPSE). */
const expand = (path: string) =>
  page
    .locator('.file-header', { hasText: path })
    .getByRole('button', { name: 'Expand file' })
    .click();

/** A file's progress in the file list as `reviewed/total`, from its tooltip. */
const fileProgress = async (path: string): Promise<string | undefined> => {
  const title = await page
    .locator('nav.files button', { hasText: path })
    .locator('.progress')
    .getAttribute('title');
  return title?.replace(/ lines reviewed$/, '');
};

describe('Web UI', { timeout: 30_000 }, () => {
  test('REQ-WEB-DIFF-VIEW: shows two line-number columns, colored changes and full hunk headers', async () => {
    await expect(page.locator('tr.hunk code').first().textContent()).resolves.toBe(
      '@@ -1,5 +1,5 @@',
    );
    const added = row('add', 'A2');
    await expect(added.locator('td.line').allTextContents()).resolves.toEqual(['', '2']);
    await expect(row('del', 'a2').locator('td.line').allTextContents()).resolves.toEqual(['2', '']);
    const context = row('context', 'a1');
    await expect(backgroundOf(added)).resolves.not.toBe(await backgroundOf(context));
    await expect(backgroundOf(row('del', 'a2'))).resolves.not.toBe(await backgroundOf(added));
  });

  test('REQ-WEB-HIGHLIGHT: highlights a hunk in the context of the whole file', async () => {
    // The hunk starts inside a block comment that opens before it.
    const comment = ['/*', ...lines('x', 8), '*/'];
    // c.ts is on the mainline, so that only the edit to it is a change of the branch.
    repo.setMainline(repo.commit('add c', { 'c.ts': [...comment, 'const y = 1;'] }));
    repo.write({ 'c.ts': [...comment.slice(0, 6), 'X6', ...comment.slice(7), 'const y = 2;'] });
    await page.getByRole('button', { name: 'Refresh' }).click();
    await page.locator('.file-header', { hasText: 'c.ts' }).waitFor();
    await expect(page.locator('tr.hunk code').first().textContent()).resolves.toMatch(/^@@ -4,/);
    const tokenColor = (locator: Locator, text: string) =>
      locator
        .locator('td.text span', { hasText: text })
        .first()
        .evaluate((element) => getComputedStyle(element).color);
    const inComment = row('add', 'X6');
    await inComment.locator('td.text span').first().waitFor();
    const commentColor = await tokenColor(row('context', '*/'), '*/');
    await expect(tokenColor(inComment, 'X6')).resolves.toBe(commentColor);
    await expect(tokenColor(row('del', 'x6'), 'x6')).resolves.toBe(commentColor);
    await expect(tokenColor(row('add', 'const y'), 'const')).resolves.not.toBe(commentColor);

    // A file whose name names no language is shown plain.
    repo.write({ 'd.unknown-language': ['d1'] });
    await page.getByRole('button', { name: 'Refresh' }).click();
    await page.locator('nav.files button', { hasText: 'd.unknown-language' }).click();
    await row('add', 'd1').waitFor();
    await expect(row('add', 'd1').locator('td.text span').count()).resolves.toBe(0);
  });

  test('REQ-WEB-FILE-NAV: shows every file one after another and scrolls to the one chosen', async () => {
    await expect(page.locator('nav.files .path').allTextContents()).resolves.toEqual([
      'a.ts',
      'b.ts',
    ]);
    await expect(fileProgress('a.ts')).resolves.toBe('0/2');
    await row('add', 'A2').waitFor();
    await row('add', 'b1').waitFor();
    await expect(page.locator('.file-header .path').allTextContents()).resolves.toEqual([
      'a.ts',
      'b.ts',
    ]);
    await page.locator('nav.files button', { hasText: 'b.ts' }).click();
    await page.locator('nav.files button.active', { hasText: 'b.ts' }).waitFor();
    await expect(
      row('add', 'b1').evaluate((element) => {
        const { top, bottom } = element.getBoundingClientRect();
        return top >= 0 && bottom <= window.innerHeight;
      }),
    ).resolves.toBe(true);

    // The progress is a pie, read out in percent.
    repo.write({ 'e.ts': ['e1', '', 'e2', 'e3'] });
    await page.getByRole('button', { name: 'Refresh' }).click();
    const pie = page.locator('.file-header', { hasText: 'e.ts' }).locator('.progress [role=img]');
    await expect(pie.getAttribute('aria-label')).resolves.toBe('0% reviewed');
    await row('add', 'e1').click();
    await expect.poll(() => pie.getAttribute('aria-label')).toBe('50% reviewed');
    await row('add', 'e2').click();
    await expect.poll(() => pie.getAttribute('aria-label')).toBe('100% reviewed');
  });

  test('REQ-WEB-FILE-NAV-LAYOUT: collapses and resizes the file tree, and keeps both on reload', async () => {
    const files = page.locator('nav.files');
    const widthOf = () => files.evaluate((element) => element.getBoundingClientRect().width);
    const handle = page.getByRole('separator', { name: 'Resize the file tree' });
    const box = await handle.boundingBox();
    if (box === null) {
      throw new Error('the resize handle is not shown');
    }
    await page.mouse.move(box.x + 2, box.y + 10);
    await page.mouse.down();
    await page.mouse.move(box.x + 102, box.y + 10, { steps: 4 });
    await page.mouse.up();
    const widened = await widthOf();
    expect(widened).toBeGreaterThan(350);

    await page.getByRole('button', { name: 'File tree' }).click();
    await files.waitFor({ state: 'detached' });
    await page.reload();
    await row('add', 'A2').waitFor();
    await expect(files.count()).resolves.toBe(0);

    await page.getByRole('button', { name: 'File tree' }).click();
    await expect.poll(widthOf).toBe(widened);
  });

  test('REQ-WEB-FILE-MARK: marks and clears a whole file from its header', async () => {
    const box = page
      .locator('section.diff', { has: page.locator('.file-header', { hasText: 'a.ts' }) })
      .getByRole('checkbox', { name: 'Reviewed' });
    await box.click();
    await expect.poll(() => fileProgress('a.ts')).toBe('2/2');
    await expect(box.isChecked()).resolves.toBe(true);
    await box.click();
    await expect.poll(() => fileProgress('a.ts')).toBe('0/2');
    await expect(box.isChecked()).resolves.toBe(false);
  });

  test('REQ-WEB-FILE-COLLAPSE: collapses a file once all of it is reviewed, and opens it by hand', async () => {
    await row('add', 'b1').click();
    await row('add', 'b1').waitFor({ state: 'detached' });
    await row('add', 'A2').waitFor();
    const header = page.locator('.file-header', { hasText: 'b.ts' });
    await header.getByRole('button', { name: 'Expand file' }).click();
    await page.locator('tr.add.reviewed', { hasText: 'b1' }).waitFor();
    await header.getByRole('button', { name: 'Collapse file' }).click();
    await row('add', 'b1').waitFor({ state: 'detached' });
    // The path opens and closes it too.
    await header.locator('.path').click();
    await row('add', 'b1').waitFor();
    await header.locator('.path').click();
    await row('add', 'b1').waitFor({ state: 'detached' });

    // A file opened by hand collapses again once it is cleared and reviewed again.
    await header.getByRole('button', { name: 'Expand file' }).click();
    await row('add', 'b1').click();
    await page.locator('tr.add:not(.reviewed)', { hasText: 'b1' }).waitFor();
    await row('add', 'b1').click();
    await row('add', 'b1').waitFor({ state: 'detached' });

    // A file read from inside collapses with its header at the top of the view, above the next
    // file (long enough for the page to scroll there).
    repo.write({ 'e.ts': lines('e', 100), 'f.ts': lines('f', 100) });
    await page.getByRole('button', { name: 'Refresh' }).click();
    await row('add', 'e100').scrollIntoViewIfNeeded();
    const eSection = page.locator('.file-section', {
      has: page.locator('.file-header', { hasText: 'e.ts' }),
    });
    const topOf = () =>
      eSection.evaluate((element) => Math.round(element.getBoundingClientRect().top));
    await expect(topOf()).resolves.toBeLessThan(0);
    await row('add', 'e100').click();
    await row('add', 'e100').waitFor({ state: 'detached' });
    await expect.poll(topOf).toBe(0);
  });

  test('REQ-WEB-CLICK: toggles a block on a click on its change lines, and a whole hunk on its header', async () => {
    repo.write({ 'e.ts': ['e1', 'e2', '', 'e3'] });
    await page.getByRole('button', { name: 'Refresh' }).click();
    await page.locator('nav.files button', { hasText: 'e.ts' }).click();
    await row('add', 'e1').click();
    await expect.poll(() => fileProgress('e.ts')).toBe('3/4');
    await page.locator('tr.add.reviewed', { hasText: 'e2' }).waitFor();
    await expect(row('add', 'e3').getAttribute('class')).resolves.not.toContain('reviewed');
    const eHunk = page.locator('section.diff', { hasText: 'e.ts' }).locator('tr.hunk');
    await eHunk.click();
    await expect.poll(() => fileProgress('e.ts')).toBe('4/4');

    // A deletion and its addition are one block, and an unchanged line is in none.
    await row('context', 'a1').first().click();
    await row('add', 'A2').click();
    await expect.poll(() => fileProgress('a.ts')).toBe('2/2');
    await expand('a.ts');
    await row('add', 'A2').click();
    await expect.poll(() => fileProgress('a.ts')).toBe('0/2');
    await page.locator('tr.hunk').first().click();
    await expect.poll(() => fileProgress('a.ts')).toBe('2/2');

    // A shift-click on a row toggles its whole hunk.
    repo.write({ 'g.ts': ['g1', '', 'g2'] });
    await page.getByRole('button', { name: 'Refresh' }).click();
    await row('add', 'g2').click({ modifiers: ['Shift'] });
    await expect.poll(() => fileProgress('g.ts')).toBe('3/3');
  });

  test('REQ-WEB-LINE-VISUAL: marks reviewed lines and leaves the others plain', async () => {
    repo.write({ 'e.ts': ['e1', '', 'e2'] });
    await page.getByRole('button', { name: 'Refresh' }).click();
    await row('add', 'e1').click();
    const reviewed = page.locator('tr.add.reviewed', { hasText: 'e1' });
    await reviewed.waitFor();
    await expect(reviewed.locator('td.mark').textContent()).resolves.toBe('✓');
    await expect(row('add', 'e2').locator('td.mark').textContent()).resolves.toBe('');
    await expect(
      reviewed.evaluate((element) => getComputedStyle(element).opacity),
    ).resolves.not.toBe('1');
  });

  test.todo('REQ-WEB-LINE-VISUAL: marks untrackable lines and does not let them be checked');

  test('REQ-WEB-REFRESH: shows edits to the working tree after reloading', async () => {
    await row('add', 'A2').waitFor();
    repo.write({ 'c.ts': ['c1'] });
    await page.getByRole('button', { name: 'Refresh' }).click();
    await row('add', 'c1').waitFor();
  });

  test('REQ-WEB-FOOTER: shows how many files are reviewed and leads to the first one left', async () => {
    const footer = page.locator('footer.diffs-footer');
    await expect(footer.textContent()).resolves.toContain('0 / 2 files reviewed');
    await row('add', 'b1').click();
    await expect.poll(() => footer.textContent()).toContain('1 / 2 files reviewed');
    await footer.getByRole('button', { name: /a\.ts/ }).click();
    await page.locator('nav.files button.active', { hasText: 'a.ts' }).waitFor();
    await row('add', 'A2').click();
    await footer.getByText('All changes reviewed').waitFor();
  });

  test('REQ-WEB-LINE-STAT: shows the lines added and deleted per file and in all, leaving out 0', async () => {
    const stat = (scope: Locator) => scope.locator('.line-stat').first().textContent();
    await expect(stat(page.locator('.file-header', { hasText: 'a.ts' }))).resolves.toBe('+1-1');
    await expect(stat(page.locator('.file-header', { hasText: 'b.ts' }))).resolves.toBe('+1');
    await expect(stat(page.locator('header.toolbar'))).resolves.toBe('+2-1');
  });

  test('REQ-WEB-DARK-MODE: follows the color scheme of the OS', async () => {
    const pageBackground = () =>
      page.locator('body').evaluate((element) => getComputedStyle(element).backgroundColor);
    repo.write({ 'e.ts': ['const e = 1;'] });
    await page.getByRole('button', { name: 'Refresh' }).click();
    const keyword = row('add', 'const e').locator('td.text span', { hasText: 'const' });
    await keyword.waitFor();
    const colorOf = () => keyword.evaluate((element) => getComputedStyle(element).color);

    await page.emulateMedia({ colorScheme: 'light' });
    const light = { background: await pageBackground(), keyword: await colorOf() };
    await page.emulateMedia({ colorScheme: 'dark' });
    const dark = { background: await pageBackground(), keyword: await colorOf() };

    expect(light.background).toBe('rgb(255, 255, 255)');
    expect(dark.background).not.toBe(light.background);
    expect(dark.keyword).not.toBe(light.keyword);
  });

  test('REQ-WEB-TARGET: shows the changes of the branch with the uncommitted ones, with no switch', async () => {
    repo.write({ 'c.ts': ['c1'] });
    await page.getByRole('button', { name: 'Refresh' }).click();
    // A committed change of the branch and an uncommitted one, side by side.
    await row('add', 'A2').waitFor();
    await row('add', 'c1').waitFor();
    await expect(page.getByRole('button', { name: 'Uncommitted changes' }).count()).resolves.toBe(
      0,
    );
  });

  test('REQ-WEB-WORKTREE: shows the working tree and its branch', async () => {
    await expect(page.getByLabel('Working tree').textContent()).resolves.toBe(
      `${repo.git('rev-parse', '--show-toplevel')} · feature`,
    );
  });

  test.todo('REQ-WEB-LAYOUT: switches between unified and split layouts');
  test('REQ-WEB-COMMENT: writes comments on a range, keeps them as drafts and sends them together', async () => {
    const commentOn = (locator: Locator) =>
      locator.getByRole('button', { name: 'Comment on this line' });
    await row('del', 'a2').hover();
    await commentOn(row('del', 'a2')).click();
    await row('add', 'A2').hover();
    await commentOn(row('add', 'A2')).click({ modifiers: ['Shift'] });
    await page.getByLabel('Comment', { exact: true }).fill('Why rename a2?');
    await page.getByRole('button', { name: 'Add comment' }).click();
    await page.locator('tr.comment', { hasText: 'Why rename a2?' }).waitFor();

    await row('context', 'a3').first().hover();
    await commentOn(row('context', 'a3').first()).click();
    await page.getByLabel('Comment', { exact: true }).fill('And this?');
    await page.getByLabel('Comment', { exact: true }).press('ControlOrMeta+Enter');
    const panel = page.getByRole('region', { name: 'Comments' });
    await panel.getByText('2 draft comments').waitFor();
    expect(server.feedback.take()).toEqual([]);

    await panel.getByRole('button', { name: 'Put in the prompt box' }).click();
    await panel.getByText('0 draft comments').waitFor();
    const [feedback, ...rest] = server.feedback.take();
    expect(rest).toEqual([]);
    expect(feedback?.mode).toBe('fill');
    expect(feedback?.text).toContain('Why rename a2?');
    expect(feedback?.text).toContain('And this?');
    await expect(panel.locator('li.sent').count()).resolves.toBe(2);
  });

  test('REQ-WEB-COMMENT-DELETE: deletes a sent comment from the list', async () => {
    await row('add', 'A2').hover();
    await row('add', 'A2').getByRole('button', { name: 'Comment on this line' }).click();
    await page.getByLabel('Comment', { exact: true }).fill('Sent and done');
    await page.getByRole('button', { name: 'Add comment' }).click();
    const panel = page.getByRole('region', { name: 'Comments' });
    await panel.getByRole('button', { name: 'Put in the prompt box' }).click();
    await panel.locator('li.sent').waitFor();
    await panel.getByRole('button', { name: 'Delete' }).click();
    await panel.waitFor({ state: 'detached' });
  });
  test.todo('REQ-WEB-NO-ADAPTER: shows how to have the agent fetch comments without an adapter');
  test.todo('REQ-WEB-SESSION-ENDED: shows that the session ended and stops accepting input');
});
