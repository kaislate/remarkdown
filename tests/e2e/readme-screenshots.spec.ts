import { test, expect } from './support/test';
import type { Page } from '@playwright/test';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

// Generates the screenshots shown in the README (assets/screenshots/*.png).
// Skipped in normal runs; regenerate after visual changes with:
//   GENERATE_README_SHOTS=1 npx playwright test readme-screenshots --project=chromium

const OUT = resolve(dirname(fileURLToPath(import.meta.url)), '../../assets/screenshots');
const PATH = '/Documents/Field notes on slow reading.md';
const DOC = `# Field notes on slow reading

Most of what we read is built to be skimmed. Headlines, summaries and bullet points are designed so the eye can slide past and still collect the gist.

Some writing doesn't survive that treatment. An argument that builds over several pages, a poem, a set of instructions with one important exception: these ask for attention one sentence at a time.

## Three habits worth keeping

- Read the first paragraph twice before going on.
- Stop at the end of each section and say, in a sentence, what it claimed.
- Mark the places you disagree with, not just the ones you like.

> The reader who would truly understand a passage must read slowly, and with care, turning the pages back when needed.

## Why it matters

Speed is a fine thing for a timetable. For an argument, it is mostly a way of arriving at the end without having been anywhere. Slowing down is not about reading less; it is about letting each idea finish before the next one starts.
`;

// An earlier draft, for the version history shot.
const EARLIER = DOC
  .replace('- Mark the places you disagree with, not just the ones you like.\n', '')
  .replace('Slowing down is not about reading less; it is about letting each idea finish before the next one starts.', 'Slowing down helps.');
const FIRST = DOC.split('## Three habits')[0];

const now = '2026-12-17T09:00:00Z';
const ANNOTATIONS = [
  { id: 'h1', type: 'highlight', color: '#ffd25a', anchor: { text: 'ask for attention one sentence at a time', prefix: '', suffix: '', blockHint: 'p:3' }, createdAt: now, updatedAt: now },
  { id: 'h2', type: 'highlight', color: '#7ee7a8', anchor: { text: 'Mark the places you disagree with', prefix: '', suffix: '', blockHint: 'ul:5' }, createdAt: now, updatedAt: now },
  { id: 'n1', type: 'note', anchor: { text: 'skimmed', prefix: '', suffix: '', blockHint: 'p:2' }, body: 'True of most of my inbox.', createdAt: now, updatedAt: now },
  { id: 'n2', type: 'note', anchor: { text: 'letting each idea finish', prefix: '', suffix: '', blockHint: 'p:8' }, body: 'Good line for the talk.', createdAt: now, updatedAt: now },
];

const BASE = { openInFocusMode: false, openInEditMode: false, hideAnnotationControls: false, marginaliaEnabled: true, tabPosition: 'top' };

async function open(page: Page, settings: Record<string, unknown>, withVersions = false) {
  await page.setViewportSize({ width: 1500, height: 940 });
  await page.addInitScript(([path, md, annots, s, versions]) => {
    const bytes = new TextEncoder().encode(md as string);
    localStorage.setItem(`rmd-doc::${path}`, JSON.stringify({ markdown: md, sidecar_raw: null, sha256: '5'.repeat(64), bytes: bytes.length }));
    localStorage.setItem(`rmd-sidecar::${path}`, JSON.stringify({
      $schema: 'remarkdown/v1',
      document: { path, sha256: '5'.repeat(64), lastSeenBytes: bytes.length },
      annotations: annots,
    }));
    localStorage.setItem('rmd-settings', JSON.stringify({
      schemaVersion: 1, splashEnabled: false, onboardingCompleted: true, dontShowWelcomeOnLaunch: true,
      whatsNewSeen: '99.0.0', ...(s as object),
    }));
    if (versions) {
      // Built here so the times follow the clock and the newest version's
      // hash matches the mock's: opening the document then adds no snapshot.
      const hash = (b: Uint8Array) => {
        let h = 0;
        for (const x of b) h = ((h << 5) - h + x) | 0;
        return (h >>> 0).toString(16).padStart(64, '0');
      };
      const nowMs = Date.now();
      (window as any).__E2E_VERSIONS__ = {
        [path as string]: (versions as [string, number, string, string, boolean, string?][]).map(
          ([id, minutesAgo, source, markdown, pinned, label]) => {
            const b = new TextEncoder().encode(markdown);
            const ms = nowMs - minutesAgo * 60_000;
            return { id, sha256: hash(b), bytes: b.length, savedAt: new Date(ms).toISOString(), savedAtMs: ms, source, pinned, label, markdown };
          },
        ),
      };
    }
    (window as any).__E2E_PENDING_OPENS__ = [path];
  }, [PATH, DOC, ANNOTATIONS, settings, withVersions ? VERSIONS : null] as const);
  await page.goto('/');
  await expect(page.locator('h1:visible').first()).toBeVisible();
}

