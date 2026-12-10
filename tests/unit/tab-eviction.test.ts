// Past a handful of loaded tabs, the least recently used ones go back to
// lazy: their memory and watcher are dropped, their tab stays, and the file
// is read again when switched to. Only plainly idle tabs go.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { get } from 'svelte/store';

vi.mock('../../src/lib/save', () => ({
  flushSave: vi.fn().mockResolvedValue(undefined),
  hasSaveFailed: vi.fn().mockReturnValue(false),
}));
vi.mock('../../src/lib/edit-save', () => ({
  savesSettled: vi.fn().mockResolvedValue(undefined),
  askAboutConflict: vi.fn(),
}));

import { sessions, activeSession, createSession, resetSessionsForTests, type DocSession } from '../../src/stores/sessions';
import {
  installTabEviction,
  resetTabEvictionForTests,
  touchSession,
  unloadOldTabs,
} from '../../src/stores/tab-eviction';
import { flushSave, hasSaveFailed } from '../../src/lib/save';

function loaded(path: string): DocSession {
  const s = createSession();
  s.doc.set({
    path,
    dir: '/',
    sha256: path,
    bytes: 1,
    markdown: '# x',
    html: '<p>x</p>',
    blocks: ['p:1'],
    sidecarRaw: null,
  });
  s.annots.set([{ id: 'a' } as never]);
  s.disposeWatcher = vi.fn().mockResolvedValue(undefined);
  return s;
}

// `count` loaded tabs, in list order, with the last one active.
function arrange(count: number): DocSession[] {
  const list = Array.from({ length: count }, (_, i) => loaded(`/doc/${i}.md`));
  sessions.set(list);
  activeSession.set(list[count - 1]);
  list.forEach((s) => touchSession(s));
  return list;
}

beforeEach(() => {
  resetSessionsForTests();
  resetTabEvictionForTests();
  vi.clearAllMocks();
});

describe('unloadOldTabs', () => {
  it('unloads the least recently used tab past the limit, keeping its place', async () => {
    const list = arrange(4);
    const watcher = vi.fn().mockResolvedValue(undefined);
    list[0].disposeWatcher = watcher;
    await unloadOldTabs(3);
    expect(get(list[0].doc)).toBeNull();
    expect(list[0].lazyPath).toBe('/doc/0.md');
    expect(get(list[0].annots)).toEqual([]);
    expect(watcher).toHaveBeenCalled();
    // The active tab and the more recent ones stay.
    for (const s of list.slice(1)) expect(get(s.doc)).not.toBeNull();
    // Its tab is still in the bar, ready to be read again.
    expect(get(sessions)).toContain(list[0]);
  });

  it('never unloads the active tab, even the least recently used one', async () => {
    const list = arrange(3);
    resetTabEvictionForTests(); // forget the ages arrange() set
    touchSession(list[2]); // active, and now the oldest
    touchSession(list[0]);
    touchSession(list[1]);
    await unloadOldTabs(2);
    expect(get(list[2].doc)).not.toBeNull();
    expect(get(list[0].doc)).toBeNull();
  });

  it('does nothing while the loaded tabs fit', async () => {
    const list = arrange(5);
    await unloadOldTabs(8);
    for (const s of list) expect(get(s.doc)).not.toBeNull();
  });

  it('keeps a tab being edited, with a change conflict, or with a place to go to', async () => {
    const list = arrange(6);
    list[0].editMode.set(true);
    list[1].editConflict = { path: '/doc/1.md', markdown: 'mine' };
    list[2].pendingPlace = { kind: 'lines', start: 1, end: 2 };
    await unloadOldTabs(2);
    for (const s of list.slice(0, 3)) expect(get(s.doc)).not.toBeNull();
    // The next idle one went instead.
    expect(get(list[3].doc)).toBeNull();
  });

  it('keeps a tab whose file changed on disk while it was in the background', async () => {
    const list = arrange(5);
    list[0].pendingDiskReload = true;
    await unloadOldTabs(3);
    expect(get(list[0].doc)).not.toBeNull();
    expect(get(list[1].doc)).toBeNull();
  });

  it('flushes a pending annotations save before dropping the document', async () => {
    arrange(2);
    await unloadOldTabs(1);
    expect(flushSave).toHaveBeenCalled();
  });

  it('keeps a tab whose last save failed: its annotations are only in memory', async () => {
    const list = arrange(4);
    vi.mocked(hasSaveFailed).mockImplementation((s) => s === list[0]);
    await unloadOldTabs(2);
    expect(get(list[0].doc)).not.toBeNull();
    expect(get(list[1].doc)).toBeNull();
  });

  it('keeps working after a call that had nothing to do', async () => {
    const list = arrange(3);
    await unloadOldTabs(8); // no-op: must not settle the shared slot forever
    const extra = loaded('/doc/extra.md');
    touchSession(extra); // newest, so list[0] is the one to go
    sessions.set([...list, extra]);
    await unloadOldTabs(3);
    expect(get(list[0].doc)).toBeNull();
  });

  it('runs once at a time', async () => {
    const list = arrange(6);
    await Promise.all([unloadOldTabs(3), unloadOldTabs(3)]);
    const left = list.filter((s) => get(s.doc) !== null);
    expect(left.length).toBe(3);
  });
});

describe('installTabEviction', () => {
  it('marks the first tab but does not evict until a switch', async () => {
    const list = arrange(10);
    const dispose = installTabEviction();
    expect(list.every((s) => get(s.doc) !== null)).toBe(true);
    activeSession.set(list[0]);
    // 8 is the default limit: 10 loaded drops to 8.
    await vi.waitFor(() => {
      expect(list.filter((s) => get(s.doc) !== null).length).toBe(8);
    });
    expect(get(list[0].doc)).not.toBeNull();
    dispose();
  });
});
