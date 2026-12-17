// Version history for the active document in the UI (panel + preview).
// The backend (src-tauri/src/history.rs) owns the store and its rules; this
// only fetches, pins, restores and refreshes what the panel shows.

import { writable, get } from 'svelte/store';
import {
  listVersions,
  readVersion,
  restoreVersion,
  setVersionPinned,
  type Version,
  type VersionContent,
} from '../lib/remd-api';
import { loadIntoSession } from './doc';
import { addToast } from './toasts';
import type { DocSession } from './sessions';

export interface HistoryState {
  path: string | null;
  versions: Version[];
  loading: boolean;
  error: string | null;
}

export const historyState = writable<HistoryState>({
  path: null,
  versions: [],
  loading: false,
  error: null,
});

function describe(err: unknown): string {
  if (err && typeof err === 'object' && 'Io' in err) return String((err as { Io: unknown }).Io);
  if (err instanceof Error) return err.message;
  return String(err);
}

// Load the timeline for `path`. A late response from an older document is
// dropped so switching tabs never shows another file's history.
export async function loadHistory(path: string): Promise<void> {
  historyState.set({ path, versions: [], loading: true, error: null });
  try {
    const versions = await listVersions(path);
    const current = get(historyState);
    if (current.path !== path) return;
    historyState.set({ path, versions, loading: false, error: null });
  } catch (err) {
    const current = get(historyState);
    if (current.path !== path) return;
    historyState.set({ path, versions: [], loading: false, error: describe(err) });
  }
}

export async function refreshHistory(path: string): Promise<void> {
  const current = get(historyState);
  if (current.path !== path) return;
  try {
    const versions = await listVersions(path);
    const now = get(historyState);
    if (now.path !== path) return;
    historyState.set({ path, versions, loading: false, error: null });
  } catch (err) {
    const now = get(historyState);
    if (now.path !== path) return;
    historyState.set({ ...now, error: describe(err) });
  }
}

export function clearHistory(): void {
  historyState.set({ path: null, versions: [], loading: false, error: null });
}

export async function readVersionContent(path: string, id: string): Promise<VersionContent> {
  return await readVersion(path, id);
}

export async function toggleVersionPinned(path: string, id: string, pinned: boolean): Promise<void> {
  try {
    const updated = await setVersionPinned(path, id, pinned);
    historyState.update((s) => {
      if (s.path !== path) return s;
      return {
        ...s,
        versions: s.versions.map((v) => (v.id === id ? updated : v)),
      };
    });
  } catch (err) {
    addToast({ kind: 'error', message: `Could not ${pinned ? 'pin' : 'unpin'} the version: ${describe(err)}` });
  }
}

// Put a version's text back in the file and in the open tab. The current
// disk text is snapshotted first by the backend, and the restored text is
// recorded as a new version, so this is always undoable from the timeline.
export async function restoreHistoryVersion(
  session: DocSession,
  path: string,
  id: string,
): Promise<boolean> {
  if (session.isDraft) return false;
  // Unsaved edit-mode text would otherwise overwrite the restored version
  // on the next debounce / flush.
  session.cancelPendingEdit?.();
  session.discardPendingEdits = true;
  session.editedMarkdown = null;
  session.editorState = null;
  try {
    await restoreVersion(path, id);
    await loadIntoSession(session, path, { force: true });
  } catch (err) {
    addToast({ kind: 'error', message: `Could not restore the version: ${describe(err)}` });
    return false;
  } finally {
    session.discardPendingEdits = false;
  }
  addToast({ kind: 'info', message: 'Version restored. The previous text is kept in the history.' });
  await loadHistory(path);
  return true;
}
