// The folder of Markdown notes the vault tools work over: the quick
// switcher, search, tags and backlinks. Remembered between runs (the path
// only; the files are read fresh), and read in the background on launch.
import { get, writable } from 'svelte/store';
import {
  checkPathsExist,
  listMarkdownFiles,
  openFolderDialog,
  vaultTags,
  writeDocument,
  type VaultFile,
  type VaultTag,
} from '../lib/tauri-api';
import { openPaths } from '../lib/open-files';
import { addToast } from './toasts';

const KEY = 'rmd-vault';

function remembered(): string | null {
  try {
    return localStorage.getItem(KEY);
  } catch {
    return null; // no storage: the vault just isn't remembered
  }
}

export const vaultRoot = writable<string | null>(remembered());
export const vaultFiles = writable<VaultFile[]>([]);
export const vaultTagList = writable<VaultTag[]>([]);
// The overlays, so the command palette can open them.
export const switcherOpen = writable(false);
export const vaultSearchOpen = writable(false);

export async function refreshVault(): Promise<void> {
  const root = get(vaultRoot);
  if (!root) {
    vaultFiles.set([]);
    vaultTagList.set([]);
    return;
  }
  try {
    vaultFiles.set(await listMarkdownFiles(root));
    vaultTagList.set(await vaultTags(root));
  } catch {
    // Gone, moved, or no longer readable: nothing to show (the path stays,
    // so a fixed folder comes back).
    vaultFiles.set([]);
    vaultTagList.set([]);
  }
}

// A wiki link to an alias (`[[Alias]]`) names the note that declares it:
// its path is given back instead of the alias's (which is not a file).
// Matching is by file name without extension, as a bare `[[…]]` link is.
export function resolveVaultAlias(path: string): string {
  const name = (path.split(/[\\/]/).pop() ?? '').replace(/\.[^.]+$/, '').toLowerCase();
  if (!name) return path;
  for (const file of get(vaultFiles)) {
    if (file.aliases.some((a) => a.toLowerCase() === name)) return file.path;
  }
  return path;
}

// Today's note in the vault root: opened if it exists, made if not.
export async function openDailyNote(): Promise<void> {
  if (!get(vaultRoot) && !(await chooseVault())) return;
  const root = get(vaultRoot)!;
  const now = new Date();
  const date = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  const sep = root.includes('\\') ? '\\' : '/';
  const path = `${root.replace(/[\\/]+$/, '')}${sep}${date}.md`;
  let exists = false;
  try {
    exists = (await checkPathsExist([path]))[0];
  } catch {
    exists = false;
  }
  if (!exists) {
    try {
      await writeDocument(path, `# ${date}\n\n`, null);
    } catch (e) {
      addToast({ kind: 'error', message: `Could not make today's note: ${String(e)}` });
      return;
    }
    await refreshVault();
  }
  await openPaths([path]);
}

// Picks a folder in the system dialog (the user chooses it) and remembers
// it. Resolves to whether one was picked.
export async function chooseVault(): Promise<boolean> {
  let picked: string | null = null;
  try {
    picked = await openFolderDialog();
  } catch {
    picked = null;
  }
  if (!picked) return false;
  vaultRoot.set(picked);
  try {
    localStorage.setItem(KEY, picked);
  } catch {
    // not remembered; still used this run
  }
  await refreshVault();
  return true;
}
