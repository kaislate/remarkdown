# Architecture

remarkdown is a desktop reader and editor for Markdown, with PDF-style annotations (highlights, margin notes, drawings) saved beside the document. This is the map of how it is put together: what runs where, how data moves, and where each piece lives.

At a glance:

- **Shell**: Tauri 2. A Rust host process (`src-tauri`) owns the window, files, menus and OS integration; a webview renders the UI.
- **UI**: Svelte 5 (runes) + TypeScript, built by Vite.
- **Webview**: WebView2 on Windows, WKWebView on macOS, WebKitGTK on Linux.
- **Annotations**: a JSON sidecar next to each document (`foo.md.remarkdown.json`), validated with Zod.
- **Two binaries**: the desktop app (`remarkdown`) and a console CLI/MCP server (`remarkdown-cli`) that share a Tauri-free core library.
- **No network by default**: the only HTTP is the updater, the signed CLI download, and pictures a document links (held back until asked).

---

## 1. The shape of the system

```mermaid
flowchart LR
    subgraph Webview["Webview (Svelte 5)"]
        UI["components/ (chrome, Viewer, Editor, overlays)"]
        Stores["stores/ (sessions, doc, annots, settings, vault…)"]
        Libs["lib/ (renderer, anchoring, editor, mermaid…)"]
        UI --> Stores --> Libs
    end
    subgraph Host["Rust host (Tauri 2)"]
        Cmds["commands.rs + friends (IPC commands)"]
        Core["lib: document, doc_paths, sidecar, path_safety, error"]
        Tauri["main.rs: window, plugins, menus, updater"]
        Cmds --> Core
        Tauri --> Cmds
    end
    Disk[("Documents + *.remarkdown.json + app data")]
    Webview -- "invoke() / events" --> Host
    Host -- "reads and writes (capped, checked, atomic)" --> Disk
    CLI["remarkdown-cli (console)"] --> Core
    MCP["AI IDE session"] -- "stdio JSON-RPC" --> CLI
```

Everything the webview asks of the host goes through `invoke` (typed wrappers in `src/lib/tauri-api.ts`); the host never trusts a path from the page and pushes long work off the UI thread.

---

## 2. Process and binary layout

Cargo workspace root: `src-tauri/Cargo.toml`.

| Target | Kind | Source | Links Tauri? | Purpose |
|---|---|---|---|---|
| `remarkdown` | desktop binary (GUI subsystem on Windows release) | `src-tauri/src/main.rs` + the library | yes | the app |
| `remarkdown-cli` | console binary | `src-tauri/crates/cli/src/main.rs` | **no** | `--annotations`, `--mcp`, `--help`, `--version` |
| `remarkdown` (lib) | library | `src-tauri/src/lib.rs` | **no** | the shared core |

The split exists for two reasons: Windows shells do not wait for GUI-subsystem executables (so the console binary must be a console app for exit codes and output order to work), and the macOS bundler copies every binary of the app's package into the `.app` (so the CLI must be a separate package). The console binary is ~339 KB against the app's ~14 MB.

### Rust modules

**Shared core (`lib.rs`, no Tauri):**

| Module | Responsibility |
|---|---|
| `document` | capped, checked read of a document + sidecar; guarded atomic write (expected-sha); sha helpers |
| `doc_paths` | which paths are Markdown documents; refusal of devices, pipes, streams |
| `sidecar` | atomic writes (temp file + fsync + rename), private app-state files vs user files, file modes |
| `path_safety` | network/device/automount path tests, link walking - all string/component checks before any FS call |
| `error` | `CommandError` (Io / NotUtf8 / Conflict / …), serialized to the page |
| `cli` | argument parsing, `--annotations` summary, console attach (Windows) |
| `mcp` | the MCP server: JSON-RPC over stdio, tool schemas and implementations |

**Desktop host (`main.rs`):**

| Module | Responsibility |
|---|---|
| `main` | builder: plugins, asset protocol, navigation guard, window, invoke handler, run loop |
| `commands` | the Tauri command surface (files, vault, settings, session, recents, dialogs, pictures) |
| `asset_protocol` | the custom `asset:` handler that serves document pictures only |
| `navigation` | locks every window to the app's own pages; WebView2 auth hardening |
| `launch` | argv / second-instance parsing (`notes.md:42`), pending-open queue, new document windows |
| `shell` | reveal in folder, open external links (http/https/mailto only) |
| `default_app` | Windows registry registration and the default-app flow |
| `settings`, `session_file`, `reading_progress`, `recent` | the app's small JSON state files |
| `welcome` | materializes the bundled welcome document |
| `fresh_start` | the one-time 0.8.0 settings/tabs reset |
| `startup_trace` | opt-in startup timing (`REMARKDOWN_STARTUP_TRACE`) |
| `desktop_env` | OS and tiling-desktop detection, injected into the page before it runs |
| `addon` | downloads the console CLI (signed with the updater key) from the app's release |
| `appimage`, `mac`, `linux_gpu` | platform integration (launcher entry, menu bar, GPU workaround) |

### The IPC surface

Commands registered in `main.rs` (grouped):

