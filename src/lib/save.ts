import { get, writable, type Writable } from 'svelte/store';
import { activeModal, closeModal } from '../stores/modals';
import { writeSidecar, backupCorruptSidecar, setAsideSidecar } from './tauri-api';
import { askAboutNextSidecarConflict, askAboutSidecarConflict } from './sidecar-conflict';
import { serializeSidecar } from './sidecar';
import { doc, loadIntoSession } from '../stores/doc';
import { annots, currentViewerRoot, resolvedAnnots } from '../stores/annots';
import { linesOfRange, parseSrc, type Lines } from './source-lines';
import { blockById } from './anchoring';
import { getSettings } from '../stores/settings';
import type { Annotation, Sidecar } from './schema';
import { addToast } from '../stores/toasts';
import { activeSession, type DocSession } from '../stores/sessions';
import { onBeforeSwitch } from '../stores/tabs';

const SIZE_WARN_BYTES = 2 * 1024 * 1024;
let warnedOnceForThisPath: string | null = null;

// Fallback used when settings haven't loaded yet (e.g. very first save during
// app boot, or in tests that don't initialise the settings store). Once
// settings are hydrated, getSettings().saveDebounceMs takes over.
export const SAVE_DEBOUNCE_MS = 500;

export const savedPulse: Writable<number> = writable(0);
export const persistentSaveError: Writable<string | null> = writable(null);

const MAX_RETRIES = 3;
const BACKOFF_MS = [100, 400, 1600];

// A pending save belongs to the tab whose annotations changed — not to
// whichever tab happens to be active when the debounce fires (the user may
// have switched tabs by then).
let timer: ReturnType<typeof setTimeout> | null = null;
let pendingSession: DocSession | null = null;
// Last JSON written per tab, so unchanged annotations aren't rewritten.
let lastSerialized = new WeakMap<DocSession, string>();
// Tabs whose last save failed: their annotations are only in memory, so
// nothing may drop them (stores/tab-eviction.ts asks).
const saveFailed = new WeakSet<DocSession>();
export function hasSaveFailed(session: DocSession): boolean {
  return saveFailed.has(session);
}

// The annotations, with the source lines each one covers now: a tool reading
// the sidecar without the document open (an assistant, a script) can then
// name the place. Only the active tab has its anchors resolved against the
// page; a background tab keeps the lines it already had.
function withLines(session: DocSession, list: Annotation[]): Annotation[] {
  if (session !== get(activeSession)) return list;
  const root = get(currentViewerRoot);
  if (!root) return list;
  const lines = new Map<string, Lines>();
  for (const { annotation, range } of get(resolvedAnnots)) {
    // Block-anchored drawings resolve without a text range: their block's
    // own lines are the place (older drawings name it anchorBlock).
    const shape = !range && annotation.type === 'drawing'
      ? (annotation.shape as { anchor?: { blockId?: string }; anchorBlock?: string })
      : null;
    const blockId = shape ? (shape.anchor?.blockId ?? shape.anchorBlock) : undefined;
    const block = blockId ? blockById(root, blockId) : null;
    const found = range ? linesOfRange(range, root) : block ? parseSrc(block) : null;
    if (found) lines.set(annotation.id, found);
  }
  // Kept for the rest: an annotation not in the resolved list may just not
  // be resolved yet (or is orphaned), and an assistant's only locator must
  // not be deleted on a guess.
  return list.map((a) => {
    const found = lines.get(a.id);
    return found ? { ...a, lines: found } : a;
  });
}

function sidecarFor(session: DocSession): { path: string; json: string } | null {
  const d = get(session.doc);
  if (!d) return null;
  return { path: d.path, json: sidecarJson(session, d.path, d.sha256, d.bytes) };
}

function sidecarJson(session: DocSession, path: string, sha256: string, bytes: number): string {
  // Only the file name: sidecars get committed and shared, and the full
  // path would give away the user's account name and folders. Nothing reads
  // it back (older sidecars with a full path load the same).
  const name = path.split(/[\\/]/).pop() ?? path;
  const sidecar: Sidecar = {
    _comment: `remarkdown annotations for: ${name}`,
    $schema: 'remarkdown/v1',
    document: { path: name, sha256, lastSeenBytes: bytes },
    annotations: withLines(session, get(session.annots)),
  };
  return serializeSidecar(sidecar);
}

