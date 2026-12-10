import { describe, it, expect, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/svelte';
import { get } from 'svelte/store';
import WhatsNew from '../../src/components/WhatsNew.svelte';
import { activeModal, openModal } from '../../src/stores/modals';
import { settings, resetSettings } from '../../src/stores/settings';
import { WHATS_NEW_VERSION, WHATS_NEW_PAGES } from '../../src/lib/whats-new';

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

  // A page may carry an action (a switch, a button that opens a tool). The
  // 0.9.2 pages have none, so there is nothing to press here; a future
  // release that adds one adds its test with it.
});
