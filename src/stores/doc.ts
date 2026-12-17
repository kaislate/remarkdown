import { get } from 'svelte/store';
import { tick } from 'svelte';
import { readDocument, toAssetUrl } from '../lib/tauri-api';
import { render } from '../lib/MarkdownRenderer';
import { loadSidecar } from '../lib/sidecar';
import { currentViewerRoot, docEpoch, orphanedAnnots, resetAnnotHistory } from './annots';
import { addToast } from './toasts';
import { openModal, type ModalState } from './modals';
import { installFileWatcher } from '../lib/file-watch';
import type { Annotation } from '../lib/schema';
import { getProgressFor } from './reading-progress';
import { viewerScroll } from './viewport';
import { settings } from './settings';
import { activeProxy, activeSession, type DocSession } from './sessions';
import { isLaunchedPath, startupMark, startupMarkWhenShown, startupTimed } from '../lib/startup-trace';
import { editorComponent, loadEditor } from '../lib/editor-loader';
import { recordVersion } from '../lib/remd-api';

export type { DocState } from './doc-types';

// The active tab's document. A proxy onto the active session's own store —
// see sessions.ts.
export const doc = activeProxy((s) => s.doc);

// Which watcher set-up is the current one for a tab: a set-up that finishes
// after a newer one started (or after the tab paused or closed) is dropped.
const watcherSeq = new WeakMap<DocSession, number>();

function startWatcher(session: DocSession, path: string): void {
  const seq = (watcherSeq.get(session) ?? 0) + 1;
  watcherSeq.set(session, seq);
  // Not awaited: the watcher takes an IPC round trip, and nothing the user
  // sees waits for it.
  void startupTimed('watcher', () => installFileWatcher(path, () => onFileChanged(session)))
    .then(async (dispose) => {
      if (session.closed || session.watcherPaused || watcherSeq.get(session) !== seq) await dispose();
      else session.disposeWatcher = dispose;
    })
    .catch((e) => console.error('[remarkdown] could not watch the file:', e));
}

// Edit mode pauses a tab's watcher so autosave writes don't bounce back as
// "file changed on disk" reloads. Pass the tab explicitly from async code:
// by the time a reload resolves, the active tab may be a different one.
export async function pauseFileWatcher(session: DocSession = get(activeSession)): Promise<void> {
  session.watcherPaused = true;
  // A set-up still in flight is dropped when it finishes (startWatcher).
  watcherSeq.set(session, (watcherSeq.get(session) ?? 0) + 1);
  if (session.disposeWatcher) {
    await session.disposeWatcher();
    session.disposeWatcher = null;
  }
}

export async function resumeFileWatcher(session: DocSession = get(activeSession)): Promise<void> {
  session.watcherPaused = false;
  const path = get(session.doc)?.path;
  if (!path || session.disposeWatcher) return;
  startWatcher(session, path);
}

// Opens `path` in the active tab.
export async function loadDocument(path: string): Promise<boolean> {
  return loadIntoSession(get(activeSession), path, { autoReader: true });
}

// Says why a document couldn't be opened (read_document's error).
export function reportOpenError(err: unknown): void {
  if (err && typeof err === 'object' && 'NotUtf8' in err) {
    addToast({ kind: 'error', message: 'This file is not UTF-8 — remarkdown only supports UTF-8 markdown files.' });
  } else if (err && typeof err === 'object' && 'Io' in err) {
    addToast({ kind: 'error', message: `Could not open file: ${(err as Record<string, unknown>).Io}` });
  } else {
    addToast({ kind: 'error', message: `Could not open file: ${String(err)}` });
  }
}

// Loads `path` into `session`, which may be a background tab (tabs mode
// loads a new tab before switching to it). Returns true when the document
// is loaded (or was already loaded and unchanged), false on a read error —
// which has already been reported with a toast.
let loadCounter = 0;

