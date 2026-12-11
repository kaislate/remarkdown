// Keeps memory bounded across many tabs.
//
// Every loaded tab keeps its markdown, its rendered HTML, its annotations,
// its undo history and a file watcher. A session restored from the last
// launch starts lazy (only its path), but once read it stays loaded for the
// rest of the run; with dozens of tabs that is a lot held for pages nobody
// is looking at. Past LOADED_TAB_LIMIT loaded tabs (the active one
// included), the least recently used ones go back to their lazy state:
// their tab stays in the bar and the file is read again the next time it is
// switched to (switching already waits for a lazy tab's load, so nothing
// flashes).
//
// Only tabs that are plainly idle are unloaded: never the active one, the
// one being switched to, one in edit mode, with a save in flight or a
// conflict to decide, or one whose file changed on disk meanwhile.

import { get } from 'svelte/store';
import { activeSession, sessions, type DocSession } from './sessions';
import { resetAnnotHistory } from './annots';
import { switchingTo } from './tabs';
import { flushSave, hasSaveFailed } from '../lib/save';
import { savesSettled } from '../lib/edit-save';

export const LOADED_TAB_LIMIT = 8;

const usedAt = new Map<string, number>();
let useCounter = 0;

// A tab was shown: it is the most recently used now.
export function touchSession(s: DocSession): void {
  usedAt.set(s.id, ++useCounter);
}

const lastUsed = (s: DocSession) => usedAt.get(s.id) ?? 0;

// Whether a tab must keep its document for now.
function pinned(s: DocSession, active: DocSession): boolean {
  return (
    s === active ||
    switchingTo() === s ||
    s.closed ||
    s.lazyPath !== null ||
    get(s.doc) === null ||
    get(s.editMode) ||
    s.watcherPaused ||
    s.editConflict !== null ||
    s.sidecarConflict !== null ||
    s.pendingDiskReload ||
    s.pendingPlace !== null ||
    // Its last save failed: the annotations are only in memory.
    hasSaveFailed(s)
  );
}

async function unload(s: DocSession): Promise<boolean> {
  // Its edit save and its annotations save may still be in flight: never
  // drop the document (or write an empty sidecar over it) first.
  await savesSettled(s);
  await flushSave();
  const path = get(s.doc)?.path;
  // It may have become the shown tab (or started editing) meanwhile.
  if (!path || pinned(s, get(activeSession))) return false;
  // From here on, nothing is awaited: once checked, the tab is cleared in
  // the same task, so it can't be switched to in between.
  const watcher = s.disposeWatcher;
  s.disposeWatcher = null;
  s.lazyPath = path;
  s.editedMarkdown = null;
  s.editorState = null;
  s.annots.set([]);
  // The undo steps hold the annotations of this tab: dropped with it.
  resetAnnotHistory(s);
  s.doc.set(null);
  usedAt.delete(s.id);
  // The watcher is dropped without waiting; an event it still fires finds
  // no document and does nothing.
  if (watcher) void watcher().catch(() => {});
  return true;
}

// Unloads the least recently used tabs past the limit. Cheap when under it.
let running: Promise<void> | null = null;
export function unloadOldTabs(limit = LOADED_TAB_LIMIT): Promise<void> {
  if (running) return running;
  // Promise.resolve().then: the body starts after `running` is set. Started
  // directly, a no-op call's finally would clear `running` before this line
  // stored its settled promise, and the slot would never run again.
  running = Promise.resolve().then(async () => {
    try {
      for (;;) {
        const active = get(activeSession);
        const loaded = get(sessions).filter((s) => !pinned(s, active));
        // The active tab is one of the loaded ones.
        if (loaded.length <= limit - 1) return;
        const oldest = loaded.reduce((a, b) => (lastUsed(a) <= lastUsed(b) ? a : b));
        if (!(await unload(oldest))) return;
      }
    } finally {
      running = null;
    }
  });
  return running;
}

// Marks the active tab used, and unloads the others past the limit after
// each switch. The first emit (the tab shown when this is installed) only
// marks: the restored tabs may still be loading in the background, and
// dropping one then would only make the restore read it again.
export function installTabEviction(): () => void {
  let first = true;
  const unsub = activeSession.subscribe((s) => {
    touchSession(s);
    if (first) {
      first = false;
      return;
    }
    void unloadOldTabs();
  });
  return unsub;
}

export function resetTabEvictionForTests(): void {
  usedAt.clear();
  useCounter = 0;
  running = null;
}
