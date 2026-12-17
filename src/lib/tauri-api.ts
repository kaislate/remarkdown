import { invoke, convertFileSrc } from '@tauri-apps/api/core';
import type { OS } from './platform';

export interface ReadDocumentResult {
  path: string;
  dir: string;
  markdown: string;
  sidecarRaw: string | null;
  // sha256 of the annotations file as read: saves refuse to overwrite a
  // file that no longer matches it.
  sidecarSha256: string | null;
  // A sidecar is there but will never load: it's too large, isn't an
  // ordinary file (a folder, or a link to a device), or isn't text. Any
  // other read error fails readDocument, as it may pass.
  sidecarUnreadable?: boolean;
  sha256: string;
  bytes: number;
}

export async function openFileDialog(): Promise<string | null> {
  const result = await invoke<string | null>('open_file_dialog');
  return result;
}

// ── Vault: a folder of Markdown (commands.rs) ─────────────────────────────

export interface VaultFile {
  path: string;
  rel: string;
  name: string;
  // Front matter aliases: other names [[…]] links may use.
  aliases: string[];
}

export interface CssSnippet {
  name: string;
  css: string;
}

export interface VaultLink {
  from: string;
  to: string;
}

// Which notes link to which (for the graph view).
export async function vaultLinks(root: string): Promise<VaultLink[]> {
  return await invoke<VaultLink[]>('vault_links', { root });
}

// The user's own CSS from the snippets folder, and where that folder is.
export async function loadCssSnippets(): Promise<CssSnippet[]> {
  return await invoke<CssSnippet[]>('load_css_snippets');
}

export async function cssSnippetsDir(): Promise<string> {
  return await invoke<string>('css_snippets_dir');
}

export interface VaultMatch {
  path: string;
  rel: string;
  line: number;
  text: string;
}

export interface VaultTag {
  tag: string;
  count: number;
}

// A folder, chosen by the user in the system dialog.
export async function openFolderDialog(): Promise<string | null> {
  return await invoke<string | null>('open_folder_dialog');
}

// Every Markdown document below it (hidden folders and links are skipped).
export async function listMarkdownFiles(root: string): Promise<VaultFile[]> {
  return await invoke<VaultFile[]>('list_markdown_files', { root });
}

// Case-insensitive text search, one entry per matching line. `path` keeps
// only files whose vault path contains it (applied before the result cap).
export async function searchVault(root: string, query: string, path?: string): Promise<VaultMatch[]> {
  return await invoke<VaultMatch[]>('search_vault', { root, query, path: path ?? null });
}

// #tags across the vault, most used first.
export async function vaultTags(root: string): Promise<VaultTag[]> {
  return await invoke<VaultTag[]>('vault_tags', { root });
}

export interface AnnotationMatch {
  document: string;
  rel: string;
  id: string;
  kind: string;
  text: string;
  body: string;
  lines: [number, number] | null;
}

// The vault's annotations (every sidecar) whose marked text or note matches.
export async function searchAnnotations(root: string, query: string): Promise<AnnotationMatch[]> {
  return await invoke<AnnotationMatch[]>('search_annotations', { root, query });
}

// A picture for the editor's Image button; starts in the document's folder.
export async function openImageDialog(startDir?: string): Promise<string | null> {
  return await invoke<string | null>('open_image_dialog', { startDir: startDir ?? null });
}

// Saves a pasted picture beside the document (base64 bytes) and returns its
// path (commands.rs save_pasted_image).
export async function savePastedImage(docPath: string, name: string, data: string): Promise<string> {
  return await invoke<string>('save_pasted_image', { docPath, name, data });
}

// A file on a share that has stopped answering (a stalled network mount, a
// link into a /net automount) keeps a read waiting for good, and opens run
// one at a time (runOpenExclusive), so every later open in the window would
// wait with it, at every launch if it's a saved tab. Past this, reading or
// looking for a file fails as a read error does. A real document is read
// long before: it's at most 50 MB, and usually a few KB.
export const FILE_WAIT_MS = 60_000;

function withinFileWait<T>(call: Promise<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject({ Io: 'it took over a minute to answer' }), FILE_WAIT_MS);
    call.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (err: unknown) => {
        clearTimeout(timer);
        reject(err);
      },
    );
  });
}

// Rust returns fields with snake_case by default in tauri 2.x unless configured.
// We remap once here so the rest of the frontend sees camelCase only.
function mapReadDocument(raw: any): ReadDocumentResult {
  return {
    path: raw.path,
    dir: raw.dir,
    markdown: raw.markdown,
    sidecarRaw: raw.sidecar_raw ?? raw.sidecarRaw ?? null,
    sidecarSha256: raw.sidecar_sha256 ?? raw.sidecarSha256 ?? null,
    sidecarUnreadable: raw.sidecar_unreadable ?? raw.sidecarUnreadable ?? false,
    sha256: raw.sha256,
    bytes: raw.bytes,
  };
}