- **Dialogs**: `open_file_dialog`, `open_image_dialog`, `open_folder_dialog`
- **Documents**: `read_document`, `write_document`, `write_sidecar`, `create_document_if_missing`, `save_pasted_image`
- **Vault**: `list_markdown_files`, `search_vault`, `search_annotations`, `vault_tags`, `vault_links`, `load_css_snippets`, `css_snippets_dir`
- **App state**: `load_settings`, `save_settings`, `load_session`, `save_session`, `load_reading_progress`, `save_reading_progress`, `push_recent`, `list_recent`, `clear_recent`, `remove_recent`
- **Files**: `check_paths_exist`, `check_saved_tabs`, `backup_corrupt_sidecar`, `set_aside_sidecar`, `ensure_welcome_doc`, `reveal_in_folder`, `open_external`
- **Windows**: `take_pending_opens`, `open_document_window`, `default_app_status`, `make_default_app`, `desktop_env`, `download_cli`, `startup_trace`

Commands that touch the disk run on a blocking worker (`on_blocking_thread`), never the main thread.

---

## 3. Startup path

**Rust (`main.rs::main`):**
1. Headless dispatch first: `cli::parse(argv)` - `--annotations`/`--mcp`/`--help` run and exit without a window (Windows text modes attach to the parent console).
2. `startup_trace::init()`; on Linux, a GPU/dmabuf workaround if the boot GPU needs it.
3. Plugins registered: single-instance (must be first), dialog, fs, clipboard, updater; the custom `asset` protocol; the navigation guard.
4. The first window is built **hidden** from `tauri.conf.json` (`create: false`), through `navigation::lock_to_app`, with `desktop_env::init_script()` injected. `fresh_start::run`; argv files are queued.
5. The window is shown when its page finishes loading (5 s fallback), so there is no white flash.

**Frontend (`src/main.ts` → `App.svelte`):**
1. `startupMark` begins the trace; the Patrick Hand font is imported; `initPlatform()` settles (from the injected env, no IPC) and startup reads (settings, recents, reading progress) start in parallel.
2. `mount(App)`.
3. `App.onMount`: settings load → theme/zoom/defaults applied → session restore (tab bar only; documents load lazily) → launched files drained → welcome document if nothing else → first document shown → background loads, vault refresh, CSS snippets, editor prefetch at idle.

Everything timing-related is visible with `REMARKDOWN_STARTUP_TRACE=<file>`.

---

## 4. Frontend architecture

### State: sessions

Each open tab is a `DocSession` (`src/stores/sessions.ts`) owning its document, annotations, edit/reader mode, scroll offset, editor state, watcher and pending work. The rest of the app reads the active tab through **proxy stores** (`activeProxy`): `doc`, `annots`, `readerMode`, `editMode` always show the active session, so components written against single documents keep working with tabs.

### Rendering pipeline

```
markdown text
  → markdown-it (html:false, linkify, typographer)
      + footnote, task lists, sub/sup, callouts, wiki links, front matter, KaTeX (lazy)
  → Shiki code highlighting (lazy; grammars on demand)
  → image src rewriting (asset protocol, unsafe srcs emptied, remote held back)
  → DOMParser: tag top-level blocks with data-block-id and data-src (source lines)
  → html string in the session's doc store
  → Viewer {@html}: article + annotation layers + mermaid renderer
```

The editor round-trips through ProseMirror instead (`src/lib/editor/`).

### Anchoring

Annotations are stored as W3C-style text-quote selectors (`text`, `prefix`, `suffix`, `blockHint`, optional `endBlockHint`). `src/lib/anchoring.ts` re-finds them against the live DOM: a fast path scoped to the hinted block, then a scored search over all blocks (context matches normalized by `max`, threshold 0.7, minimum margin 0.08), with a work budget and a 1 s time cap per pass so a crafted sidecar cannot freeze the app. Unresolved annotations go to the orphan panel for re-attach. Embedded notes and diagrams are excluded from the host document's text.

### Editor

ProseMirror with a Markdown schema and custom node views (`src/lib/editor/`): tables, task items, code blocks with live Shiki, callouts, footnotes, math, diagrams (mermaid node views with visual editing), front-matter fields. The serializer writes per-block and memoizes, so a save after an edit only re-renders the changed block - byte-identical to the whole-document pass (property-tested).

### Diagrams

`src/lib/mermaid-runtime.ts` is the single gateway to mermaid: one promise queue, a render cache keyed by theme/font/source, strict security level, DOMPurify config, unsafe-picture checks and regex-work budgets that turn crafted diagrams away before mermaid can hang on them. `src/lib/editor/mermaid/` holds the app's own parsers, serializers and edit engines for each diagram type.

### Vault

`src/stores/vault.ts` remembers a folder of Markdown notes. Rust lists, searches, counts tags and resolves links over it (capped, worker threads, local roots only). On top: the quick switcher (`Ctrl+O`), vault search (`Ctrl+Shift+F`, with `ann:` for annotations), backlinks, the files tree in the sidebar, the graph view, daily notes and templates.

### AI workflows

