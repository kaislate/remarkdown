// New Document, Save and Save As.
//
// New Document opens an unnamed draft in the app's own drafts folder: edits
// autosave there (never over one of the user's files) until Save As picks a
// real path and moves the tab onto it. Save writes the edit-mode buffer
// immediately and records a manual version in the document's history.

import { get } from 'svelte/store';
import { activeSession, createSession, type DocSession } from '../stores/sessions';
import { addSession, activateSession, samePath } from '../stores/tabs';
import { loadIntoSession } from '../stores/doc';
import { askAboutConflict, saveEditedMarkdown, savesSettled } from './edit-save';
import { loadEditor } from './editor-loader';
import { newDraftPath, recordVersion, saveFileDialog } from './remd-api';
import { writeDocument } from './tauri-api';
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
  const active = get(activeSession);
  const activeEmpty = get(active.doc) === null && active.lazyPath === null;
  const session = activeEmpty ? active : createSession();
  session.isDraft = true;
  try {
    await loadEditor();
  } catch {
    // Edit mode tries again if it couldn't be fetched.
  }
  const ok = await loadIntoSession(session, draftPath, { force: true });
  if (!ok) {
    session.isDraft = false;
    if (session !== active) session.closed = true;
    return null;
  }
  if (session !== active) {
    addSession(session, active);
    await activateSession(session.id);
  }
  session.editMode.set(true);
  return session;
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

// Save the tab's contents under a path the user picks. The original file is
// never touched; the tab moves to the new file. A draft stops being a draft.
export async function saveDocumentAs(session: DocSession = get(activeSession)): Promise<boolean> {
  const current = get(session.doc);
  if (!current) return false;
  if (session.editConflict) {
    askAboutConflict(session);
    return false;
  }
  session.cancelPendingEdit?.();
  const markdown = session.editedMarkdown ?? current.markdown;
  const oldPath = current.path;
  let dest: string | null;
  try {
    dest = await saveFileDialog(nameOf(oldPath) || 'Untitled.md', 'md', 'Markdown document', dirOf(oldPath) || null);
  } catch (err) {
    addToast({ kind: 'error', message: `Could not open the Save dialog: ${describe(err)}` });
    return false;
  }
  if (!dest) return false;
  if (!/\.(md|markdown)$/i.test(dest)) dest += '.md';
  if (samePath(dest, oldPath)) {
    session.isDraft = false;
    return saveDocument(session);
  }
  try {
    const sha = await writeDocument(dest, markdown, null);
    session.diskSha = sha;
  } catch (err) {
    addToast({ kind: 'error', message: `Couldn't save ${nameOf(dest)}: ${describe(err)}` });
    return false;
  }
  void recordVersion(dest, markdown, 'manual', 'saved as').catch(() => {});
  void recordRecent(dest).catch(() => {});

  // The tab now belongs to the chosen file.
  session.isDraft = false;
  session.editedMarkdown = null;
  session.editorState = null;
  session.sidecarExpect = 'absent';
  session.sidecarConflict = null;
  session.pendingDiskReload = false;
  const ok = await loadIntoSession(session, dest, { force: true });
  if (!ok) {
    addToast({ kind: 'warning', message: `${nameOf(dest)} was saved, but could not be reloaded.` });
    return false;
  }
  addToast({ kind: 'info', message: `Saved as ${nameOf(dest)}.` });
  return true;
}
