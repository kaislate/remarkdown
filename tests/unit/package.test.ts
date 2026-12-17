import { describe, it, expect, vi, beforeEach } from 'vitest';
import { get } from 'svelte/store';

vi.mock('../../src/lib/tauri-api', () => ({
  writeDocument: vi.fn(async () => 'sha'),
  checkPathsExist: vi.fn(async (ps: string[]) => ps.map(() => false)),
}));

vi.mock('../../src/lib/remd-api', () => ({
  chooseFolder: vi.fn(async () => null),
  exportPackage: vi.fn(),
  openPackageDialog: vi.fn(async () => null),
  saveFileDialog: vi.fn(async () => null),
  unpackPackage: vi.fn(),
}));

vi.mock('../../src/lib/open-files', () => ({
  openPaths: vi.fn(async () => 1),
  openViaDialog: vi.fn(),
}));

vi.mock('../../src/stores/recent', () => ({ recordRecent: vi.fn(async () => {}) }));

import {
  chooseFolder,
  exportPackage,
  saveFileDialog,
  unpackPackage,
} from '../../src/lib/remd-api';
import { addToast, clearToasts, toasts } from '../../src/stores/toasts';
import { resetSettings, updateSettings } from '../../src/stores/settings';
import { activeSession, resetSessionsForTests } from '../../src/stores/sessions';
import {
  exportCurrentDocument,
  isPackagePath,
  resolvePackage,
} from '../../src/lib/package';

function namedSession(path: string, draft = false) {
  const s = get(activeSession);
  s.isDraft = draft;
  s.doc.set({ path, dir: '/docs', sha256: 'sha', bytes: 1, markdown: '# T', html: '', plaintext: '', blocks: [], sidecarRaw: null });
  return s;
}

const IMPORT = {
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
  vi.mocked(unpackPackage).mockResolvedValue(IMPORT);
});

describe('.remd package paths', () => {
  it('recognises the extension in any case', () => {
    expect(isPackagePath('/x/notes.remd')).toBe(true);
    expect(isPackagePath('C:\\x\\NOTES.REMD')).toBe(true);
    expect(isPackagePath('/x/notes.md')).toBe(false);
  });
});

describe('resolvePackage', () => {
  it('Beside: unpacks next to the package', async () => {
    updateSettings({ remdOpenMode: 'beside' });
    const result = await resolvePackage('/docs/notes.remd');
    expect(unpackPackage).toHaveBeenCalledWith('/docs/notes.remd', 'beside', null);
    expect(result?.mainPath).toBe(IMPORT.mainPath);
    expect(get(toasts).some((t) => /Unpacked/.test(t.message))).toBe(true);
  });

  it('App data: uses cache mode and says when the package came from the cache', async () => {
    updateSettings({ remdOpenMode: 'cache' });
    vi.mocked(unpackPackage).mockResolvedValue({ ...IMPORT, fromCache: true });
    await resolvePackage('/docs/notes.remd');
    expect(unpackPackage).toHaveBeenCalledWith('/docs/notes.remd', 'cache', null);
    expect(get(toasts).some((t) => /package cache/.test(t.message))).toBe(true);
  });

  it('Ask where: asks for a folder and unpacks into it', async () => {
    updateSettings({ remdOpenMode: 'ask' });
    vi.mocked(chooseFolder).mockResolvedValue('/chosen');
    await resolvePackage('/docs/notes.remd');
    expect(unpackPackage).toHaveBeenCalledWith('/docs/notes.remd', 'folder', '/chosen');
  });

  it('Ask where: cancelling the folder picker unpacks nothing', async () => {
    updateSettings({ remdOpenMode: 'ask' });
    vi.mocked(chooseFolder).mockResolvedValue(null);
    const result = await resolvePackage('/docs/notes.remd');
    expect(result).toBeNull();
    expect(unpackPackage).not.toHaveBeenCalled();
  });
});

describe('exportCurrentDocument', () => {
  it('warns and does nothing with no document open', async () => {
    resetSessionsForTests();
    expect(await exportCurrentDocument()).toBeNull();
    expect(saveFileDialog).not.toHaveBeenCalled();
  });

  it('a new document (a draft) can be packed; the dialog starts outside the app folder', async () => {
    const s = namedSession('/appdata/drafts/Untitled.md', true);
    vi.mocked(saveFileDialog).mockResolvedValue('/docs/Untitled.remd');
    vi.mocked(exportPackage).mockResolvedValue({
      packagePath: '/docs/Untitled.remd', title: 'Untitled', main: 'Untitled.md', fileCount: 1,
      notes: 0, assets: 0, bytes: 10, sidecarIncluded: false, skipped: [],
    });
    expect(await exportCurrentDocument(s)).not.toBeNull();
    expect(vi.mocked(saveFileDialog).mock.calls[0][3]).toBeNull();
    expect(exportPackage).toHaveBeenCalledWith('/appdata/drafts/Untitled.md', '/docs/Untitled.remd');
    expect(s.isDraft).toBe(true);
  });

  it('asks for the destination, appends .remd, packs and reports the result', async () => {
    const s = namedSession('/docs/notes.md');
    vi.mocked(saveFileDialog).mockResolvedValue('/docs/share/notes');
    vi.mocked(exportPackage).mockResolvedValue({
      packagePath: '/docs/share/notes.remd',
      title: 'notes',
      main: 'notes.md',
      fileCount: 4,
      notes: 1,
      assets: 2,
      bytes: 4096,
      sidecarIncluded: true,
      skipped: [],
    });
    const result = await exportCurrentDocument(s);
    expect(saveFileDialog).toHaveBeenCalledWith('notes.remd', 'remd', 'remarkdown package', '/docs', { title: 'Export as package' });
    expect(exportPackage).toHaveBeenCalledWith('/docs/notes.md', '/docs/share/notes.remd');
    expect(result?.fileCount).toBe(4);
    expect(get(toasts).some((t) => /Packed/.test(t.message) && /4 files/.test(t.message))).toBe(true);
  });

  it('surfaces skipped linked files as a warning', async () => {
    const s = namedSession('/docs/notes.md');
    vi.mocked(saveFileDialog).mockResolvedValue('/docs/share/notes.remd');
    vi.mocked(exportPackage).mockResolvedValue({
      packagePath: '/docs/share/notes.remd',
      title: 'notes',
      main: 'notes.md',
      fileCount: 1,
      notes: 0,
      assets: 0,
      bytes: 10,
      sidecarIncluded: false,
      skipped: ['missing.png', 'huge.bin'],
    });
    await exportCurrentDocument(s);
    const warning = get(toasts).find((t) => t.kind === 'warning');
    expect(warning?.message).toMatch(/Left out 2 linked files/);
    expect(warning?.message).toContain('missing.png');
  });
});
