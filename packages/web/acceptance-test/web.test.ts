import { EditorFixture, GitFixture, lines } from '@stetline/git/test-support';
import { startAppServer } from '@stetline/server';
import type { AppServer, PullRequest } from '@stetline/server';
import { chmodSync } from 'node:fs';
import { basename, join } from 'node:path';
import { chromium } from 'playwright';
import type { Browser, Locator, Page } from 'playwright';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';

// The Web UI's requirements, checked in a real browser against a real app server.

let browser: Browser;
let repo: GitFixture;
let server: AppServer;
/** Where `sent` last read the server's feedback log; another server's log reads from its start. */
let cursor: string | undefined;
/** The feedback the server sent since the last call, as an adapter reads it. */
const sent = () => {
  const read = server.feedback.read(cursor);
  cursor = read.cursor;
  return read.feedback;
};
let page: Page;
/** The URLs the app servers were asked to open in the default browser (REQ-WEB-LINK). */
let opened: string[] = [];
const record = (url: string): void => {
  opened.push(url);
};

beforeAll(async () => {
  browser = await chromium.launch();
  // The first app server builds the Web UI when its source is newer than the build; start one
  // here so that each test starts from a quick load.
  const warm = new GitFixture();
  const warmServer = await startAppServer({ openBrowser: record, cwd: warm.dir });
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
  opened = [];
  repo = new GitFixture();
  repo.setMainline(repo.commit('base', { 'a.ts': lines('a', 10) }));
  repo.git('checkout', '--quiet', '-b', 'feature');
  repo.commit('change', { 'a.ts': ['a1', 'A2', ...lines('a', 10).slice(2)], 'b.ts': ['b1'] });
  server = await startAppServer({ openBrowser: record, cwd: repo.dir });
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

/** Opens the comment list in the sidebar (REQ-WEB-COMMENT-LIST) and returns it. */
const openComments = async (): Promise<Locator> => {
  const list = page.getByRole('region', { name: 'Comments' });
  if ((await list.count()) === 0) {
    await page.getByRole('button', { name: 'Comments', exact: true }).click();
  }
  await list.waitFor();
  return list;
};

const backgroundOf = (locator: Locator): Promise<unknown> =>
  locator.evaluate((element) => getComputedStyle(element).backgroundColor);

/** Where the toolbar ends, which stays at the top of the view (REQ-WEB-TOOLBAR). */
const toolbarBottom = (): Promise<number> =>
  page
    .locator('header.toolbar')
    .evaluate((element) => Math.round(element.getBoundingClientRect().bottom));

/**
 * Records the tabs the page opens, rather than loading them: each as its URL, target and features
 * (REQ-WEB-LINK).
 */
const recordTabs = async (): Promise<() => Promise<string | null>> => {
  await page.evaluate(() => {
    const tabs: string[] = [];
    window.open = (...args: (string | URL | undefined)[]) => {
      tabs.push(args.map(String).join(' '));
      document.body.dataset['tabs'] = tabs.join('\n');
      return null;
    };
  });
  return () => page.locator('body').getAttribute('data-tabs');
};

/** The last commit of the pull requests of the tests: the one checked out. */
const tip = () => repo.git('rev-parse', 'HEAD');

/** The Web UI never asks for the branches of a pull request. */
const noBranches = () => Promise.reject(new Error('not used'));

/** The tooltip an element of the toolbar shows while it is pointed at. */
const tooltipOf = async (locator: Locator): Promise<string> => {
  const visibility = () =>
    locator.evaluate((element) => getComputedStyle(element, '::after').visibility);
  await page.mouse.move(0, 400);
  await expect.poll(visibility).toBe('hidden');
  await locator.hover();
  await expect.poll(visibility).toBe('visible');
  return (await locator.getAttribute('data-tooltip')) ?? '';
};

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
    await page.locator('nav.files button', { hasText: 'd.unknown-language' }).click();
    await row('add', 'd1').waitFor();
    await expect(row('add', 'd1').locator('td.text span').count()).resolves.toBe(0);
  });

  test('REQ-WEB-HIGHLIGHT: shows and operates the diff while a file is being highlighted', async () => {
    // Highlighting that never ends: the worker is replaced by one that spins.
    const other = await browser.newPage();
    try {
      await other.route(/tokenize-worker/, (route) =>
        route.fulfill({ contentType: 'text/javascript', body: 'for (;;) {}' }),
      );
      await other.goto(server.url);
      const added = other.locator('tr.add', { hasText: 'A2' });
      await added.waitFor();
      await expect(added.locator('td.text span[style]').count()).resolves.toBe(0);
      // All of a.ts is reviewed by the click, so it collapses (REQ-WEB-FILE-COLLAPSE).
      await added.click();
      await other
        .locator('.file-header', { hasText: 'a.ts' })
        .getByRole('button', { name: 'Expand file' })
        .waitFor();
    } finally {
      await other.close();
    }
  });

  test('REQ-WEB-INLINE-DIFF: marks the parts of a replaced line that changed', async () => {
    // e.ts is on the mainline, so that only the edit to it is a change of the branch.
    repo.setMainline(
      repo.commit('add e', { 'e.ts': ['const value = compute(a, b);', '', 'return first;'] }),
    );
    repo.write({ 'e.ts': ['const total = compute(a, c);', '', 'throw new Error();'] });
    const changed = (locator: Locator) => locator.locator('span.changed').allTextContents();
    await row('add', 'total').locator('span.changed').first().waitFor();
    await expect(changed(row('del', 'value'))).resolves.toEqual(['value', 'b']);
    await expect(changed(row('add', 'total'))).resolves.toEqual(['total', 'c']);
    const background = (locator: Locator) =>
      locator
        .locator('span.changed')
        .first()
        .evaluate((element) => getComputedStyle(element).backgroundColor);
    await expect(background(row('add', 'total'))).resolves.not.toBe(
      await backgroundOf(row('add', 'total')),
    );
    // A line rewritten as a whole has no part marked.
    await expect(row('add', 'throw').locator('span.changed').count()).resolves.toBe(0);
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
    const pie = page.locator('.file-header', { hasText: 'e.ts' }).locator('.progress [role=img]');
    await expect(pie.getAttribute('aria-label')).resolves.toBe('0% reviewed');
    await row('add', 'e1').click();
    await expect.poll(() => pie.getAttribute('aria-label')).toBe('50% reviewed');
    await row('add', 'e2').click();
    await expect.poll(() => pie.getAttribute('aria-label')).toBe('100% reviewed');
  });

  test('REQ-WEB-FILE-NAV: stays at the file chosen as the long one above it is loaded', async () => {
    // Wrapped lines make a file higher than the room kept for it before it is loaded.
    const long = Array.from({ length: 200 }, (_, i) => `${i} ${'long words '.repeat(60)}`);
    repo.write({ 'c.ts': long, 'd.ts': long, 'e.ts': long });
    const chosen = page.locator('nav.files button', { hasText: 'e.ts' });
    await chosen.waitFor();
    await page.reload();
    await chosen.click();
    const section = (path: string) =>
      page.locator('.file-section', { has: page.locator('.file-header', { hasText: path }) });
    for (const path of ['d.ts', 'e.ts']) {
      await section(path).locator('tr.add').first().waitFor();
    }
    await expect
      .poll(() =>
        section('e.ts').evaluate((element) => Math.round(element.getBoundingClientRect().top)),
      )
      .toBe(await toolbarBottom());
  });

  test('REQ-WEB-FILE-NAV-LAYOUT: collapses and resizes the sidebar, switches it to the comments, and keeps all on reload', async () => {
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

    // The comments take the place of the files, in the same sidebar, and stay after a reload.
    await page.getByRole('button', { name: 'Comments', exact: true }).click();
    await page.getByRole('region', { name: 'Comments' }).waitFor();
    await expect(files.count()).resolves.toBe(0);
    await page.reload();
    await page.getByRole('region', { name: 'Comments' }).waitFor();
    await page.getByRole('button', { name: 'File tree' }).click();
    await files.waitFor();
    await page.getByRole('button', { name: 'File tree' }).click();
    await files.waitFor({ state: 'detached' });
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
    await row('add', 'e100').scrollIntoViewIfNeeded();
    const eSection = page.locator('.file-section', {
      has: page.locator('.file-header', { hasText: 'e.ts' }),
    });
    const topOf = () =>
      eSection.evaluate((element) => Math.round(element.getBoundingClientRect().top));
    await expect(topOf()).resolves.toBeLessThan(0);
    await row('add', 'e100').click();
    await row('add', 'e100').waitFor({ state: 'detached' });
    await expect.poll(topOf).toBe(await toolbarBottom());
  });

  test('REQ-WEB-FILE-COLLAPSE: slides what is below a file as it is opened and closed, unless motion is to be reduced', async () => {
    const section = page.locator('.file-section', { has: page.getByText('a.ts', { exact: true }) });
    await row('add', 'A2').waitFor();
    /** Toggles a.ts, and tells how far from its new place the next file starts and ends to slide. */
    const slide = () =>
      section.evaluate((element) => {
        const next = element.nextElementSibling;
        const before = next?.getBoundingClientRect().top ?? 0;
        element.querySelector<HTMLElement>('.collapse')?.click();
        const slides = next?.getAnimations() ?? [];
        const start = next?.getBoundingClientRect().top ?? 0;
        for (const each of slides) {
          each.finish();
        }
        const end = next?.getBoundingClientRect().top ?? 0;
        return { slides: slides.length, jump: Math.round(start - before), moved: end - before };
      });
    // It starts from where it was, closing up and opening down.
    const closed = await slide();
    expect(closed).toMatchObject({ slides: 1, jump: 0 });
    expect(closed.moved).toBeLessThan(0);
    const opened = await slide();
    expect(opened).toMatchObject({ slides: 1, jump: 0 });
    expect(opened.moved).toBe(-closed.moved);

    await page.emulateMedia({ reducedMotion: 'reduce' });
    await expect(slide()).resolves.toMatchObject({ slides: 0 });
  });

  describe('reviewed hunks', () => {
    /** h.ts, with a hunk for each of its lines 5, 25, 45 and 65 changed. */
    const base = lines('h', 80);
    const edited = base.map((line, index) => (index % 20 === 4 ? `edit${index + 1}` : line));
    const section = () =>
      page.locator('.file-section', { has: page.locator('.file-header', { hasText: 'h.ts' }) });
    const folds = () => section().locator('tr.reviewed-hunks button');
    const edit = (line: number) => row('add', `edit${line}`);

    beforeEach(async () => {
      repo.setMainline(repo.commit('add h', { 'h.ts': base }));
      repo.write({ 'h.ts': edited });
      await edit(65).waitFor();
    });

    test('REQ-WEB-HUNK-COLLAPSE: folds reviewed hunks, those next to each other as one, and opens and closes them', async () => {
      await expect(folds().count()).resolves.toBe(0);
      await edit(5).click();
      await edit(5).waitFor({ state: 'detached' });
      await edit(45).click();
      await edit(45).waitFor({ state: 'detached' });
      await expect(folds().allTextContents()).resolves.toEqual([
        '1 reviewed hunk',
        '1 reviewed hunk',
      ]);
      // The hunk between them joins them into one.
      await edit(25).click();
      await edit(25).waitFor({ state: 'detached' });
      await expect(folds().allTextContents()).resolves.toEqual(['3 reviewed hunks']);
      await expect(section().locator('tr.hunk').count()).resolves.toBe(1);

      await folds().click();
      await edit(45).waitFor();
      await expect(section().locator('tr.hunk').count()).resolves.toBe(4);
      await folds().click();
      await edit(45).waitFor({ state: 'detached' });

      // A hunk cleared leaves the others open; reviewed again, it folds with them.
      await folds().click();
      await edit(25).click();
      await page.locator('tr.add:not(.reviewed)', { hasText: 'edit25' }).waitFor();
      await expect(edit(5).count()).resolves.toBe(1);
      await expect(folds().count()).resolves.toBe(2);
      await edit(25).click();
      await edit(5).waitFor({ state: 'detached' });
      await expect(folds().allTextContents()).resolves.toEqual(['3 reviewed hunks']);

      // The whole file reviewed collapses, and opens with all its hunks.
      await edit(65).click();
      await section().locator('table').waitFor({ state: 'detached' });
      await expand('h.ts');
      await edit(5).waitFor();
      await expect(folds().count()).resolves.toBe(0);
      // A hunk cleared then leaves the others open, to fold by hand.
      await edit(65).click();
      await folds().waitFor();
      await expect(folds().allTextContents()).resolves.toEqual(['3 reviewed hunks']);
      await expect(folds().getAttribute('aria-expanded')).resolves.toBe('true');
      await expect(edit(5).count()).resolves.toBe(1);
      await folds().click();
      await edit(5).waitFor({ state: 'detached' });
    });

    test('REQ-WEB-HUNK-COLLAPSE, REQ-WEB-FOLLOW: keeps hunks opened by hand open when the file changes', async () => {
      await edit(25).click();
      await folds().click();
      await edit(25).waitFor();
      repo.write({ 'h.ts': ['top', ...edited] });
      await row('add', 'top').waitFor();
      await expect(edit(25).count()).resolves.toBe(1);
      await expect(folds().getAttribute('aria-expanded')).resolves.toBe('true');
    });

    test('REQ-WEB-HUNK-COLLAPSE: shows only what is left to review when a collapsed file is edited', async () => {
      // Opened by hand before the file collapses.
      await edit(5).click();
      await folds().click();
      await edit(5).waitFor();
      await section().getByRole('checkbox', { name: 'Reviewed' }).click();
      await section().locator('table').waitFor({ state: 'detached' });
      repo.write({ 'h.ts': edited.map((line) => (line === 'edit65' ? 'again65' : line)) });
      await row('add', 'again65').waitFor();
      await expect(folds().allTextContents()).resolves.toEqual(['3 reviewed hunks']);
      await expect(folds().getAttribute('aria-expanded')).resolves.toBe('false');
      await expect(edit(5).count()).resolves.toBe(0);
    });

    test('REQ-WEB-HUNK-COLLAPSE, REQ-WEB-COMMENT-JUMP: counts the threads folded away, opens them when jumped to, and keeps a hunk being commented on', async () => {
      await writeComment(edit(25), 'Folded thread');
      const thread = page.getByRole('group', { name: 'Comment thread' });
      await edit(25).click();
      await thread.waitFor({ state: 'detached' });
      await folds().getByRole('img', { name: '1 unresolved comment' }).waitFor();
      await (await openComments()).getByRole('button', { name: /h\.ts/ }).click();
      await thread.getByText('Folded thread').waitFor();
      await page.locator('.thread.flashing').waitFor();

      await edit(45).hover();
      await edit(45).getByRole('button', { name: 'Comment on this line' }).click();
      const input = section().locator('tr.composer textarea');
      await input.fill('Still writing');
      await edit(45).click();
      await page.locator('tr.add.reviewed', { hasText: 'edit45' }).waitFor();
      await expect(input.inputValue()).resolves.toBe('Still writing');
    });

    test('REQ-WEB-HUNK-COLLAPSE: leaves the fold at the top of the view when a hunk is folded while read from inside', async () => {
      const long = lines('long', 100);
      repo.write({
        'h.ts': [...edited.slice(0, 35), ...long, ...edited.slice(35)],
        // Long enough for the page to scroll there.
        'z.ts': lines('z', 100),
      });
      await row('add', 'long100').waitFor();
      await row('add', 'long90').evaluate((element) => element.scrollIntoView({ block: 'center' }));
      await row('add', 'long90').click();
      await row('add', 'long90').waitFor({ state: 'detached' });
      await expect
        .poll(() =>
          section().evaluate((element) => {
            const top = element.querySelector('tr.reviewed-hunks')?.getBoundingClientRect().top;
            const header = element.querySelector('.file-header')?.getBoundingClientRect().bottom;
            return Math.round((top ?? 0) - (header ?? 0));
          }),
        )
        .toBe(0);
    });
  });

  test('REQ-WEB-RENAME: shows where a file moved from, and says when a move changes nothing', async () => {
    // c.ts is on the mainline, so that its move is a change of the branch.
    repo.setMainline(repo.commit('add c', { 'c.ts': lines('c', 10) }));
    repo.git('mv', 'c.ts', 'moved.ts');
    repo.write({ 'e.ts': ['e1'] });
    const header = page.locator('.file-header', { hasText: 'moved.ts' });
    for (const path of [
      header.locator('.path'),
      page.locator('nav.files button', { hasText: 'moved.ts' }).locator('.path'),
    ]) {
      await expect(path.locator('.old-path').textContent()).resolves.toBe('c.ts');
      await path.getByRole('img', { name: 'moved to' }).waitFor();
      await expect(path.textContent()).resolves.toBe('c.tsmoved.ts');
    }
    await page
      .locator('section.diff', { has: header })
      .getByText('File renamed without changes.')
      .waitFor();
    // Only e.ts has lines to review.
    await expect(page.locator('footer.diffs-footer').textContent()).resolves.toContain(
      '0 / 1 files reviewed',
    );
  });

  test('REQ-WEB-MODE, REQ-WEB-RENAME: shows a change of mode, and says when it is the only change', async () => {
    // a.ts is on the mainline and edited by the branch; its mode changes too.
    chmodSync(join(repo.dir, 'a.ts'), 0o755);
    const header = page.locator('.file-header', { hasText: 'a.ts' });
    await expect(header.locator('.mode-change').textContent()).resolves.toBe('100644 → 100755');
    await row('add', 'A2').waitFor();

    // A file whose only change is its mode.
    repo.setMainline(repo.commit('add s', { 's.sh': ['echo s'] }));
    chmodSync(join(repo.dir, 's.sh'), 0o755);
    const script = page.locator('.file-header', { hasText: 's.sh' });
    await expect(script.locator('.mode-change').textContent()).resolves.toBe('100644 → 100755');
    await page
      .locator('section.diff', { has: script })
      .getByText('Only the file mode changed.')
      .waitFor();
  });

  test('REQ-WEB-GENERATED: marks a generated file and leaves out its diff until asked for', async () => {
    repo.write({ '.gitattributes': ['g.ts linguist-generated'], 'g.ts': ['g1', '', 'g2'] });
    const section = page.locator('section.diff', {
      has: page.locator('.file-header', { hasText: 'g.ts' }),
    });
    await section.locator('.file-header').getByText('Generated').waitFor();
    await page.locator('nav.files button', { hasText: 'g.ts' }).getByText('Generated').waitFor();
    await expect(
      page.locator('.file-header', { hasText: 'a.ts' }).getByText('Generated').count(),
    ).resolves.toBe(0);
    await section.getByText('Generated files are not rendered by default.').waitFor();
    await expect(row('add', 'g1').count()).resolves.toBe(0);

    await section.getByRole('button', { name: 'Load diff' }).click();
    await row('add', 'g1').waitFor();
    await expect(section.getByRole('button', { name: 'Load diff' }).count()).resolves.toBe(0);
    // Its lines are checked like any other's.
    await row('add', 'g1').click();
    await page.locator('tr.add.reviewed', { hasText: 'g1' }).waitFor();

    // After the page is loaded again its diff is left out again, and a jump to a thread on it
    // shows the diff.
    await writeComment(row('add', 'g2'), 'On generated');
    await page.reload();
    await section.getByRole('button', { name: 'Load diff' }).waitFor();
    await (await openComments()).getByRole('button', { name: /g\.ts/ }).click();
    await section.getByText('On generated').waitFor();
    await row('add', 'g2').waitFor();
  });

  test('REQ-WEB-CLICK: toggles a block on a click on its change lines, and a whole hunk on its header', async () => {
    repo.write({ 'e.ts': ['e1', 'e2', '', 'e3'] });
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
    await row('add', 'g2').click({ modifiers: ['Shift'] });
    await expect.poll(() => fileProgress('g.ts')).toBe('3/3');
  });

  test('REQ-WEB-LINE-VISUAL: marks reviewed and unreviewed change lines with bars of their own', async () => {
    repo.write({ 'e.ts': ['e1', '', 'e2'] });
    await row('add', 'e1').click();
    const reviewed = page.locator('tr.add.reviewed', { hasText: 'e1' });
    await reviewed.waitFor();
    const bar = (locator: Locator) =>
      locator
        .locator('td.comment-gutter')
        .evaluate((element) => getComputedStyle(element, '::before').backgroundColor);
    const left = row('add', 'e2');
    await expect(reviewed.locator('td.comment-gutter').getAttribute('title')).resolves.toBe(
      'Reviewed',
    );
    await expect(left.locator('td.comment-gutter').getAttribute('title')).resolves.toBe(
      'Not reviewed',
    );
    await expect(bar(reviewed)).resolves.not.toBe(await bar(left));
    await expect(bar(row('context', 'a1').first())).resolves.not.toBe(await bar(left));
    // The bars of e1's block and e2's are apart.
    const barTop = (locator: Locator) =>
      locator
        .locator('td.comment-gutter')
        .evaluate((element) => getComputedStyle(element, '::before').top);
    // The blank line goes with e1's block; e2's bar starts lower than its bar.
    const blank = page
      .locator('section.diff', { has: page.locator('.file-header', { hasText: 'e.ts' }) })
      .locator('tr.add')
      .nth(1);
    await expect(barTop(blank)).resolves.toBe('0px');
    await expect(barTop(left)).resolves.toBe('1px');
    await expect(
      reviewed.evaluate((element) => getComputedStyle(element).opacity),
    ).resolves.not.toBe('1');
  });

  test('REQ-WEB-LINE-VISUAL: tells the lines the agent marked from those the reviewer did', async () => {
    repo.write({ 'e.ts': ['e1', '', 'e2', '', 'e3'] });
    await row('add', 'e1').click();
    await page.locator('tr.add.reviewed', { hasText: 'e1' }).waitFor();
    // The whole block of e2, so that a click clears it.
    await server.mark(['e.ts:3-4'], true);
    const gutter = (text: string) => row('add', text).locator('td.comment-gutter');
    await expect.poll(() => gutter('e2').getAttribute('title')).toBe('Reviewed by the agent');
    await expect(gutter('e1').getAttribute('title')).resolves.toBe('Reviewed');
    const bars = await Promise.all(
      ['e1', 'e2', 'e3'].map((text) =>
        gutter(text).evaluate((element) => getComputedStyle(element, '::before').backgroundColor),
      ),
    );
    expect(new Set(bars).size).toBe(3);
    // Cleared and marked again by a click, it is the reviewer's.
    await row('add', 'e2').click();
    await expect.poll(() => gutter('e2').getAttribute('title')).toBe('Not reviewed');
    await row('add', 'e2').click();
    await expect.poll(() => gutter('e2').getAttribute('title')).toBe('Reviewed');
  });

  test.todo('REQ-WEB-LINE-VISUAL: marks untrackable lines and does not let them be checked');

  test('REQ-WEB-FOLLOW: shows the edits as they are made, keeping what was opened or closed by hand', async () => {
    await row('add', 'A2').waitFor();
    // b.ts closed by hand stays closed.
    await page
      .locator('.file-header', { hasText: 'b.ts' })
      .getByRole('button', { name: 'Collapse file' })
      .click();
    repo.write({ 'c.ts': ['c1'] });
    await row('add', 'c1').waitFor({ timeout: 10_000 });
    await expect(page.getByRole('button', { name: /Reload/ }).count()).resolves.toBe(0);
    await expect(row('add', 'b1').count()).resolves.toBe(0);
    // a.ts keeps its rows as the same elements of the page.
    await row('add', 'A2').evaluate((element) => element.setAttribute('data-kept', 'yes'));
    repo.write({ 'c.ts': ['c1', 'c2'] });
    await row('add', 'c2').waitFor({ timeout: 10_000 });
    await expect(row('add', 'A2').getAttribute('data-kept')).resolves.toBe('yes');
  });

  test('REQ-WEB-FOLLOW, REQ-MCP-MARK: shows the lines the agent marks in a file already shown, and clears them', async () => {
    repo.write({ 'e.ts': ['e1', '', 'e2'] });
    await row('add', 'e2').waitFor();
    const reviewed = page.locator('tr.add.reviewed', { hasText: /e[12]/ });
    await expect(reviewed.count()).resolves.toBe(0);
    // Not all of the hunk, so that its rows stay on the page.
    await server.mark(['e.ts:1'], true);
    await expect.poll(() => reviewed.count()).toBe(1);
    await expect(reviewed.textContent()).resolves.toContain('e1');
    await expect.poll(() => fileProgress('e.ts')).toBe('1/3');
    await server.mark(['e.ts:1'], false);
    await expect.poll(() => reviewed.count()).toBe(0);
    // Marked one after another, all of them show.
    await server.mark(['e.ts:1'], true);
    await server.mark(['a.ts:2'], true);
    await server.mark(['e.ts:1'], false);
    await server.mark(['e.ts:3'], true);
    await expect.poll(() => reviewed.allTextContents()).toEqual([expect.stringContaining('e2')]);
    // A file all marked collapses, as when the reviewer marks it.
    await server.mark(['e.ts'], true);
    await row('add', 'e2').waitFor({ state: 'detached' });
  });

  test('REQ-WEB-FOLLOW: shows what changed while it was cut off from the app server', async () => {
    const { port, pathname } = new URL(server.url);
    await server.close();
    repo.write({ 'c.ts': ['c1'] });
    server = await startAppServer({
      openBrowser: record,
      cwd: repo.dir,
      serve: { port: Number(port), token: pathname.replaceAll('/', '') },
    });
    await row('add', 'c1').waitFor();
  });

  test('REQ-WEB-FOLLOW: does not read again the sides of a file whose content did not change', async () => {
    repo.write({ 'e.ts': ['const e = 1;'] });
    const keyword = row('add', 'const e').locator('td.text span', { hasText: 'const' });
    await keyword.waitFor({ timeout: 10_000 });
    const reads: string[] = [];
    page.on('request', (request) => {
      if (request.url().endsWith('/rpc/source/read')) {
        reads.push(request.postData() ?? '');
      }
    });
    repo.write({ 'c.ts': ['const c = 1;'] });
    await row('add', 'const c')
      .locator('td.text span', { hasText: 'const' })
      .waitFor({ timeout: 10_000 });
    // Only c.ts, the one side that is new, was read: the files whose content stayed (a.ts, b.ts,
    // e.ts) were not, and their colors stayed as they were.
    expect(reads).toHaveLength(1);
    expect(reads[0]).toContain(repo.git('hash-object', 'c.ts').trim());
    await expect(keyword.count()).resolves.toBe(1);
  });

  test('REQ-WEB-FOLLOW: keeps the lines in view where they are when lines come above them', async () => {
    repo.write({ 'e.ts': lines('e', 100) });
    const line = row('add', 'e60');
    await line.waitFor({ timeout: 10_000 });
    await line.evaluate((element) => element.scrollIntoView({ block: 'center' }));
    const top = () => line.evaluate((element) => Math.round(element.getBoundingClientRect().top));
    const before = await top();
    // Lines added above it in its file, and a file added before it.
    repo.write({ '0.ts': lines('z', 30), 'e.ts': ['e0', 'e0b', ...lines('e', 100), 'e101'] });
    await row('add', 'e0b').waitFor({ timeout: 10_000 });
    await page.locator('.file-header', { hasText: '0.ts' }).waitFor();
    await expect(top()).resolves.toBe(before);
  });

  test('REQ-WEB-FOLLOW: keeps a comment being written on its lines, and at the top of its file once they are rewritten', async () => {
    await row('add', 'A2').hover();
    await commentOn(row('add', 'A2')).click();
    const box = page.getByLabel('Comment', { exact: true });
    await box.pressSequentially('Half wri');
    // Lines added above it: the comment stays on its line, as it was, still being written.
    repo.write({ 'a.ts': ['a0', 'a1', 'A2', ...lines('a', 10).slice(2)] });
    await row('add', 'a0').waitFor({ timeout: 10_000 });
    await expect(box.inputValue()).resolves.toBe('Half wri');
    await expect(box.evaluate((element) => element === document.activeElement)).resolves.toBe(true);
    await expect(
      page
        .locator('tr.composer')
        .evaluate((element) => element.previousElementSibling?.textContent),
    ).resolves.toContain('A2');
    await box.pressSequentially('tten');

    // Its line rewritten: the comment goes to the top of the file, and waits for lines to be chosen.
    repo.write({ 'a.ts': ['a0', 'a1', 'B2', ...lines('a', 10).slice(2)] });
    const atTop = page.locator('.outdated-draft');
    await atTop.waitFor({ timeout: 10_000 });
    await expect(atTop.getByLabel('Comment', { exact: true }).inputValue()).resolves.toBe(
      'Half written',
    );
    await expect(
      atTop.getByRole('button', { name: 'Comment', exact: true }).isDisabled(),
    ).resolves.toBe(true);
    await row('add', 'B2').hover();
    await commentOn(row('add', 'B2')).click();
    await expect(atTop.count()).resolves.toBe(0);
    await page.getByRole('button', { name: 'Comment', exact: true }).click();
    await page
      .locator('tr.comment', { hasText: 'Half written' })
      .evaluate((element) => element.previousElementSibling?.textContent)
      .then((text) => expect(text).toContain('B2'));
  });

  test('REQ-WEB-FOLLOW: keeps a reply being written when its thread moves', async () => {
    await writeComment(row('add', 'A2'), 'Why?');
    const thread = page.getByRole('group', { name: 'Comment thread' }).filter({ hasText: 'Why?' });
    await thread.getByRole('button', { name: 'Reply', exact: true }).click();
    await thread.getByLabel('Reply').pressSequentially('Half a reply');
    repo.write({ 'a.ts': ['a0', 'a1', 'A2', ...lines('a', 10).slice(2)] });
    await row('add', 'a0').waitFor({ timeout: 10_000 });
    await expect(thread.getByLabel('Reply').inputValue()).resolves.toBe('Half a reply');
    // Once its lines are rewritten, the thread is shown at the top of its file, the reply with it.
    repo.write({ 'a.ts': ['a0', 'a1', 'B2', ...lines('a', 10).slice(2)] });
    await page.locator('.outdated-threads').getByText('Why?').waitFor({ timeout: 10_000 });
    await expect(page.locator('.outdated-threads').getByLabel('Reply').inputValue()).resolves.toBe(
      'Half a reply',
    );
  });

  test('REQ-WEB-FOOTER: shows how many files are reviewed and leads to the first one left', async () => {
    const footer = page.locator('footer.diffs-footer');
    await expect(footer.textContent()).resolves.toContain('0 / 2 files reviewed');
    await row('add', 'b1').click();
    await expect.poll(() => footer.textContent()).toContain('1 / 2 files reviewed');
    await expect(page.locator('header.toolbar .files-reviewed').textContent()).resolves.toBe(
      '1 / 2 files reviewed',
    );
    await footer.getByRole('button', { name: /a\.ts/ }).click();
    await page.locator('nav.files button.active', { hasText: 'a.ts' }).waitFor();
    await row('add', 'A2').click();
    await footer.getByText('All changes reviewed').waitFor();
    await expect(footer.textContent()).resolves.toBe('All changes reviewed');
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

  test('REQ-WEB-TOOLBAR: keeps the toolbar at the top, with the file headers below it', async () => {
    repo.write({ 'e.ts': lines('e', 200) });
    await page.locator('nav.files button', { hasText: 'e.ts' }).click();
    await page.locator('nav.files button.active', { hasText: 'e.ts' }).waitFor();
    await row('add', 'e100').scrollIntoViewIfNeeded();
    const toolbar = page.locator('header.toolbar');
    await expect(toolbar.evaluate((element) => element.getBoundingClientRect().top)).resolves.toBe(
      0,
    );
    await toolbar.getByRole('button', { name: 'File tree' }).waitFor();
    const header = page.locator('.file-header', { hasText: 'e.ts' });
    await expect(
      header.evaluate((element) => Math.round(element.getBoundingClientRect().top)),
    ).resolves.toBe(await toolbarBottom());

    // A file chosen in the file list comes to just below the toolbar.
    await page.locator('nav.files button', { hasText: 'b.ts' }).click();
    await expect
      .poll(() =>
        page
          .locator('.file-section', { has: page.locator('.file-header', { hasText: 'b.ts' }) })
          .evaluate((element) => Math.round(element.getBoundingClientRect().top)),
      )
      .toBe(await toolbarBottom());
  });

  test('REQ-WEB-TOOLBAR: says what each control does in a tooltip', async () => {
    await writeComment(row('add', 'A2'), 'Why?');
    await row('add', 'b1').hover();
    await commentOn(row('add', 'b1')).click();
    await page.getByLabel('Comment', { exact: true }).fill('Later');
    await page.keyboard.press('Shift+ControlOrMeta+Enter');
    await server.group([{ title: 'All', summary: '', items: ['a.ts', 'b.ts'] }]);
    await server.annotate([{ at: 'b.ts', body: 'Used by a' }]);
    await page.getByRole('button', { name: 'Regroup' }).waitFor();
    await page.getByRole('button', { name: 'Notes', exact: true }).waitFor();
    await page.getByRole('button', { name: 'Send 1 pending' }).waitFor();
    const tooltips: string[] = [];
    for (const button of await page.locator('header.toolbar button').all()) {
      tooltips.push(await tooltipOf(button));
    }
    expect(tooltips).toEqual([
      'Hide the file list',
      'Show the comment list: 2 unresolved',
      'Show the changes by group',
      'Show the changes by file',
      'Hide the notes on the changes',
      'Ask the agent to post its grouping and notes again',
      'Send the pending comments and replies to the agent',
    ]);
  });

  test('REQ-WEB-TARGET: shows the changes of the branch with the uncommitted ones, with no switch', async () => {
    repo.write({ 'c.ts': ['c1'] });
    // A committed change of the branch and an uncommitted one, side by side.
    await row('add', 'A2').waitFor();
    await row('add', 'c1').waitFor();
    await expect(page.getByRole('button', { name: 'Uncommitted changes' }).count()).resolves.toBe(
      0,
    );
  });

  test('REQ-WEB-TARGET: shows the base and target the app server was opened with, as they change', async () => {
    repo.write({ 'c.ts': ['c1'] });
    await server.open({ base: 'HEAD', target: { kind: 'worktree' } });
    // Only the uncommitted change is left, read again without a refresh.
    await row('add', 'c1').waitFor();
    await expect(row('add', 'A2').count()).resolves.toBe(0);
    await server.open({ target: { kind: 'branch', name: 'feature' } });
    await row('add', 'A2').waitFor();
    await expect(row('add', 'c1').count()).resolves.toBe(0);
  });

  test('REQ-WEB-WORKTREE: shows the working tree and its branch', async () => {
    await expect(page.getByLabel('Working tree').textContent()).resolves.toBe(
      `${repo.git('rev-parse', '--show-toplevel')} · feature`,
    );
  });

  test('REQ-WEB-WORKTREE: shows the repository, the branch and its tip for a branch target', async () => {
    await server.open({ target: { kind: 'branch', name: 'feature' } });
    await expect
      .poll(() => page.getByLabel('Branch').textContent())
      .toBe(
        `${repo.git('rev-parse', '--show-toplevel')} · feature @ ${repo.git('rev-parse', '--short=7', 'HEAD')}`,
      );
  });

  test('REQ-WEB-TITLE: titles the page with the target and the base', async () => {
    await expect.poll(() => page.title()).toBe('feature → origin/main · Stetline');
    await server.open({ base: 'HEAD~1', target: { kind: 'branch', name: 'feature' } });
    await expect.poll(() => page.title()).toBe('feature → HEAD~1 · Stetline');

    // A working tree with a detached HEAD is named by its folder.
    repo.git('checkout', '--quiet', '--detach');
    await server.open({ target: { kind: 'worktree' } });
    const folder = basename(repo.git('rev-parse', '--show-toplevel'));
    await expect
      .poll(() => page.title())
      .toBe(`${folder} (detached HEAD) → origin/main · Stetline`);
  });

  test('REQ-WEB-ICON: gives the tab an icon that loads', async () => {
    const href = await page.locator('link[rel="icon"]').getAttribute('href');
    const icon = await page.request.get(new URL(href ?? '', page.url()).href);
    // A path that is not there answers with the page itself.
    expect(icon.headers()['content-type']).toBe('image/svg+xml');
    expect(await icon.text()).toContain('<svg');
  });

  test('REQ-WEB-PULL-REQUEST, REQ-WEB-LINK: links the pull request of the target and the base, without waiting for it', async () => {
    const pullRequest: PullRequest = {
      number: 12,
      title: 'Add b.ts',
      url: 'https://github.com/o/r/pull/12',
      state: 'open',
      commit: tip(),
    };
    // Answers only when let, to show that the diff does not wait for it; fails for other bases.
    const answer = Promise.withResolvers<readonly PullRequest[]>();
    const asked: string[] = [];
    await page.close();
    await server.close();
    repo.git('remote', 'add', 'origin', 'https://example.com/origin.git');
    repo.git('branch', '--quiet', 'other', 'HEAD~1');
    server = await startAppServer({
      openBrowser: record,
      cwd: repo.dir,
      pullRequests: {
        find: (head, base) => {
          asked.push(`${head}..${base}`);
          return base === 'main' ? answer.promise : Promise.reject(new Error('not on GitHub'));
        },
        branches: noBranches,
      },
    });
    page = await browser.newPage();
    await page.goto(server.url);
    await row('add', 'b1').waitFor();
    const link = page.getByRole('link', { name: /^Pull request/ });
    await expect(link.count()).resolves.toBe(0);

    answer.resolve([pullRequest]);
    await expect.poll(() => link.getAttribute('aria-label')).toBe('Pull request #12, open');
    await expect(link.textContent()).resolves.toBe('#12');
    await expect(link.locator('svg').count()).resolves.toBe(1);
    await expect(link.getAttribute('href')).resolves.toBe(pullRequest.url);
    await expect(link.getAttribute('title')).resolves.toBe('Add b.ts (open)');
    expect(asked).toEqual(['feature..main']);
    // In a new tab; in a browser embedded in an app, in the default browser instead.
    const tabs = await recordTabs();
    await link.click();
    await expect.poll(tabs).toBe(`${pullRequest.url} _blank noopener,noreferrer`);
    await page.goto(server.embeddedUrl);
    const shown = page.url();
    await link.click();
    await expect.poll(() => opened).toEqual([pullRequest.url]);
    expect(page.url()).toBe(shown);
    expect(page.context().pages()).toHaveLength(1);
    expect(opened).toEqual([pullRequest.url]);

    // A base that is not a branch has none, nor one that cannot be looked up.
    await server.open({ base: 'HEAD~1', target: { kind: 'worktree' } });
    await expect.poll(() => page.getByLabel('Base').textContent()).toBe('HEAD~1');
    await expect.poll(() => link.count()).toBe(0);
    await server.open({ base: 'other', target: { kind: 'worktree' } });
    // Looked up again for the page opened anew at the embedded URL.
    await expect.poll(() => asked).toEqual(['feature..main', 'feature..main', 'feature..other']);
    await expect.poll(() => page.getByLabel('Base').textContent()).toBe('other');
    await expect(link.count()).resolves.toBe(0);
  });

  test('REQ-WEB-PULL-REQUEST: follows the pull request opened, merged and not looked up after the page was opened', async () => {
    const opening: PullRequest = {
      number: 12,
      title: 'T',
      url: 'https://example.com/12',
      state: 'open',
      commit: tip(),
    };
    let answer: () => Promise<readonly PullRequest[]> = () => Promise.resolve([]);
    let asked = 0;
    await page.close();
    await server.close();
    repo.git('remote', 'add', 'origin', 'https://example.com/origin.git');
    server = await startAppServer({
      openBrowser: record,
      cwd: repo.dir,
      pullRequests: {
        find: () => {
          asked += 1;
          return answer();
        },
        branches: noBranches,
      },
    });
    page = await browser.newPage();
    await page.clock.install();
    await page.goto(server.url);
    await row('add', 'b1').waitFor();
    await expect.poll(() => asked).toBe(1);
    const link = page.getByRole('link', { name: /^Pull request/ });
    await expect(link.count()).resolves.toBe(0);
    /** Lets time pass in the page until the pull request was looked up again. */
    const lookedUpAgain = async (ms: number) => {
      const before = asked;
      await expect
        .poll(async () => {
          await page.clock.runFor(ms);
          return asked;
        })
        .toBeGreaterThan(before);
    };

    answer = () => Promise.resolve([opening]);
    await lookedUpAgain(30_000);
    await expect.poll(() => link.getAttribute('aria-label')).toBe('Pull request #12, open');

    answer = () => Promise.reject(new Error('offline'));
    await lookedUpAgain(30_000);
    await lookedUpAgain(30_000);
    await expect(link.getAttribute('aria-label')).resolves.toBe('Pull request #12, open');

    // Sooner after a change of the review.
    answer = () => Promise.resolve([{ ...opening, state: 'merged' }]);
    repo.write({ 'c.ts': ['c1'] });
    await row('add', 'c1').waitFor();
    await lookedUpAgain(5000);
    await expect.poll(() => link.getAttribute('aria-label')).toBe('Pull request #12, merged');
  });

  test('REQ-WEB-UNCOMMITTED: says after the pull request that the diff has uncommitted changes, while it has', async () => {
    const uncommitted = 'Shown here but not in the pull request: uncommitted changes';
    const mark = page.getByRole('img', { name: uncommitted });
    // Without a pull request, there is nothing to take the diff for.
    repo.write({ 'c.ts': ['c1'] });
    await row('add', 'c1').waitFor();
    await expect(mark.count()).resolves.toBe(0);

    await page.close();
    await server.close();
    repo.git('remote', 'add', 'origin', 'https://example.com/origin.git');
    server = await startAppServer({
      openBrowser: record,
      cwd: repo.dir,
      pullRequests: {
        find: () =>
          Promise.resolve([
            { number: 12, title: 'T', url: 'https://example.com/12', state: 'open', commit: tip() },
          ]),
        branches: noBranches,
      },
    });
    page = await browser.newPage();
    await page.goto(server.url);
    const link = page.getByRole('link', { name: 'Pull request #12, open' });
    await link.waitFor();
    const shown = page.getByRole('img', { name: uncommitted });
    await shown.waitFor();
    await expect(tooltipOf(shown)).resolves.toBe(uncommitted);

    // Followed as the changes are committed and others are made.
    repo.git('add', '--all');
    repo.git('commit', '--quiet', '-m', 'commit it');
    await expect.poll(() => shown.count()).toBe(0);
    await expect(link.count()).resolves.toBe(1);
    repo.write({ 'c.ts': ['c2'] });
    await shown.waitFor();

    // A branch target never shows what is uncommitted.
    await server.open({ target: { kind: 'branch', name: 'feature' } });
    await page.getByLabel('Branch').waitFor();
    await link.waitFor();
    await expect(shown.count()).resolves.toBe(0);
  });

  test('REQ-WEB-UNPUSHED: says after the pull request that the diff has commits not pushed, until they are', async () => {
    const remote = new GitFixture();
    try {
      await page.close();
      await server.close();
      repo.git('remote', 'add', 'origin', remote.dir);
      repo.git('push', '--quiet', '--set-upstream', 'origin', 'feature');
      server = await startAppServer({
        openBrowser: record,
        cwd: repo.dir,
        pullRequests: {
          find: () =>
            Promise.resolve([
              {
                number: 12,
                title: 'T',
                url: 'https://example.com/12',
                state: 'open',
                commit: tip(),
              },
            ]),
          branches: noBranches,
        },
      });
      page = await browser.newPage();
      await page.goto(server.url);
      await page.getByRole('link', { name: 'Pull request #12, open' }).waitFor();
      const mark = page.getByRole('img', { name: /not in the pull request/ });
      /** What the mark says is not in the pull request, and how many icons it has. */
      const marked = async () => [
        (await tooltipOf(mark)).replace(/^.*: /, ''),
        await mark.locator('svg').count(),
      ];
      await expect(mark.count()).resolves.toBe(0);

      repo.commit('more', { 'c.ts': ['c1'] });
      await expect.poll(marked).toEqual(['unpushed commits', 1]);
      repo.write({ 'c.ts': ['c2'] });
      await expect.poll(marked).toEqual(['unpushed commits and uncommitted changes', 2]);
      // A push alone, which changes nothing in the diff, is seen.
      repo.git('push', '--quiet');
      await expect.poll(marked).toEqual(['uncommitted changes', 1]);
    } finally {
      remote.dispose();
    }
  });

  test('REQ-WEB-UNPULLED: says after the pull request that it has commits not shown, until the branch has them', async () => {
    await page.close();
    await server.close();
    repo.git('remote', 'add', 'origin', 'https://example.com/origin.git');
    const pushed = repo.commit('pushed by another', { 'c.ts': ['c1'] });
    repo.git('reset', '--quiet', '--hard', 'HEAD~1');
    server = await startAppServer({
      openBrowser: record,
      cwd: repo.dir,
      pullRequests: {
        find: () =>
          Promise.resolve([
            {
              number: 12,
              title: 'T',
              url: 'https://example.com/12',
              state: 'open',
              commit: pushed,
            },
          ]),
        branches: noBranches,
      },
    });
    page = await browser.newPage();
    await page.goto(server.url);
    const text = 'In the pull request but not shown here: commits this branch does not have';
    const mark = page.getByRole('img', { name: text });
    await mark.waitFor();
    await expect(tooltipOf(mark)).resolves.toBe(text);
    repo.git('merge', '--quiet', '--ff-only', pushed);
    await expect.poll(() => mark.count()).toBe(0);
    await expect(page.getByRole('link', { name: 'Pull request #12, open' }).count()).resolves.toBe(
      1,
    );
  });

  test('REQ-WEB-LINK: tells when a link could not be opened, rather than doing nothing', async () => {
    await page.close();
    await server.close();
    repo.git('remote', 'add', 'origin', 'https://example.com/origin.git');
    server = await startAppServer({
      cwd: repo.dir,
      pullRequests: {
        find: () =>
          Promise.resolve([
            { number: 12, title: 'T', url: 'https://example.com/12', state: 'open', commit: tip() },
          ]),
        branches: noBranches,
      },
      openBrowser: () => {
        throw new Error('no browser');
      },
    });
    page = await browser.newPage();
    await page.goto(server.embeddedUrl);
    const shown = page.url();
    await page.getByRole('link', { name: 'Pull request #12, open' }).click();
    await page.locator('.error').waitFor();
    expect(page.url()).toBe(shown);
  });

  describe('opening in the editor', () => {
    let editor: EditorFixture;
    beforeEach(() => {
      editor = new EditorFixture();
      editor.command('code');
      editor.command('zed');
      vi.stubEnv('PATH', editor.path);
      vi.stubEnv('GIT_CONFIG_GLOBAL', '/dev/null');
    });
    afterEach(() => {
      vi.unstubAllEnvs();
      editor.dispose();
    });
    /** The places opened, each as the command and the path from the working tree, with its line. */
    const places = () =>
      editor.runs().map((run) => `${run[0]} ${(run.at(-1) ?? '').split('/').at(-1)}`);
    const menu = () => page.getByRole('dialog', { name: 'Open in an editor' });
    /** Shows the controls of a line by pointing at it, and returns the one that opens it. */
    const controlOf = async (line: Locator): Promise<Locator> => {
      await line.hover();
      return line.getByRole('button', { name: 'Open this line in an editor' });
    };
    const shift = { modifiers: ['Shift' as const] };

    test('REQ-WEB-EDITOR: the control of a line opens it in the editor chosen from the menu', async () => {
      const open = async (clicked: Locator, name: string) => {
        await clicked.click();
        await menu().getByRole('button', { name, exact: true }).click();
        await expect.poll(() => menu().count()).toBe(0);
      };
      await open(await controlOf(row('add', 'A2')), 'VS Code');
      await expect.poll(places).toEqual(['code a.ts:2']);
      await open(await controlOf(row('context', 'a4')), 'Zed');
      await expect.poll(() => places().slice(1)).toEqual(['zed a.ts:4']);
      // A deleted line: the one in its place.
      await open(await controlOf(row('del', 'a2')), 'Zed');
      await expect.poll(() => places().slice(2)).toEqual(['zed a.ts:2']);
      const header = page.locator('.file-header', { hasText: 'b.ts' });
      await open(header.getByRole('button', { name: 'Open in an editor' }), 'Zed');
      await expect.poll(() => places().slice(3)).toEqual(['zed b.ts:1']);
      // None of it toggled a line.
      await expect(fileProgress('a.ts')).resolves.toBe('0/2');

      // Another line's clicked while the menu is open moves the menu there; Escape closes it.
      await (await controlOf(row('add', 'A2'))).click();
      const before = await menu().boundingBox();
      await (await controlOf(row('context', 'a1'))).click();
      await expect.poll(async () => (await menu().boundingBox())?.y).not.toBe(before?.y);
      await page.keyboard.press('Escape');
      await expect.poll(() => menu().count()).toBe(0);
      expect(places()).toHaveLength(4);
    });

    test('REQ-WEB-EDITOR-DEFAULT: the menu sets the default, which a click with Shift opens at once', async () => {
      // Without a default, the icon stays, and the menu opens and tells how to have one.
      await row('add', 'A2').hover();
      await page.keyboard.down('Shift');
      await expect(page.locator('.opens-at-once').count()).resolves.toBe(0);
      await page.keyboard.up('Shift');
      await (await controlOf(row('add', 'A2'))).click(shift);
      await menu().getByText('Set a default to open it at once with Shift+click on').waitFor();
      await menu().getByRole('button', { name: 'Set VS Code as default' }).click();
      await menu()
        .getByText(/^Shift\+click on\s+opens VS Code at once$/)
        .waitFor();
      expect(repo.git('config', '--local', 'stetline.editor')).toBe('vscode');
      expect(places()).toEqual([]);
      await page.keyboard.press('Escape');

      // The icon tells what a click will do while Shift is held.
      const control = await controlOf(row('add', 'A2'));
      const icon = () =>
        control.evaluate((element) => getComputedStyle(element, '::before').maskImage);
      const resting = await icon();
      await page.keyboard.down('Shift');
      await expect.poll(icon).not.toBe(resting);
      await page.keyboard.up('Shift');
      await expect.poll(icon).toBe(resting);

      await control.click(shift);
      await expect.poll(places).toEqual(['code a.ts:2']);
      await expect(menu().count()).resolves.toBe(0);
      await expect(fileProgress('a.ts')).resolves.toBe('0/2');

      // A click still shows the menu, where another can be made the default.
      await (await controlOf(row('add', 'A2'))).click();
      await menu().getByRole('button', { name: 'Set Zed as default' }).click();
      await menu()
        .getByText(/^Shift\+click on\s+opens Zed at once$/)
        .waitFor();
      await expect(menu().locator('.is-default').count()).resolves.toBe(1);
      expect(repo.git('config', 'stetline.editor')).toBe('zed');
    });

    test('REQ-WEB-EDITOR: says when the editor cannot be opened, and is not offered for a branch or a deleted file', async () => {
      editor.command('zed', 1);
      repo.git('config', 'stetline.editor', 'zed');
      await (await controlOf(row('add', 'A2'))).click(shift);
      await page.locator('.error', { hasText: 'zed failed' }).waitFor();

      const controls = page.getByRole('button', { name: 'Open in an editor', exact: true });
      await expect(controls.count()).resolves.toBe(2);
      repo.write({ 'a.ts': null });
      await expect.poll(() => controls.count()).toBe(1);
      await server.open({ target: { kind: 'branch', name: 'feature' } });
      await expect.poll(() => controls.count()).toBe(0);
      await expect(page.locator('.open-line').count()).resolves.toBe(0);
    });
  });

  test('REQ-WEB-BASE: shows the base, the mainline when none was given', async () => {
    await expect(page.getByLabel('Base').textContent()).resolves.toBe('origin/main');
    await server.open({ base: 'HEAD~1', target: { kind: 'worktree' } });
    await expect.poll(() => page.getByLabel('Base').textContent()).toBe('HEAD~1');
  });

  test('REQ-WEB-GROUP: shows the files under the groups the agent posted, with their summaries, and the lines in no group', async () => {
    await server.group([
      { title: 'Core', summary: 'Why **this**', items: ['a.ts:2'] },
      { title: 'Follow', summary: 'What follows', items: ['b.ts'] },
    ]);
    const nav = page.locator('nav.files.grouped');
    await nav.waitFor();
    await expect(nav.locator('.group-title .title').allTextContents()).resolves.toEqual([
      'Core',
      'Follow',
    ]);
    for (const place of [nav, page.locator('.group-header')]) {
      await expect(place.locator('.group-number').allTextContents()).resolves.toEqual(['1', '2']);
    }
    await expect(page.locator('.group-header .group-files').allTextContents()).resolves.toEqual([
      '1 file',
      '1 file',
    ]);
    await expect(nav.locator('.path').allTextContents()).resolves.toEqual(['a.ts', 'b.ts']);
    await expect(page.locator('.group-header h2').allTextContents()).resolves.toEqual([
      'Core',
      'Follow',
    ]);
    await expect(page.locator('.group-header strong').textContent()).resolves.toBe('this');
    // A group chosen in the file list comes to the top of the view, below the toolbar.
    await nav.getByRole('button', { name: 'Follow' }).click();
    await expect
      .poll(() =>
        page
          .locator('.group-header', { hasText: 'Follow' })
          .evaluate((element) =>
            Math.round(
              element.getBoundingClientRect().top -
                (document.querySelector('.toolbar')?.getBoundingClientRect().bottom ?? 0),
            ),
          ),
      )
      .toBe(0);
    // The file list shows that group as the place being read, not the last file before it.
    await nav.locator('.group-title.active', { hasText: 'Follow' }).waitFor();
    await expect(nav.locator('.file.active').count()).resolves.toBe(0);
    // A line written since is in no group: under the group, it is folded away, and its file is
    // shown again under the lines in no group.
    repo.write({ 'a.ts': ['a1', 'A2', 'new', ...lines('a', 10).slice(2)] });
    const core = page.locator('.file-section[id$="-g0"]');
    await core.locator('tr.fold', { hasText: '1 line in no group' }).waitFor();
    await expect(core.locator('tr.add', { hasText: 'new' }).count()).resolves.toBe(0);
    await page.locator('.file-section[id$="-u"]').locator('tr.add', { hasText: 'new' }).waitFor();
    // A click under the group toggles the group's lines only, never the folded one: the part
    // under the group is then all reviewed, and collapses.
    await core.locator('tr.add', { hasText: 'A2' }).click();
    await core.locator('table').waitFor({ state: 'detached' });
    const ungrouped = page.locator('.file-section[id$="-u"]').locator('tr.add', { hasText: 'new' });
    await expect(ungrouped.getAttribute('class')).resolves.not.toContain('reviewed');
    // Opened in place, the folded line is shown, but not toggled from here.
    await core.getByRole('button', { name: 'Expand file' }).click();
    await core.locator('tr.fold button').click();
    await core.locator('tr.foreign', { hasText: 'new' }).click();
    await expect(ungrouped.getAttribute('class')).resolves.not.toContain('reviewed');
    // Once the lines of the first group are not in the diff, it is not shown, until they are back.
    const numbers = async () => [
      await nav.locator('.group-number').allTextContents(),
      await page.locator('.group-header .group-number').allTextContents(),
    ];
    repo.write({ 'a.ts': lines('a', 10) });
    await expect.poll(numbers).toEqual([['2'], ['2']]);
    repo.write({ 'a.ts': ['a1', 'A2', ...lines('a', 10).slice(2)] });
    await expect.poll(numbers).toEqual([
      ['1', '2'],
      ['1', '2'],
    ]);
  });

  test("REQ-WEB-GROUP: under a group, a hunk header and the pie toggle only the group's lines, also of a generated file not shown", async () => {
    repo.write({
      '.gitattributes': ['gen.ts linguist-generated'],
      'gen.ts': ['g1', 'g2'],
      'a.ts': ['a1', 'A2', 'X3', ...lines('a', 10).slice(3)],
    });
    await row('add', 'X3').waitFor();
    await server.group([
      { title: 'Core', summary: '', items: ['a.ts:2'] },
      { title: 'Next', summary: '', items: ['a.ts:3'] },
      { title: 'Generated', summary: '', items: ['gen.ts', '.gitattributes', 'b.ts'] },
    ]);
    const core = page.locator('.file-section[id$="-g0"]');
    await core.locator('tr.hunk').waitFor();
    // The hunk holds both groups' lines; its header toggles Core's only.
    await core.locator('tr.hunk').click();
    await core.locator('table').waitFor({ state: 'detached' });
    const next = page.locator('.file-section[id$="-g1"]');
    await expect(next.locator('tr.add.reviewed', { hasText: 'X3' }).count()).resolves.toBe(0);
    // The pie of a generated file, whose diff is not shown, marks its lines under the group.
    const generated = page
      .locator('.file-section')
      .filter({ has: page.locator('.file-header .path', { hasText: /^gen\.ts$/ }) });
    await generated.locator('.file-header [role=checkbox]').click();
    await expect
      .poll(() => generated.locator('.file-header [role=checkbox]').getAttribute('aria-checked'))
      .toBe('true');
  });

  test('REQ-WEB-GROUP-VIEW: switches between the groups and the files, keeping the choice', async () => {
    await server.group([{ title: 'Core', summary: '', items: ['b.ts', 'a.ts'] }]);
    const grouped = page.locator('nav.files.grouped');
    await grouped.waitFor();
    await expect(grouped.locator('.path').allTextContents()).resolves.toEqual(['b.ts', 'a.ts']);
    await page.getByRole('button', { name: 'Files', exact: true }).click();
    await grouped.waitFor({ state: 'detached' });
    await expect(page.locator('.file-header .path').allTextContents()).resolves.toEqual([
      'a.ts',
      'b.ts',
    ]);
    await page.reload();
    await row('add', 'A2').waitFor();
    await expect(grouped.count()).resolves.toBe(0);
    await page.getByRole('button', { name: 'Groups', exact: true }).click();
    await grouped.waitFor();
    await expect(page.locator('.file-header .path').allTextContents()).resolves.toEqual([
      'b.ts',
      'a.ts',
    ]);
  });

  test('REQ-WEB-GROUP-REQUEST: asks the agent to group the changes, and to post the grouping again, showing whether some changes are in no group', async () => {
    const request = page.getByRole('button', { name: 'Group changes' });
    await expect(tooltipOf(request)).resolves.toBe(
      'Ask the agent to group the changes and note on them',
    );
    await request.click();
    await expect
      .poll(() => sent().map((item) => item.text))
      .toEqual([expect.stringMatching(/^The reviewer asks you to group the changes/)]);
    // Waited for until the grouping comes, whatever else changes and when loaded again.
    const waiting = page.getByRole('button', { name: 'Waiting for the agent' });
    await waiting.locator('.spinner').waitFor();
    repo.write({ 'c.md': ['c1'] });
    await row('add', 'c1').waitFor();
    await page.reload();
    await waiting.locator('.spinner').waitFor();
    repo.write({ 'c.md': null });
    await expect.poll(() => row('add', 'c1').count()).toBe(0);
    await server.group([{ title: 'Core', summary: '', items: ['a.ts'] }]);
    // The grouping is shown as it comes, and the notes are still waited for.
    await page.locator('.group-header', { hasText: 'Core' }).waitFor();
    await waiting.locator('.spinner').waitFor();
    await server.annotate([]);
    const regroup = page.getByRole('button', { name: /^Regroup/ });
    await regroup.locator('.dot').waitFor();
    await expect(tooltipOf(regroup)).resolves.toBe(
      'Ask the agent to post its grouping and notes again: some changes are in no group',
    );
    await regroup.click();
    await expect
      .poll(() => sent().map((item) => item.text))
      .toEqual([expect.stringContaining('- b.ts:1')]);
    // The same grouping posted again ends the wait too.
    await waiting.locator('.spinner').waitFor();
    await server.group([{ title: 'Core', summary: '', items: ['a.ts'] }]);
    await server.annotate([]);
    await regroup.locator('.dot').waitFor();
    // Nothing is left out: no dot.
    await server.group([{ title: 'All', summary: '', items: ['a.ts', 'b.ts'] }]);
    await expect.poll(() => regroup.locator('.dot').count()).toBe(0);
    await regroup.waitFor();
  });

  test("REQ-WEB-NOTE: shows the agent's notes above their lines, by file and by group, apart from the comments, and says when one may be out of date", async () => {
    await server.annotate([
      { at: 'a.ts:2', body: 'Read by **b.ts**' },
      { at: 'b.ts', body: 'New here' },
    ]);
    const note = page.getByRole('note').filter({ hasText: 'Read by b.ts' });
    await note.waitFor();
    await expect(note.locator('strong').textContent()).resolves.toBe('b.ts');
    expect((await note.textContent())?.trim()).toBe('Read by b.ts');
    await expect(note.getAttribute('title')).resolves.toMatch(/^Posted ./);
    /** The text of the row under the note. */
    const under = () =>
      page.locator('tr.note-row', { has: note }).locator('xpath=following-sibling::tr[1]');
    // The removed line goes with the line it is shown before.
    await expect(under().getAttribute('class')).resolves.toContain('del');
    await expect(page.getByRole('group', { name: 'Comment thread' }).count()).resolves.toBe(0);
    await expect(page.getByRole('img', { name: /unresolved/ }).count()).resolves.toBe(1);

    // By group, once, under the group of its first line.
    await server.group([
      { title: 'New', summary: '', items: ['b.ts'] },
      { title: 'Edit', summary: '', items: ['a.ts'] },
    ]);
    await page.locator('.group-header', { hasText: 'Edit' }).waitFor();
    await expect
      .poll(() => page.getByRole('note').allTextContents())
      .toEqual([expect.stringContaining('New here'), expect.stringContaining('Read by b.ts')]);

    await expect(note.getByText('May be out of date').count()).resolves.toBe(0);
    repo.write({ 'a.ts': ['a1', 'B2', ...lines('a', 10).slice(2)] });
    await note.getByText('May be out of date').waitFor();
  });

  test("REQ-WEB-NOTE-TOGGLE: hides the agent's notes and shows them again, keeping the choice", async () => {
    const toggle = page.getByRole('button', { name: 'Notes', exact: true });
    await expect(toggle.count()).resolves.toBe(0);
    await server.annotate([{ at: 'a.ts:2', body: 'Read by b' }]);
    const note = page.getByRole('note');
    await note.waitFor();
    await toggle.click();
    await note.waitFor({ state: 'detached' });
    await page.reload();
    await row('add', 'A2').waitFor();
    await expect(toggle.getAttribute('aria-pressed')).resolves.toBe('false');
    await expect(note.count()).resolves.toBe(0);
    await toggle.click();
    await note.waitFor();
  });

  test.todo('REQ-WEB-LAYOUT: switches between unified and split layouts');
  const commentOn = (locator: Locator) =>
    locator.getByRole('button', { name: 'Comment on this line' });

  /**
   * Writes a comment on one row and waits for its thread, found by `shown` (the body, unless its
   * Markdown shows otherwise); returns the comment's ID.
   */
  const writeComment = async (locator: Locator, body: string, shown = body): Promise<string> => {
    await locator.hover();
    await commentOn(locator).click();
    await page.getByLabel('Comment', { exact: true }).fill(body);
    await page.getByRole('button', { name: 'Comment', exact: true }).click();
    await page.getByRole('group', { name: 'Comment thread' }).filter({ hasText: shown }).waitFor();
    const [feedback] = sent();
    return /\(Stetline comment (\S+)\)/.exec(feedback?.text ?? '')?.[1] ?? '';
  };

  test('REQ-WEB-COMMENT, REQ-WEB-COMMENT-PENDING: keeps comments and replies to send later, shows them pending, and sends one or all', async () => {
    // Kept with the button, and with Shift added to the shortcut.
    await row('add', 'A2').hover();
    await commentOn(row('add', 'A2')).click();
    await page.getByLabel('Comment', { exact: true }).fill('Kept for later');
    await page.getByRole('button', { name: 'Send later' }).click();
    const kept = page
      .getByRole('group', { name: 'Comment thread' })
      .filter({ hasText: 'Kept for later' });
    await kept.locator('.tag.pending').waitFor();
    await kept.getByRole('button', { name: 'Reply', exact: true }).click();
    await kept.getByLabel('Reply').fill('A reply for later');
    await kept.getByLabel('Reply').press('ControlOrMeta+Shift+Enter');
    await kept.locator('.message.user.pending', { hasText: 'A reply for later' }).waitFor();
    await row('add', 'b1').hover();
    await commentOn(row('add', 'b1')).click();
    await page.getByLabel('Comment', { exact: true }).fill('Another for later');
    await page.getByRole('button', { name: 'Send later' }).click();
    const another = page
      .getByRole('group', { name: 'Comment thread' })
      .filter({ hasText: 'Another for later' });
    await another.locator('.tag.pending').waitFor();
    expect(sent()).toEqual([]);

    // The toolbar and the comment list say how many are pending, and the list marks the threads.
    const toolbarSend = page
      .locator('header.toolbar')
      .getByRole('button', { name: 'Send 3 pending' });
    await toolbarSend.waitFor();
    const list = await openComments();
    await list.getByText('3 pending').waitFor();
    await expect(list.locator('li .tag.pending').count()).resolves.toBe(2);

    // One thread sent now: its comment and reply, in the order written.
    await kept
      .locator('.message', { hasText: 'Kept for later' })
      .getByRole('button', { name: 'Send now' })
      .click();
    await expect.poll(() => kept.locator('.tag.pending').count()).toBe(0);
    expect(sent().map((feedback) => feedback.text.split('\n').at(-1))).toEqual([
      'Kept for later',
      'A reply for later',
    ]);

    // The rest sent all at once from the toolbar.
    await page.locator('header.toolbar').getByRole('button', { name: 'Send 1 pending' }).click();
    await another.locator('.tag.pending').waitFor({ state: 'detached' });
    expect(sent().map((feedback) => feedback.text.split('\n').at(-1))).toEqual([
      'Another for later',
    ]);
    await expect(page.locator('header.toolbar .send-pending').count()).resolves.toBe(0);
    await expect(list.getByText(/pending/).count()).resolves.toBe(0);
  });

  test('REQ-WEB-COMMENT: writes a comment on a range and sends it at once', async () => {
    await row('del', 'a2').hover();
    await commentOn(row('del', 'a2')).click();
    await row('add', 'A2').hover();
    await commentOn(row('add', 'A2')).click({ modifiers: ['Shift'] });
    await page.getByLabel('Comment', { exact: true }).fill('Why rename a2?');
    await page.getByRole('button', { name: 'Comment', exact: true }).click();
    await page.locator('tr.comment', { hasText: 'Why rename a2?' }).waitFor();
    const comments = sent();
    expect(comments).toHaveLength(1);
    expect(comments[0]?.text).toContain('Why rename a2?');

    await row('context', 'a3').first().hover();
    await commentOn(row('context', 'a3').first()).click();
    await page.getByLabel('Comment', { exact: true }).fill('And this?');
    await page.getByLabel('Comment', { exact: true }).press('ControlOrMeta+Enter');
    await page.locator('tr.comment', { hasText: 'And this?' }).waitFor();
    expect(sent().map((feedback) => feedback.text)).toEqual([expect.stringContaining('And this?')]);
  });

  test('draws no line again as a comment is started and typed', async () => {
    // Drawing the lines again on each key is what makes typing slow in a large diff. This is
    // checked rather than the time a key takes, which depends on the machine.
    // Highlighting draws the lines once more, so it is waited for first.
    for (const text of ['A2', 'b1']) {
      await row('add', text).locator('td.text span[style]').first().waitFor();
    }
    await row('del', 'a2').locator('td.text span[style]').first().waitFor();
    await page.evaluate(() => {
      document.body.dataset['redrawn'] = '0';
      new MutationObserver((mutations) => {
        const redrawn = mutations.filter(
          ({ target }) => target instanceof Element && target.closest('td.text') !== null,
        );
        const before = Number(document.body.dataset['redrawn']);
        document.body.dataset['redrawn'] = String(before + redrawn.length);
      }).observe(document.body, { subtree: true, childList: true });
    });
    await row('add', 'A2').hover();
    await commentOn(row('add', 'A2')).click();
    const box = page.getByLabel('Comment', { exact: true });
    await box.pressSequentially('why?');
    expect(await box.inputValue()).toBe('why?');
    expect(await page.locator('body').getAttribute('data-redrawn')).toBe('0');
  });

  test("REQ-WEB-COMMENT-THREAD: shows replies under the comment, sends the reviewer's and shows the agent's at once", async () => {
    const id = await writeComment(row('add', 'A2'), 'Why rename a2?');
    const thread = page.getByRole('group', { name: 'Comment thread' });
    await thread.getByRole('button', { name: 'Reply', exact: true }).click();
    await thread.getByLabel('Reply').fill('Keep the old name');
    await thread.getByLabel('Reply').press('ControlOrMeta+Enter');
    await thread.locator('.message.user', { hasText: 'Keep the old name' }).waitFor();
    expect(sent().map((feedback) => feedback.text)).toEqual([
      expect.stringContaining('Keep the old name'),
    ]);

    expect(await server.reply(id, 'Renamed it back.')).toBe(true);
    await thread.locator('.message.agent', { hasText: 'Renamed it back.' }).waitFor();
    await expect(thread.locator('.message .author').allTextContents()).resolves.toEqual([
      'You',
      'You',
      'Agent',
    ]);
  });

  test('REQ-WEB-COMMENT-MARKDOWN, REQ-WEB-LINK: shows comments and replies as Markdown, and HTML as text', async () => {
    const id = await writeComment(
      row('add', 'A2'),
      'Use **bold** and `code`\non two lines\n\n- one\n- two\n\n<b onclick="x">raw</b>',
      'Use bold and code',
    );
    const thread = page.getByRole('group', { name: 'Comment thread' });
    const body = thread.locator('.message.user .markdown');
    await expect(body.locator('strong').textContent()).resolves.toBe('bold');
    await expect(body.locator('code').textContent()).resolves.toBe('code');
    await expect(body.locator('li').allTextContents()).resolves.toEqual(['one', 'two']);
    await expect(body.locator('b').count()).resolves.toBe(0);
    await expect(body.textContent()).resolves.toContain('<b onclick="x">raw</b>');
    // The line break within the paragraph stays.
    await expect(body.locator('p').first().innerText()).resolves.toBe(
      'Use bold and code\non two lines',
    );

    expect(await server.reply(id, 'See [the docs](https://example.com/docs).')).toBe(true);
    const link = thread.locator('.message.agent .markdown a', { hasText: 'the docs' });
    await expect(link.getAttribute('href')).resolves.toBe('https://example.com/docs');
    // In a new tab, as the page was not opened in a browser embedded in an app.
    const tabs = await recordTabs();
    await link.click();
    await expect.poll(tabs).toBe('https://example.com/docs _blank noopener,noreferrer');
    expect(opened).toEqual([]);
    // In one, in the default browser.
    await page.goto(server.embeddedUrl);
    await openComments();
    await page
      .getByRole('group', { name: 'Comment thread' })
      .locator('.message.agent .markdown a')
      .click();
    await expect.poll(() => opened).toEqual(['https://example.com/docs']);
  });

  test('REQ-WEB-COMMENT-RESOLVE: takes a resolved thread out of the diff, to the comment list, where it is unresolved', async () => {
    await writeComment(row('add', 'A2'), 'Fix this');
    const thread = page.getByRole('group', { name: 'Comment thread' });
    await thread.getByRole('button', { name: 'Resolve', exact: true }).click();
    await thread.waitFor({ state: 'detached' });

    const list = await openComments();
    await list.getByRole('checkbox', { name: 'Show resolved' }).check();
    await list.getByRole('button', { name: /Fix this/ }).click();
    await list
      .getByRole('group', { name: 'Comment thread' })
      .getByRole('button', { name: 'Unresolve', exact: true })
      .click();
    await page
      .locator('tr.comment')
      .getByRole('group', { name: 'Comment thread' })
      .filter({ hasText: 'Fix this' })
      .getByRole('button', { name: 'Resolve', exact: true })
      .waitFor();
  });

  test('REQ-WEB-COMMENT-OUTDATED: shows an outdated thread at the top of its file with its rows', async () => {
    await writeComment(row('add', 'A2'), 'Rename this');
    repo.commit('rewrite', { 'a.ts': ['a1', 'B2', ...lines('a', 10).slice(2)], 'b.ts': ['b1'] });
    const outdated = page
      .locator('.outdated-threads')
      .getByRole('group', { name: 'Comment thread' });
    await outdated.getByText('Outdated').waitFor();
    await expect(outdated.locator('.excerpt').textContent()).resolves.toContain('+A2');
    await outdated.getByRole('button', { name: 'Resolve', exact: true }).click();
    await outdated.waitFor({ state: 'detached' });
  });

  test('REQ-WEB-COMMENT-UNRESOLVED: counts unresolved threads in the file header, the file list and the toolbar', async () => {
    await writeComment(row('add', 'A2'), 'first');
    await writeComment(row('context', 'a3').first(), 'second');
    const header = page.locator('.file-header', { hasText: 'a.ts' });
    await header.getByRole('img', { name: '2 unresolved comments' }).waitFor();
    await page
      .locator('nav.files button', { hasText: 'a.ts' })
      .getByRole('img', { name: '2 unresolved comments' })
      .waitFor();
    const toolbar = page.getByRole('button', { name: 'Comments', exact: true });
    await toolbar.getByRole('img', { name: '2 unresolved comments' }).waitFor();
    await page
      .getByRole('group', { name: 'Comment thread' })
      .filter({ hasText: 'first' })
      .getByRole('button', { name: 'Resolve', exact: true })
      .click();
    await header.getByRole('img', { name: '1 unresolved comment' }).waitFor();
    await toolbar.getByRole('img', { name: '1 unresolved comment' }).waitFor();
  });

  test('REQ-WEB-COMMENT-LIST: lists the unresolved threads, the resolved ones on request, and opens one not in the diff', async () => {
    const kept = await writeComment(row('add', 'A2'), 'Keep this');
    await writeComment(row('context', 'a3').first(), 'Done with this');
    await page
      .getByRole('group', { name: 'Comment thread' })
      .filter({ hasText: 'Done with this' })
      .getByRole('button', { name: 'Resolve', exact: true })
      .click();
    const list = await openComments();
    const items = list.locator('li');
    // Unresolved ones at first, and the resolved ones too on request.
    await expect
      .poll(() => items.allTextContents())
      .toEqual([expect.stringContaining('Keep this')]);
    // A thread the agent replied to last says so.
    expect(await server.reply(kept, 'Done')).toBe(true);
    await items.getByRole('img', { name: '1 reply, the last from the agent' }).waitFor();
    await list.getByRole('checkbox', { name: 'Show resolved' }).check();
    await expect.poll(() => items.count()).toBe(2);

    // A resolved thread opens in the list with its rows and replies.
    await list.getByRole('button', { name: /Done with this/ }).click();
    const opened = list.getByRole('group', { name: 'Comment thread' });
    await expect(opened.locator('.excerpt').textContent()).resolves.toContain('a3');
    await opened.getByText('Done with this').waitFor();
  });

  test('REQ-WEB-COMMENT-JUMP: opens the collapsed file of the thread chosen in the comment list, and flashes it', async () => {
    await writeComment(row('add', 'A2'), 'Jump here');
    const thread = page.getByRole('group', { name: 'Comment thread' });
    // Reviewing the whole file collapses it, thread and all.
    await page.locator('.file-header', { hasText: 'a.ts' }).getByRole('checkbox').click();
    await thread.waitFor({ state: 'detached' });
    await (await openComments()).getByRole('button', { name: /a\.ts/ }).click();
    await thread.getByText('Jump here').waitFor();
    await expect(thread.isVisible()).resolves.toBe(true);
    await expect(thread.locator('.message.user').count()).resolves.toBe(1);
    // The thread and its row flash for a moment.
    await page.locator('.thread.flashing').waitFor();
    await expect(page.locator('tr.flashing').allTextContents()).resolves.toEqual([
      expect.stringContaining('A2'),
    ]);
    await page.locator('.thread.flashing').waitFor({ state: 'detached' });
  });

  /** Collapses a.ts by reviewing all of it, so that its threads are out of the view. */
  const collapseA = async () => {
    await page.locator('.file-header', { hasText: 'a.ts' }).getByRole('checkbox').click();
    await page
      .getByRole('group', { name: 'Comment thread' })
      .first()
      .waitFor({ state: 'detached' });
  };

  test("REQ-WEB-COMMENT-NOTIFY: notifies the agent's reply and opens its thread when chosen", async () => {
    const id = await writeComment(row('add', 'A2'), 'Rename this');
    // A reply that arrives on a thread in view flashes there.
    expect(await server.reply(id, 'Looking into it.')).toBe(true);
    await page.locator('.message.agent.flashing', { hasText: 'Looking into it.' }).waitFor();
    await page.locator('.message.flashing').waitFor({ state: 'detached' });
    await collapseA();
    const toasts = page.getByRole('region', { name: 'Notifications' }).getByRole('status');
    expect(await server.reply(id, 'Renamed it.\nAnd more.')).toBe(true);
    await toasts.filter({ hasText: 'a.ts:2' }).filter({ hasText: 'Renamed it.' }).waitFor();
    await expect(toasts.textContent()).resolves.not.toContain('And more.');
    // Choosing it opens the collapsed file at the thread.
    await toasts.getByRole('button', { name: /Renamed it\./ }).click();
    await toasts.waitFor({ state: 'detached' });
    const thread = page.getByRole('group', { name: 'Comment thread' });
    await page.locator('.thread.flashing').waitFor();
    await expect(thread.isVisible()).resolves.toBe(true);

    // A thread not in the diff opens in the comment list.
    await thread.getByRole('button', { name: 'Resolve', exact: true }).click();
    await thread.waitFor({ state: 'detached' });
    expect(await server.reply(id, 'Also this.')).toBe(true);
    await toasts.getByRole('button', { name: /Also this\./ }).click();
    const list = page.getByRole('region', { name: 'Comments' });
    await list.getByRole('group', { name: 'Comment thread' }).getByText('Also this.').waitFor();

    // A notification can be dismissed.
    expect(await server.reply(id, 'One more.')).toBe(true);
    await toasts.filter({ hasText: 'One more.' }).waitFor();
    await toasts.getByRole('button', { name: 'Dismiss' }).click();
    await toasts.waitFor({ state: 'detached' });

    // Replies there when the page opens are not notified.
    await page.reload();
    await page.locator('nav.files, .comments-panel').first().waitFor();
    await page.waitForTimeout(500);
    await expect(toasts.count()).resolves.toBe(0);
  });

  test('REQ-WEB-COMMENT-UNREAD: marks threads the agent replied to as unread until they are seen or all are read', async () => {
    const id = await writeComment(row('add', 'A2'), 'Rename this');
    await collapseA();
    const toolbar = page.getByRole('button', { name: 'Comments', exact: true });
    const unread = toolbar.getByRole('img', { name: '1 unread comment' });
    expect(await server.reply(id, 'Renamed it.')).toBe(true);
    await unread.waitFor();
    const list = await openComments();
    await list
      .locator('li', { hasText: 'Rename this' })
      .getByRole('img', { name: 'Unread' })
      .waitFor();
    // It stays unread when the page opens again.
    await page.reload();
    await unread.waitFor();

    // Every thread is read at once.
    await (await openComments()).getByRole('button', { name: 'Mark all as read' }).click();
    await unread.waitFor({ state: 'detached' });
    await list.getByRole('img', { name: 'Unread' }).waitFor({ state: 'detached' });
    await page.reload();
    await toolbar.waitFor();
    await page.locator('.file-header', { hasText: 'a.ts' }).waitFor();
    await expect(unread.count()).resolves.toBe(0);

    // A thread seen in the diff for a moment is read.
    expect(await server.reply(id, 'And tested it.')).toBe(true);
    await unread.waitFor();
    await expand('a.ts');
    await page.getByRole('group', { name: 'Comment thread' }).getByText('And tested it.').waitFor();
    await unread.waitFor({ state: 'detached' });
  });

  test('REQ-WEB-COMMENT-DELETE: deletes a thread, from its first comment pointed at', async () => {
    await writeComment(row('add', 'A2'), 'Delete me');
    const first = page.getByRole('group', { name: 'Comment thread' }).locator('.message').first();
    const remove = first.getByRole('button', { name: 'Delete thread' });
    await expect(remove.isVisible()).resolves.toBe(false);
    await first.hover();
    await remove.click();
    await page.getByRole('group', { name: 'Comment thread' }).waitFor({ state: 'detached' });
    await (await openComments()).getByText('No unresolved comments.').waitFor();
  });

  test("REQ-WEB-COMMENT-DELETE: deletes the reviewer's own reply, from the reply pointed at, and never the agent's", async () => {
    const id = await writeComment(row('add', 'A2'), 'Keep me');
    const thread = page.getByRole('group', { name: 'Comment thread' });
    await thread.getByRole('button', { name: 'Reply', exact: true }).click();
    await thread.getByLabel('Reply').fill('Delete this reply');
    await thread.getByLabel('Reply').press('ControlOrMeta+Enter');
    const mine = thread.locator('.message.user', { hasText: 'Delete this reply' });
    await mine.waitFor();
    expect(await server.reply(id, 'An answer')).toBe(true);
    const theirs = thread.locator('.message.agent', { hasText: 'An answer' });
    await theirs.hover();
    await expect(theirs.getByRole('button', { name: 'Delete reply' }).count()).resolves.toBe(0);

    const remove = mine.getByRole('button', { name: 'Delete reply' });
    await expect(remove.isVisible()).resolves.toBe(false);
    await mine.hover();
    await remove.click();
    await mine.waitFor({ state: 'detached' });
    await thread.getByText('Keep me').waitFor();
    await theirs.waitFor();
  });

  test.todo('REQ-WEB-NO-ADAPTER: shows how to have the agent fetch comments without an adapter');
  test.todo('REQ-WEB-SESSION-ENDED: shows that the session ended and stops accepting input');
});
