import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/svelte';

vi.mock('../../src/lib/tauri-api', () => ({
  readDocument: vi.fn(async () => ({ markdown: '' })),
  takePendingOpens: vi.fn(async () => []),
  openDocumentWindow: vi.fn(async () => {}),
  openFileDialog: vi.fn(async () => null),
  writeDocument: vi.fn(async () => ''),
  checkPathsExist: vi.fn(async (ps: string[]) => ps.map(() => false)),
  loadSettingsJson: vi.fn(async () => null),
  saveSettingsJson: vi.fn(async () => {}),
  windowLabel: vi.fn(() => 'main'),
}));

import { commandPaletteOpen } from '../../src/stores/ui';
import { resetSettings } from '../../src/stores/settings';
import { closeModal } from '../../src/stores/modals';
import { resetSessionsForTests } from '../../src/stores/sessions';
import CommandPalette from '../../src/components/CommandPalette.svelte';

beforeEach(() => {
  commandPaletteOpen.set(false);
  resetSettings();
  closeModal();
  resetSessionsForTests();
});

describe('CommandPalette', () => {
  it('Ctrl+P opens and closes the command palette', async () => {
    render(CommandPalette);
    expect(screen.queryByRole('dialog', { name: 'Command palette' })).toBeNull();
    await fireEvent.keyDown(window, { key: 'p', ctrlKey: true });
    expect(screen.getByRole('dialog', { name: 'Command palette' })).toBeInTheDocument();
    await fireEvent.keyDown(window, { key: 'p', ctrlKey: true });
    expect(screen.queryByRole('dialog', { name: 'Command palette' })).toBeNull();
  });

  it('opens when the menu sets the store (Commands… Ctrl+P)', async () => {
    commandPaletteOpen.set(true);
    render(CommandPalette);
    expect(await screen.findByRole('dialog', { name: 'Command palette' })).toBeInTheDocument();
  });

  it('offers New document, Save, Save as, history and packages', async () => {
    commandPaletteOpen.set(true);
    render(CommandPalette);
    await screen.findByRole('dialog', { name: 'Command palette' });
    for (const name of ['New document', 'Save', 'Save as…', 'Version history', 'Open a package…', 'Export as package…']) {
      expect(screen.getByText(name)).toBeInTheDocument();
    }
    expect(screen.getByText('Ctrl+S')).toBeInTheDocument();
    expect(screen.getByText('Ctrl+Shift+S')).toBeInTheDocument();
  });

  it('runs Version history from the palette', async () => {
    commandPaletteOpen.set(true);
    const { historyOpen } = await import('../../src/stores/ui');
    historyOpen.set(false);
    render(CommandPalette);
    await screen.findByRole('dialog', { name: 'Command palette' });
    await fireEvent.click(screen.getByText('Version history'));
    expect(historyOpen).toBeDefined();
    const { get } = await import('svelte/store');
    expect(get(historyOpen)).toBe(true);
    expect(get(commandPaletteOpen)).toBe(false);
  });
});
