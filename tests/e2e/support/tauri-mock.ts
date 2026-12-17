// tests/e2e/support/tauri-mock.ts
// A localStorage-backed stand-in for @tauri-apps/api/core used by Playwright E2E.

// Stub classes required by @tauri-apps/plugin-fs (which imports from @tauri-apps/api/core
// via the vite alias). These are never actually called in the browser mock — they just
// need to exist so the build doesn't fail with "not exported" errors.
export class Resource {
  protected rid!: number;
  async close(): Promise<void> { /* no-op */ }
}
export class Channel<T = unknown> {
  id: number = 0;
  onmessage: (response: T) => void = () => { /* no-op */ };
}

interface Doc { markdown: string; sidecar_raw: string | null; sha256: string; bytes: number; }

function docKey(path: string): string { return `rmd-doc::${path}`; }
function sidecarKey(path: string): string { return `rmd-sidecar::${path}`; }
function hashBytes(bytes: Uint8Array): string {
  let h = 0;
  for (const b of bytes) h = ((h << 5) - h + b) | 0;
  return (h >>> 0).toString(16).padStart(64, '0');
}

const DRAFTS = '/appdata/drafts';

function seedDoc(path: string, markdown: string): void {
  const bytes = new TextEncoder().encode(markdown);
  localStorage.setItem(docKey(path), JSON.stringify({
    markdown,
    sidecar_raw: null,
    sha256: hashBytes(bytes),
    bytes: bytes.length,
  }));
}

function getDoc(path: string): Doc | null {
  const raw = localStorage.getItem(docKey(path));
  return raw ? (JSON.parse(raw) as Doc) : null;
}

