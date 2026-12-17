import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { get } from 'svelte/store';

vi.mock('../../src/lib/tauri-api', () => ({
  writeSidecar: vi.fn().mockResolvedValue(undefined),
  backupCorruptSidecar: vi.fn(),
}));

import { writeSidecar, backupCorruptSidecar } from '../../src/lib/tauri-api';
import { annots } from '../../src/stores/annots';
import { doc } from '../../src/stores/doc';
import { installSaveWatcher, flushSave, SAVE_DEBOUNCE_MS, persistentSaveError, copyAnnotationsTo } from '../../src/lib/save';
import { activeSession } from '../../src/stores/sessions';

describe('save', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.mocked(writeSidecar).mockReset().mockResolvedValue(undefined);
    annots.set([]);
    doc.set(null);
  });

  afterEach(() => { vi.useRealTimers(); });

  it('does not save when no doc is loaded', async () => {
    const dispose = installSaveWatcher();
    annots.set([{
      id: '01A', type: 'highlight', color: '#ffd25a',
      anchor: { text: 'x', prefix: '', suffix: '', blockHint: 'p:1' },
      createdAt: 'now', updatedAt: 'now',
    }]);
    await vi.advanceTimersByTimeAsync(SAVE_DEBOUNCE_MS + 50);
    expect(writeSidecar).not.toHaveBeenCalled();
    dispose();
  });

  it('saves after debounce when annots change with a loaded doc', async () => {
    doc.set({
      path: '/tmp/a.md', dir: '/tmp', sha256: 'abc', bytes: 1, markdown: '',
      html: '', plaintext: '', blocks: [], sidecarRaw: null,
    });
    const dispose = installSaveWatcher();
    annots.set([{
      id: '01A', type: 'highlight', color: '#ffd25a',
      anchor: { text: 'x', prefix: '', suffix: '', blockHint: 'p:1' },
      createdAt: 'now', updatedAt: 'now',
    }]);
    await vi.advanceTimersByTimeAsync(SAVE_DEBOUNCE_MS + 10);
    expect(writeSidecar).toHaveBeenCalledTimes(1);
    const [mdPath, json] = vi.mocked(writeSidecar).mock.calls[0];
    expect(mdPath).toBe('/tmp/a.md');
    expect(JSON.parse(json).annotations).toHaveLength(1);
    dispose();
  });

  // Sidecars get committed and shared; the full path would give away the
  // user's account name and folders. Nothing reads document.path back.
  for (const [path, name] of [
    ['/home/someone/clients/acme/README.md', 'README.md'],
    ['C:\\Users\\someone\\Documents\\notes.md', 'notes.md'],
  ]) {
    it(`records only the file name of ${path}`, async () => {
      doc.set({
        path, dir: '', sha256: 'abc', bytes: 1, markdown: '',
        html: '', plaintext: '', blocks: [], sidecarRaw: null,
      });
      const dispose = installSaveWatcher();
      annots.set([{
        id: '01A', type: 'highlight', color: '#ffd25a',
        anchor: { text: 'x', prefix: '', suffix: '', blockHint: 'p:1' },
        createdAt: 'now', updatedAt: 'now',
      }]);
      await flushSave();
      const [mdPath, json] = vi.mocked(writeSidecar).mock.calls[0];
      expect(mdPath).toBe(path);
      expect(json).not.toContain('someone');
      const written = JSON.parse(json);
      expect(written.document).toEqual({ path: name, sha256: 'abc', lastSeenBytes: 1 });
      expect(written._comment).toBe(`remarkdown annotations for: ${name}`);
      dispose();
    });
  }

  it('collapses rapid changes into a single debounced write', async () => {
    doc.set({
      path: '/tmp/a.md', dir: '/tmp', sha256: 'abc', bytes: 1, markdown: '',
      html: '', plaintext: '', blocks: [], sidecarRaw: null,
    });
    const dispose = installSaveWatcher();
    const mk = (id: string) => ({
      id, type: 'highlight' as const, color: '#ffd25a',
      anchor: { text: 'x', prefix: '', suffix: '', blockHint: 'p:1' },
      createdAt: 'now', updatedAt: 'now',
    });
    annots.set([mk('01A')]);
    await vi.advanceTimersByTimeAsync(100);
    annots.set([mk('01A'), mk('01B')]);
    await vi.advanceTimersByTimeAsync(100);
    annots.set([mk('01A'), mk('01B'), mk('01C')]);
    await vi.advanceTimersByTimeAsync(SAVE_DEBOUNCE_MS + 50);
    expect(writeSidecar).toHaveBeenCalledTimes(1);
    dispose();
  });

  it('flushSave forces an immediate write and cancels the pending timer', async () => {
    doc.set({
      path: '/tmp/a.md', dir: '/tmp', sha256: 'abc', bytes: 1, markdown: '',
      html: '', plaintext: '', blocks: [], sidecarRaw: null,
    });
    const dispose = installSaveWatcher();
    annots.set([{
      id: '01A', type: 'highlight', color: '#ffd25a',
      anchor: { text: 'x', prefix: '', suffix: '', blockHint: 'p:1' },
      createdAt: 'now', updatedAt: 'now',
    }]);
    await flushSave();
    expect(writeSidecar).toHaveBeenCalledTimes(1);
    // advance past the debounce — no further writes should fire.
    await vi.advanceTimersByTimeAsync(SAVE_DEBOUNCE_MS + 50);
    expect(writeSidecar).toHaveBeenCalledTimes(1);
    dispose();
  });
});