// `force`: reload even when the file on disk is unchanged (resolving an edit
// conflict with "use the other version" must start the editor over).
// `noticeWhenShown`: a tab read before it's shown (a reopened tab) keeps a
// malformed-annotations notice until it is, instead of opening it now.
// `acceptSidecarDisk`: replace the annotations with the file's even though a
// sidecar conflict is pending (only the user's "use the other version").
// `autoReader`: this is the user opening a document, so "open documents in
// reader mode" applies (open-files.ts). A tab read in the background, or
// reloaded, never enters reader mode by itself.
export async function loadIntoSession(
  session: DocSession,
  path: string,
  opts: { force?: boolean; noticeWhenShown?: boolean; acceptSidecarDisk?: boolean; autoReader?: boolean } = {},
): Promise<boolean> {
  let r;
  try {
    r = await startupTimed('read', () => readDocument(path));
  } catch (err) {
    reportOpenError(err);
    return false;
  }

  // Skip reload if content is unchanged — prevents loops when the watcher
  // fires on our own writes or no-op touches.
  session.diskSha = r.sha256;
  const current = get(session.doc);
  if (!opts.force && current && current.path === r.path && current.sha256 === r.sha256) {
    return true;
  }
  // Keep a timeline snapshot of what the file holds when it is first opened
  // and whenever it changes outside the editor. Recording identical content
  // is a no-op on the Rust side; a failure must never block opening.
  if (!session.isDraft) {
    const sameFile = current?.path === r.path;
    void recordVersion(r.path, r.markdown, sameFile ? 'external' : 'baseline').catch(() => {});
  }

  // Detect "user opened a new doc" vs "current doc reloaded after an
  // external edit" — only the former should auto-enter reader mode if
  // the user has that setting on. Edit-reload keeps the current chrome
  // state so the file watcher doesn't yank the UI from under the user.
  const isNewDocOpen = !current || current.path !== r.path;

  const launched = isLaunchedPath(path);
  if (launched) startupMark('launched-doc-read', `${r.bytes} bytes`);
  const { html, blocks } = await startupTimed('render', () => render(r.markdown, {
    baseDir: r.dir,
    toAssetUrl,
    // The page can show them per document; this is the user's global answer.
    blockRemoteImages: !get(settings).loadRemoteImages,
  }));
  if (launched) startupMark('launched-doc-rendered');
  // "Open documents ready to edit": the editor's code is fetched on its own
  // (lib/editor-loader.ts). Wait for it here, so the document appears with
  // the editor instead of as an empty page while it arrives. If it can't be
  // fetched, the document opens anyway and edit mode tries again.
  // "Open documents ready to edit" — except one opened at a place (a
  // launch's notes.md:42, a link's #section), which opens to read there:
  // the editor's page isn't the one the lines are counted on.
  const readyToEdit = get(settings).openInEditMode && !session.pendingPlace;
  if (isNewDocOpen && readyToEdit && !get(session.editMode) && get(editorComponent) === null) {
    await loadEditor().catch(() => {});
  }

  let parsedAnnotations: Annotation[] = [];
  // A pending conflict means the annotations in memory are not the file's.
  // Reloading the same document (watcher, leaving edit mode, opening it
  // again) must not quietly replace them with the disk's version: only the
  // user's decision does (resolveSidecarConflict).
  const keepConflict =
    session.sidecarConflict !== null && current?.path === r.path && !opts.acceptSidecarDisk;
  if (!keepConflict) {
    session.sidecarRefused = false;
    // The file as read now (or none): what the next save checks against.
    session.sidecarExpect = r.sidecarSha256
      ? { sha: r.sidecarSha256 }
      : r.sidecarRaw === null && !r.sidecarUnreadable
        ? 'absent'
        : 'any';
    session.sidecarConflict = null;
    session.pendingSidecarNotice = null;
    const sidecarNotice = (notice: Extract<ModalState, { kind: 'corrupt-sidecar' }>) => {
      if (opts.noticeWhenShown) session.pendingSidecarNotice = notice;
      else openModal(notice);
    };
    if (r.sidecarUnreadable) {
      session.sidecarRefused = true;
      sidecarNotice({ kind: 'corrupt-sidecar', path: r.path, reason: 'unreadable' });
    } else if (r.sidecarRaw) {
      const result = loadSidecar(r.sidecarRaw);
      if (result.ok) {
        parsedAnnotations = result.value.annotations;
      } else {
        session.sidecarRefused = true;
        console.warn('[remarkdown] sidecar load failed:', result.error);
        sidecarNotice(
          result.error.kind === 'too-many'
            ? { kind: 'corrupt-sidecar', path: r.path, reason: 'too-many' }
            : { kind: 'corrupt-sidecar', path: r.path },
        );
      }
    }
  }
  // The active tab's page still shows the old content until Svelte renders
  // the new one: take it away meanwhile, so the new annotations aren't
  // looked for in it (each would miss and scan the whole article), and give
  // it back once it shows the new document, which resolves them, once.
  const page = session === get(activeSession) ? get(currentViewerRoot) : null;
  if (page) currentViewerRoot.set(null);
  if (!keepConflict) {
    session.annots.set(parsedAnnotations);
    // Undo steps belonged to the content as it was.
    resetAnnotHistory(session);
  }

  // New content invalidates anything captured from the previous render —
  // unless the tab is (back) in edit mode: then this is the late reload
  // after a previous edit session and the live editor is the truth.
  session.scrollTop = null;
  if (!get(session.editMode)) {
    session.editorState = null;
    session.editedMarkdown = null;
  }
  session.pendingDiskReload = false;

  session.doc.set({
    path: r.path,
    dir: r.dir,
    sha256: r.sha256,
    bytes: r.bytes,
    markdown: r.markdown,
    html,
    blocks,
    sidecarRaw: r.sidecarRaw,
    loadId: ++loadCounter,
  });
  if (launched) {
    startupMark('launched-doc-set');
    const loadId = loadCounter;
    startupMarkWhenShown('launched-doc-paint', () =>
      get(activeSession) === session && get(session.doc)?.loadId === loadId && !!document.querySelector('article.viewer'));
  }
  const isActive = session === get(activeSession);
  if (isActive && !page) docEpoch.update((e) => e + 1);
  const pageBack = page
    ? tick().then(() => {
        // Unless another page took its place meanwhile (a tab switch).
        if (get(currentViewerRoot) !== null) return;
        docEpoch.update((e) => e + 1); // no page yet: nothing is searched
        if (page.isConnected) currentViewerRoot.set(page);
      })
    : null;

  // Reader mode and edit mode never go together; "ready to edit" wins.
  // Only for a document the user is opening (autoReader): a tab read in the
  // background (a reopened one) must not come up in reader mode when it is
  // later switched to - "enter reader mode when switching tabs" decides
  // that, in reader-mode.ts.
  const s = get(settings);
  if (isNewDocOpen && s.openInFocusMode && !readyToEdit && opts.autoReader) {
    session.readerMode.set(true);
  }
  // "Open documents ready to edit": the tab opens in edit mode but keeps
  // watching its file until the first keystroke (Viewer pauses it then), so
  // outside changes to an untouched document still show up.
  if (isNewDocOpen && readyToEdit && !get(session.editMode)) {
    session.editMode.set(true);
  }

  // A tab opened at a place (lib/place.ts) goes there instead.
  if (isActive && isNewDocOpen && !session.pendingPlace) restoreProgressScroll(path);

  // Replace this session's watcher (if any) with one for the new path,
  // unless it's paused (edit mode autosave).
  if (session.disposeWatcher) {
    await session.disposeWatcher();
    session.disposeWatcher = null;
  }
  if (!session.watcherPaused && !session.closed) startWatcher(session, path);
  // Callers (reloadSession's re-anchored count) read the annotations as
  // resolved against the new page.
  if (pageBack) await pageBack;
  return true;
}

