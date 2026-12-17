// Remembers which tabs were open so the next launch can reopen them
// ("Reopen tabs from last session", tabs mode only). Stored in
// session.json next to settings.json. Only the main window writes it —
// windows opened in new-window mode are single-document and transient.
//
// Exact scroll offsets aren't stored: reading progress already persists a
// per-file scroll ratio, which restoreScroll() uses for tabs that haven't
// been viewed yet this run.

import { get } from 'svelte/store';
import { activeSession, createSession, sessionPath, sessions, type DocSession } from './sessions';
import { activateSession, ensureSessionLoaded, restoringTab, samePath, shownTab, switchesSettled } from './tabs';
import { settings } from './settings';
import { checkSavedTabs, loadSessionJson, saveSessionJson, windowLabel, type SavedTabCheck } from '../lib/tauri-api';
import { reportOpenError } from './doc';
import { runOpenExclusive } from '../lib/open-files';
import { unloadOldTabs } from './tab-eviction';

const SCHEMA_VERSION = 1;
const SAVE_DEBOUNCE_MS = 300;

export interface SavedSession {
  tabs: string[];
  active: number;
  // Tab colours by path (only set ones; absent in older files).
  colors?: Record<string, string>;
}

export function serializeSession(tabs: string[], active: number, colors?: Record<string, string>): string {
  const saved: Record<string, unknown> = { schemaVersion: SCHEMA_VERSION, tabs, active };
  if (colors && Object.keys(colors).length > 0) saved.colors = colors;
  return JSON.stringify(saved);
}

export function parseSession(raw: string | null): SavedSession | null {
  if (!raw) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== 'object') return null;
  const p = parsed as { schemaVersion?: unknown; tabs?: unknown; active?: unknown; colors?: unknown };
  if (p.schemaVersion !== SCHEMA_VERSION) return null;
  if (!Array.isArray(p.tabs) || !p.tabs.every((t) => typeof t === 'string')) return null;
  const tabs = p.tabs as string[];
  const rawActive = typeof p.active === 'number' && Number.isInteger(p.active) ? p.active : 0;
  const active = rawActive >= 0 && rawActive < tabs.length ? rawActive : 0;
  // A colour is a convenience: a bad one is dropped, not a reason to
  // restore nothing.
  const colors: Record<string, string> = {};
  if (p.colors && typeof p.colors === 'object') {
    for (const [path, color] of Object.entries(p.colors as Record<string, unknown>)) {
      // Only a real CSS hex colour (3, 6 or 8 digits): the value goes into a
      // style attribute.
      if (typeof color === 'string' && /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/.test(color)) {
        colors[path] = color;
      }
    }
  }
  // Only when there are some: an older file (or none) reads as it always did.
  return Object.keys(colors).length > 0 ? { tabs, active, colors } : { tabs, active };
}

// Reopen the saved tabs. Files that no longer exist are skipped silently,
// ones that can't be read with an error toast; restored tabs are not pushed
// into recents (the user didn't just open them). Runs in the open queue so a
// double-click arriving meanwhile waits its turn.
//
// Startup shows one document as soon as it can, so this only puts the saved
// tabs in the tab bar; none is read yet. The empty start tab stays active,
// placed right after the saved active tab: a file the user double-clicked
// (or the welcome document) loads into it there, which is where it has
// always opened. finishSessionRestore() then shows the saved active tab if
// nothing else was opened, and loadRestoredTabsInBackground() reads the rest
// once that document is on screen.
let startTab: DocSession | null = null;
let savedActiveTab: DocSession | null = null;

export function restoreSavedTabs(): Promise<void> {
  return runOpenExclusive(restoreSavedTabsNow);
}

async function restoreSavedTabsNow(): Promise<void> {
  let saved: SavedSession | null = null;
  try {
    saved = parseSession(await loadSessionJson());
  } catch {
    return;
  }
  if (!saved || saved.tabs.length === 0) return;

  // Files that are gone are left out quietly; ones that are there but can't
  // be read are left out too, saying why, so no tab shows up only to drop
  // out once it's read. (If the check itself fails, every tab goes back and
  // a file that can't be read says so when its tab is read.)
  let checks: SavedTabCheck[];
  try {
    checks = await checkSavedTabs(saved.tabs);
  } catch {
    checks = saved.tabs.map(() => 'Readable');
  }

  const start = get(activeSession);
  const restored: DocSession[] = [];
  let activeAt = -1;
  for (let i = 0; i < saved.tabs.length; i++) {
    const check = checks[i];
    if (check === 'Missing') continue;
    if (typeof check === 'object' && check !== null && 'Unreadable' in check) {
      reportOpenError(check.Unreadable);
      continue;
    }
    const session = createSession();
    session.lazyPath = saved.tabs[i];
    // Colours come back with the tabs, by path (however it was spelled).
    const color = Object.entries(saved.colors ?? {}).find(([p]) => samePath(p, saved.tabs[i]))?.[1];
    session.color = color ?? null;
    if (i === saved.active) activeAt = restored.length;
    restored.push(session);
  }
  if (restored.length === 0) return;
  // The saved active tab, or the first one when that file is gone.
  if (activeAt < 0) activeAt = 0;
  if (sessionPath(start) !== null || get(sessions).length !== 1) {
    // Something is open already (not at startup): the saved tabs go after
    // it and the saved active one is shown, as they always were.
    sessions.update((l) => {
      const next = [...l];
      next.splice(l.indexOf(start) + 1, 0, ...restored);
      return next;
    });
    await activateSession(restored[activeAt].id);
    return;
  }
  sessions.set([...restored.slice(0, activeAt + 1), start, ...restored.slice(activeAt + 1)]);
  startTab = start;
  savedActiveTab = restored[activeAt];
  restoringTab.set(savedActiveTab);
}