describe('save retry behavior', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.mocked(writeSidecar).mockReset().mockResolvedValue(undefined);
    annots.set([]);
    doc.set(null);
  });

  afterEach(() => { vi.useRealTimers(); });

  it('retries up to 3 times on write failure', async () => {
    doc.set({
      path: '/tmp/a.md', dir: '/tmp', sha256: 'abc', bytes: 1, markdown: '',
      html: '', plaintext: '', blocks: [], sidecarRaw: null,
    });
    vi.mocked(writeSidecar).mockRejectedValue(new Error('denied'));
    const dispose = installSaveWatcher();
    annots.set([{
      id: '01A', type: 'highlight', color: '#ffd25a',
      anchor: { text: 'x', prefix: '', suffix: '', blockHint: 'p:1' },
      createdAt: 'now', updatedAt: 'now',
    }]);
    await vi.advanceTimersByTimeAsync(SAVE_DEBOUNCE_MS + 10);
    // Retries are 100ms, 400ms, 1600ms — total ~2100ms after first failure.
    await vi.advanceTimersByTimeAsync(3000);
    expect(writeSidecar).toHaveBeenCalledTimes(4); // 1 initial + 3 retries
    dispose();
  });

  it('sets persistentSaveError after exhausting retries', async () => {
    const { persistentSaveError } = await import('../../src/lib/save');
    doc.set({
      path: '/tmp/a.md', dir: '/tmp', sha256: 'abc', bytes: 1, markdown: '',
      html: '', plaintext: '', blocks: [], sidecarRaw: null,
    });
    vi.mocked(writeSidecar).mockRejectedValue(new Error('denied'));
    const dispose = installSaveWatcher();
    annots.set([{
      id: '01A', type: 'highlight', color: '#ffd25a',
      anchor: { text: 'x', prefix: '', suffix: '', blockHint: 'p:1' },
      createdAt: 'now', updatedAt: 'now',
    }]);
    await vi.advanceTimersByTimeAsync(SAVE_DEBOUNCE_MS + 3100);
    expect(get(persistentSaveError)).toMatch(/denied/);
    dispose();
  });

  it('clears persistentSaveError on a successful save', async () => {
    const { persistentSaveError } = await import('../../src/lib/save');
    doc.set({
      path: '/tmp/a.md', dir: '/tmp', sha256: 'abc', bytes: 1, markdown: '',
      html: '', plaintext: '', blocks: [], sidecarRaw: null,
    });
    persistentSaveError.set('stale');
    vi.mocked(writeSidecar).mockResolvedValue(undefined);
    const dispose = installSaveWatcher();
    annots.set([{
      id: '01A', type: 'highlight', color: '#ffd25a',
      anchor: { text: 'x', prefix: '', suffix: '', blockHint: 'p:1' },
      createdAt: 'now', updatedAt: 'now',
    }]);
    await vi.advanceTimersByTimeAsync(SAVE_DEBOUNCE_MS + 50);
    expect(get(persistentSaveError)).toBeNull();
    dispose();
  });
});

describe('save size warning', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.mocked(writeSidecar).mockReset().mockResolvedValue(undefined);
    annots.set([]);
    doc.set(null);
  });

  afterEach(() => { vi.useRealTimers(); });

  it('emits a warning toast when serialized JSON exceeds 2 MB', async () => {
    const { toasts, clearToasts } = await import('../../src/stores/toasts');
    clearToasts();
    doc.set({
      path: '/tmp/a.md', dir: '/tmp', sha256: 'abc', bytes: 1, markdown: '',
      html: '', plaintext: '', blocks: [], sidecarRaw: null,
    });
    vi.mocked(writeSidecar).mockResolvedValue(undefined);

    // Create a huge annotations list to exceed 2MB when serialized.
    const big: any[] = [];
    const bigText = 'x'.repeat(500);
    for (let i = 0; i < 5000; i++) {
      big.push({
        id: `01_${i.toString().padStart(20, '0')}`,
        type: 'highlight', color: '#ffd25a',
        anchor: { text: bigText, prefix: bigText, suffix: bigText, blockHint: 'p:1' },
        createdAt: 'now', updatedAt: 'now',
      });
    }
    const dispose = installSaveWatcher();
    annots.set(big);
    await vi.advanceTimersByTimeAsync(SAVE_DEBOUNCE_MS + 50);
    const warnings = get(toasts).filter((t) => t.kind === 'warning');
    expect(warnings.length).toBeGreaterThan(0);
    expect(warnings[0].message).toMatch(/large/i);
    dispose();
  });
});

