// The folder of Markdown notes the vault tools work over: the quick
// switcher, search, tags and backlinks. Remembered between runs (the path
// only; the files are read fresh), and read in the background on launch.
import { get, writable } from 'svelte/store';
import {
  listMarkdownFiles,
  openFolderDialog,
  vaultTags,
  type VaultFile,
  type VaultTag,
} from '../lib/tauri-api';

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
