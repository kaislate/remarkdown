// New Document, Save and Save As.
//
// New Document opens an unnamed draft in the app's own drafts folder: edits
// autosave there (never over one of the user's files) until Save As picks a
// real path and moves the tab onto it. Save writes the edit-mode buffer
// immediately and records a manual version in the document's history.
//
// A draft's file is removed once Save As has written it elsewhere, or when
// its tab closes still empty (stores/tabs.ts). One closed with something in
// it, or left open when the app quit or crashed, is reopened at the next
// launch (recoverDrafts), so unsaved work is never silently lost.

import { get } from 'svelte/store';
import { activeSession, createSession, sessions, type DocSession } from '../stores/sessions';
import { addSession, activateSession, samePath } from '../stores/tabs';
import { loadIntoSession } from '../stores/doc';
import { askAboutConflict, saveEditedMarkdown, savesSettled } from './edit-save';
import { loadEditor } from './editor-loader';
import { discardDraft, listDrafts, newDraftPath, recordVersion, saveFileDialog } from './remd-api';
import { writeDocument } from './tauri-api';
import { copyAnnotationsTo } from './save';
import { exportDocumentTo, isPackagePath } from './package';
import { recordRecent } from '../stores/recent';
import { addToast } from '../stores/toasts';

function describe(err: unknown): string {
  if (err && typeof err === 'object' && 'Io' in err) return String((err as { Io: unknown }).Io);
  if (err instanceof Error) return err.message;
  return String(err);
}

function nameOf(path: string): string {
  return path.split(/[\\/]/).pop() ?? path;
}

function dirOf(path: string): string {
  const i = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'));
  return i > 0 ? path.slice(0, i) : '';
}

// A New Document: an empty draft in the app's drafts folder, opened ready to
// type. Reuses the empty start tab when there is one; otherwise opens a tab.
export async function newDocument(): Promise<DocSession | null> {
  let draftPath: string;
  try {
    draftPath = await newDraftPath();
  } catch (err) {
    addToast({ kind: 'error', message: `Could not start a new document: ${describe(err)}` });
    return null;
  }
  try {
    await loadEditor();
  } catch {
    // Edit mode tries again if it couldn't be fetched.
  }
  const session = await openDraft(draftPath, true);
  if (!session) {
    void discardDraft(draftPath).catch(() => {});
    return null;
  }
  session.editMode.set(true);
  return session;
}

function isEmptyTab(s: DocSession): boolean {
  return get(s.doc) === null && s.lazyPath === null;
}

// Opens a draft file as a draft tab: in the empty start tab when there is
// one, otherwise in a new tab (shown when `show`).
async function openDraft(path: string, show: boolean): Promise<DocSession | null> {
  const active = get(activeSession);
  const session = isEmptyTab(active) ? active : createSession();
  session.isDraft = true;
  const ok = await loadIntoSession(session, path, { force: true });
  if (!ok) {
    session.isDraft = false;
    if (session !== active) session.closed = true;
    return null;
  }
  if (session !== active) {
    addSession(session, active);
    if (show) await activateSession(session.id);
  }
  return session;
}

// At launch: reopen the drafts a previous run left with something in them
// (the app quit or crashed with a New Document unsaved, or its tab was
// closed unsaved). Each comes back as a draft tab, so Save asks for a name.
// Returns how many were reopened.
export async function recoverDrafts(): Promise<number> {
  let paths: string[];
  try {
    paths = await listDrafts();
  } catch {
    return 0;
  }
  const open = new Set(
    get(sessions).map((s) => get(s.doc)?.path ?? s.lazyPath).filter((p): p is string => !!p),
  );
  let reopened = 0;
  for (const path of paths) {
    if ([...open].some((p) => samePath(p, path))) continue;
    if (await openDraft(path, false)) reopened++;
  }
  if (reopened > 0) {
    addToast({
      kind: 'info',
      message:
        reopened === 1
          ? "Reopened a document you hadn't saved yet. Use Save As to keep it."
          : `Reopened ${reopened} documents you hadn't saved yet. Use Save As to keep them.`,
      persistent: true,
    });
  }
  return reopened;
}

// Save the tab's current edits to its file now. A draft has no chosen path
// yet, so Save asks where to put it (Save As).
export async function saveDocument(session: DocSession = get(activeSession)): Promise<boolean> {
  const current = get(session.doc);
  if (!current) return false;
  if (session.editConflict) {
    askAboutConflict(session);
    return false;
  }
  if (session.isDraft) return saveDocumentAs(session);
  if (!get(session.editMode)) {
    addToast({ kind: 'info', message: 'Nothing to save - open the editor to change the document.' });
    return false;
  }
  // Stop a debounced autosave from landing first: this is an explicit Save.
  session.cancelPendingEdit?.();
  const markdown = session.editedMarkdown ?? current.markdown;
  await saveEditedMarkdown(session, current.path, markdown, 'manual');
  await savesSettled(session);
  if (session.editConflict) {
    askAboutConflict(session);
    return false;
  }
  const after = get(session.doc);
  if (after && after.path === current.path) {
    // Keep the reading view in step without discarding the editor state.
    addToast({ kind: 'info', message: 'Saved.' });
  }
  return true;
}

