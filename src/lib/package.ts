// .remd packages: share one document with its annotations and linked files
// as a single file. Export asks where to save; opening a package unpacks it
// the way "When opening .remd files" says (beside the package, into the
// app's cache, or into a folder the user picks).

import { get } from 'svelte/store';
import { activeSession, type DocSession } from '../stores/sessions';
import { settings } from '../stores/settings';
import { addToast } from '../stores/toasts';
import { savesSettled } from './edit-save';
import { chooseFolder, exportPackage, openPackageDialog, saveFileDialog, unpackPackage, type ExportResult, type ImportResult } from './remd-api';

export function isPackagePath(path: string): boolean {
  return /\.remd$/i.test(path);
}

function nameOf(path: string): string {
  return path.split(/[\\/]/).pop() ?? path;
}

function dirOf(path: string): string {
  const i = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'));
  return i > 0 ? path.slice(0, i) : '';
}

export function describeError(err: unknown): string {
  if (err && typeof err === 'object' && 'Io' in err) return String((err as { Io: unknown }).Io);
  if (err instanceof Error) return err.message;
  return String(err);
}

function humanBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(n < 10 * 1024 ? 1 : 0)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

// Pack the active document into a .remd file the user picks (menu →
// Export as package…). Returns the result, or null when cancelled or failed
// (already reported with a toast).
export async function exportCurrentDocument(session: DocSession = get(activeSession)): Promise<ExportResult | null> {
  const current = get(session.doc);
  if (!current) {
    addToast({ kind: 'warning', message: 'Open a document first to share it as a package.' });
    return null;
  }
  const base = nameOf(current.path).replace(/\.(md|markdown)$/i, '');
  let dest: string | null;
  try {
    dest = await saveFileDialog(`${base}.remd`, 'remd', 'remarkdown package', session.isDraft ? null : dirOf(current.path) || null, {
      title: 'Export as package',
    });
  } catch (err) {
    addToast({ kind: 'error', message: `Could not open the Save dialog: ${describeError(err)}` });
    return null;
  }
  if (!dest) return null;
  return exportDocumentTo(session, dest);
}

// Pack the tab's document into `dest` (".remd" added when missing). The
// package is built from the file on disk, so pending edits are written
// first. A new document (a draft) can be packed too: the tab stays a draft.
export async function exportDocumentTo(session: DocSession, dest: string): Promise<ExportResult | null> {
  const current = get(session.doc);
  if (!current) return null;
  if (get(session.editMode)) {
    session.flushPendingEdit?.();
    await savesSettled(session);
    if (session.editConflict) {
      addToast({ kind: 'warning', message: 'Decide about the unsaved changes first, then make the package again.' });
      return null;
    }
  }
  if (!isPackagePath(dest)) dest += '.remd';
  try {
    const result = await exportPackage(current.path, dest);
    const files = `${result.fileCount} file${result.fileCount === 1 ? '' : 's'}`;
    addToast({
      kind: 'info',
      message: `Packed “${result.title}” (${files}, ${humanBytes(result.bytes)}) into ${nameOf(result.packagePath)}.`,
    });
    if (result.skipped.length > 0) {
      const names = result.skipped.slice(0, 3).join(', ');
      const more = result.skipped.length > 3 ? ` and ${result.skipped.length - 3} more` : '';
      addToast({
        kind: 'warning',
        message: `Left out ${result.skipped.length} linked file${result.skipped.length === 1 ? '' : 's'} that couldn't be packed (${names}${more}).`,
      });
    }
    return result;
  } catch (err) {
    addToast({ kind: 'error', message: `Could not make the package: ${describeError(err)}` });
    return null;
  }
}

// Unpack a .remd package following the user's setting. Returns the opened
// document's location, or null when the user cancelled "Ask where".
export async function resolvePackage(packagePath: string): Promise<ImportResult | null> {
  const setting = get(settings).remdOpenMode;
  let mode: 'beside' | 'folder' | 'cache';
  let folder: string | null = null;
  if (setting === 'ask') {
    const chosen = await chooseFolder();
    if (!chosen) return null;
    mode = 'folder';
    folder = chosen;
  } else {
    mode = setting;
  }
  const result = await unpackPackage(packagePath, mode, folder);
  if (result.fromCache) {
    addToast({ kind: 'info', message: `Opened “${result.title}” from the package cache.` });
  } else {
    const files = `${result.fileCount} file${result.fileCount === 1 ? '' : 's'}`;
    addToast({ kind: 'info', message: `Unpacked “${result.title}” (${files}) into ${nameOf(result.folder)}.` });
  }
  return result;
}

// "Open a package." in the menu / command palette: ask for the .remd file,
// then open it through openPaths (so the open-mode setting applies).
export async function openPackageViaDialog(): Promise<void> {
  let path: string | null;
  try {
    path = await openPackageDialog();
  } catch (err) {
    addToast({ kind: 'error', message: `Could not open the package dialog: ${describeError(err)}` });
    return;
  }
  if (!path) return;
  const { openPaths } = await import('./open-files');
  await openPaths([path]);
}