// Save As: the tab's annotations go with the document to its new file,
// written beside it before the tab moves there. Nothing is written when
// there are none. 'absent': an annotations file already at the chosen name
// is never replaced (the user chose that document's name, not its notes).
export async function copyAnnotationsTo(session: DocSession, dest: string, sha256: string, bytes: number): Promise<void> {
  if (get(session.annots).length === 0) return;
  await writeSidecar(dest, sidecarJson(session, dest, sha256, bytes), 'absent');
}

// Saves for one tab run one after another: two in flight would share the
// version they expect, and the second would read the first's write as
// someone else's change.
const saveChains = new WeakMap<DocSession, Promise<unknown>>();

function doSave(session: DocSession): Promise<void> {
  const run = (saveChains.get(session) ?? Promise.resolve()).then(() => doSaveNow(session));
  saveChains.set(session, run.catch(() => {}));
  return run;
}

async function doSaveNow(session: DocSession): Promise<void> {
  const current = sidecarFor(session);
  if (!current) return;
  if (current.json === lastSerialized.get(session)) return;

  // The sidecar on disk wasn't loaded, so the tab's (empty) annotations
  // aren't what it holds. Loading the document isn't an edit: leave it
  // alone. Once the user annotates, set it aside before writing, so their
  // old annotations are never lost without them choosing to.
  if (session.sidecarRefused) {
    if (get(session.annots).length === 0) return;
    try {
      // null: the file is gone (the user moved it), so there's nothing to protect.
      const backup = await backupCorruptSidecar(current.path);
      if (backup) addToast({ kind: 'info', message: `Backed up the annotations file that couldn't be loaded to ${backup.split(/[\\/]/).pop()}` });
    } catch (err) {
      // A save running alongside this one may have set it aside already.
      if (session.sidecarRefused) {
        persistentSaveError.set(`Could not save annotations: the file that couldn't be loaded wasn't backed up (${String(err)})`);
        return;
      }
    }
    session.sidecarRefused = false;
  }

  const byteLen = new TextEncoder().encode(current.json).length;
  if (byteLen > SIZE_WARN_BYTES && warnedOnceForThisPath !== current.path) {
    addToast({
      kind: 'warning',
      message: 'Annotations file is getting large — drawings dominate the file size.',
    });
    warnedOnceForThisPath = current.path;
  }

  let lastErr: unknown = null;
  for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
    try {
      const written = await writeSidecar(current.path, current.json, session.sidecarExpect);
      session.sidecarExpect = written ? { sha: written } : 'any';
      lastSerialized.set(session, current.json);
      saveFailed.delete(session);
      savedPulse.set(Date.now());
      persistentSaveError.set(null);
      // The file on disk is ours again (the other version may have gone):
      // nothing is left to decide.
      if (session.sidecarConflict !== null) {
        session.sidecarConflict = null;
        const m = get(activeModal);
        if (m?.kind === 'sidecar-conflict' && m.sessionId === session.id) closeModal();
        askAboutNextSidecarConflict();
      }
      return;
    } catch (err) {
      // Another program changed the annotations file: retrying would overwrite
      // it. The user chooses (reload, or nothing is written).
      const diskSha = err && typeof err === 'object' && 'Conflict' in err
        ? String((err as { Conflict: unknown }).Conflict)
        : null;
      if (diskSha !== null) {
        session.sidecarConflict = diskSha;
        persistentSaveError.set('Could not save annotations: the file changed on disk since it was opened.');
        askAboutSidecarConflict(session);
        return;
      }
      lastErr = err;
      if (attempt < MAX_RETRIES) {
        await new Promise((resolve) => setTimeout(resolve, BACKOFF_MS[attempt]));
      }
    }
  }
  saveFailed.add(session);
  persistentSaveError.set(`Could not save annotations: ${String(lastErr)}`);
}

