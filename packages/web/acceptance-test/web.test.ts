import { GitFixture, lines } from '@kaiko/git/test-support';
import { startServer } from '@kaiko/server';
import type { KaikoServer } from '@kaiko/server';
import { chromium } from 'playwright';
import type { Browser, Locator, Page } from 'playwright';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from 'vitest';

// The Web UI's requirements, checked in a real browser against a real app server. The Web UI
// must be built first (`pnpm test` does it).

let browser: Browser;
let repo: GitFixture;
let server: KaikoServer;
let page: Page;

beforeAll(async () => {
  browser = await chromium.launch();
});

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

const fileProgress = (path: string): Promise<string | null> =>
  page.locator('nav.files button', { hasText: path }).locator('.progress').textContent();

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
    repo.commit('add c', { 'c.ts': [...comment, 'const y = 1;'] });
    repo.write({ 'c.ts': [...comment.slice(0, 6), 'X6', ...comment.slice(7), 'const y = 2;'] });
    await page.getByRole('button', { name: 'Uncommitted changes' }).click();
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

  test('REQ-WEB-FILE-NAV: lists the files with their progress and shows the one chosen', async () => {
    await expect(page.locator('nav.files .path').allTextContents()).resolves.toEqual([
      'a.ts',
      'b.ts',
    ]);
    await expect(fileProgress('a.ts')).resolves.toBe('0/2');
    await page.locator('nav.files button', { hasText: 'b.ts' }).click();
    await expect(page.locator('.file-header').textContent()).resolves.toContain('b.ts');
    await row('add', 'b1').waitFor();
  });

  test('REQ-WEB-CLICK: toggles a line on click and a range on shift-click', async () => {
    await row('del', 'a2').click();
    await page.locator('tr.del.reviewed', { hasText: 'a2' }).waitFor();
    await expect(fileProgress('a.ts')).resolves.toBe('1/2');

    await row('del', 'a2').click();
    await page.locator('tr.del:not(.reviewed)', { hasText: 'a2' }).waitFor();

    await row('del', 'a2').click();
    await row('add', 'A2').click({ modifiers: ['Shift'] });
    await page.locator('tr.add.reviewed', { hasText: 'A2' }).waitFor();
    await expect(fileProgress('a.ts')).resolves.toBe('2/2');
  });

  test('REQ-WEB-CLICK: a shift-click whose anchor is in another file toggles only that line', async () => {
    await row('add', 'A2').click();
    await page.locator('tr.add.reviewed', { hasText: 'A2' }).waitFor();
    await page.locator('nav.files button', { hasText: 'b.ts' }).click();
    await row('add', 'b1').click({ modifiers: ['Shift'] });
    await page.locator('tr.add.reviewed', { hasText: 'b1' }).waitFor();
    await expect(fileProgress('a.ts')).resolves.toBe('1/2');
    await expect(fileProgress('b.ts')).resolves.toBe('1/1');
  });

  test('REQ-WEB-LINE-VISUAL: marks reviewed lines and leaves the others plain', async () => {
    await row('add', 'A2').click();
    const reviewed = page.locator('tr.add.reviewed', { hasText: 'A2' });
    await reviewed.waitFor();
    await expect(reviewed.locator('td.mark').textContent()).resolves.toBe('✓');
    await expect(row('del', 'a2').locator('td.mark').textContent()).resolves.toBe('');
    await expect(
      reviewed.evaluate((element) => getComputedStyle(element).opacity),
    ).resolves.not.toBe('1');
  });

  test.todo('REQ-WEB-LINE-VISUAL: marks untrackable lines and does not let them be checked');

  test('REQ-WEB-HUNK-CONTROL: toggles a whole hunk from its header', async () => {
    await page.getByRole('button', { name: 'Toggle hunk' }).click();
    await expect.poll(() => fileProgress('a.ts')).toBe('2/2');
    await page.getByRole('button', { name: 'Toggle hunk' }).click();
    await expect.poll(() => fileProgress('a.ts')).toBe('0/2');
  });

  test('REQ-WEB-REFRESH: shows edits to the working tree after reloading', async () => {
    await page.getByRole('button', { name: 'Uncommitted changes' }).click();
    await page.getByText('No changes.').waitFor();
    repo.write({ 'c.ts': ['c1'] });
    await page.getByRole('button', { name: 'Refresh' }).click();
    await row('add', 'c1').waitFor();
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
    await page.getByRole('button', { name: 'Add comment' }).click();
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
  test.todo('REQ-WEB-NO-ADAPTER: shows how to have the agent fetch comments without an adapter');
  test.todo('REQ-WEB-SESSION-ENDED: shows that the session ended and stops accepting input');
});
