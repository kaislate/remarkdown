// The folder of Markdown notes the vault tools work over: the quick
// switcher, search, tags and backlinks. Remembered between runs (the path
// only; the files are read fresh), and read in the background on launch.
import { get, writable } from 'svelte/store';
import {
  createDocumentIfMissing,
  listMarkdownFiles,
  openFolderDialog,
  vaultTags,
  type VaultFile,
  type VaultTag,
} from '../lib/tauri-api';
import { openPaths } from '../lib/open-files';
import { platform } from '../lib/platform';
import { addToast } from './toasts';
import { samePath } from './tabs';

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
export const graphOpen = writable(false);

// A refresh asked twice (the button and the palette) must not let the older
// answer land last.
let generation = 0;

export async function refreshVault(): Promise<void> {
  const root = get(vaultRoot);
  const mine = ++generation;
  if (!root) {
    vaultFiles.set([]);
    vaultTagList.set([]);
    return;
  }
  try {
    const files = await listMarkdownFiles(root);
    const tags = await vaultTags(root);
    if (mine !== generation) return;
    vaultFiles.set(files);
    vaultTagList.set(tags);
  } catch {
    // Gone, moved, or no longer readable: nothing to show (the path stays,
    // so a fixed folder comes back).
    if (mine !== generation) return;
    vaultFiles.set([]);
    vaultTagList.set([]);
  }
}

// Forget the vault: no more rail, files or tags (the folder itself is
// untouched).
export function closeVault(): void {
  generation += 1;
  vaultRoot.set(null);
  vaultFiles.set([]);
  vaultTagList.set([]);
  try {
    localStorage.removeItem(KEY);
  } catch {
    // nothing stored anyway
  }
}

// A wiki link to an alias (`[[Alias]]`) names the note that declares it:
// its path is given back instead of the alias's (which is not a file).
// Matching is by file name without extension, as a bare `[[…]]` link is.
export function resolveVaultAlias(path: string): string {
  const files = get(vaultFiles);
  // A real file is never redirected: an alias must not hijack an ordinary
  // link to a note that exists.
  if (files.some((f) => samePath(f.path, path))) return path;
  const name = (path.split(/[\\/]/).pop() ?? '').replace(/\.[^.]+$/, '').toLowerCase();
  if (!name) return path;
  const matches = files.filter((f) => f.aliases.some((a) => a.toLowerCase() === name));
  if (matches.length === 0) return path;
  const dir = path.slice(0, Math.max(path.lastIndexOf('\\'), path.lastIndexOf('/')) + 1).toLowerCase();
  const near = matches.filter((f) => f.path.toLowerCase().startsWith(dir));
  // The one in the same folder wins; a name two notes claim is left alone
  // rather than sending the user to a coin-flipped one.
  if (near.length === 1) return near[0].path;
  return matches.length === 1 ? matches[0].path : path;
}

// Today's note in the vault root: opened if it exists, made if not.
export async function openDailyNote(): Promise<void> {
  if (!get(vaultRoot) && !(await chooseVault())) return;
  const root = get(vaultRoot)!;
  const now = new Date();
  const date = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  // The platform's separator (a vault folder can have the other one in its
  // name on macOS or Linux).
  const sep = platform() !== 'windows' ? '/' : root.includes('/') && !root.includes('\\') ? '/' : '\\';
  const path = `${root.replace(/[\\/]+$/, '')}${sep}${date}.md`;
  try {
    // Made only if nothing is there, in one step: a note that exists (even
    // one that can't be read right now) is never replaced.
    if (await createDocumentIfMissing(path, `# ${date}\n\n`)) await refreshVault();
  } catch (e) {
    addToast({ kind: 'error', message: `Could not make today's note: ${String(e)}` });
    return;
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
