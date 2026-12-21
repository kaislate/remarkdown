<div align="center">
  <img src="assets/logo-animated.svg" alt="remarkdown" width="420">
</div>

> **A desktop reader and editor for markdown, for people who don't know what markdown is.** Read with nothing on screen but the page, highlight and write in the margins as you would on paper, then press `Ctrl+E` and edit the document itself (headings, pictures, formulas, diagrams) without ever seeing a `#` or a `*`. Your annotations are saved as a readable JSON file next to the document.

<div align="center">

| | | |
|:---:|:---:|:---:|
| <img src="assets/screenshots/read.jpg" alt="Reader mode on Textured paper: the contents on the left with the current section marked, a centred column of text, and the minimap on the right" width="100%"> | <img src="assets/screenshots/annotate.png" alt="The normal view with highlights in the text, two re.mark pins and their margin notes beside the page, and the annotation tools at the bottom right" width="100%"> | <img src="assets/screenshots/edit.png" alt="Edit mode with tabs in a sidebar on the left and the editor toolbar above the page" width="100%"> |
| <sub>**📖 Read.** Reader mode on Textured paper, with the contents beside the page.</sub> | <sub>**🖍 Mark it up.** Highlights, re.marks and margin notes.</sub> | <sub>**✍️ Write.** Edit mode, with tabs in a sidebar.</sub> |

</div>

