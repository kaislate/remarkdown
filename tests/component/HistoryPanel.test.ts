import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/svelte';
import { writable, get } from 'svelte/store';

vi.mock('../../src/lib/remd-api', () => ({
  listVersions: vi.fn(),
  readVersion: vi.fn(),
  restoreVersion: vi.fn(async () => ({})),
  setVersionPinned: vi.fn(async (_p: string, id: string, pinned: boolean) => ({
    id,
    sha256: 'a'.repeat(64),
    bytes: 20,
    savedAt: new Date().toISOString(),
    savedAtMs: 1781560000000,
    source: 'autosave',
    pinned,
  })),
}));

vi.mock('../../src/stores/doc', async () => {
  const actual = await vi.importActual<typeof import('../../src/stores/doc')>('../../src/stores/doc');
  return {
    ...actual,
    doc: writable(null),
    loadIntoSession: vi.fn(async () => true),
  };
});

import { doc } from '../../src/stores/doc';
import { loadIntoSession } from '../../src/stores/doc';
import { listVersions, readVersion, restoreVersion, setVersionPinned } from '../../src/lib/remd-api';
import { historyOpen } from '../../src/stores/ui';
import { clearHistory } from '../../src/stores/history';
import { resetSessionsForTests, activeSession } from '../../src/stores/sessions';
import { formatClock } from '../../src/lib/history-format';
import type { Version } from '../../src/lib/remd-api';
import HistoryPanel from '../../src/components/HistoryPanel.svelte';

const now = Date.now();
const v2: Version = {
  id: '002',
  sha256: 'b'.repeat(64),
  bytes: 40,
  savedAt: new Date(now).toISOString(),
  savedAtMs: now,
  source: 'autosave',
  pinned: false,
};
const v1: Version = {
  id: '001',
  sha256: 'a'.repeat(64),
  bytes: 20,
  savedAt: new Date(now - 60_000).toISOString(),
  savedAtMs: now - 60_000,
  source: 'baseline',
  pinned: false,
};

const docState = {
  path: '/docs/a.md',
  dir: '/docs',
  sha256: 'sha',
  bytes: 40,
  markdown: 'old line\nnew line\n',
  html: '',
  plaintext: '',
  blocks: [],
  sidecarRaw: null,
};

beforeEach(() => {
  resetSessionsForTests();
  historyOpen.set(false);
  clearHistory();
  vi.clearAllMocks();
  doc.set(docState as never);
  vi.mocked(listVersions).mockResolvedValue([v2, v1]);
  vi.mocked(readVersion).mockImplementation(async (_path: string, id: string) => ({
    version: id === v2.id ? v2 : v1,
    markdown: id === v2.id ? 'old line\nnew line\n' : 'old line\n',
  }));
});

describe('HistoryPanel', () => {
  it('is disabled when there is no document (or the document is an unsaved draft)', async () => {
    doc.set(null);
    const { unmount } = render(HistoryPanel);
    expect(screen.getByRole('button', { name: 'Version history' })).toBeDisabled();
    unmount();
    get(activeSession).isDraft = true;
    doc.set(docState as never);
    render(HistoryPanel);
    expect(screen.getByRole('button', { name: 'Version history' })).toBeDisabled();
  });

  it('shows the timeline grouped by day with version titles, and pins a version', async () => {
    render(HistoryPanel);
    await fireEvent.click(screen.getByRole('button', { name: 'Version history' }));
    expect(await screen.findByText('Autosave')).toBeInTheDocument();
    expect(screen.getByText('First version')).toBeInTheDocument();
    expect(screen.getByText('Today')).toBeInTheDocument();
    expect(listVersions).toHaveBeenCalledWith('/docs/a.md');

    const pin = screen.getByRole('button', { name: `Pin version from ${formatClock(v2.savedAtMs)}` });
    await fireEvent.click(pin);
    await waitFor(() => expect(setVersionPinned).toHaveBeenCalledWith('/docs/a.md', v2.id, true));
    expect(await screen.findByText('Pinned')).toBeInTheDocument();
  });

  it('previews the changes a version made and restores it', async () => {
    render(HistoryPanel);
    await fireEvent.click(screen.getByRole('button', { name: 'Version history' }));
    fireEvent.click(await screen.findByText('Autosave'));
    const modal = await screen.findByRole('dialog', { name: 'Version preview' });
    expect(modal).toBeInTheDocument();
    expect(await screen.findByText('new line')).toBeInTheDocument();
    expect(readVersion).toHaveBeenCalledWith('/docs/a.md', v2.id);
    expect(readVersion).toHaveBeenCalledWith('/docs/a.md', v1.id);
    expect(screen.getByText('+1')).toBeInTheDocument();

    await fireEvent.click(screen.getByRole('button', { name: 'Restore this version' }));
    await waitFor(() => expect(restoreVersion).toHaveBeenCalledWith('/docs/a.md', v2.id));
    expect(loadIntoSession).toHaveBeenCalledWith(get(activeSession), '/docs/a.md', { force: true });
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Version preview' })).toBeNull());
  });

  it('the Text tab shows the whole version instead of the diff', async () => {
    render(HistoryPanel);
    await fireEvent.click(screen.getByRole('button', { name: 'Version history' }));
    fireEvent.click(await screen.findByText('Autosave'));
    await screen.findByRole('dialog', { name: 'Version preview' });
    await fireEvent.click(await screen.findByRole('tab', { name: 'Text' }));
    expect(document.querySelector('.version-text')?.textContent).toBe('old line\nnew line\n');
  });

  it('says when a document has no versions yet', async () => {
    vi.mocked(listVersions).mockResolvedValue([]);
    render(HistoryPanel);
    await fireEvent.click(screen.getByRole('button', { name: 'Version history' }));
    expect(await screen.findByText(/No versions yet/)).toBeInTheDocument();
  });
});
