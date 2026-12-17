// Tab operations over document sessions: add, switch, close, cycle.
//
// Switching never reloads from disk. The outgoing tab gets a chance to
// stash what only the live UI knows (scroll offset, editor state, pending
// autosaves) through before-switch hooks registered by the components that
// own that state; the incoming tab's stores are already complete, so the
// proxies re-emit and the UI redraws from memory.

import { get, readable, writable, type Readable } from 'svelte/store';
import { tick } from 'svelte';
import { activeSession, createSession, sessionPath, sessions, type DocSession } from './sessions';
import { currentViewerRoot } from './annots';
import { loadIntoSession, reloadSession } from './doc';
import { cancelReattach } from './reattach';
import { viewerScroll } from './viewport';
import { getProgressFor } from './reading-progress';
import { askAboutConflict, savesSettled } from '../lib/edit-save';
import { askAboutSidecarConflict } from '../lib/sidecar-conflict';
import { activeModal, closeModal, openModal } from './modals';
import { platform } from '../lib/platform';
import { discardDraft } from '../lib/remd-api';
import { addToast } from './toasts';

type BeforeSwitchHook = (outgoing: DocSession) => void | Promise<void>;
const beforeSwitchHooks = new Set<BeforeSwitchHook>();

// Register work that must happen before the active tab changes or closes
// (flush saves, capture scroll / editor state). Returns an unregister fn.
export function onBeforeSwitch(hook: BeforeSwitchHook): () => void {
  beforeSwitchHooks.add(hook);
  return () => { beforeSwitchHooks.delete(hook); };
}

// Runs every before-switch hook for the active tab. Also used on window
// close so the last edits are flushed.
export async function runBeforeSwitch(): Promise<void> {
  const outgoing = get(activeSession);
  for (const hook of [...beforeSwitchHooks]) {
    try {
      await hook(outgoing);
    } catch (err) {
      console.error('[remarkdown] before-switch hook failed:', err);
    }
  }
}

