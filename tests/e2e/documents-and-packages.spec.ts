import { test, expect } from './support/test';

// New Document → Save, a draft that comes back after the app closes, and a
// .remd package made and opened again. The backend is the e2e mock
// (support/tauri-mock.ts): drafts live under /appdata/drafts, packages are
// kept by path.

const DRAFT = '/appdata/drafts/Untitled.md';

function docText(page: import('@playwright/test').Page, path: string) {
  return page.evaluate((p) => {
    const raw = localStorage.getItem(`rmd-doc::${p}`);
    return raw ? (JSON.parse(raw) as { markdown: string }).markdown : null;
  }, path);
}

async function menu(page: import('@playwright/test').Page, item: RegExp) {
  await page.getByRole('button', { name: /menu/i }).click();
  await page.getByRole('menuitem', { name: item }).click();
}

test.beforeEach(async ({ page }) => {
  await page.goto('/');
  await page.evaluate(() => (window as any).__E2E_CLEAR_ALL__?.());
});

test('a new document is typed into, then saved where the user chooses', async ({ page }) => {
  await page.evaluate(() => { (window as any).__E2E_SAVE_PATH__ = '/e2e/Plan.md'; });
  await menu(page, /^New document/);
  const surface = page.locator('.editor-surface .ProseMirror');
  await expect(surface).toBeVisible();
  await surface.click();
  await page.keyboard.type('My plan for the week');
  // Autosave writes the draft, never a file of the user's.
  await expect.poll(() => docText(page, DRAFT)).toContain('My plan for the week');

  await page.keyboard.press('Control+s');
  await expect.poll(() => docText(page, '/e2e/Plan.md')).toContain('My plan for the week');
  // Saved under its name: the draft is gone, and the tab is on the new file.
  await expect.poll(() => docText(page, DRAFT)).toBeNull();
  await expect(page.getByText('Saved as Plan.md.')).toBeVisible();
});

test('an unsaved new document opens again at the next launch', async ({ page }) => {
  await menu(page, /^New document/);
  const surface = page.locator('.editor-surface .ProseMirror');
  await expect(surface).toBeVisible();
  await surface.click();
  await page.keyboard.type('Do not lose this');
  await expect.poll(() => docText(page, DRAFT)).toContain('Do not lose this');

  await page.reload();
  await expect(page.getByText(/Reopened a document you hadn't saved yet/)).toBeVisible();
  await expect(page.locator('article.viewer').getByText('Do not lose this')).toBeVisible();
});

test('a document is exported as a package, and the package opens again', async ({ page }) => {
  await page.evaluate(() => {
    (window as any).__E2E_SEED_DOC__('/e2e/Trip.md', '# Trip\n\nPack light.\n');
    (window as any).__E2E_SET_DIALOG_PATH__('/e2e/Trip.md');
  });
  await menu(page, /^Open…/);
  await expect(page.getByRole('heading', { level: 1, name: 'Trip' })).toBeVisible();

  await page.evaluate(() => { (window as any).__E2E_SAVE_PATH__ = '/e2e/Trip.remd'; });
  await menu(page, /^Export as package/);
  await expect(page.getByText(/Packed “Trip”/)).toBeVisible();
  const asked = await page.evaluate(() => (window as any).__E2E_SAVE_DIALOG_ARGS__);
  expect(asked).toMatchObject({ defaultName: 'Trip.remd', extension: 'remd' });

  await page.evaluate(() => { (window as any).__E2E_PACKAGE_PICK__ = '/e2e/Trip.remd'; });
  await menu(page, /^Open a package/);
  await expect(page.getByText(/Unpacked “Trip”/)).toBeVisible();
  // Unpacked beside the package (the default), and opened from there.
  expect(await docText(page, '/e2e/Trip.remarkdown/Trip.md')).toBe('# Trip\n\nPack light.\n');
  const unpacks = await page.evaluate(() => (window as any).__E2E_UNPACKS__);
  expect(unpacks).toEqual([{ packagePath: '/e2e/Trip.remd', mode: 'beside' }]);
  await expect(page.getByRole('heading', { level: 1, name: 'Trip' })).toBeVisible();
});

test('Save As can make a package, and Export as Markdown makes a plain copy', async ({ page }) => {
  await page.evaluate(() => {
    (window as any).__E2E_SEED_DOC__('/e2e/Trip.md', '# Trip\n\nPack light.\n');
    (window as any).__E2E_SET_DIALOG_PATH__('/e2e/Trip.md');
  });
  await menu(page, /^Open…/);
  await expect(page.getByRole('heading', { level: 1, name: 'Trip' })).toBeVisible();

  // Save As offers both types; a .remd name makes a package, and the tab stays.
  await page.evaluate(() => { (window as any).__E2E_SAVE_PATH__ = '/e2e/Trip.remd'; });
  await menu(page, /^Save as…/);
  await expect(page.getByText(/Packed “Trip”/)).toBeVisible();
  const asked = await page.evaluate(() => (window as any).__E2E_SAVE_DIALOG_ARGS__);
  expect(asked.moreTypes).toEqual([expect.objectContaining({ extension: 'remd' })]);
  expect(await page.evaluate(() => localStorage.getItem('rmd-pkg::/e2e/Trip.remd'))).not.toBeNull();

  await page.evaluate(() => { (window as any).__E2E_SAVE_PATH__ = '/e2e/Trip copy.md'; });
  await menu(page, /^Export as Markdown…/);
  await expect(page.getByText('Exported a copy to Trip copy.md.')).toBeVisible();
  expect(await docText(page, '/e2e/Trip copy.md')).toBe('# Trip\n\nPack light.\n');
  await expect(page.getByRole('heading', { level: 1, name: 'Trip' })).toBeVisible();
});

test('the saving guide opens from the menu and walks through to .remd', async ({ page }) => {
  await menu(page, /^How saving works…/);
  const dialog = page.getByRole('dialog', { name: 'Saving, versions & packages' });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole('heading', { level: 3 })).toHaveText('Start a new document');
  for (let i = 0; i < 5; i++) await dialog.getByRole('button', { name: 'Next' }).click();
  await expect(dialog.getByRole('heading', { level: 3 })).toHaveText('What is a .remd file?');
  await dialog.getByRole('button', { name: 'Got it' }).click();
  await expect(dialog).toHaveCount(0);
});

test('Version history opens from the menu and stays open', async ({ page }) => {
  await page.evaluate(() => {
    (window as any).__E2E_SEED_DOC__('/e2e/Trip.md', '# Trip\n\nPack light.\n');
    (window as any).__E2E_SET_DIALOG_PATH__('/e2e/Trip.md');
  });
  await menu(page, /^Open…/);
  await expect(page.getByRole('heading', { level: 1, name: 'Trip' })).toBeVisible();
  // The menu's click bubbles to the panel's click-outside handler; it must
  // not close the panel it just opened.
  await menu(page, /^Version history/);
  await expect(page.locator('.history-popover')).toBeVisible();
  await page.waitForTimeout(300);
  await expect(page.locator('.history-popover')).toBeVisible();
  // A later click outside still closes it.
  await page.getByRole('heading', { level: 1, name: 'Trip' }).click();
  await expect(page.locator('.history-popover')).toHaveCount(0);
});