Annotations carry optional metadata (`author`, `status`, `tags`, `replyTo`, `lines`); objects are loose, so a tool's own fields survive a save. The sidecar is written with an expected version, so a concurrent change by an assistant is never silently overwritten - the user decides. Review files export/import the whole set. `Copy for AI` builds a prompt with the passage, place and notes. The MCP server exposes read/add/reply/resolve over stdio.

---

## 5. Security model

Everything here assumes documents are hostile input (cloned repos, tarballs, shared notes).

- **The page is the only script**: CSP without `unsafe-inline`/`unsafe-eval`; documents render with `html: false`; no remote content is executed.
- **Paths from the page are never trusted**: commands accept only Markdown documents, refuse devices/pipes/streams, check symlink targets, read with caps, and write atomically. Network and automount paths are tested as strings *before* any filesystem call (looking one up can authenticate to a host).
- **The asset protocol is ours**: it serves only pictures, refuses network/device/automount paths, adds `sandbox` and `nosniff`, and no window may open a page from it.
- **Navigation is locked**: windows can only be on the app's own pages; links never navigate the window.
- **Diagrams are sanitized**: mermaid strict mode, DOMPurify configuration, links disarmed, pictures vetted, work budgets.
- **Remote pictures are opt-in**, per setting or per document.
- **Updates are signed** (minisign); the console CLI download is verified with the same key before it is saved.
- **The MCP/CLI core** reuses the same checks: capped reads, guarded writes, no network paths, stdio only.

---

## 6. Data on disk

| File | Where | Format |
|---|---|---|
| `settings.json` | app data dir | the `Settings` object (Zod, merged over defaults) |
| `session.json` | app data dir | `{schemaVersion, tabs: string[], active, colors?}` |
| `recent.json` | app data dir | `{paths: string[]}` |
| `reading-progress.json` | app data dir | `{schemaVersion, documents: {path: {scrollRatio, lastReadAt}}}` |
| `welcome.md` | app data dir | the bundled welcome document (rewritten when it changes) |
| `snippets/*.css` | app data dir | user CSS loaded over the app's |
| `tools/remarkdown-cli(.exe)` | app data dir | the CLI downloaded in Settings |
| `<doc>.remarkdown.json` | beside the document | `{$schema, document: {path, sha256, lastSeenBytes}, annotations: [...]}` |
| `<doc>.review.md` | beside the document | readable review + trailing JSON block |

App data dir: `%APPDATA%\com.remarkdown.app` (Windows), `~/Library/Application Support/com.remarkdown.app` (macOS), `~/.local/share/com.remarkdown.app` (Linux).

---

## 7. Testing

| Layer | Where | What |
|---|---|---|
| Unit | `tests/unit` (184 files) | parsers, anchoring, serializers, stores, layout math, security checks |
| Component | `tests/component` (49) | Svelte components through Testing Library in jsdom |
| E2E | `tests/e2e` (33) | the real built app in Chromium and WebKit against a mocked Tauri bridge |
| Rust | in-module `#[cfg(test)]` | path checks, protocol, writes, vault scans, MCP protocol, CLI parsing |

The e2e build swaps `@tauri-apps/api` for a localStorage-backed mock (`tests/e2e/support/`) and runs under the app's real CSP, so a CSP violation fails a test. Diagram parsers are checked against mermaid's own reading of the corpus, and diagram edits are property-tested (untouched lines byte-identical, output still drawable).

Some stress tests are timing-sensitive and flake when the whole suite runs in parallel on a busy machine; they pass in isolation. CI is the authority.

---

## 8. Build and release

- `npm run dev` / `npm run build` (Vite), `npm run tauri dev|build`.
- `vite.config.ts` sets `envPrefix: 'VITE_'` on purpose: the updater signing key is in the environment during release builds, and a `TAURI_` prefix could inline it into the bundle.
- CI (`.github/workflows/ci.yml`): Vitest, svelte-check, Vite build, `cargo test`, `cargo clippy -D warnings` on Windows/macOS/Ubuntu; Playwright on Linux; bundle builds on macOS and Linux.
- Release (`.github/workflows/release.yml`): tag `v*` → three-OS matrix → signed updater artifacts + the signed console CLI → draft release; publish after checking `latest.json` lists all platforms.
- Version lives in `package.json`, `src-tauri/Cargo.toml`, `src-tauri/tauri.conf.json` and the CLI crate (they must match).

---

## 9. Design decisions worth knowing

- **The document is the product; the sidecar is the memory.** Annotations are plain JSON so any tool (an LLM included) can read them without the app.
- **Everything from a document is hostile.** See §5 - the comments in the code say which attack each check stops.
- **The webview never does file I/O itself** (the fs plugin is only granted `watch`/`unwatch`): every read and write is a checked Rust command.
- **Reader mode is per tab**, not persisted: a "while I'm reading" choice.
- **The core library must stay Tauri-free** so the console binary stays small; the desktop binary and its commands wrap it.
- **Heavy code is fetched on demand** (editor, KaTeX, Shiki grammars, mermaid): the startup bundle is what matters, not the total.
