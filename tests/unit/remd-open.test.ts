import { describe, it, expect, vi, beforeEach } from 'vitest';
import { get } from 'svelte/store';

vi.mock('../../src/lib/tauri-api', () => ({
  takePendingOpens: vi.fn(async () => []),
  openDocumentWindow: vi.fn(async () => {}),
  openFileDialog: vi.fn(async () => null),
}));

vi.mock('../../src/lib/remd-api', () => ({
  unpackPackage: vi.fn(),
  chooseFolder: vi.fn(async () => null),
  exportPackage: vi.fn(),
  openPackageDialog: vi.fn(async () => null),
  saveFileDialog: vi.fn(async () => null),
}));

vi.mock('../../src/stores/recent', () => ({
  recordRecent: vi.fn(async () => {}),
}));

vi.mock('../../src/stores/doc', async () => {
  const { writable } = await import('svelte/store');
  return {
    doc: writable(null),
    loadIntoSession: vi.fn(async (session: import('../../src/stores/sessions').DocSession, path: string) => {
      session.doc.set({ path, dir: '/', sha256: path, bytes: 1, markdown: '', html: '', plaintext: '', blocks: [], sidecarRaw: null });
      return true;
    }),
  };
});

import { openPaths } from '../../src/lib/open-files';
import { unpackPackage, chooseFolder } from '../../src/lib/remd-api';
import { recordRecent } from '../../src/stores/recent';
import { resetSessionsForTests, sessions, activeSession } from '../../src/stores/sessions';
import { resetSettings, updateSettings } from '../../src/stores/settings';
import { clearToasts, toasts } from '../../src/stores/toasts';

const imported = {
  mainPath: '/docs/notes.remarkdown/notes.md',
  folder: '/docs/notes.remarkdown',
  title: 'notes',
  fileCount: 2,
  packagePath: '/docs/notes.remd',
  fromCache: false,
};

beforeEach(() => {
  resetSettings();
  resetSessionsForTests();
  clearToasts();
  vi.clearAllMocks();
  vi.mocked(unpackPackage).mockResolvedValue(imported);
});

describe('opening .remd packages through openPaths', () => {
  it('unpacks beside the package, then opens the main document as a normal tab', async () => {
    expect(await openPaths(['/docs/notes.remd'])).toBe(1);
    expect(unpackPackage).toHaveBeenCalledWith('/docs/notes.remd', 'beside', null);
    const active = get(activeSession);
    expect(get(active.doc)?.path).toBe(imported.mainPath);
    expect(recordRecent).toHaveBeenCalledWith(imported.mainPath);
    expect(get(sessions)).toHaveLength(1);
  });

  it('reports an unpack error as a toast and opens nothing', async () => {
    vi.mocked(unpackPackage).mockRejectedValue({ Io: 'not a package' });
    expect(await openPaths(['/docs/broken.remd'])).toBe(0);
    expect(get(get(activeSession).doc)).toBeNull();
    expect(get(toasts).some((t) => t.kind === 'error' && /not a package/.test(t.message))).toBe(true);
  });

  it('"Ask where" cancelled opens nothing and opens no tab', async () => {
    updateSettings({ remdOpenMode: 'ask' });
    vi.mocked(chooseFolder).mockResolvedValue(null);
    expect(await openPaths(['/docs/notes.remd'])).toBe(0);
    expect(unpackPackage).not.toHaveBeenCalled();
    expect(get(sessions)).toHaveLength(1);
    expect(get(get(activeSession).doc)).toBeNull();
  });
});