// [id, minutes ago, source, text, pinned, label]
const VERSIONS = [
  ['v3', 12, 'manual', DOC, false],
  ['v2', 95, 'autosave', EARLIER, false],
  ['v1', 60 * 26, 'manual', FIRST, true, 'First draft'],
];

async function menu(page: Page, item: RegExp) {
  await page.getByRole('button', { name: /menu/i }).click();
  await page.getByRole('menuitem', { name: item }).click();
}

// PNG keeps the dark UI crisp; the paper texture in reader mode is far
// smaller as JPEG.
const shot = (page: Page, name: string, jpeg = false) => page.screenshot(
  jpeg ? { path: `${OUT}/${name}.jpg`, type: 'jpeg', quality: 85 } : { path: `${OUT}/${name}.png` },
);

// The line numbers are small beside the text: their shots are cut to the
// part of the window that shows them, so they can be read in the README.
const PAGE_CLIP = { x: 142, y: 440, width: 828, height: 450 };
const cropped = (page: Page, name: string, clip: { x: number; y: number; width: number; height: number }) =>
  page.screenshot({ path: `${OUT}/${name}.png`, clip });

test.describe('README screenshots', () => {
  test.skip(() => !process.env.GENERATE_README_SHOTS, 'set GENERATE_README_SHOTS=1 to regenerate');

  test('read', async ({ page }) => {
    await open(page, { ...BASE, openInFocusMode: true, readerTheme: 'textured', hideAnnotationControls: true, marginaliaEnabled: false });
    await page.waitForTimeout(3400); // reader mode's "Press Esc" hint fades
    await shot(page, 'read', true);
  });

  test('annotate', async ({ page }) => {
    await open(page, BASE);
    await page.waitForTimeout(1200);
    await shot(page, 'annotate');
  });

  test('edit', async ({ page }) => {
    await open(page, { ...BASE, openInEditMode: true, hideAnnotationControls: true, marginaliaEnabled: false, openMode: 'tabs', tabPosition: 'left' });
    await page.waitForTimeout(1200);
    await shot(page, 'edit');
  });

  test('history', async ({ page }) => {
    await open(page, BASE, true);
    await menu(page, /^Version history/);
    await page.locator('.version-main').nth(0).click();
    await expect(page.getByRole('button', { name: 'Restore this version' })).toBeVisible();
    await page.waitForTimeout(600);
    await shot(page, 'history');
  });

  test('saving guide', async ({ page }) => {
    await open(page, BASE);
    await menu(page, /^How saving works…/);
    const dialog = page.getByRole('dialog', { name: 'Saving, versions & packages' });
    for (let i = 0; i < 5; i++) await dialog.getByRole('button', { name: 'Next' }).click();
    await expect(dialog.getByRole('heading', { level: 3 })).toHaveText('What is a .remd file?');
    await page.waitForTimeout(800);
    await shot(page, 'saving-guide');
  });

  test('line numbers around the cursor', async ({ page }) => {
    await open(page, { ...BASE, openInEditMode: true, hideAnnotationControls: true, marginaliaEnabled: false, editLineNumbers: 'cursor' });
    await page.locator('.editor-surface .ProseMirror li', { hasText: 'Stop at the end of each section' }).click();
    await page.keyboard.press('End');
    await expect(page.locator('.editor-surface .line-numbers .num.current')).toBeVisible();
    await page.waitForTimeout(800); // the numbers settle into their sizes
    await cropped(page, 'line-numbers', PAGE_CLIP);
  });

  test('line numbers always, in reading', async ({ page }) => {
    await open(page, { ...BASE, hideAnnotationControls: true, marginaliaEnabled: false, editLineNumbers: 'always' });
    await expect(page.locator('.text-frame .line-numbers .num').first()).toBeVisible();
    await page.waitForTimeout(800);
    await cropped(page, 'line-numbers-always', PAGE_CLIP);
  });

  test('line numbers settings', async ({ page }) => {
    await open(page, BASE);
    await page.getByRole('button', { name: 'Menu', exact: true }).click();
    await page.getByRole('menuitem', { name: /settings/i }).click();
    const win = page.getByRole('dialog', { name: 'Settings' });
    await win.getByRole('button', { name: 'Reading', exact: true }).click();
    const option = win.locator('#setting-edit-line-numbers');
    await option.scrollIntoViewIfNeeded();
    await option.evaluate((el) => el.closest('.option-card, [class*="card"]')?.scrollIntoView({ block: 'center' }));
    await page.waitForTimeout(800);
    const box = (await win.boundingBox())!;
    await cropped(page, 'line-numbers-settings', { x: box.x + 190, y: 420, width: box.width - 190, height: 325 });
  });

  test('commands', async ({ page }) => {
    await open(page, BASE);
    await page.keyboard.press('Control+p');
    await page.keyboard.type('save');
    await page.waitForTimeout(500);
    await shot(page, 'commands');
  });
});
