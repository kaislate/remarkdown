import { describe, it, expect, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/svelte';
import { get } from 'svelte/store';
import WhatsNew from '../../src/components/WhatsNew.svelte';
import { activeModal, openModal } from '../../src/stores/modals';
import { settings, resetSettings } from '../../src/stores/settings';
import { WHATS_NEW_VERSION, WHATS_NEW_PAGES } from '../../src/lib/whats-new';
import { savingGuidePages, SAVING_GUIDE_TITLE } from '../../src/lib/guides';
import { historyOpen } from '../../src/stores/ui';

beforeEach(() => {
  resetSettings();
  activeModal.set(null);
});

function show() {
  render(WhatsNew);
  openModal({ kind: 'whats-new' });
}

const dialog = () => screen.getByRole('dialog', { name: `What's new in remarkdown ${WHATS_NEW_VERSION}` });

describe("What's new", () => {
  it('only shows when asked for', async () => {
    render(WhatsNew);
    expect(screen.queryByRole('dialog')).toBeNull();
    openModal({ kind: 'whats-new' });
    await Promise.resolve();
    expect(dialog()).toBeInTheDocument();
  });

  it('walks through the pages with Next and Back', async () => {
    show();
    await Promise.resolve();
    expect(screen.getByRole('heading', { level: 3 }).textContent).toBe(WHATS_NEW_PAGES[0].title);
    await fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    expect(screen.getByRole('heading', { level: 3 }).textContent).toBe(WHATS_NEW_PAGES[1].title);
    await fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    expect(screen.getByRole('heading', { level: 3 }).textContent).toBe(WHATS_NEW_PAGES[0].title);
  });

  it('Got it on the last page closes it, and it counts as seen', async () => {
    show();
    await Promise.resolve();
    for (let i = 1; i < WHATS_NEW_PAGES.length; i++) await fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    await fireEvent.click(screen.getByRole('button', { name: 'Got it' }));
    expect(get(activeModal)).toBeNull();
    expect(get(settings).whatsNewSeen).toBe(WHATS_NEW_VERSION);
  });

  it('closing it early counts as seen too', async () => {
    show();
    await Promise.resolve();
    await fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(get(activeModal)).toBeNull();
    expect(get(settings).whatsNewSeen).toBe(WHATS_NEW_VERSION);
  });

  it('the line number pages change the settings there and then', async () => {
    show();
    await Promise.resolve();
    const modes = screen.getByRole('radiogroup', { name: 'Line numbers while editing' });
    expect(modes.querySelector('[aria-checked="true"]')?.textContent).toBe('Around the cursor');
    await fireEvent.click(screen.getByRole('radio', { name: 'Always' }));
    expect(get(settings).editLineNumbers).toBe('always');

    await fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    await fireEvent.click(screen.getByRole('radio', { name: 'Right' }));
    expect(get(settings).lineNumbersSide).toBe('right');
    expect(screen.getByRole('radio', { name: 'Right' })).toHaveAttribute('aria-checked', 'true');
  });
});

describe('Saving, versions & packages guide', () => {
  const guide = () => screen.getByRole('dialog', { name: SAVING_GUIDE_TITLE });

  it('walks through every page, and closing it does not mark What is new as seen', async () => {
    render(WhatsNew);
    openModal({ kind: 'saving-guide' });
    await Promise.resolve();
    expect(guide()).toBeInTheDocument();
    const pages = savingGuidePages();
    expect(pages.map((p) => p.id)).toEqual(['new', 'save', 'autosave', 'recover', 'history', 'remd']);
    for (let i = 0; i < pages.length; i++) {
      expect(screen.getByRole('heading', { level: 3 }).textContent).toBe(pages[i].title);
      if (i < pages.length - 1) await fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    }
    const seen = get(settings).whatsNewSeen;
    await fireEvent.click(screen.getByRole('button', { name: 'Got it' }));
    expect(get(activeModal)).toBeNull();
    expect(get(settings).whatsNewSeen).toBe(seen);
  });

  it('its try-it buttons close the guide and do the thing', async () => {
    historyOpen.set(false);
    render(WhatsNew);
    openModal({ kind: 'saving-guide' });
    await Promise.resolve();
    for (let i = 0; i < 4; i++) await fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    await fireEvent.click(screen.getByRole('button', { name: 'Open Version history' }));
    expect(get(activeModal)).toBeNull();
    expect(get(historyOpen)).toBe(true);
  });

  it('the autosave switch changes the setting', async () => {
    render(WhatsNew);
    openModal({ kind: 'saving-guide' });
    await Promise.resolve();
    await fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    await fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    const before = get(settings).autosaveEdits;
    await fireEvent.click(screen.getByRole('switch', { name: 'Save edits automatically' }));
    expect(get(settings).autosaveEdits).toBe(!before);
  });
});