![Status: 0.9.5](https://img.shields.io/badge/status-0.9.5-2ea44f)
![Platforms: Windows, macOS, Linux](https://img.shields.io/badge/platforms-Windows%20%C2%B7%20macOS%20%C2%B7%20Linux-0078D4)
![Built with Tauri 2](https://img.shields.io/badge/Tauri-2.x-24C8DB?logo=tauri)
![Built with Svelte 5](https://img.shields.io/badge/Svelte-5-FF3E00?logo=svelte)
![License: MIT](https://img.shields.io/badge/license-MIT-blue)

---

## 🎉 New in 0.9.5: line numbers while you edit

- **🔢 Know which line you're on.** In edit mode the line with the cursor is numbered, and so are the ten above and below it, smaller and fainter the further they are. They glide to their new sizes as you move.
- **📄 The file's own lines.** Until you change something they match the file on disk, the same lines reading mode shows. Once you edit, they follow what remarkdown saves. A line someone mentions ("see line 42") is easy to find.
- **⚙️ Your choice** in **Settings → Reading**: *Off*, *Around the cursor* (the default) or *Always*, which numbers every line, in reading mode too. The column sits to the left of the text, or to the right.

<div align="center">

| | | |
|:---:|:---:|:---:|
| <img src="assets/screenshots/line-numbers.png" alt="Edit mode with the cursor in a list item: its line number, 10, is highlighted, and the lines around it are numbered in smaller, fainter figures" width="100%"> | <img src="assets/screenshots/line-numbers-always.png" alt="Reading mode with Always on: every line of the file numbered in a column beside the text" width="100%"> | <img src="assets/screenshots/line-numbers-settings.png" alt="Settings, Reading: Line numbers while editing set to Around the cursor, and Line numbers side set to Left" width="100%"> |
| <sub>**🔢 Around the cursor.** The line you're on, and its neighbours.</sub> | <sub>**📄 Always.** Every line, in reading too.</sub> | <sub>**⚙️ Settings → Reading.** Off, around the cursor or always; left or right.</sub> |

</div>

---

## 🗂️ In 0.9.4: your documents, kept safe

- **📝 New, Save and Save As.** `Ctrl+N` starts a blank page, kept in remarkdown until you name it with `Ctrl+S` / `Ctrl+Shift+S`. One still unsaved when the app closes (or crashes) opens again next time. Save As writes a **Markdown document (.md)** with its annotations, or a **.remd package**; **Export as Markdown…** makes a plain copy and leaves you where you are.
- **🕰️ Version history.** Every document keeps a timeline of its saves. See what changed, pin the versions that matter, and bring an earlier one back.
- **📦 `.remd` packages.** Export a document with its annotations, pictures and embedded notes as one file. Opening one unpacks it beside the package, into the app, or wherever you choose, with every file checked first. Programs, shortcuts and hidden files are never packed or unpacked.
- **🧭 How saving works…** (menu) walks through all of it, with a button to try each step.
- **⌨️ Commands…** (`Ctrl+P`) reaches every action by name.

<div align="center">

| | | |
|:---:|:---:|:---:|
| <img src="assets/screenshots/history.png" alt="A version opened from Version history: the lines added and removed since the version before it, with Pin and Restore this version" width="100%"> | <img src="assets/screenshots/saving-guide.png" alt="The How saving works guide on its last page, What is a .remd file?, with a button to export the document as a package" width="100%"> | <img src="assets/screenshots/commands.png" alt="Commands… filtered by save: Save, Save as… and How saving works, each with its shortcut" width="100%"> |
| <sub>**🕰️ Version history.** What changed, and Restore.</sub> | <sub>**🧭 How saving works.** A guide from the menu.</sub> | <sub>**⌨️ Commands…** Every action by name.</sub> |

</div>

Updating shows a short **What's new** walk-through once. It's in **Settings → About** after that.

**[Everything in 0.9.5, and every earlier release →](CHANGELOG.md)**

---

## ⬇️ Download

Installers are published with each release. Get the latest from the **[Releases page](../../releases/latest)**. Mac and Linux builds are new, so bug reports are welcome: [open an issue](../../issues) with your OS or distro and version.

### 🪟 Windows

- `remarkdown_<version>_x64-setup.exe`: NSIS installer (recommended)
- `remarkdown_<version>_x64_en-US.msi`: MSI installer for `msiexec`, Group Policy and silent installs

Already installed? **Menu → Check for updates…** fetches the next release without leaving the app. The installer registers remarkdown for `.md` and `.markdown`, and **Settings → Tabs & files** can make it your default app for them.

### 🍎 macOS (12 or later)

- `remarkdown_<version>_universal.dmg`: one download for Apple silicon and Intel Macs

Open the `.dmg` and drag remarkdown to **Applications**. The first time you open it, macOS will block it, because the app isn't signed with an Apple Developer ID yet (signing is planned). To allow it:

1. Try to open remarkdown once, and dismiss the warning.
2. Open **System Settings → Privacy & Security** and scroll down.
3. Click **Open Anyway** next to remarkdown, then confirm.

You only do this once. On macOS 15 and later, right-click → Open no longer skips the warning, so use the steps above. **Menu → Check for updates…** updates the installed app in place; the `.dmg` is only for the first install.

### 🐧 Linux

- `remarkdown_<version>_amd64.AppImage`: runs on most distros. Make it executable (`chmod +x remarkdown_*.AppImage`) and run it. On first run it adds itself to your app launcher (`~/.local/share/applications/remarkdown-appimage.desktop`). It never makes itself your default app.
- `remarkdown-<version>-1.x86_64.rpm`: for Fedora and other rpm distros. Install with `sudo dnf install ./remarkdown-*.rpm`. It registers remarkdown for `text/markdown` files.

The AppImage needs FUSE 2: on Fedora `sudo dnf install fuse-libs`, on Arch `sudo pacman -S fuse2`. Both the AppImage and the rpm update in place from **Menu → Check for updates…**. On tiling desktops such as Hyprland, remarkdown hides its own window buttons; on GNOME they show.

---

## ✨ Why remarkdown?

When you read a spec, a paper or a book chapter written in markdown, you want to **highlight passages**, **scribble in the margins** and **leave notes**, the same way you would with a paper book or a PDF. Most markdown viewers are read-only, and most annotation tools make you convert to PDF first.

remarkdown opens plain markdown from disk and shows it as a calm, readable page you can mark up. When you want to change the document itself, it becomes an editor that looks exactly like what you were reading, with no syntax and no preview pane.

Your annotations save **beside** the source file as plain JSON. They stay with your notes, survive edits to the document where possible, and can be read by any tool, LLMs included, without the document loaded.

---

## 🎨 Features

### 📖 Reading
- **Reader mode:** nothing but the page.
  - A ~62-character column with comfortable line spacing.
  - **Esc** leaves. If something is open, Esc closes that first.
  - Annotations stay visible, read-only.
- **Six page styles:** Default, Paper, **Textured** (cream paper with grain, blue-black ink), Sepia, Night and E-ink (no motion). Diagrams, code and callouts follow the page's colours.
- **Contents beside the page** in reader mode, marking the section you're in, with the minutes left. You can switch it to a quiet line at the top.
- **Ink:**
  - Switching in or out of reader mode dries away like ink on paper.
  - **Ink from the pointer:** rest the mouse and a grey spot spreads into the page. Styles are Leak, Trail, Pen or Off.
- **Edge-style smooth scrolling.** Wheel notches and scrolling keys glide and ease to a stop, with Short, Medium or Long glide.
- **Contents popover** (`h1`–`h4`) that **glides** to a section, with an optional ink trail to the heading.
- **Minimap** in the right gutter, in reader mode too. Drag it to jump anywhere; its box always covers exactly what's on screen.
- **Rendering:**
  - **Code** in real VS Code colours (Shiki), light or dark to match the page.
  - **KaTeX** formulas.
  - **Mermaid** diagrams.
  - **Obsidian-style callouts** (`> [!note]`, foldable `[!tip]-`).
  - Task lists, GFM tables, footnotes and pictures.
  - **Document details** (front matter), folded away.
- **A folder of notes as a vault** (Command palette → *Open a folder as the vault*): the **quick switcher** (`Ctrl+O`), **search across every note** (`Ctrl+Shift+F`, with `path:` filters and a tag list), and **backlinks** - who links here with `[[this note]]` - in the re.marks panel.
- **Reading progress** remembered per file, **zoom** (`Ctrl +` / `Ctrl -` / `Ctrl 0`), dark or light UI, and a faint file-name watermark down the left margin.
- **File watcher:** edit the file in another program and remarkdown reloads within about a second, keeping annotations anchored.

### 🧭 Finding your place
- **Open at a line.** `remarkdown notes.md:42` (also `:40-55`, `:42:7`, `#L42`) opens the document there. The page glides to the spot and marks it for a moment. If that document is being edited, it stays put and tells you how to get there afterwards.
- **Links between documents** keep their section: `other.md#setup` lands on the heading "Setup", the way GitHub names headings.
- **Go to…** (`Ctrl+G`, or right-click the page): a line, a range, or part of a heading.
- **Copy link to this spot** on the right-click menu copies `path/to/notes.md:42-48` for the paragraph or selection.
- **Show line numbers on hover** (off by default) names the lines beside the paragraph under the pointer.
- **Line numbers while editing** set to *Always* numbers every line in reading too.

### ✍️ Editing
- **`Ctrl+E`** (or the pencil) turns the page into a live editor that looks like what you were reading. Toggle back and your annotations re-anchor onto the edited text.
- **Line numbers while editing:** the line with the cursor and the ten around it, the lines of the file itself, fading with distance. *Off*, *Around the cursor* or *Always*, on the left or the right (Settings → Reading).
- **Text style menu:**
  - Normal text, Heading 1–3, Bulleted list, Numbered list, Quote and Divider line.
  - Shortcuts `Ctrl+Alt+0`–`3` and `Ctrl+Shift+7` / `8` / `9`.
  - Typing `# `, `- `, `1. `, `> ` or `---` at the start of a line does the same.
- **Toolbar inserts:** callouts, code blocks (live highlighting, language picker), task lists, tables, footnotes, **pictures**, **formulas** and **diagrams**.
  - **Pictures** link relative to the document, and you can describe one for people who can't see it.
  - **Formulas** draw as you edit and open with a live preview.
- **Tables:** type in cells, and add or remove rows and columns from a small menu. The saved markdown is neatly aligned.
- **Bubble menu** on a selection: bold, italic, strikethrough, ~sub~ and ^super^ (`Ctrl+B`, `Ctrl+I`, `Ctrl+,`, `Ctrl+.`).
- **Saved exactly as written.**
  - Formulas, front matter, list markers and every diagram line you didn't touch come back byte for byte.
  - Autosave is atomic and debounced.
  - If another program changed the file, saving stops and asks: keep yours, use theirs, or save yours as a copy.

### 🧜 Diagrams
- **Click a part, change it in plain words.** You never need to write diagram syntax, and an edit changes only the lines it's about.
  - **Flowchart:** 14 shapes, groups, colours, line styles.
  - **Sequence:** every arrow, blocks, activations, boxes, numbering.
  - **State**, **Class** and **Database (ER)**.
  - **Pie**, **Gantt** and **Timeline**.
  - **Mind map** and **Board (kanban)**.
- **Charts as tables:** bar & line, journey, quadrant, radar, flows (Sankey) and packet.
- **Anything else** (git graphs, C4, architecture, block, requirement) opens its text beside a live drawing. A broken diagram says what's wrong and can be fixed the same way.
- **Diagram menu** with 16 starter diagrams, shown as small drawings with plain names.

### 🖍 Annotation
- **Highlights** in 5 colours, drawn with the CSS Custom Highlight API (no DOM changes, clean overlaps). They can span paragraphs.
- **re.marks:** sticky notes pinned to a word.
  - The **re.marks panel** lists them all with 1–5 sentences of context.
  - **Margin notes** show them as cards beside the text, in windows from 1000 px wide.
- **Drawing:** freehand pen strokes anchored to the text, so they follow reflow and zoom.
  - **Tidy up shapes** (optional) turns rough circles, boxes, underlines, margin bars, **arrows** and **brackets** into clean ones.
  - A **Hand-drawn look** slider runs from clean to sketchy.
- **Undo / redo** for highlights, re.marks and drawings (`Ctrl+Z` / `Ctrl+Y`, or right-click). Each tab keeps its own history.
- **Eraser:** one click removes any annotation.
- **Robust anchoring:** W3C-style text-quote selectors re-find annotations after edits. Anything that can't be placed goes to the **orphan panel**, with a **Re-attach** button.

### 🗂 Tabs and files
- **Double-click a `.md`** and remarkdown opens that file; if it's already running, it comes to the front.
- **New document** (`Ctrl+N`), **Save** (`Ctrl+S`) and **Save As…** (`Ctrl+Shift+S`), from the menu too. An unnamed document lives in the app's own folder, never over one of your files, and comes back at the next launch if it wasn't saved. Autosave can be turned off (Settings → Files).
- **Save As** offers a Markdown document (.md, annotations included) or a `.remd` package. **Export as Markdown…** writes a plain copy of the text and keeps the tab on the original. **How saving works…** in the menu explains it all.
- **Version history** (menu): a timeline of each document's saves. Compare a version with the one before it, pin it, or bring it back.
- **`.remd` packages**: *Export as package…* bundles the document, its annotations, linked pictures and files, and the notes it embeds. Opening one (double-click, drag and drop, or *Open a package…*) unpacks it beside the package, in the app's own folder, or where you choose.
- **Tabs** keep their scroll position, edit mode and undo history.
  - Place them along the top or in a **sidebar on the left**.
  - Hide them with `Ctrl+Shift+B`.
  - They're restored on launch.
  - Files can open in a new tab, replace the current one, or open in a new window.
- **Right-click menus everywhere**, fitted to what you clicked (tabs, recent files, selected text, links, the page). Middle-click a recent file to open it in a new tab.
- **Open recent** with missing-file detection and per-document reading progress; drag and drop files onto the window.

### ⚙️ Settings and first run
- **"How do you want to use remarkdown?"** offers three starting layouts with real screenshots. You can reopen it from **Settings → About**.
- **What's new** walks you through a new version's changes once, after you update. You can reopen it from **Settings → About**.
- **Settings window:**
  - 42 options in seven sections, with search.
  - A small moving picture of what each option does.
  - Every change applies live.
- **Hand-drawn tutorial** whose arrows point at each control wherever your layout puts it. Press `?` to show it again.

### ⬆️ Updates and storage
- **In-app updater** with Ed25519-signed installers (a tampered installer is refused). It shows an aggregated changelog when you're several versions behind.
- **Atomic writes** for documents and annotation files; annotation saves retry with backoff and flush on close.
- **Error handling:** clear messages for a non-UTF-8 file, a damaged annotation file (backed up first), a failed write, or a very large sidecar.

---

## 🎛 Tools

| Tool | Key | What it does |
|------|-----|--------------|
| 🎯 **Cursor** | `1` | Select and copy text as usual |
| 🖍 **Highlight** | `2` | Drag across text to highlight it in the current colour |
| 📝 **re.mark** | `3` | Click a word to pin a note to it |
| ✏️ **Draw** | `4` | Draw freehand; the strokes become one drawing after a short pause |
| 🧹 **Eraser** | `0` | Click any annotation to remove it |

A colour strip appears above the tools while Highlight or Draw is active. Right-click a highlight or drawing for more.

---

## ⌨️ Keyboard shortcuts

| Shortcut | Action |
|----------|--------|
| `Ctrl+E` | Edit the document / done editing |
| `Ctrl+N` | New document |
| `Ctrl+S` / `Ctrl+Shift+S` | Save / Save As… |
| `Esc` | Close what's open; leave reader mode |
| `Ctrl+Z` / `Ctrl+Y` | Undo / redo (annotations outside the editor, text inside it) |
| `Ctrl+O` | Quick switcher (a note of the vault) |
| `Ctrl+P` | Command palette |
| `Ctrl+Shift+F` | Search the vault |
| `Ctrl+F` | Find in the document |
| `Ctrl+G` | Go to a line or a heading |
| `Ctrl+Tab` / `Ctrl+Shift+Tab` | Next / previous tab |
| `Ctrl+W` | Close the tab |
| `Ctrl+Shift+B` | Show / hide the tabs |
| `Ctrl +` / `Ctrl -` / `Ctrl 0` | Zoom in / out / reset |
| `1` `2` `3` `4` `0` | Cursor / Highlight / re.mark / Draw / Eraser |
| `?` | Show or hide the tutorial |
| **In the editor** | |
| `Ctrl+Alt+0`–`3` | Normal text / Heading 1–3 |
| `Ctrl+Shift+8` / `7` / `9` | Bulleted list / Numbered list / Quote |
| `Ctrl+B` / `Ctrl+I` | Bold / italic |
| `Ctrl+,` / `Ctrl+.` | Subscript / superscript |

On a Mac, `⌘` takes the place of `Ctrl` in these shortcuts, except
`Ctrl+Tab` / `Ctrl+Shift+Tab`, which stay `Ctrl` because `⌘Tab` switches apps.
Redo also takes `⇧⌘Z`, the usual Mac spelling.

---

## 💡 How the sidecar works

For every markdown file `foo.md`, remarkdown writes its annotations to a sibling file, `foo.md.remarkdown.json`:

```jsonc
{
  "_comment": "remarkdown annotations for: foo.md",
  "$schema": "remarkdown/v1",
  "document": {
    "path": "foo.md",
    "sha256": "7ac1bc…",
    "lastSeenBytes": 4821
  },
  "annotations": [
    {
      "id": "01HP8XYZ…",
      "type": "highlight",
      "color": "#ffd25a",
      "anchor": {
        "text": "must read slowly, and with care",
        "prefix": "The reader who would truly understand ",
        "suffix": ", turning the pages back when needed.",
        "blockHint": "p:3"
      },
      "createdAt": "2026-04-21T14:32:00Z",
      "updatedAt": "2026-04-21T14:32:00Z"
    }
  ]
}
```

The file is git-friendly and human-editable, and rich enough for an LLM to understand every annotation without the source document loaded.

Annotations carry optional `author`, `status`, `tags`, `replyTo` and `lines` fields (and the file keeps any other field a tool adds, untouched). `lines` is the source range, refreshed from the page when remarkdown saves.

## 🤖 For AI sessions

remarkdown is made to work alongside an assistant, in both directions:

**From the app**

- **Copy for AI** (right-click a selection, or the page): the file and lines, the quoted words, surrounding context and the notes already there, as one prompt.
- **Export / Import** in the re.marks panel: every annotation as a readable Markdown review with a JSON block at the end; Import merges it back by id. Notes can be marked resolved in place.
- Your annotations file is protected: if another program (an assistant, a sync client) changes it while it's open, remarkdown refuses to overwrite it and asks which version to keep - the other one is set aside beside the document, never deleted.

**From a terminal or an IDE**

The console build is `remarkdown-cli`: get it from **Settings → About →
Command-line & AI tools → Download** (it is fetched from this app's own release
and its signature checked first), or build it with
`cargo build --release -p remarkdown-cli`. The desktop `remarkdown` takes the
same flags when its output is redirected, but Windows shells don't wait for a
GUI app:

```bash
remarkdown-cli --annotations notes.md          # what's marked, one line each
remarkdown-cli --annotations notes.md --json   # with lines, status, tags, text…
remarkdown-cli --mcp                          # MCP server on stdin/stdout
```

`--mcp` speaks the Model Context Protocol over stdio - no port, no network, the IDE that launched it owns the connection - and offers `read_annotations`, `add_note` and `set_note_status`. Point your IDE's MCP configuration at the `remarkdown-cli` binary with the `--mcp` argument.

An **agent skill** explaining these tools is in [`skills/remarkdown/SKILL.md`](skills/remarkdown/SKILL.md): drop the folder into your agent's skills directory (for Claude Code, `.claude/skills/`) and it can read, answer and resolve your re.marks.

---

## 🚀 Getting started

### Prerequisites

- **Node.js 20.19+** (or 22.12+)
- **Rust** (stable toolchain)
- Tauri 2 platform prerequisites: https://v2.tauri.app/start/prerequisites/

### Run in development

```bash
git clone https://github.com/kaislate/remarkdown.git
cd remarkdown
npm install
npm run tauri dev
```

> ⏱ The first build compiles Tauri and its Rust dependencies, which takes **3–8 minutes**. After that, launches take about 5 seconds.

### Build a release installer

```bash
npm run tauri build
```

On Windows this produces signed NSIS (`bundle/nsis/`) and MSI (`bundle/msi/`) installers. On a Mac or Linux the same command builds that platform's bundles. A release the in-app updater can install needs the Ed25519 signing key; see [RELEASING.md](RELEASING.md).

---

## 🗺 Roadmap

### ✅ Shipped
- **0.9.5**:
  - Line numbers while editing: around the cursor or always, on either side.
- **0.9.4**:
  - New / Save / Save As with recoverable drafts, version history, `.remd` packages, and Commands… in the menu.
- **0.9.3**:
  - Annotation metadata and source lines, Copy for AI, review export/import, and conflict-protected annotation saves.
  - A console CLI with an MCP server, downloadable from the app.
- **0.9.2**:
  - Faster startup and scrolling, maths and code colouring fetched on demand, sleeping tabs, and the MIT license.
- **0.9.1**:
  - Open a document at a line (`notes.md:42`), Go to…, Copy link to this spot, and line numbers on hover.
  - Links to another document's section land on it.
  - Mac and Linux builds, faster opening of double-clicked documents, and security fixes.
- **0.8.0**:
  - Starting layouts.
  - Reader mode with six page styles, contents beside the page, smooth scrolling and ink effects.
  - Headings, lists, quotes, dividers, pictures and formulas in edit mode, saved exactly as written.
  - Every diagram type editable.
  - Annotation undo, arrows and brackets, and margin notes.
  - Tabs on the left, right-click menus and the new Settings window.
  - Protection against overwriting another program's changes.
- **0.7.0**:
  - Double-clicked files open themselves, with `.md` file associations.
  - Tabs that keep scroll, edit mode and undo.
  - Sturdier diagrams.
- **0.6.0**:
  - Edit mode, including callouts, code, task lists, tables, footnotes and visual flowchart / sequence editing.
  - MSI installers.
- **0.4 – 0.5 betas**:
  - The reader, highlights, re.marks, drawing, anchoring with orphan re-attach, and the file watcher.
  - Minimap, auto-update, Settings and the tutorial.

See [CHANGELOG.md](CHANGELOG.md) for the details of every release.

### 🔮 Next
- **Pre-release channel**: let opt-in users actually receive beta builds (today only the changelog filter exists).
- **Pictures**: drag and drop or paste images straight into the editor.
- **Tighter file access**: limit the asset protocol to each document's own folder.
- **Wiki-links**: `[[link]]` across vault-style folders.
- **PDF / HTML export** with the annotations included.
- **Across documents**: *"summarise the highlights in these files"*.
- **Collaboration**: shared, real-time annotations.

---

## 🧪 Testing

```bash
npm test                     # 3,400+ Vitest unit and component tests
npm run check                # svelte-check
npm run test:e2e             # 160+ Playwright end-to-end tests
cd src-tauri && cargo test   # Rust tests
```

Diagram parsers are checked against mermaid's own reading of each diagram, and every diagram edit is property-tested: the lines it didn't touch stay byte-identical and mermaid can still draw the result.

---

## 🛠 Tech stack

| Layer | Choice | Reason |
|-------|--------|--------|
| Shell | **Tauri 2.x** | ~5–10 MB installer, native file dialogs, Rust host, auto-updating WebView2 on Windows |
| Updater | **tauri-plugin-updater** + minisign Ed25519 | Signed installer verification against an in-app public key |
| UI framework | **Svelte 5** (runes) + Vite | Compiled away, small runtime, clean reactive primitives |
| Markdown | **markdown-it** + footnotes, task lists, KaTeX, callouts, front matter | Mature, plugin-rich, easy to extend |
| Editor | **ProseMirror** + prosemirror-markdown | WYSIWYG editing that round-trips to clean markdown |
| Diagrams | **Mermaid** 11 | Rendering; our own parsers and edit engines sit on top for visual editing |
| Syntax highlight | **Shiki** (GitHub light + dark) | Real VS Code themes that follow the page |
| Math | **KaTeX** via `@vscode/markdown-it-katex` | Fast, no server |
| Anchoring | W3C-style **text-quote selector** | Robust to edits, graceful orphaning |
| Hand-drawn UI | **rough.js** | Sketchy strokes for drawings and the tutorial arrows |
| Validation | **Zod** | Runtime-validated loads, typed TS output |
| Highlights rendering | **CSS Custom Highlight API** | No DOM mutation, browser-native overlap handling |
| Tests | **Vitest** + `@testing-library/svelte` + **Playwright** | Unit / component / e2e |

---

## 📁 Project layout

```
remarkdown/
├── src/                     # Svelte 5 frontend
│   ├── lib/                 # Pure TS modules (anchoring, renderer, save, schema, …)
│   │   └── editor/          # ProseMirror editor, and mermaid/ for diagram parsers and editors
│   ├── components/          # Svelte components (Viewer, Editor, ToolRail, layers, modals, …)
│   ├── stores/              # Reactive state (doc, annots, tabs, settings, …)
│   └── styles/              # Theme tokens (dark, light, reader themes) and shared styles
├── src-tauri/               # Rust host
│   ├── capabilities/        # Tauri capability allowlists
│   └── src/                 # Commands, atomic writes, file watching, recent files
├── scripts/                 # Build helpers (latest.json manifest generator)
├── tests/
│   ├── unit/                # Vitest unit tests
│   ├── component/           # @testing-library/svelte component tests
│   └── e2e/                 # Playwright end-to-end tests + support/
├── CHANGELOG.md             # What changed in each release
├── RELEASING.md             # Release, signing and publishing
├── ARCHITECTURE.md          # How it is put together (with diagrams)
├── DEPENDENCIES.md          # What depends on what, inside and outside
├── ONBOARDING.md            # Getting productive: concepts, recipes, gotchas
└── README.md                # This file
```

---

## 🤝 Contributing

remarkdown is a personal project for now. If you find a bug or want a feature, please open an issue **before** opening a PR so we can talk about scope.

---

## 📜 License

[MIT](LICENSE) © remarkdown contributors. Use it, fork it, ship it; keep the
notice.

---

<div align="center">

🖍 · 📝 · ✏️ · ✍️

*Read well. Mark well. Keep your thoughts where your source lives.*

</div>