export type SidecarChoice = 'keep' | 'theirs';

// After a conflict: keep this tab's annotations (the other version is set
// aside beside the document first, never deleted), or take the other one.
export async function resolveSidecarConflict(session: DocSession, choice: SidecarChoice): Promise<void> {
  const path = get(session.doc)?.path;
  if (!path) return;
  const m = get(activeModal);
  if (m?.kind === 'sidecar-conflict' && m.sessionId === session.id) closeModal();
  if (choice === 'theirs') {
    // The flag is cleared by the load itself, once it has succeeded.
    const ok = await loadIntoSession(session, path, { force: true, acceptSidecarDisk: true });
    // The reloaded annotations are the file's: don't write them straight back
    // (which would drop what the schema didn't keep).
    if (ok) {
      const now = sidecarFor(session);
      if (now) lastSerialized.set(session, now.json);
    }
  } else {
    try {
      await setAsideSidecar(path);
    } catch (e) {
      addToast({ kind: 'error', message: `Could not set the other version aside: ${String(e)}` });
      return;
    }
    // Set aside: nothing is there now.
    session.sidecarExpect = 'absent';
    session.sidecarConflict = null;
    persistentSaveError.set(null);
    // The annotations may be exactly what was last written (the user added and
    // removed a note): the "nothing changed" shortcut must not skip the write,
    // or the set-aside version would be the only one left on disk.
    lastSerialized.delete(session);
    await doSave(session);
  }
  askAboutNextSidecarConflict();
}

// Write the pending save now (or, with nothing pending, the active tab).
export async function flushSave(): Promise<void> {
  const session = pendingSession ?? get(activeSession);
  if (timer) {
    clearTimeout(timer);
    timer = null;
  }
  pendingSession = null;
  await doSave(session);
}

function scheduleSave(session: DocSession): void {
  // A different tab still has a save pending: write it now rather than
  // dropping it.
  if (pendingSession && pendingSession !== session) {
    const other = pendingSession;
    void doSave(other).catch((e) => console.error('[remarkdown] save failed:', e));
  }
  if (timer) clearTimeout(timer);
  pendingSession = session;
  const ms = getSettings().saveDebounceMs ?? SAVE_DEBOUNCE_MS;
  timer = setTimeout(() => {
    timer = null;
    const target = pendingSession;
    pendingSession = null;
    if (target) doSave(target).catch((e) => console.error('[remarkdown] save failed:', e));
  }, ms);
}

export function installSaveWatcher(): () => void {
  // Reset snapshot whenever doc changes so the first write for a new doc always fires.
  const unsubDoc = doc.subscribe(() => {
    lastSerialized.delete(get(activeSession));
    warnedOnceForThisPath = null;
  });
  // `annots` is a proxy onto the active tab, so it also emits when the user
  // switches tabs. That's not an edit — only schedule a save when the same
  // tab's annotations change. The outgoing tab's pending save is flushed by
  // the before-switch hook below, while it's still the active tab.
  let lastSessionId = get(activeSession).id;
  let firstAnnots = true;
  const unsubAnnots = annots.subscribe(() => {
    // Skip the initial emit on subscribe.
    if (firstAnnots) { firstAnnots = false; return; }
    const sessionId = get(activeSession).id;
    if (sessionId !== lastSessionId) {
      lastSessionId = sessionId;
      return;
    }
    if (!get(doc)) return;
    scheduleSave(get(activeSession));
  });
  // Before the active tab changes, write what's pending. Loop: the outgoing
  // tab is still active while a slow write is awaited, so the user can add
  // another annotation to it meanwhile.
  const offBeforeSwitch = onBeforeSwitch(async () => {
    while (pendingSession) await flushSave();
  });
  return () => {
    unsubDoc();
    unsubAnnots();
    offBeforeSwitch();
    if (timer) { clearTimeout(timer); timer = null; }
    pendingSession = null;
    lastSerialized = new WeakMap();
  };
}