// A sidecar that wasn't loaded (malformed, too large, unreadable) leaves the
// tab with no annotations. Saving that would write an empty file over the
// user's annotations without them ever choosing to.
describe('a sidecar that was not loaded', () => {
  const highlight = {
    id: '01A', type: 'highlight' as const, color: '#ffd25a',
    anchor: { text: 'x', prefix: '', suffix: '', blockHint: 'p:1' },
    createdAt: 'now', updatedAt: 'now',
  };

  beforeEach(() => {
    vi.useFakeTimers();
    vi.mocked(writeSidecar).mockReset().mockResolvedValue(undefined);
    vi.mocked(backupCorruptSidecar).mockReset().mockResolvedValue('/tmp/a.md.remarkdown.json.corrupt-1');
    persistentSaveError.set(null);
    annots.set([]);
    doc.set({
      path: '/tmp/a.md', dir: '/tmp', sha256: 'abc', bytes: 1, markdown: '',
      html: '', plaintext: '', blocks: [], sidecarRaw: null,
    });
    get(activeSession).sidecarRefused = true;
  });

  afterEach(() => {
    get(activeSession).sidecarRefused = false;
    vi.useRealTimers();
  });

  it('is not written over while nothing has been annotated', async () => {
    const dispose = installSaveWatcher();
    annots.set([]); // what loading the document does
    await vi.advanceTimersByTimeAsync(SAVE_DEBOUNCE_MS + 50);
    await flushSave();
    expect(writeSidecar).not.toHaveBeenCalled();
    expect(backupCorruptSidecar).not.toHaveBeenCalled();
    dispose();
  });

  it('is backed up before the first real annotation is saved', async () => {
    const dispose = installSaveWatcher();
    annots.set([highlight]);
    await vi.advanceTimersByTimeAsync(SAVE_DEBOUNCE_MS + 50);
    expect(backupCorruptSidecar).toHaveBeenCalledWith('/tmp/a.md');
    expect(writeSidecar).toHaveBeenCalledTimes(1);
    expect(vi.mocked(backupCorruptSidecar).mock.invocationCallOrder[0])
      .toBeLessThan(vi.mocked(writeSidecar).mock.invocationCallOrder[0]);
    expect(get(activeSession).sidecarRefused).toBe(false);
    dispose();
  });

  it('is not written over when it could not be backed up', async () => {
    vi.mocked(backupCorruptSidecar).mockRejectedValue(new Error('denied'));
    const dispose = installSaveWatcher();
    annots.set([highlight]);
    await vi.advanceTimersByTimeAsync(SAVE_DEBOUNCE_MS + 50);
    expect(writeSidecar).not.toHaveBeenCalled();
    expect(get(persistentSaveError)).toMatch(/denied/);
    expect(get(activeSession).sidecarRefused).toBe(true);
    dispose();
  });

  // The user moved or deleted the broken file themselves after the modal.
  it('is simply written once the file is gone, now and on later saves', async () => {
    vi.mocked(backupCorruptSidecar).mockResolvedValue(null);
    const dispose = installSaveWatcher();
    annots.set([highlight]);
    await vi.advanceTimersByTimeAsync(SAVE_DEBOUNCE_MS + 50);
    expect(writeSidecar).toHaveBeenCalledTimes(1);
    expect(get(persistentSaveError)).toBeNull();
    expect(get(activeSession).sidecarRefused).toBe(false);

    annots.set([highlight, { ...highlight, id: '01B' }]);
    await vi.advanceTimersByTimeAsync(SAVE_DEBOUNCE_MS + 50);
    expect(writeSidecar).toHaveBeenCalledTimes(2);
    expect(backupCorruptSidecar).toHaveBeenCalledTimes(1);
    dispose();
  });
});

describe('copyAnnotationsTo (Save As)', () => {
  beforeEach(() => {
    vi.mocked(writeSidecar).mockReset().mockResolvedValue(undefined);
    annots.set([]);
  });

  it('writes nothing when the tab has no annotations', async () => {
    await copyAnnotationsTo(get(activeSession), '/notes/new.md', 'sha', 3);
    expect(writeSidecar).not.toHaveBeenCalled();
  });

  it('writes the annotations beside the new file, named for it, never over an existing one', async () => {
    annots.set([{
      id: '01A', type: 'highlight', color: '#ffd25a',
      anchor: { text: 'x', prefix: '', suffix: '', blockHint: 'p:1' },
      createdAt: 'now', updatedAt: 'now',
    }]);
    await copyAnnotationsTo(get(activeSession), 'C:\\notes\\new.md', 'sha', 3);
    expect(writeSidecar).toHaveBeenCalledTimes(1);
    const [path, json, expected] = vi.mocked(writeSidecar).mock.calls[0];
    expect(path).toBe('C:\\notes\\new.md');
    expect(expected).toBe('absent');
    const parsed = JSON.parse(json);
    expect(parsed.document).toMatchObject({ path: 'new.md', sha256: 'sha', lastSeenBytes: 3 });
    expect(parsed.annotations.map((a: { id: string }) => a.id)).toEqual(['01A']);
  });
});
