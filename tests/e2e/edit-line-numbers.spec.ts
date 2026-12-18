// Line numbers while editing: the caret's line and the ones near it, the
// file's own lines until the first edit, the saved file's lines after; the
// column on either side; and "Always" in reading mode too.
import type { Page } from '@playwright/test';
import { test, expect } from './support/test';
import { chooseSetting } from './support/settings';

const PATH = '/e2e/docs/numbers.md';
const MD = 'Title\n=====\n\nA wrapped\nparagraph here.\n\n* a\n* b\n';

test.beforeEach(async ({ page }) => {
  await page.goto('/');
  await page.evaluate(() => (window as any).__E2E_CLEAR_ALL__?.());
  await page.evaluate(() => { (window as any).__E2E_WRITES__ = []; });
  await page.evaluate(([p, md]) => (window as any).__E2E_SEED_DOC__(p, md), [PATH, MD]);
  await page.evaluate((p) => (window as any).__E2E_SET_DIALOG_PATH__(p), PATH);
  await page.getByRole('button', { name: /menu/i }).click();
  await page.getByRole('menuitem', { name: /open…/i }).click();
  await page.getByRole('heading', { level: 1 }).waitFor();
});

const current = (page: Page) => page.locator('.editor-surface .line-numbers .num.current');

async function lastWrite(page: Page): Promise<string> {
  await expect.poll(async () => (await page.evaluate(() => (window as any).__E2E_WRITES__.length)) > 0).toBe(true);
  const writes = await page.evaluate(() => (window as any).__E2E_WRITES__ as Array<{ markdown: string }>);
  return writes[writes.length - 1].markdown;
}

test('the caret line is numbered with the file’s lines, and follows the caret', async ({ page }) => {
  await page.locator('.edit-mode-toggle').click();
  await page.locator('.editor-surface .ProseMirror p', { hasText: 'paragraph here' }).click();
  await expect(current(page)).toHaveText('4');

  // Beside its own row.
  const num = await current(page).boundingBox();
  const para = await page.locator('.editor-surface .ProseMirror p', { hasText: 'paragraph here' }).boundingBox();
  const mid = num!.y + num!.height / 2;
  expect(mid).toBeGreaterThan(para!.y);
  expect(mid).toBeLessThan(para!.y + para!.height);
  // On the left of the text.
  expect(num!.x + num!.width).toBeLessThanOrEqual(para!.x + 1);

  // The neighbours show too, smaller.
  await expect(page.locator('.editor-surface .line-numbers .num', { hasText: /^1$/ })).toHaveCount(1);

  await page.keyboard.press('ArrowDown');
  await expect(current(page)).toHaveText('7');
  await page.keyboard.press('ArrowDown');
  await expect(current(page)).toHaveText('8');
});

test('after an edit the numbers are the saved file’s lines', async ({ page }) => {
  await page.locator('.edit-mode-toggle').click();
  await page.locator('.editor-surface .ProseMirror li', { hasText: /^b$/ }).click();
  await page.keyboard.press('End');
  await expect(current(page)).toHaveText('8');
  await page.keyboard.type('x');
  const saved = await lastWrite(page);
  const line = saved.split('\n').findIndex((l) => /^\s*[-*+]\s+bx$/.test(l)) + 1;
  expect(line).toBeGreaterThan(0);
  await expect(current(page)).toHaveText(String(line));
});

test('the column can sit on the right', async ({ page }, info) => {
  await page.locator('.edit-mode-toggle').click();
  await page.locator('.editor-surface .ProseMirror p', { hasText: 'paragraph here' }).click();
  await expect(current(page)).toHaveText('4');
  await info.attach('line numbers left', { body: await page.screenshot(), contentType: 'image/png' });

  await chooseSetting(page, 'Reading', 'setting-line-numbers-side', 'Right');
  await expect(page.locator('.editor-surface .line-numbers')).toHaveAttribute('data-side', 'right');
  await page.locator('.editor-surface .ProseMirror p', { hasText: 'paragraph here' }).click();
  const num = await current(page).boundingBox();
  const para = await page.locator('.editor-surface .ProseMirror p', { hasText: 'paragraph here' }).boundingBox();
  expect(num!.x).toBeGreaterThanOrEqual(para!.x + para!.width - 1);
  await info.attach('line numbers right', { body: await page.screenshot(), contentType: 'image/png' });
});

test('Always numbers every line, in reading mode too', async ({ page }) => {
  await chooseSetting(page, 'Reading', 'setting-edit-line-numbers', 'Always');
  const reader = page.locator('.text-frame .line-numbers');
  await expect(reader.locator('.num', { hasText: /^1$/ })).toHaveCount(1);
  await expect(reader.locator('.num', { hasText: /^4$/ })).toHaveCount(1);

  await page.locator('.edit-mode-toggle').click();
  await expect(page.locator('.editor-surface .line-numbers .num', { hasText: /^8$/ })).toHaveCount(1);
});

test('Off shows no numbers', async ({ page }) => {
  await chooseSetting(page, 'Reading', 'setting-edit-line-numbers', 'Off');
  await page.locator('.edit-mode-toggle').click();
  await page.locator('.editor-surface .ProseMirror p', { hasText: 'paragraph here' }).click();
  await expect(page.locator('.line-numbers')).toHaveCount(0);
});
