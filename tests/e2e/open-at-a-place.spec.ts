import { test, expect } from './support/test';

// Issues #32 / #33: a file opened at a line (notes.md:42 from a terminal or
// an assistant) lands on that line's block and marks it; Go to… does the
// same from the keyboard; a link to another document's #section lands on
// that heading; right-click copies where you are as path:lines.

const NOTES = '/e2e/place/notes.md';
const OTHER = '/e2e/place/other.md';
const FILLER = (n: number) => Array.from({ length: n }, (_, i) => `Filler paragraph ${i + 1}, long enough to take a line or two of the column.`);

// Line 1 heading, then blank/paragraph pairs: paragraph k sits on line 2k+1.
const NOTES_MD = ['# Notes', ...FILLER(40).flatMap((p) => ['', p]), '', 'The target paragraph.', ''].join('\n');
const TARGET_LINE = 1 + 40 * 2 + 2; // 83
const OTHER_MD = ['# Other', '', `[to the setup](notes.md#L${TARGET_LINE}) and [a section](other.md#far-section)`, '', ...FILLER(30).flatMap((p) => [p, '']), '## Far section', '', 'Down here.', ''].join('\n');

async function seed(page: import('@playwright/test').Page) {
  await page.addInitScript(([notes, notesMd, other, otherMd]) => {
    const put = (path: string, markdown: string) =>
      localStorage.setItem(`rmd-doc::${path}`, JSON.stringify({ markdown, sidecar_raw: null, sha256: '1'.repeat(64), bytes: markdown.length }));
    put(notes, notesMd);
    put(other, otherMd);
  }, [NOTES, NOTES_MD, OTHER, OTHER_MD]);
}

async function inView(page: import('@playwright/test').Page, text: string) {
  const el = page.locator('article.viewer p', { hasText: text });
  await expect(el).toBeInViewport();
  return el;
}

test('a file launched at a line opens scrolled to that line, marked', async ({ page }) => {
  await seed(page);
  await page.addInitScript(([path, line]) => {
    (window as any).__E2E_PENDING_OPENS__ = [{ path, line, endLine: line }];
  }, [NOTES, TARGET_LINE] as const);
  await page.goto('/');
  const target = await inView(page, 'The target paragraph.');
  await expect(target).toHaveClass(/rmd-arrived/);
  await expect(page.getByRole('heading', { level: 1, name: 'Notes' })).not.toBeInViewport();
});

test('Go to… takes a line number', async ({ page }) => {
  await seed(page);
  await page.addInitScript(([path]) => { (window as any).__E2E_PENDING_OPENS__ = [path]; }, [NOTES]);
  await page.goto('/');
  await expect(page.getByRole('heading', { level: 1, name: 'Notes' })).toBeVisible();
  await page.keyboard.press('Control+g');
  const box = page.getByRole('textbox', { name: /go to/i });
  await box.fill(String(TARGET_LINE));
  await box.press('Enter');
  await inView(page, 'The target paragraph.');
  await expect(box).toHaveCount(0);
});

test('a link to another document’s section lands on it; one in the same page too', async ({ page }) => {
  await seed(page);
  await page.addInitScript(([path]) => { (window as any).__E2E_PENDING_OPENS__ = [path]; }, [OTHER]);
  await page.goto('/');
  await page.getByRole('link', { name: 'a section' }).click();
  await expect(page.getByRole('heading', { level: 2, name: 'Far section' })).toBeInViewport();
  await page.getByRole('heading', { level: 1, name: 'Other' }).scrollIntoViewIfNeeded();
  await page.getByRole('link', { name: 'to the setup' }).click();
  await inView(page, 'The target paragraph.');
});

test('right-click copies where you are as path:line', async ({ page }) => {
  await seed(page);
  await page.addInitScript(([path]) => { (window as any).__E2E_PENDING_OPENS__ = [path]; }, [NOTES]);
  await page.goto('/');
  await page.locator('article.viewer p', { hasText: 'Filler paragraph 1,' }).click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Copy link to this spot' }).click();
  await expect(page.getByText(`Copied ${NOTES}:3`)).toBeVisible();
});
