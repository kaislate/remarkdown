# Dependency map

What depends on what, inside the repo and outside it. Two rules shape the internal maps: the shared Rust core must never pull in Tauri, and the webview never touches files itself.

---

## 1. Rust: the shared core (no Tauri)

Crate `remarkdown` (lib), `src-tauri/src/lib.rs`.

```mermaid
flowchart LR
    cli --> document
    cli --> path_safety
    cli --> error
    mcp --> document
    mcp --> cli
    document --> doc_paths
    document --> sidecar
    document --> error
    sidecar --> path_safety
    doc_paths --> error
```

| Module | Depends on | Why |
|---|---|---|
| `document` | `doc_paths`, `sidecar`, `error` | a path is validated, read with caps, written atomically |
| `sidecar` | `path_safety` | never stats through a link that leaves the machine |
| `doc_paths` | `error` | refusals are `CommandError` |
| `cli` | `document`, `path_safety`, `error` | headless reads and root checks |
| `mcp` | `document`, `cli` | tools read/write documents and share the summary format |

Everything here may only use std + the crates the core needs: `serde`, `serde_json`, `sha2`, `tempfile`, `thiserror`, `percent-encoding`, `base64`, `minisign-verify` (and `windows-sys`/`libc` for platform bits). **Adding `tauri` to any of them breaks the console binary's size and startup.**

## 2. Rust: the desktop host

Crate `remarkdown` (bin), `src-tauri/src/main.rs`.

```mermaid
flowchart TB
    main --> commands
    main --> launch
    main --> navigation
    main --> asset_protocol
    main --> addon
    main --> settings
    main --> session_file
    main --> reading_progress
    main --> recent
    main --> welcome
    main --> fresh_start
    main --> startup_trace
    main --> desktop_env
    main --> mac
    main --> appimage
    main --> linux_gpu
    main --> default_app
    commands --> document
    commands --> doc_paths
    commands --> sidecar
    commands --> error
    launch --> doc_paths
    shell --> doc_paths
    settings --> sidecar
    session_file --> sidecar
    reading_progress --> sidecar
    recent --> sidecar
    welcome --> sidecar
    asset_protocol --> path_safety
    navigation --> tauri
    commands --> tauri
```

`commands.rs` re-exports `CommandError` from the core so the rest of the host keeps reading `crate::commands::CommandError`.

## 3. Frontend

`src/` - components are the leaves of a store-driven tree; stores own state; lib modules are the machinery.

```mermaid
flowchart TB
    main --> App
    App --> Components
    Components --> Stores
    Stores --> Lib
    Components --> Lib
    subgraph Lib
      Renderer["MarkdownRenderer + markdown-it plugins"]
      Anchoring["anchoring / place / source-lines"]
      Editor["editor/ (ProseMirror, mermaid/)"]
      Api["tauri-api (invoke wrappers)"]
      Security["link-guard / link-action / image-paths / path checks"]
    end
```

Rules of thumb:

- **Components → stores**: components subscribe with `$store`; they rarely own cross-component state (a few do: panels' open state).
- **Stores → lib**: `doc` uses the renderer, `annots` uses anchoring, `sessions` owns the per-tab state, `vault` uses the vault commands.
- **`tauri-api.ts` is the only place that calls `invoke`** for app commands (plus `@tauri-apps/api` for window/event/dnd).
- **lib → stores happens in a few deliberate places** (`save.ts` reads stores to serialize, `mermaid-runtime.ts` reads the theme, `shiki-highlighter` is pure): prefer pure lib modules and pass data in.
- **The editor is lazy**: `components/Editor.svelte` and everything under `lib/editor/` load on demand (`editor-loader.ts`).

---

## 4. Third-party: JavaScript

`package.json`. Grouped by role.

**UI runtime**
| Package | Role | Loaded |
|---|---|---|
| `svelte` | components, runes | eager |
| `phosphor-svelte` | icons | eager (tree-shaken per icon) |
| `@fontsource/patrick-hand` | the handwritten tutorial font (Latin subset) | eager CSS |

**Markdown and rendering**
| Package | Role | Loaded |
|---|---|---|
| `markdown-it` | the renderer core | eager |
| `markdown-it-footnote`, `-task-lists`, `-sub`, `-sup` | standard extensions | eager |
| `@vscode/markdown-it-katex` + `katex` | maths | **on demand** (first document with maths; CSS too) |
| `shiki` | code colouring | **on demand** (first code fence; grammars per language) |
| `mermaid` | diagrams | **on demand** (first diagram) |
| `roughjs` | hand-drawn strokes (drawings, tutorial arrows) | eager (small) |

**Editor**
| Package | Role |
|---|---|
| `prosemirror-*` (`model`, `state`, `view`, `commands`, `history`, `inputrules`, `keymap`, `markdown`, `schema-list`, `tables`) | the WYSIWYG editor (all lazy) |

**Tauri bridge**
| Package | Role |
|---|---|
| `@tauri-apps/api` | invoke, window, event, dnd |
| `@tauri-apps/plugin-clipboard-manager`, `-dialog`, `-fs` (watch only), `-updater` | the plugins the host registers |

**Data**
| Package | Role |
|---|---|
| `zod` | sidecar and settings validation (runs `jitless`: the CSP forbids eval) |
| `ulid` | annotation ids |

**Dev**
`vite`, `@sveltejs/vite-plugin-svelte`, `vitest`, `@vitest/coverage-v8`, `jsdom`, `@playwright/test`, `@testing-library/{svelte,jest-dom,user-event}`, `svelte-check`, `typescript`, `tslib`, `@tauri-apps/cli`, `@types/{markdown-it,node}`, `@tsconfig/svelte`.

## 5. Third-party: Rust

`src-tauri/Cargo.toml`.

| Crate | Role |
|---|---|
| `tauri` (feature `protocol-asset`) | the app shell, window, IPC, asset protocol hooks |
| `tauri-plugin-single-instance` | a second launch forwards its argv to the first |
| `tauri-plugin-dialog` | file/folder pickers |
| `tauri-plugin-fs` | file watching only (`watch`/`unwatch` permissions) |
| `tauri-plugin-updater` | signed in-app updates |
| `tauri-plugin-clipboard-manager` | clipboard read/write for the menus |
| `serde`, `serde_json` | IPC and JSON files |
| `sha2` | document/sidecar hashes (conflict detection) |
| `tempfile` | atomic writes (temp beside the target, fsync, rename) |
| `thiserror` | `CommandError` |
| `directories` | fallback app-data locations |
| `tokio` (`sync`) | oneshot channels for dialogs |
| `percent-encoding` | asset path decoding |
| `reqwest` + `rustls` | downloading the console CLI (the updater's own HTTP/TLS stack) |
| `minisign-verify` + `base64` | checking that download against the updater key |
| `winreg`, `windows-sys` (Windows) | registry, shell, console, file-type checks |
| `libc` (Unix) | `O_NONBLOCK` opens |

## 6. Eager vs lazy (startup budget)

Measured with the production build's sourcemaps: the eager JavaScript is ~616 KB minified, of which the big movers were moved out on demand:

| Thing | Size | When |
|---|---|---|
| KaTeX (JS + CSS) | ~264 KB + ~29 KB CSS | first document with maths |
| Shiki core + grammars | ~111 KB core, grammars per language | first code fence |
| Mermaid | ~573 KB core + diagram chunks | first diagram |
| Editor (ProseMirror + editor code) | ~940 KB | idle after startup, or when Edit is pressed |

The guiding rule: **whatever a typical document needs is eager; whatever only some documents need is a dynamic import.** `editor-loader.ts`, `shiki-highlighter.ts`, `mermaid-runtime.ts` and `MarkdownRenderer.loadKatex` are the four loaders.

## 7. Adding a dependency

- **JS**: prefer something already in the tree; anything that runs user- or document-supplied strings must survive the CSP (no `eval`/`new Function`) - test it in the e2e build, which runs under the real policy.
- **Rust**: keep the core crate's list minimal (the console binary's size); a webview/host-only crate goes in the app package.
- **Tauri plugins**: the Rust crate and the npm package must be on the same major.minor (the Tauri CLI refuses to bundle otherwise); pin the npm side with `~`.
- **Platform crates**: under `[target.'cfg(...)'.dependencies]`, and any item only used on one platform needs `#[cfg_attr(not(...), allow(dead_code))]` for clippy.