export async function invoke(cmd: string, args?: Record<string, unknown>): Promise<unknown> {
  switch (cmd) {
    case 'desktop_env':
      return (window as any).__E2E_PLATFORM__ ?? { os: 'windows', tiling: false };
    case 'open_file_dialog': {
      const path = (window as any).__E2E_DIALOG_PATH__ ?? null;
      return path;
    }
    case 'open_image_dialog': {
      (window as any).__E2E_IMAGE_DIALOG_START__ = (args as any)?.startDir ?? null;
      return (window as any).__E2E_IMAGE_PICK__ ?? null;
    }
    case 'read_document': {
      const path = args?.path as string;
      const doc = getDoc(path);
      if (!doc) throw { Io: `File not found: ${path}` };
      const sidecar_raw = localStorage.getItem(sidecarKey(path));
      return {
        path,
        dir: path.split(/[\\/]/).slice(0, -1).join('/') || '/',
        markdown: doc.markdown,
        sidecar_raw,
        sha256: doc.sha256,
        bytes: doc.bytes,
      };
    }
    case 'write_sidecar': {
      const mdPath = args?.mdPath as string;
      const json = args?.json as string;
      localStorage.setItem(sidecarKey(mdPath), json);
      return;
    }
    case 'write_document': {
      const path = args?.path as string;
      const markdown = args?.markdown as string;
      const expected = args?.expectedSha256 as string | null | undefined;
      const onDisk = getDoc(path);
      if (expected && onDisk && onDisk.sha256 !== expected) throw { Conflict: onDisk.sha256 };
      const bytes = new TextEncoder().encode(markdown);
      localStorage.setItem(docKey(path), JSON.stringify({
        markdown,
        sidecar_raw: localStorage.getItem(sidecarKey(path)),
        sha256: hashBytes(bytes),
        bytes: bytes.length,
      }));
      const writes = (window as any).__E2E_WRITES__ ?? [];
      writes.push({ path, markdown });
      (window as any).__E2E_WRITES__ = writes;
      return hashBytes(bytes);
    }
    case 'push_recent': {
      const path = args?.path as string;
      const list = JSON.parse(localStorage.getItem('rmd-recent') ?? '[]');
      const next = [path, ...list.filter((p: string) => p !== path)].slice(0, 10);
      localStorage.setItem('rmd-recent', JSON.stringify(next));
      return next;
    }
    case 'list_recent': {
      return JSON.parse(localStorage.getItem('rmd-recent') ?? '[]');
    }
    case 'clear_recent': {
      localStorage.removeItem('rmd-recent');
      return;
    }
    case 'check_paths_exist': {
      const paths = args?.paths as string[];
      return paths.map((p) => getDoc(p) !== null);
    }
    case 'check_saved_tabs': {
      const paths = args?.paths as string[];
      return paths.map((p) => (getDoc(p) !== null ? 'Readable' : 'Missing'));
    }
    // Reading-progress persistence (stores/reading-progress.ts). Without
    // these the app's debounced save throws an unhandled rejection on
    // every scroll, which shows up as a page error in every spec.
    case 'load_reading_progress': {
      return localStorage.getItem('rmd-reading-progress');
    }
    case 'save_reading_progress': {
      localStorage.setItem('rmd-reading-progress', args?.json as string);
      return;
    }
    case 'take_pending_opens': {
      // As launch.rs sends them: { path, line?, endLine? }. Specs may
      // queue a bare path for a file opened without a place.
      const queued: Array<string | { path: string; line?: number; endLine?: number }> = (window as any).__E2E_PENDING_OPENS__ ?? [];
      (window as any).__E2E_PENDING_OPENS__ = [];
      return queued.map((o) => (typeof o === 'string' ? { path: o } : o));
    }
    case 'open_document_window': {
      const opened = (window as any).__E2E_WINDOWS__ ?? [];
      opened.push(args?.path);
      (window as any).__E2E_WINDOWS__ = opened;
      return;
    }
    case 'reveal_in_folder': {
      const revealed = (window as any).__E2E_REVEALED__ ?? [];
      revealed.push(args?.path);
      (window as any).__E2E_REVEALED__ = revealed;
      return;
    }
    case 'open_external': {
      const opened = (window as any).__E2E_EXTERNAL__ ?? [];
      opened.push(args?.url);
      (window as any).__E2E_EXTERNAL__ = opened;
      return;
    }
    case 'plugin:app|version':
      // Off by default (no pre-release tag in specs); screenshot specs set
      // __E2E_APP_VERSION__ to show the window exactly as a build does.
      return (window as any).__E2E_APP_VERSION__ ?? null;
    case 'plugin:clipboard-manager|write_text':
      (window as any).__E2E_CLIPBOARD__ = (args as any)?.text ?? '';
      return;
    case 'plugin:clipboard-manager|read_text':
      return (window as any).__E2E_CLIPBOARD__ ?? '';
    case 'default_app_status':
      return { supported: false, md: false, markdown: false };
    case 'load_settings':
      // Specs behave like an existing install (no first-run dialog) unless
      // they set __E2E_FRESH_INSTALL__ before the app loads.
      // Nor do they get "What's new" (WhatsNew.svelte) over the page,
      // unless they set __E2E_WHATS_NEW__: it counts as seen.
      {
        const stored = localStorage.getItem('rmd-settings')
          ?? ((window as any).__E2E_FRESH_INSTALL__ ? null : JSON.stringify({ schemaVersion: 1, onboardingCompleted: true }));
        if (stored === null || (window as any).__E2E_WHATS_NEW__) return stored;
        try {
          const s = JSON.parse(stored);
          return JSON.stringify({ whatsNewSeen: '999.0.0', ...s });
        } catch {
          return stored;
        }
      }
    case 'save_settings':
      localStorage.setItem('rmd-settings', args?.json as string);
      return;
    case 'load_session':
      return localStorage.getItem('rmd-session');
    case 'save_session':
      localStorage.setItem('rmd-session', args?.json as string);
      return;
    case 'startup_trace':
      // Tracing is off unless REMARKDOWN_STARTUP_TRACE is set for the real app.
      return;
    // New Document drafts (doc-actions.ts): plain documents under a fake
    // app-data folder, created empty like the real command does.
    case 'new_draft_path': {
      for (let n = 1; ; n++) {
        const path = `${DRAFTS}/${n === 1 ? 'Untitled.md' : `Untitled ${n}.md`}`;
        if (getDoc(path)) continue;
        seedDoc(path, '');
        return path;
      }
    }
    case 'list_drafts': {
      const found: string[] = [];
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (!k?.startsWith(docKey(`${DRAFTS}/`))) continue;
        const path = k.slice(docKey('').length);
        if (getDoc(path)!.markdown.trim() === '') continue;
        found.push(path);
      }
      return found;
    }
    case 'discard_draft': {
      const path = args?.path as string;
      if (!path.startsWith(`${DRAFTS}/`)) throw { Io: `${path} is not a draft` };
      localStorage.removeItem(docKey(path));
      localStorage.removeItem(sidecarKey(path));
      return;
    }
    case 'save_file_dialog': {
      (window as any).__E2E_SAVE_DIALOG_ARGS__ = args;
      return (window as any).__E2E_SAVE_PATH__ ?? null;
    }
    // Version history: kept in memory for the page's life.
    case 'record_version': {
      const path = args?.path as string;
      const markdown = args?.markdown as string;
      const versions = (window as any).__E2E_VERSIONS__ ?? {};
      const list = versions[path] ?? [];
      const bytes = new TextEncoder().encode(markdown);
      const sha256 = hashBytes(bytes);
      if (list[0]?.sha256 === sha256) return list[0];
      const now = Date.now();
      const v = {
        id: `v${now}-${list.length}`, sha256, bytes: bytes.length, savedAt: new Date(now).toISOString(),
        savedAtMs: now, source: args?.source, label: args?.label ?? undefined, pinned: false,
        markdown,
      };
      versions[path] = [v, ...list];
      (window as any).__E2E_VERSIONS__ = versions;
      return v;
    }
    case 'read_version': {
      // Seeded versions may carry their text; recorded ones keep it below.
      const list = ((window as any).__E2E_VERSIONS__ ?? {})[args?.path as string] ?? [];
      const v = list.find((x: { id: string }) => x.id === args?.id);
      if (!v) throw { Io: `no version ${args?.id}` };
      const { markdown, ...version } = v;
      return { version, markdown: markdown ?? '' };
    }
    case 'list_versions':
      return ((window as any).__E2E_VERSIONS__ ?? {})[args?.path as string] ?? [];
    // .remd packages: the "package" is the document's text, stored under
    // the package's path; unpacking writes it into <name>.remarkdown/.
    case 'export_package': {
      const docPath = args?.docPath as string;
      const destPath = args?.destPath as string;
      const doc = getDoc(docPath);
      if (!doc) throw { Io: `File not found: ${docPath}` };
      const main = docPath.split(/[\\/]/).pop()!;
      localStorage.setItem(`rmd-pkg::${destPath}`, JSON.stringify({ main, markdown: doc.markdown }));
      return {
        packagePath: destPath, title: main.replace(/\.md$/i, ''), main, fileCount: 1, notes: 0, assets: 0,
        bytes: doc.bytes, sidecarIncluded: false, skipped: [],
      };
    }
    case 'unpack_package': {
      const packagePath = args?.packagePath as string;
      const raw = localStorage.getItem(`rmd-pkg::${packagePath}`);
      if (!raw) throw { Io: 'not a remarkdown package' };
      const { main, markdown } = JSON.parse(raw) as { main: string; markdown: string };
      const parent = packagePath.split(/[\\/]/).slice(0, -1).join('/');
      const stem = packagePath.split(/[\\/]/).pop()!.replace(/\.remd$/i, '');
      const folder = `${args?.mode === 'folder' ? args?.folder : parent}/${stem}.remarkdown`;
      seedDoc(`${folder}/${main}`, markdown);
      (window as any).__E2E_UNPACKS__ = [...((window as any).__E2E_UNPACKS__ ?? []), { packagePath, mode: args?.mode }];
      return { mainPath: `${folder}/${main}`, folder, title: stem, fileCount: 1, packagePath, fromCache: false };
    }
    case 'open_package_dialog':
      return (window as any).__E2E_PACKAGE_PICK__ ?? null;
    case 'backup_corrupt_sidecar': {
      const path = args?.mdPath as string;
      const raw = localStorage.getItem(sidecarKey(path));
      if (raw === null) return null; // nothing left to back up
      const backupKey = `${sidecarKey(path)}.corrupt-${Date.now()}`;
      localStorage.setItem(backupKey, raw);
      localStorage.removeItem(sidecarKey(path));
      return backupKey;
    }
  }
  throw new Error(`[mock] unhandled command: ${cmd}`);
}

export function convertFileSrc(path: string): string {
  return `asset://localhost/${path}`;
}

// Test-only helpers exposed on `window` so Playwright can drive state.
(window as any).__E2E_SEED_DOC__ = seedDoc;
(window as any).__E2E_SET_DIALOG_PATH__ = (path: string | null) => {
  (window as any).__E2E_DIALOG_PATH__ = path;
};
(window as any).__E2E_QUEUE_OPENS__ = (paths: Array<string | { path: string; line?: number; endLine?: number }>) => {
  (window as any).__E2E_PENDING_OPENS__ = [...((window as any).__E2E_PENDING_OPENS__ ?? []), ...paths];
};
(window as any).__E2E_CLEAR_ALL__ = () => {
  for (let i = localStorage.length - 1; i >= 0; i--) {
    const k = localStorage.key(i);
    if (k && k.startsWith('rmd-')) {
      localStorage.removeItem(k);
    }
  }
  (window as any).__E2E_WRITES__ = [];
};