// Whether two spellings are the same file depends on the file system.
// Windows: C:\Docs\A.md and c:/docs/a.md are one file. A Mac's usual volume
// ignores case but not slashes. Linux file names are case-sensitive, so
// Notes.md and notes.md can be two different files.
function normalisePath(p: string): string {
  switch (platform()) {
    case 'windows': return p.replace(/\//g, '\\').toLowerCase();
    case 'macos': return p.toLowerCase();
    default: return p;
  }
}

export function samePath(a: string, b: string): boolean {
  return normalisePath(a) === normalisePath(b);
}

export function findSessionByPath(path: string): DocSession | null {
  return get(sessions).find((s) => {
    const p = sessionPath(s);
    return p !== null && samePath(p, path);
  }) ?? null;
}

// A tab reopened from the last session is only read and rendered when it's
// first needed: switched to, or its turn in the background load after
// startup. Both can ask at once; they share one load. Saved tabs whose file
// can't be read are left out before the tab bar shows (session-persist); one
// that can't be read even so (it changed since, or its annotations file
// can't be read) is reported with a toast and leaves the tab bar. Resolves
// to whether the tab now holds its document.
const lazyLoads = new WeakMap<DocSession, Promise<boolean>>();

export function ensureSessionLoaded(session: DocSession): Promise<boolean> {
  const path = session.lazyPath;
  if (path === null) return Promise.resolve(!session.closed);
  let load = lazyLoads.get(session);
  if (!load) {
    const starting = (async () => {
      if (session.closed) return false;
      const ok = await loadIntoSession(session, path, { noticeWhenShown: true });
      session.lazyPath = null;
      if (!ok) {
        session.closed = true;
        sessions.update((l) => l.filter((s) => s !== session));
      }
      return ok && !session.closed;
    })();
    load = starting;
    lazyLoads.set(session, starting);
    // Settled: forgotten, so a tab unloaded again later
    // (stores/tab-eviction.ts) reads its file afresh. Both answers are
    // handled so a failed load doesn't count as unhandled.
    const forget = () => {
      if (lazyLoads.get(session) === starting) lazyLoads.delete(session);
    };
    void starting.then(forget, forget);
  }
  return load;
}

// New tabs open right after the active one, like a browser. Pass `after`
// to keep a batch (several files opened at once) in its original order.
// Drag-reorder in the tab bar: `id` goes before or after `targetId`.
export function moveSession(id: string, targetId: string, after: boolean): void {
  if (id === targetId) return;
  sessions.update((list) => {
    const from = list.findIndex((s) => s.id === id);
    if (from < 0) return list;
    const next = [...list];
    const [moved] = next.splice(from, 1);
    const at = next.findIndex((s) => s.id === targetId);
    if (at < 0) return list;
    next.splice(after ? at + 1 : at, 0, moved);
    return next;
  });
}

export function addSession(session: DocSession, after: DocSession = get(activeSession)): void {
  sessions.update((list) => {
    const i = list.indexOf(after);
    const next = [...list];
    next.splice(i + 1, 0, session);
    return next;
  });
}

// Dialogs that act on "the current document" must not survive a switch,
// or confirming one would act on the newly shown tab instead.
function dismissDocumentDialogs(): void {
  const m = get(activeModal);
  if (m && (m.kind === 'confirm-clear-annots' || m.kind === 'orphans')) closeModal();
}

function setActive(session: DocSession): void {
  dismissDocumentDialogs();
  // The outgoing page is on its way out: without a page, the incoming tab's
  // annotations aren't looked for in it (each would miss and scan the whole
  // article). The Viewer sets the incoming tab's page once it has rendered
  // it, and that resolves them, once.
  currentViewerRoot.set(null);
  activeSession.set(session);
  restoreScroll(session);
  // A reopened tab read in the background with a malformed annotations
  // file: say so now that it's on screen (unless another dialog is up —
  // then the next time it's shown).
  if (session.pendingSidecarNotice !== null && get(activeModal) === null) {
    openModal(session.pendingSidecarNotice);
    session.pendingSidecarNotice = null;
  }
}

// At startup every reopened tab is in the tab bar before the saved active
// one has been read; the window is still on its empty start tab until then.
// session-persist names the saved tab here meanwhile, so it's the one shown
// selected (and the one Ctrl+Tab and Ctrl+W act on), rather than none.
export const restoringTab = writable<DocSession | null>(null);

// The tab the tab bar shows as the current one: the active tab, or, while
// the window is still on the empty start tab, the saved tab being read.
export const shownTab: Readable<DocSession> = readable<DocSession>(get(activeSession), (set) => {
  let active = get(activeSession);
  let restoring: DocSession | null = null;
  const update = () => {
    const waiting = restoring !== null && !restoring.closed && sessionPath(active) === null;
    set(waiting ? restoring! : active);
  };
  let unsubDoc = () => {};
  const unsubActive = activeSession.subscribe((s) => {
    unsubDoc();
    active = s;
    unsubDoc = s.doc.subscribe(update);
  });
  const unsubRestoring = restoringTab.subscribe((s) => {
    restoring = s;
    update();
  });
  // A closed tab stops being shown as selected.
  const unsubList = sessions.subscribe(update);
  return () => {
    unsubDoc();
    unsubActive();
    unsubRestoring();
    unsubList();
  };
});

// Each switch/close takes a ticket; a switch whose before-switch work
// finishes after a newer request was made doesn't apply (rapid clicks must
// land on the last tab clicked).
let switchTicket = 0;
// Where the latest switch is headed while it's still on its way (a
// reopened tab being read first): Ctrl+Tab steps on from there, so quick
// presses each move one more tab instead of all aiming at the same one.
let switchTarget: DocSession | null = null;

// The latest switch asked for, until it has landed (or come to nothing).
let latestSwitch: Promise<void> = Promise.resolve();

// The tab a switch is on its way to, if any: what eviction must keep.
export function switchingTo(): DocSession | null {
  return switchTarget;
}

export function activateSession(id: string): Promise<void> {
  const run = activateSessionNow(id);
  latestSwitch = run.catch(() => {});
  return run;
}

// Resolves once no switch is on its way any more: the last one asked for has
// landed, or come to nothing.
export async function switchesSettled(): Promise<void> {
  let seen: Promise<void>;
  do {
    seen = latestSwitch;
    await seen;
  } while (seen !== latestSwitch);
}

async function activateSessionNow(id: string): Promise<void> {
  const target = get(sessions).find((s) => s.id === id);
  if (!target) return;
  if (target === get(activeSession)) {
    // Back to the tab already shown: a switch still on its way elsewhere
    // no longer applies.
    if (switchTarget) {
      ++switchTicket;
      switchTarget = null;
    }
    return;
  }
  const ticket = ++switchTicket;
  switchTarget = target;
  try {
    cancelReattach();
    // A reopened tab not loaded yet: load it before leaving the current
    // one, so the switch never shows an empty page.
    if (target.lazyPath !== null && !(await ensureSessionLoaded(target))) return;
    if (ticket !== switchTicket) return;
    await runBeforeSwitch();
    // A tab unloaded while this waited (stores/tab-eviction.ts) is read
    // again, rather than switched to empty.
    if (target.lazyPath !== null && !(await ensureSessionLoaded(target))) return;
    if (ticket !== switchTicket || target.closed) return;
    setActive(target);
  } finally {
    if (ticket === switchTicket) switchTarget = null;
  }
  if (target.pendingDiskReload) {
    target.pendingDiskReload = false;
    // Let the incoming tab's page render first: the reload's "N
    // re-anchored" count compares annotations against it.
    await tick();
    await reloadSession(target);
  }
}

// Put the tab back where the user left it: the exact offset captured on
// switch-away, or — for a tab never viewed this run (restored / just
// opened) — the saved reading-progress ratio.
//
// Runs as soon as Svelte has applied the switch to the DOM (tick), not
// frames later: the tab's content is already in memory, and setting
// scrollTop forces layout. A deferred restore would race the user — a
// scroll made right after switching would be yanked back.
export function restoreScroll(session: DocSession): void {
  void tick().then(() => {
    if (get(activeSession) !== session) return;
    // Opened at a place: the Viewer takes it there instead (lib/place.ts).
    if (session.pendingPlace) return;
    const el = get(viewerScroll);
    if (!el) return;
    if (session.scrollTop != null) {
      el.scrollTop = session.scrollTop;
      return;
    }
    const d = get(session.doc);
    if (!d) return;
    const progress = getProgressFor(d.path);
    const max = el.scrollHeight - el.clientHeight;
    if (progress && progress.scrollRatio > 0.001 && max > 0) {
      el.scrollTop = max * progress.scrollRatio;
    }
  });
}

export async function closeSession(id: string): Promise<void> {
  const list = get(sessions);
  const idx = list.findIndex((s) => s.id === id);
  if (idx < 0) return;
  const closing = list[idx];

  // Never close away edits the user hasn't decided about: if the tab's last
  // save hit a conflict (or one is pending), keep it open and ask. The same
  // for an annotations file changed under it: its annotations are only in
  // memory until the user decides.
  const keepForConflict = () => {
    if (!closing.editConflict && !closing.sidecarConflict) return false;
    closing.closed = false;
    if (closing !== get(activeSession)) void activateSession(closing.id);
    if (closing.editConflict) askAboutConflict(closing);
    else askAboutSidecarConflict(closing);
    return true;
  };
  if (keepForConflict()) return;

  if (closing === get(activeSession)) {
    const ticket = ++switchTicket;
    switchTarget = null;
    cancelReattach();
    const neighbourOf = (): DocSession | null => {
      const current = get(sessions).filter((s) => s === closing || !s.closed);
      const i = current.indexOf(closing);
      return current[i + 1] ?? current[i - 1] ?? null;
    };
    // A reopened neighbour not read yet starts loading now, alongside the
    // closing tab's last save rather than after it.
    const next = neighbourOf();
    if (next && next.lazyPath !== null) void ensureSessionLoaded(next);
    await runBeforeSwitch();
    if (keepForConflict()) return;
    closing.closed = true;
    // A reopened tab not loaded yet is loaded before it takes over (one that
    // can't be read drops out, and the next neighbour is asked).
    let neighbour = neighbourOf();
    while (neighbour && neighbour.lazyPath !== null) {
      await ensureSessionLoaded(neighbour);
      neighbour = neighbourOf();
    }
    // A newer switch may have happened meanwhile — then leave it be, unless
    // the closing tab is somehow still the visible one.
    if (ticket === switchTicket || get(activeSession) === closing) {
      if (neighbour) {
        setActive(neighbour);
      } else {
        // Closing the last tab: the window goes back to the empty state.
        const fresh = createSession();
        sessions.set([fresh]);
        setActive(fresh);
      }
    }
  } else {
    // A background tab: its pending save was flushed when the user left it,
    // but may still be in flight.
    await savesSettled(closing);
    if (keepForConflict()) return;
    closing.closed = true;
  }

  if (closing.disposeWatcher) {
    await closing.disposeWatcher();
    closing.disposeWatcher = null;
  }
  // When the last tab closed, `sessions` is already [fresh]: a no-op.
  sessions.update((l) => l.filter((s) => s !== closing));
  if (closing.isDraft) settleClosedDraft(closing);
}

// A New Document closed before Save As. Still empty: its file goes. With
// something in it: the file stays in the drafts folder and the next launch
// reopens it (doc-actions.ts recoverDrafts), unless the user discards it.
function settleClosedDraft(closing: DocSession): void {
  const doc = get(closing.doc);
  if (!doc) return;
  const path = doc.path;
  const text = closing.editedMarkdown ?? doc.markdown;
  const discard = () => void discardDraft(path).catch(() => {});
  if (text.trim() === '') {
    discard();
    return;
  }
  const name = path.split(/[\\/]/).pop() ?? path;
  addToast({
    kind: 'info',
    message: `${name} isn't saved yet. It will reopen the next time you start remarkdown.`,
    action: { label: 'Discard it', onClick: discard },
    persistent: true,
  });
}

// Ctrl+Tab / Ctrl+Shift+Tab: one tab on from the one being switched to, if
// a switch is still on its way, else from the one shown. Only tabs in the
// tab bar count (not the empty tab the window starts on).
export async function cycleSession(delta: 1 | -1): Promise<void> {
  const from = switchTarget && !switchTarget.closed ? switchTarget : get(shownTab);
  const list = get(sessions).filter((s) => s === from || sessionPath(s) !== null);
  if (list.length < 2) return;
  const i = list.indexOf(from);
  await activateSession(list[(i + delta + list.length) % list.length].id);
}

// Bulk closes from the tab context menu. The tab the user right-clicked
// becomes (or stays) the visible one first, so closing the rest never
// flashes a neighbour that is about to go too.
//
// If that tab doesn't become the visible one (a reopened tab whose file
// turned out unreadable drops out instead), nothing else is closed: the
// tab being read, and the saved tab set, stay as they are.
async function closeAllBut(keep: DocSession, closing: DocSession[]): Promise<void> {
  if (closing.includes(get(activeSession))) {
    await activateSession(keep.id);
    if (keep.closed || get(activeSession) !== keep) return;
  }
  for (const s of closing) await closeSession(s.id);
}

export async function closeOtherSessions(id: string): Promise<void> {
  const list = get(sessions);
  const keep = list.find((s) => s.id === id);
  if (!keep) return;
  await closeAllBut(keep, list.filter((s) => s !== keep));
}

// "Close tabs to the right" (or "below", with tabs on the left).
export async function closeSessionsAfter(id: string): Promise<void> {
  const list = get(sessions);
  const i = list.findIndex((s) => s.id === id);
  if (i < 0) return;
  await closeAllBut(list[i], list.slice(i + 1));
}
