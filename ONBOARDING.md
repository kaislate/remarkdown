# Onboarding

Everything a new contributor (or a fresh agent session) needs to be productive in remarkdown in an hour. The map of the system is in [ARCHITECTURE.md](ARCHITECTURE.md); what depends on what is in [DEPENDENCIES.md](DEPENDENCIES.md); this is the working guide.

---

## 1. What you are working on

remarkdown is a desktop **reader and editor for Markdown** with **annotations that live beside the document** (highlights, re.marks - margin notes, drawings), in a JSON sidecar (`foo.md.remarkdown.json`). It also has an editor that looks like the reader (WYSIWYG over Markdown), visual editing for mermaid diagrams, a "vault" layer over a folder of notes, and a console CLI/MCP server for AI sessions.

Two things to internalize:

1. **Documents are hostile.** Anything you open may come from a cloned repo or a tarball. Every path, every string from a document, every diagram source is treated as an attack. The security model is in ARCHITECTURE §5.
2. **The page never does file I/O.** All reads/writes go through checked Rust commands via `invoke`.

## 2. Set up and run

Prerequisites: Node 20.19+ (or 22.12+), stable Rust, and the Tauri 2 platform prerequisites (<https://v2.tauri.app/start/prerequisites/>).

```bash
npm install
npm run tauri dev          # the desktop app, with hot reload
npm run tauri build        # installers (signed updater artifacts need the key)

npm test                   # Vitest: unit + component
npm run test:watch
npm run check              # svelte-check (types)
npm run test:e2e           # Playwright (both engines; builds the e2e app first)
npm run test:e2e:chromium

cd src-tauri && cargo test   # Rust tests
cd src-tauri && cargo clippy --all-targets -- -D warnings
cargo build -p remarkdown-cli   # the console CLI (in the workspace)
```

The first Rust build takes minutes; later ones are incremental. The e2e suite starts its own preview server (port 4173).

## 3. The concepts that unlock the code

**Sessions and proxy stores.** Every open tab is a `DocSession` (`src/stores/sessions.ts`) with its own document, annotations, edit/reader mode and editor state. `doc`, `annots`, `editMode`, `readerMode` are *proxies* that always point at the active session - so most components never think about tabs. If you need something per tab, put it on `DocSession`; if it is global, a plain store.

**Block ids and source lines.** The renderer tags every top-level element with `data-block-id` (`p:3`, the third block) and `data-src` (`12-18`, the source lines). Annotations and "open at a line" both lean on them. The block id encodes the kind and position, so inserting a block renumbers the ones after it - which is why anchoring re-searches instead of trusting the hint.

**Anchors.** An annotation remembers the selected *text* plus a little prefix/suffix and a block hint, not an offset. `src/lib/anchoring.ts` finds it again after edits, scores candidates, and orphans what it cannot place. Read its header comment before changing anything there.

**Reader vs editor.** In the reader the document is an HTML string from markdown-it, viewed with `{@html}`. In the editor it is a ProseMirror document with a Markdown schema, serialized back on save. Both must round-trip the same file.

**The vault.** A folder of notes the user opens once (`src/stores/vault.ts`). Rust lists/searches/tags/links it; the UI builds the switcher, search, tree, backlinks and graph on top.

**Commands.** The webview's only door to the system is `invoke`. Every command is registered in `src-tauri/src/main.rs`, implemented in `commands.rs` (or a sibling), and wrapped in `src/lib/tauri-api.ts` with a typed function.

## 4. Where things live

```
src/
  App.svelte            root: mounts the chrome and installs the global wiring
  main.ts               boot: trace, font, platform, startup reads, mount
  components/           72 Svelte components (Viewer, Editor, TabBar, overlays…)
  stores/               28 stores (sessions, doc, annots, settings, vault…)
  lib/                  72 modules + lib/editor/ (92 files: ProseMirror, mermaid)
  styles/               theme tokens, article/editor/reader CSS
src-tauri/
  src/                  the desktop host + the shared core (lib.rs)
  crates/cli/           the console binary (its own package)
  capabilities/         what the webview may call
  tauri.conf.json       window, CSP, bundle, updater
tests/
  unit/ component/ e2e/ 184 / 49 / 33 test files
  fixtures/             sample documents, sidecars, mermaid svg oracles
```

Finding things: a component by its job (`Viewer` = the page, `TabBar` = tabs, `GlassMenu` = the menu), a lib module by its concept (`anchoring`, `place`, `source-lines`, `MarkdownRenderer`, `save`, `sidecar`). Every Rust module's header comment says what it is for.

## 5. Recipes

### Add a setting
1. `src/lib/settings-schema.ts`: the field in `SettingsSchema` and a default in `DEFAULT_SETTINGS`.
2. `src/lib/settings-catalog.ts`: an `OptionDef` (id `setting-…`, section, title, description, `depiction` - an existing scene name in `components/settings/Depiction.svelte`, or a new scene there), and the control (`switch`, `segmented`, `select`, `slider`, `swatches`, `custom`).
3. Read it from a store (`$settings.myOption`) where it matters.
4. Tests: `tests/unit/settings-schema.test.ts` covers defaults/merging; add behaviour tests where you use it.

### Add a Tauri command
1. Rust: implement it in `commands.rs` (or a sibling module). Long disk work goes in `on_blocking_thread`. Validate every path from the page (`document_path`, `check_readable`, caps).
2. Register it in `main.rs`'s `invoke_handler`.
3. `src/lib/tauri-api.ts`: a typed wrapper.
4. Rust test for the logic (call the internal function, not the command).

### Add a Markdown feature
1. A markdown-it plugin in `src/lib/markdown-it-*.ts` (see `markdown-it-wiki.ts` for an inline rule).
2. Register it in `MarkdownRenderer.ts`.
3. Tests in `tests/unit/MarkdownRenderer.test.ts`.
4. If the editor must produce it too, the editor's schema/serializer/parser (`lib/editor/`) need the same node - test both directions (round-trip).

### Add an annotation field
`schema.ts` (the Zod shape), then wherever annotations are created/rendered/exported. Loose objects mean unknown fields already round-trip; a *known* field should be read leniently (see `AnnotationMeta`).

### Add an MCP tool
`src-tauri/src/mcp.rs`: add it to `tools()` (JSON schema) and `call()`. It lives in the core: no Tauri. Writes go through `change()` (guarded, capped); reads through `read_document_blocking`. Test `handle()` with a request value.

### Add a test
- Unit: `tests/unit/name.test.ts`, plain Vitest.
- Component: `tests/component/`, `@testing-library/svelte` in jsdom (see the jsdom section below).
- E2E: `tests/e2e/*.spec.ts`, importing `test`/`expect` from `./support/test` (it enforces the CSP), driving the app with the mocked bridge.

## 6. Gotchas

**Environment**
- The repo is developed on Windows: `git add` warns about LF→CRLF constantly. Cosmetic.
- `docs/` is gitignored - it holds internal notes only. Put anything meant to ship elsewhere (root-level: this file, ARCHITECTURE, DEPENDENCIES, RELEASING).
- `.superpowers/`, `.claude/`, `dist/`, `src-tauri/target/`, `.vite/` are ignored.
- The release binary is a Windows GUI-subsystem exe: shells don't wait for it. Use `remarkdown-cli` for terminal work.

**Frontend**
- Svelte 5 runes in `.svelte` files (`$state`, `$derived`, `$props`, `$effect`); cross-component state is usually a Svelte store.
- `$effect` runs after DOM updates; for synchronous test assertions prefer `.subscribe()` or `flushSync`.
- zod runs `jitless`: the CSP has no `unsafe-eval`, so anything that evals (including a library's JIT) breaks in the real app. The e2e suite runs under the real CSP and catches it.
- No inline scripts or eval anywhere in shipped code.

**jsdom gaps** (what tests must fake): `PointerEvent` and `DragEvent` constructors, `matchMedia`, `CSS.highlights` / `Highlight` (shimmed in `tests/setup.ts`), `setPointerCapture`, `elementFromPoint`, layout (`clientWidth`, `getBoundingClientRect`). `userEvent` with fake timers needs `advanceTimers`.

**Heavy tests** - a few anchoring/mermaid/shiki stress tests can flake when all 226 files run at once on a busy machine. They pass in isolation; CI is the authority. Don't "fix" them by loosening assertions blindly.

**Rust**
- Path strings from the page: always validate, check link targets, cap reads, write atomically.
- Network/automount paths must be tested *before* any filesystem call.
- Platform-only items need `cfg_attr(not(...), allow(dead_code))` or clippy fails on the other OS.
- Tauri plugin Rust crate and npm package versions must share a major.minor (pin npm with `~`).
- The core library (`lib.rs`) must not depend on Tauri.

## 7. Debugging

- **Startup timing**: set `REMARKDOWN_STARTUP_TRACE=C:\temp\trace.jsonl`, launch, read the marks (Rust and page clock merged). Marks include `page-load-finished`, `settings-loaded`, `launched-doc-paint`, `shiki-ready`, `run-ready`.
- **E2E bridge**: in the e2e build, `window.__E2E_SEED_DOC__`, `__E2E_SET_DIALOG_PATH__`, `__E2E_CLEAR_ALL__` drive the app from Playwright.
- **Webview devtools**: `npm run tauri dev`; right-click is taken by the app's own menu, so use the devtools shortcut of the webview.
- **Rust logs**: `eprintln!` to the terminal in dev.
- **Bundle contents**: `npm run build` then inspect `dist/`.

## 8. Conventions

- Comments explain **why**, not what - especially for every non-obvious security check and layout constant. Match the surrounding voice.
- Every behaviour has a test where one is practical; property tests for serializers and diagram editors.
- Keep changes consistent with the file's style; run the four gates (`npm test`, `npm run check`, `cargo test`, clippy) before calling it done.
- Releases: version in four places, CHANGELOG section, tag `vX.Y.Z` - see [RELEASING.md](RELEASING.md).
- Read [CHANGELOG.md](CHANGELOG.md) for what each release was for; the PR descriptions on GitHub carry the reasoning per change.

## 9. Reading order for the code

1. `src/main.ts` (10 lines of wiring) → `src/App.svelte` (the chrome and the startup sequence).
2. `src/stores/sessions.ts` (per-tab state) → `src/stores/doc.ts` (loading a document).
3. `src/lib/MarkdownRenderer.ts` → `src/lib/anchoring.ts` (the correctness core).
4. `src-tauri/src/main.rs` (host wiring) → `src-tauri/src/document.rs` (the file core) → `src-tauri/src/asset_protocol.rs` (the security exemplar).
5. `src-tauri/src/mcp.rs` for the AI-facing surface, `src/lib/editor/` when you need the editor.