// One read asked for early, before the rest of startup is done (App starts
// the launched file while settings are still loading). The next read of the
// same path gets that answer instead of asking again; it is used once, so a
// later reload after an outside edit still sees the disk. Kept only for a
// short while, in case nothing ever asks for it.
const PREFETCH_TTL_MS = 15_000;
interface Prefetched {
  path: string;
  at: number;
  result: Promise<ReadDocumentResult>;
  timer: ReturnType<typeof setTimeout> | null;
}
let prefetched: Prefetched | null = null;

export function prefetchDocument(path: string): void {
  if (prefetched?.path === path && Date.now() - prefetched.at < PREFETCH_TTL_MS) return;
  const result = withinFileWait(invoke<any>('read_document', { path })).then(mapReadDocument);
  // Whoever asks for it reports a failure; an unanswered one is not
  // unhandled.
  result.catch(() => {});
  const entry: Prefetched = { path, at: Date.now(), result, timer: null };
  // Forget it by itself: an unused read can hold a whole document, and an
  // old one must never be handed out later.
  entry.timer = setTimeout(() => {
    if (prefetched === entry) prefetched = null;
  }, PREFETCH_TTL_MS);
  prefetched = entry;
}

export async function readDocument(path: string): Promise<ReadDocumentResult> {
  const early = prefetched;
  if (early && early.path === path && Date.now() - early.at < PREFETCH_TTL_MS) {
    prefetched = null;
    if (early.timer) clearTimeout(early.timer);
    return early.result;
  }
  return mapReadDocument(await withinFileWait(invoke<any>('read_document', { path })));
}

// What the annotations file is believed to hold (commands.rs SidecarExpect):
// the sha last read or written, 'absent' when none was seen, 'any' to skip
// the check.
export type SidecarExpect = { sha: string } | 'absent' | 'any';

// Returns the sha256 of what was written. Rust refuses with
// { Conflict: diskSha } when the annotations file is no longer `expected`.
export async function writeSidecar(mdPath: string, json: string, expected: SidecarExpect = 'any'): Promise<string> {
  return await invoke<string>('write_sidecar', { mdPath, json, expected });
}

// Moves the annotations file aside as `<name>.theirs-<time>`, returning where
// it went (null when there was none), before writing over it after a conflict.
export async function setAsideSidecar(mdPath: string): Promise<string | null> {
  return await invoke<string | null>('set_aside_sidecar', { mdPath });
}

// Returns the sha256 of what was written. With `expectedSha`, Rust refuses
// with { Conflict: diskSha } when the file changed on disk since then.
export async function writeDocument(path: string, markdown: string, expectedSha: string | null = null): Promise<string> {
  return await invoke<string>('write_document', { path, markdown, expectedSha256: expectedSha });
}

// Creates the document only if nothing is there (never replaces one), in one
// step; resolves to whether it created it.
export async function createDocumentIfMissing(path: string, markdown: string): Promise<boolean> {
  return await invoke<boolean>('create_document_if_missing', { path, markdown });
}

export async function pushRecent(path: string, max?: number): Promise<string[]> {
  return await invoke<string[]>('push_recent', { path, max });
}

export async function listRecent(): Promise<string[]> {
  return await invoke<string[]>('list_recent');
}

export async function clearRecent(): Promise<void> {
  await invoke('clear_recent');
}

export async function removeRecent(path: string): Promise<string[]> {
  return await invoke<string[]>('remove_recent', { path });
}

export async function checkPathsExist(paths: string[]): Promise<boolean[]> {
  return await withinFileWait(invoke<boolean[]>('check_paths_exist', { paths }));
}

// Per saved tab: gone, fine, or there but unreadable (with the error
// read_document would give).
export type SavedTabCheck = 'Missing' | 'Readable' | { Unreadable: unknown };

export async function checkSavedTabs(paths: string[]): Promise<SavedTabCheck[]> {
  return await withinFileWait(invoke<SavedTabCheck[]>('check_saved_tabs', { paths }));
}

export function toAssetUrl(absolutePath: string): string {
  return convertFileSrc(absolutePath);
}

// Moves a sidecar that couldn't be loaded aside; returns where to, or null
// when there's no sidecar any more (nothing to back up).
export async function backupCorruptSidecar(mdPath: string): Promise<string | null> {
  return await invoke<string | null>('backup_corrupt_sidecar', { mdPath });
}

export async function loadSettingsJson(): Promise<string | null> {
  return await invoke<string | null>('load_settings');
}

// App-state saves go out one at a time, in order: two in flight at once (a
// setting changed while the last write was still going) could finish out of
// order and let an older snapshot win on disk.
function inOrder<A extends unknown[]>(fn: (...args: A) => Promise<void>): (...args: A) => Promise<void> {
  let chain: Promise<unknown> = Promise.resolve();
  return (...args: A) => {
    const run = chain.then(() => fn(...args));
    chain = run.catch(() => {});
    return run;
  };
}