// After the launch's own opens: if nothing loaded into the start tab, show
// the saved active tab (or the next one that can be read), then drop the
// empty start tab so it never shows up as a tab. Every reopened tab is in the
// tab bar while the saved one is read: if the user picks one meanwhile (a
// click, Ctrl+Tab), that switch lands and the saved tab isn't forced over it.
export function finishSessionRestore(): Promise<void> {
  return runOpenExclusive(finishSessionRestoreNow);
}

async function finishSessionRestoreNow(): Promise<void> {
  try {
    await showSavedActiveTab();
  } finally {
    restoringTab.set(null);
  }
}

async function showSavedActiveTab(): Promise<void> {
  const start = startTab;
  const preferred = savedActiveTab;
  startTab = null;
  savedActiveTab = null;
  if (!start || get(start.doc) !== null || start.closed) return;
  if (get(activeSession) === start) {
    const order = get(sessions).filter((s) => s !== start && !s.closed);
    const candidates = preferred && order.includes(preferred)
      ? [preferred, ...order.filter((s) => s !== preferred)]
      : order;
    for (const s of candidates) {
      if (s.closed) continue;
      const ok = s.lazyPath === null || (await ensureSessionLoaded(s));
      await switchesSettled();
      if (get(activeSession) !== start) break;
      if (ok) {
        await activateSession(s.id);
        break;
      }
    }
  }
  if (get(activeSession) !== start) {
    start.closed = true;
    sessions.update((l) => l.filter((s) => s !== start));
  }
}

// Read the reopened tabs that haven't been yet, one at a time, letting the
// page breathe in between so scrolling and clicks on the document already
// shown stay smooth. Tabs switched to meanwhile load then (sharing the load
// if this was already reading them).
export async function loadRestoredTabsInBackground(
  breathe: () => Promise<void> = () => Promise.resolve(),
): Promise<void> {
  for (;;) {
    const next = nearestUnloadedTab();
    if (!next) break;
    await breathe();
    await ensureSessionLoaded(next);
  }
  // Every reopened tab was read; keep only the ones near the limit (the
  // rest go back to lazy and are read again when switched to).
  await unloadOldTabs();
}

// The tab not read yet that's nearest the shown one, the one to its right
// before the one to its left: the tabs Ctrl+Tab and closing the shown tab
// go to are ready first.
function nearestUnloadedTab(): DocSession | null {
  const list = get(sessions);
  const waiting = (s: DocSession | undefined) => !!s && s.lazyPath !== null && !s.closed;
  const at = Math.max(0, list.indexOf(get(shownTab)));
  for (let d = 0; d < list.length; d++) {
    if (waiting(list[at + d])) return list[at + d];
    if (d > 0 && waiting(list[at - d])) return list[at - d];
  }
  return null;
}

function currentSnapshot(): string {
  const list = get(sessions);
  // A New Document draft lives in the app's drafts folder until Save As:
  // it is not a saved tab and must not come back as one (a normal tab on
  // that path would overwrite the draft in the app's own data folder).
  const withDocs = list.filter((s) => sessionPath(s) !== null && !s.isDraft);
  const tabs = withDocs.map((s) => sessionPath(s)!);
  const active = Math.max(0, withDocs.indexOf(get(activeSession)));
  const colors: Record<string, string> = {};
  for (const s of withDocs) {
    const path = sessionPath(s);
    if (s.color && path) colors[path] = s.color;
  }
  return serializeSession(tabs, active, colors);
}

// Set while installSessionAutosave's is in place, which App does once the
// startup opens are done. Before that the tab bar doesn't hold the saved tabs
// yet, so a close (or a Mac's blur) flush would write the empty start tab
// over them.
let autosaveInstalled = false;

function shouldPersist(): boolean {
  return autosaveInstalled && get(settings).openMode === 'tabs' && windowLabel() === 'main';
}

let saveTimer: ReturnType<typeof setTimeout> | null = null;
let lastWritten: string | null = null;

async function writeNow(): Promise<void> {
  if (saveTimer) {
    clearTimeout(saveTimer);
    saveTimer = null;
  }
  if (!shouldPersist()) return;
  const json = currentSnapshot();
  if (json === lastWritten) return;
  try {
    await saveSessionJson(json);
    lastWritten = json;
  } catch {
    // Best-effort, like settings.
  }
}

export async function flushSessionNow(): Promise<void> {
  lastWritten = null;
  await writeNow();
}

// Save (debounced) whenever tabs open, close, switch, or a tab's document
// changes path. Returns a dispose function.
export function installSessionAutosave(): () => void {
  autosaveInstalled = true;
  const schedule = () => {
    if (!shouldPersist()) return;
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = setTimeout(() => { void writeNow(); }, SAVE_DEBOUNCE_MS);
  };
  let docUnsubs: Array<() => void> = [];
  const unsubSessions = sessions.subscribe((list) => {
    docUnsubs.forEach((u) => u());
    docUnsubs = list.map((s) => s.doc.subscribe(schedule));
    schedule();
  });
  const unsubActive = activeSession.subscribe(schedule);
  return () => {
    autosaveInstalled = false;
    unsubSessions();
    unsubActive();
    docUnsubs.forEach((u) => u());
    docUnsubs = [];
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = null;
    lastWritten = null;
  };
}