// Restore scroll position from saved reading progress. Deferred two
// animation frames so the article renders + computes layout first.
function restoreProgressScroll(path: string): void {
  const progress = getProgressFor(path);
  if (!progress || progress.scrollRatio <= 0.001) return;
  requestAnimationFrame(() => {
    requestAnimationFrame(() => {
      const scrollEl = get(viewerScroll);
      if (!scrollEl) return;
      const max = scrollEl.scrollHeight - scrollEl.clientHeight;
      if (max > 0) scrollEl.scrollTop = max * progress.scrollRatio;
    });
  });
}

// A background tab's file changed on disk: don't re-render into a DOM it
// doesn't own — reload when the user switches to it.
function onFileChanged(session: DocSession): void {
  if (session !== get(activeSession)) {
    session.pendingDiskReload = true;
    return;
  }
  void reloadSession(session);
}

// Reload a session from disk and report how its annotations fared. The
// orphan deltas come from the derived stores, which only describe the
// active tab — callers only reload the active session.
export async function reloadSession(session: DocSession): Promise<void> {
  const path = get(session.doc)?.path;
  if (!path) return;
  // Capture orphan-set BEFORE reload so we can compute deltas.
  const before = new Set(get(orphanedAnnots).map((a) => a.id));
  await loadIntoSession(session, path);
  // After reload, derived stores re-partition. Compare orphan sets.
  const after = new Set(get(orphanedAnnots).map((a) => a.id));
  let reanchored = 0;
  for (const id of before) if (!after.has(id)) reanchored += 1;
  let newOrphans = 0;
  for (const id of after) if (!before.has(id)) newOrphans += 1;
  if (reanchored > 0 || newOrphans > 0) {
    addToast({
      kind: 'info',
      message: `File reloaded — ${reanchored} re-anchored, ${newOrphans} orphaned.`,
    });
  } else {
    addToast({ kind: 'info', message: 'File reloaded from disk.' });
  }
}

export function clearDocument(): void {
  const session = get(activeSession);
  session.doc.set(null);
  session.annots.set([]);
  resetAnnotHistory(session);
  docEpoch.update((e) => e + 1);
}
