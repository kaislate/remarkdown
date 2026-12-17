// The one place files get opened. Double-click / "Open with" (via the
// launch queue), the Open… menu item, Open Recent, drag-and-drop and the tab
// bar's + button all come through openPaths(), so they all honour the
// user's "When opening a file" setting:
//
//   tabs     — already open here → switch to it; the empty start tab is
//              reused; otherwise a new tab. The last file opened is shown.
//   replace  — load into the current tab (the pre-tabs behaviour).
//   windows  — use this window while it's empty, otherwise a new window.

import { get } from 'svelte/store';
import { settings } from '../stores/settings';
import type { OpenMode } from './settings-schema';
import { activeSession, createSession, type DocSession } from '../stores/sessions';
import { loadIntoSession } from '../stores/doc';
import { activateSession, addSession, findSessionByPath, runBeforeSwitch, samePath } from '../stores/tabs';
import { askAboutConflict } from './edit-save';
import { recordRecent } from '../stores/recent';
import { addToast } from '../stores/toasts';
import { openDocumentWindow, openFileDialog, takePendingOpens } from './tauri-api';
import { noteLaunchedPaths } from './startup-trace';
import { askAboutSidecarConflict } from './sidecar-conflict';
import { requestPlace, type Place } from './place';
import { describeError, isPackagePath, resolvePackage } from './package';

// Opens run one at a time. They can overlap in practice — the startup
// drain and an 'open-requested' event (Explorer multi-select launches a
// process per file), a double-click while saved tabs are restoring — and
// each one decides "is the start tab empty?" / "is this file already
// open?" before awaiting a load. Interleaved, two files could load into
// the same empty tab (one silently lost) or one file into two tabs.
let openQueue: Promise<unknown> = Promise.resolve();

export function runOpenExclusive<T>(fn: () => Promise<T>): Promise<T> {
  const run = openQueue.then(fn);
  openQueue = run.catch(() => undefined);
  return run;
}

// Returns how many of `paths` ended up open (including ones that were
// already open). Failures have already been reported with a toast.
export interface OpenOptions {
  // Overrides the "When opening a file" setting for this open — e.g. the
  // recents context menu's "Open in new window", or middle-click → new tab.
  mode?: OpenMode;
  // Where to land in some of the files, by the path as given in `paths`
  // (a launch's `notes.md:42`, a link's `other.md#setup`).
  places?: ReadonlyMap<string, Place>;
}

export function openPaths(paths: string[], opts: OpenOptions = {}): Promise<number> {
  return runOpenExclusive(() => openPathsNow(paths, opts));
}

async function openPathsNow(paths: string[], opts: OpenOptions): Promise<number> {
  const mode = opts.mode ?? get(settings).openMode;
  let opened = 0;
  let toActivate: DocSession | null = null;
  let lastAdded: DocSession | null = null;

  for (const original of paths) {
    let path = original;
    const place = opts.places?.get(original);
    // A .remd package is unpacked first (beside the package, into the app's
    // cache, or into a folder the user picks - the "When opening .remd
    // files" setting), then its main document opens like any other file.
    if (isPackagePath(original)) {
      try {
        const unpacked = await resolvePackage(original);
        if (!unpacked) continue; // cancelled "Ask where"
        path = unpacked.mainPath;
      } catch (err) {
        addToast({ kind: 'error', message: `Could not open the package: ${describeError(err)}` });
        continue;
      }
    }
    if (mode === 'tabs') {
      const existing = findSessionByPath(path);
      if (existing) {
        if (place) requestPlace(existing, place);
        toActivate = existing;
        opened += 1;
        continue;
      }
    }

    const active = get(activeSession);
    const activeEmpty = get(active.doc) === null && active.lazyPath === null;

    if (mode === 'replace' || activeEmpty) {
      const current = get(active.doc);
      if (current && !samePath(current.path, path) && !(await leaveEditingFor(active, path))) continue;
      // Before the load, so the load doesn't restore the reading position.
      if (place) active.pendingPlace = place;
      if (await loadIntoSession(active, path, { autoReader: true })) {
        // Unless the page already went there while the file was loading.
        if (place && active.pendingPlace) requestPlace(active, active.pendingPlace);
        opened += 1;
        toActivate = null; // it's already the visible tab
        record(path);
      } else if (place) {
        active.pendingPlace = null; // it still shows what it did
      }
      continue;
    }

    if (mode === 'windows') {
      try {
        if (place?.kind === 'lines') await openDocumentWindow(path, { start: place.start, end: place.end });
        else await openDocumentWindow(path);
        opened += 1;
        record(path);
      } catch (err) {
        addToast({ kind: 'error', message: `Could not open a new window: ${String(err)}` });
      }
      continue;
    }

    // Tabs: load in the background first so the user never sees an empty
    // tab flash, then insert it (after the previous one from this batch).
    const session = createSession();
    if (place) session.pendingPlace = place;
    if (await loadIntoSession(session, path, { autoReader: true })) {
      if (place && session.pendingPlace) requestPlace(session, session.pendingPlace);
      addSession(session, lastAdded ?? active);
      lastAdded = session;
      toActivate = session;
      opened += 1;
      record(path);
    }
  }

  if (toActivate) await activateSession(toActivate.id);
  return opened;
}

// Before a different file replaces the one being edited in this tab: save
// the edits to THEIR file and leave edit mode cleanly. Refuses (false) while
// that tab is waiting on a "changed by another program" decision.
async function leaveEditingFor(session: DocSession, nextPath: string): Promise<boolean> {
  if (session.sidecarConflict) {
    // Its annotations are in memory only until the user decides: loading
    // another file here would drop them.
    askAboutSidecarConflict(session);
    addToast({ kind: 'warning', message: 'Decide about this tab\u2019s annotations first, then open the file again.' });
    return false;
  }
  if (!get(session.editMode)) return true;
  await runBeforeSwitch(); // flushes this tab's pending save and waits for it
  if (session.editConflict) {
    askAboutConflict(session);
    const name = nextPath.split(/[\\/]/).pop() ?? nextPath;
    addToast({ kind: 'warning', message: `Decide about your unsaved changes first, then open ${name} again.` });
    return false;
  }
  session.skipExitReload = true; // the old file isn't coming back
  session.editedMarkdown = null;
  session.editorState = null;
  session.watcherPaused = false; // the new file gets its own watcher
  session.editMode.set(false);
  return true;
}

// Recents are written one after another, in the order files opened (Rust
// reads, changes and writes the whole list per call, so overlapping calls
// could lose one), but nothing waits for them: they're a convenience, and
// never fail an open.
let recordQueue: Promise<unknown> = Promise.resolve();
function record(path: string): void {
  recordQueue = recordQueue.then(() => recordRecent(path)).catch(() => {});
}

// Open whatever the OS handed us (launch argv, or a second launch while
// we're running). Safe to call concurrently: the Rust queue drains once.
export async function drainPendingOpens(): Promise<number> {
  const opens = await takePendingOpens();
  const paths = opens.map((o) => o.path);
  noteLaunchedPaths(paths);
  const places = new Map<string, Place>();
  for (const o of opens) {
    if (o.line) places.set(o.path, { kind: 'lines', start: o.line, end: o.endLine ?? o.line });
  }
  return openPaths(paths, { places });
}

export async function openViaDialog(): Promise<void> {
  const path = await openFileDialog();
  if (path) await openPaths([path]);
}
