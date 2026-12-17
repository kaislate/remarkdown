import { test, expect } from './support/test';

// Updating to 0.10.0: people who already use remarkdown get a short walk
// through what's new, once. A new install gets the first-run setup instead.

const TITLE = /What's new in remarkdown/;

test('someone updating sees what is new, once', async ({ page }) => {
  await page.addInitScript(() => {
    (window as any).__E2E_WHATS_NEW__ = true;
    if (!sessionStorage.getItem('seeded')) {
      localStorage.setItem('rmd-settings', JSON.stringify({ schemaVersion: 1, onboardingCompleted: true, whatsNewSeen: '0.8.0' }));
      sessionStorage.setItem('seeded', '1');
    }
  });
  await page.goto('/');
  const dialog = page.getByRole('dialog', { name: TITLE });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole('heading', { level: 3 })).toHaveText('New, Save and Save As');
  await dialog.getByRole('button', { name: 'Next' }).click();
  await expect(dialog.getByRole('heading', { level: 3 })).toHaveText('A history of every document');
  await dialog.getByRole('button', { name: 'Next' }).click();
  await expect(dialog.getByRole('heading', { level: 3 })).toHaveText('Share a document with everything it needs');
  await dialog.getByRole('button', { name: 'Got it' }).click();
  await expect(dialog).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('rmd-settings') ?? '{}'))).toMatchObject({
    whatsNewSeen: '0.10.0',
  });
  await page.reload();
  await page.waitForTimeout(500);
  await expect(page.getByRole('dialog', { name: TITLE })).toHaveCount(0);
});

test('a new install gets the first-run setup, not what is new', async ({ page }) => {
  await page.addInitScript(() => {
    (window as any).__E2E_FRESH_INSTALL__ = true;
    (window as any).__E2E_WHATS_NEW__ = true;
  });
  await page.goto('/');
  const setup = page.getByRole('dialog', { name: 'How do you want to use remarkdown?' });
  await expect(setup).toBeVisible();
  await setup.getByRole('button', { name: 'Continue' }).click();
  await page.reload();
  await page.waitForTimeout(500);
  await expect(page.getByRole('dialog', { name: TITLE })).toHaveCount(0);
});