export const saveSettingsJson = inOrder(async (json: string) => {
  await invoke('save_settings', { json });
});

export async function loadReadingProgressJson(): Promise<string | null> {
  return await invoke<string | null>('load_reading_progress');
}

export const saveReadingProgressJson = inOrder(async (json: string) => {
  await invoke('save_reading_progress', { json });
});

export async function ensureWelcomeDoc(): Promise<string> {
  return await invoke<string>('ensure_welcome_doc');
}

// ---------------------------------------------------------------------------
// Launch-file handling. Rust queues paths from our own argv and from second
// launches (single instance); we drain the queue on startup and whenever Rust
// emits 'open-requested'.

// A file to open and, if it was named with one (`notes.md:42`), the source
// lines to land on: 1-based, inclusive (launch.rs split_place).
export interface PendingOpen {
  path: string;
  line?: number;
  endLine?: number;
}

const isLine = (n: unknown): n is number => typeof n === 'number' && Number.isInteger(n) && n > 0 && n < 10_000_000;

export async function takePendingOpens(): Promise<PendingOpen[]> {
  let raw: unknown;
  try {
    raw = await invoke<unknown>('take_pending_opens');
  } catch {
    return []; // non-Tauri host
  }
  if (!Array.isArray(raw)) return [];
  const out: PendingOpen[] = [];
  for (const o of raw as Array<Partial<PendingOpen> | null>) {
    if (!o || typeof o.path !== 'string') continue;
    if (!isLine(o.line)) {
      out.push({ path: o.path });
      continue;
    }
    const end = isLine(o.endLine) ? Math.max(o.endLine, o.line) : o.line;
    out.push({ path: o.path, line: o.line, endLine: end });
  }
  return out;
}

export async function openDocumentWindow(path: string, lines?: { start: number; end: number }): Promise<void> {
  await invoke('open_document_window', lines ? { path, line: lines.start, endLine: lines.end } : { path });
}

export async function loadSessionJson(): Promise<string | null> {
  return await invoke<string | null>('load_session');
}

export const saveSessionJson = inOrder(async (json: string) => {
  await invoke('save_session', { json });
});

// Outside Tauri (vitest, Playwright) listen() rejects. The local set keeps
// the callback reachable so tests — and the e2e bridge — can fire it.
const localOpenRequested = new Set<() => void>();

export async function onOpenRequested(cb: () => void): Promise<() => void> {
  localOpenRequested.add(cb);
  let unlisten: (() => void) | null = null;
  try {
    const { listen } = await import('@tauri-apps/api/event');
    unlisten = await listen('open-requested', () => cb());
  } catch {
    // non-Tauri host
  }
  return () => {
    localOpenRequested.delete(cb);
    unlisten?.();
  };
}

export function fireOpenRequestedForTests(): void {
  for (const cb of [...localOpenRequested]) cb();
}

// The current webview window's label ('main' for the first window,
// 'doc-N' for windows opened in new-window mode). 'main' outside Tauri.
export function windowLabel(): string {
  try {
    const internals = (window as unknown as {
      __TAURI_INTERNALS__?: { metadata?: { currentWindow?: { label?: string } } };
    }).__TAURI_INTERNALS__;
    return internals?.metadata?.currentWindow?.label ?? 'main';
  } catch {
    return 'main';
  }
}

// ---------------------------------------------------------------------------
// Default app (Windows). Windows only lets the user make the final choice;
// makeDefaultApp registers remarkdown and opens the right Windows UI for it.

export interface DefaultAppStatus {
  supported: boolean;
  md: boolean;
  markdown: boolean;
}

export async function defaultAppStatus(): Promise<DefaultAppStatus> {
  return await invoke<DefaultAppStatus>('default_app_status');
}

export async function makeDefaultApp(): Promise<void> {
  await invoke('make_default_app');
}

// Opens the file's folder in the file manager (Explorer, Finder, ...) with the file selected.
export async function revealInFolder(path: string): Promise<void> {
  await invoke('reveal_in_folder', { path });
}

// Opens a document's web or mail link in the user's browser or mail app.
// Rust takes only http(s) and mailto (shell.rs, external_url).
export async function openExternal(url: string): Promise<void> {
  await invoke('open_external', { url });
}

// Which OS and kind of desktop we're on; see platform.ts for the cached view.
export async function desktopEnv(): Promise<{ os: OS; tiling: boolean }> {
  return await invoke<{ os: OS; tiling: boolean }>('desktop_env');
}

// Downloads the console CLI (the headless commands and the MCP server) and
// returns where it was saved (addon.rs verifies its signature first).
export async function downloadCli(): Promise<{ path: string }> {
  return await invoke<{ path: string }>('download_cli');
}

// Version history, .remd packages, dialogs and drafts (lib/remd-api.ts).
export * from './remd-api';