// Save the tab's contents under a path the user picks, as one of two types:
//   Markdown (.md): the tab moves to the new file, its annotations with it.
//     The original file is never touched. A draft stops being a draft.
//   remarkdown package (.remd): the document is packed with its annotations
//     and linked files (package.ts); the tab stays where it is.
export async function saveDocumentAs(session: DocSession = get(activeSession)): Promise<boolean> {
  const current = get(session.doc);
  if (!current) return false;
  if (session.editConflict) {
    askAboutConflict(session);
    return false;
  }
  const oldPath = current.path;
  let dest: string | null;
  try {
    dest = await saveFileDialog(
      nameOf(oldPath) || 'Untitled.md',
      'md',
      'Markdown document',
      // A draft's folder is the app's own: start where the system would.
      session.isDraft ? null : dirOf(oldPath) || null,
      { moreTypes: [{ extension: 'remd', description: 'remarkdown package (with annotations and linked files)' }], title: 'Save as' },
    );
  } catch (err) {
    addToast({ kind: 'error', message: `Could not open the Save dialog: ${describe(err)}` });
    return false;
  }
  if (!dest) return false;
  if (isPackagePath(dest)) return (await exportDocumentTo(session, dest)) !== null;
  return saveMarkdownAs(session, dest);
}

async function saveMarkdownAs(session: DocSession, chosen: string): Promise<boolean> {
  const current = get(session.doc);
  if (!current) return false;
  session.cancelPendingEdit?.();
  const markdown = session.editedMarkdown ?? current.markdown;
  const oldPath = current.path;
  const wasDraft = session.isDraft;
  const dest = /\.(md|markdown)$/i.test(chosen) ? chosen : `${chosen}.md`;
  if (samePath(dest, oldPath)) {
    session.isDraft = false;
    return saveDocument(session);
  }
  let sha: string;
  try {
    sha = await writeDocument(dest, markdown, null);
    session.diskSha = sha;
  } catch (err) {
    addToast({ kind: 'error', message: `Couldn't save ${nameOf(dest)}: ${describe(err)}` });
    return false;
  }
  // The annotations go with it, so the new file opens with them (and the
  // draft's copy can be removed below without losing any).
  let annotationsKept = true;
  try {
    await copyAnnotationsTo(session, dest, sha, new TextEncoder().encode(markdown).length);
  } catch {
    annotationsKept = false;
  }
  void recordVersion(dest, markdown, 'manual', 'saved as').catch(() => {});
  void recordRecent(dest).catch(() => {});

  // The tab now belongs to the chosen file.
  session.isDraft = false;
  session.editedMarkdown = null;
  session.editorState = null;
  session.sidecarExpect = 'any';
  session.sidecarConflict = null;
  session.pendingDiskReload = false;
  const ok = await loadIntoSession(session, dest, { force: true });
  if (!ok) {
    addToast({ kind: 'warning', message: `${nameOf(dest)} was saved, but could not be reloaded.` });
    return false;
  }
  // The draft's work is in the chosen file now: nothing left to recover.
  // Kept when its annotations couldn't be copied: they are still there.
  if (wasDraft && annotationsKept) void discardDraft(oldPath).catch(() => {});
  if (!annotationsKept) {
    addToast({
      kind: 'warning',
      message: `Saved as ${nameOf(dest)}, but its annotations were not copied: ${nameOf(dest)} already has an annotations file.`,
    });
  } else {
    addToast({ kind: 'info', message: `Saved as ${nameOf(dest)}.` });
  }
  return true;
}

// Export as Markdown…: a plain copy of the text, without annotations, to a
// file the user picks. The tab stays on its own document.
export async function exportMarkdownCopy(session: DocSession = get(activeSession)): Promise<boolean> {
  const current = get(session.doc);
  if (!current) {
    addToast({ kind: 'warning', message: 'Open a document first to export it.' });
    return false;
  }
  const markdown = session.editedMarkdown ?? current.markdown;
  let dest: string | null;
  try {
    const base = nameOf(current.path).replace(/\.(md|markdown)$/i, '') || 'Untitled';
    dest = await saveFileDialog(`${base} (copy).md`, 'md', 'Markdown document', session.isDraft ? null : dirOf(current.path) || null, {
      title: 'Export as Markdown',
    });
  } catch (err) {
    addToast({ kind: 'error', message: `Could not open the Save dialog: ${describe(err)}` });
    return false;
  }
  if (!dest) return false;
  if (!/\.(md|markdown)$/i.test(dest)) dest += '.md';
  if (samePath(dest, current.path)) {
    addToast({ kind: 'warning', message: 'Choose another name: that is the document itself.' });
    return false;
  }
  try {
    await writeDocument(dest, markdown, null);
  } catch (err) {
    addToast({ kind: 'error', message: `Couldn't export ${nameOf(dest)}: ${describe(err)}` });
    return false;
  }
  addToast({ kind: 'info', message: `Exported a copy to ${nameOf(dest)}.` });
  return true;
}
