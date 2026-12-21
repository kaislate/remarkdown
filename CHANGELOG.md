# Changelog

What changed in each version of remarkdown, newest first. The same notes appear in the app's update window and on the [Releases page](https://github.com/kaislate/remarkdown/releases).

---

## 0.9.5 — 🔢 Line numbers while editing

*Released 2026-12-21 · [v0.9.5](https://github.com/kaislate/remarkdown/releases/tag/v0.9.5)*

**See which lines of the file you're editing.** A stable release.

### 🔢 Line numbers while editing

- **Edit mode shows which lines of the file you're on.** The line with the cursor is numbered, and so are the ten lines above and below it. The numbers get smaller and fainter the further they are from the cursor, and glide to their new sizes as you move.
- They are the lines of the file itself. Until you change something they match the file as it is on disk, the same ones reading mode shows. Once you edit, they follow what remarkdown saves.
- **Settings → Reading → Line numbers while editing:** *Off*, *Around the cursor* (the default) or *Always*. *Always* numbers every line, and shows numbers in reading mode too.
- **Line numbers side:** the column sits to the left of the text, or to the right.

---

## 0.9.4 — 🗂️ Your documents, kept safe

*Released 2026-12-17 · [v0.9.4](https://github.com/kaislate/remarkdown/releases/tag/v0.9.4)*

**Start a document, save it where you like, look back at any earlier version, and send it with everything it needs.** A stable release.

### 📝 New, Save and Save As

- **New document** (Ctrl+N, in the menu and in Commands…) opens a blank page ready to type. Until you name it, it is kept in remarkdown's own folder, so it can never write over one of your files ([#57](https://github.com/kaislate/remarkdown/issues/57)).
- **Save** (Ctrl+S) and **Save As…** (Ctrl+Shift+S). Save As offers two types: a **Markdown document** (.md) - the tab moves to it with its annotations, and the original is left as it was - or a **remarkdown package** (.remd).
- **Export as Markdown…** writes a plain copy of the text somewhere else and keeps the tab on the document.
- **How saving works…** (in the menu and Commands…) walks through New, Save and Save As, autosave, unsaved work coming back, version history and what a .remd file is, with a button to try each.
- **Nothing unsaved is lost**: a new document still open when the app quits or crashes, or closed before it was saved, opens again at the next launch. Closing one offers **Discard it**, and an empty one is simply removed.
- **Save edits automatically** can be turned off in Settings → Files. Edits are then written when you Save, leave edit mode or switch tabs.

### 🕰️ Version history

- Every document keeps a **timeline of its saves**: all of the recent ones, one a day for a month, and any you **pin** for good. Open it from the menu (**Version history**, which shows how many are kept).
- See **what changed** between a version and the one before it, and **bring an earlier version back**. The text it replaces is kept as a version too, so that can be undone.

### 📦 .remd packages

- **Export as package…** puts the document, its annotations, the pictures and files it links, and the notes it embeds (`![[…]]`) into one `.remd` file to send to someone.
- Opening a `.remd` file (double-click, drag and drop, or **Open a package…**) unpacks it **beside the package**, **into remarkdown's own folder**, or **wherever you choose** (Settings → Files), and every link still works.
- Every file is **checked against the package's checksums** before it is written, into a temporary folder that only takes its place once all of it is correct. A package that holds links, paths outside itself, names Windows can't open (`CON`, `aux.png`…) or more than 512 MB is refused before anything is written.
- A package carries documents and what they show, never **programs, shortcuts or hidden files** (`.exe`, `.lnk`, `.git/`, `.env`…): export leaves them out and says so, and opening refuses a package that holds them. On Windows, files unpacked from a downloaded package keep its **"from the internet" mark**, so Windows still warns about them.

### 🔒 Security

An adversarial review of the new features found no critical or high-severity issues; these were fixed:

- Export only takes files whose real location is inside the document's folder, so a **linked folder** on the way can't pull in other files, and a document that is a link to another kind of file is refused.
- **Version history** never follows a link inside its folder, checks every stored version against its checksum, keeps a planted history's entries in bounds, and is only made for a document that exists. Restoring only writes over a real document.
- Opening a package refuses **oversized tar headers** before reading them (a small package could otherwise ask for gigabytes of memory), and folder entries that claim to hold data.
- Comparing two versions **gives up after a moment** instead of freezing the app on two huge, very different versions; the text is shown instead.
- Cached package folders are named by a 128-bit hash, and paths on another machine are refused before they are touched.

### ⌨️ Commands…

- **Commands…** (Ctrl+P, also in the menu) finds every action by name: New, Save, Save As, Version history, packages, zoom and more.

### 🔧 Fixes

- Save As now keeps the document's annotations; before, the new file opened without them.
- Save As for a new document opens where the system would, not in remarkdown's own folder.
- **Version history** opened from the menu or the saving guide now stays open; the click that opened it used to close it again.
- **Menus are frosted glass again on Windows.** Since 0.9.2 the main menu, the contents, the right-click menu, the Find bar, the minimap and the margin notes had lost their blur on Windows and looked almost clear. Commands…, the quick switcher and vault search are frosted the same way now too.
- CI: clippy warnings from the new package code, and a timing-sensitive diagram test that could fail on slow Windows runners.

---

## 0.9.3 — 🤖 Made for working with an assistant

*Released 2026-12-11 · [v0.9.3](https://github.com/kaislate/remarkdown/releases/tag/v0.9.3)*

**remarkdown can now take notes from an AI, and give them back.** Your annotations say where they are in the file, an assistant can read and answer them, and the app ships a console command line and an MCP server that AI IDE sessions can talk to. A stable release.

### 🧠 Annotations an assistant can read

- Each annotation may carry an **author, status, tags, a reply and its source lines** - and any other field a tool adds is kept as it is, instead of being dropped on the next save.
- The annotations file records **the lines each mark covers**, refreshed whenever remarkdown saves, so a tool reading it can name the place without the document open.
- The re.marks panel can **mark a note resolved** (and reopen it).

### 📋 Copy for AI

- Right-click a selection (or the page) and choose **Copy for AI**: the file and lines, the quoted words, the surrounding text and the notes already on that passage, as one prompt for any assistant.

### 🔒 Your annotations are never overwritten quietly

- If another program (an assistant, a sync client) changes the annotations file while it is open here, saving stops and asks: **keep yours** - the other version is set aside beside the document, never deleted - or **use theirs**. The tab can't be closed or unloaded until you decide.

### 📝 Reviews, both ways

- **Export review** writes every annotation as a readable Markdown file beside the document, with a JSON block at the end; **Import review** reads one back and merges it by id, updating notes and status. The same load limits as a normal annotations file are enforced.

### 💻 A command line, and an MCP server

- **`remarkdown-cli --annotations notes.md [--json]`** prints what's marked in a document; **`--mcp`** runs a [Model Context Protocol](https://modelcontextprotocol.io) server on stdin/stdout (no port, no network listener) with `read_annotations`, `add_note` and `set_note_status`; `--help` and `--version` too.
- The console build is a separate binary (`remarkdown-cli`, 339 KB against the app's 13.9 MB) so Windows terminals wait for it and its exit codes work.
- **Settings → About → Command-line & AI tools** offers it for download: fetched from this release, checked against the updater's signature before it is saved, with a ready-made MCP configuration to copy.

### 🔒 Security

- `cargo audit` is clean of vulnerabilities (19 were fixed by updating the Rust tree); the remaining npm advisories are three low-severity KaTeX ones with no fix published.
- The annotations download is verified with the same minisign key the updater trusts; the MCP server and CLI were reviewed adversarially (an unreadable annotations file is never overwritten, writes are conditional on the version read, input lines are capped, and paths that would reach another machine are refused).

### 🔧 Fixes

- A document whose annotations file cannot be read is no longer treated as one with none.
- Formula and footnote serialization in the editor no longer merges with the line above after an update.
- Nested class-diagram namespaces and ER relationship labels of `end` keep drawing as mermaid does.

---

## 0.9.2 — ⚡ Faster to open, lighter in memory

*Released 2026-12-10 · [v0.9.2](https://github.com/kaislate/remarkdown/releases/tag/v0.9.2)*

**A speed and housekeeping release.** Nothing looks different; the app opens sooner, holds less in memory over a long session, and its dependencies are up to date. It is a stable release, as 0.9.1 was.

### ⚡ Faster

- **The window appears when it is ready**, with the app's own background instead of a white flash, and the splash leaves as soon as the first document is on screen rather than holding for its full animation.
- **A double-clicked document is read while settings load**, and recent files and file watching no longer hold up the open.
- **Math and code colouring load only when a document needs them.** Most documents now open without fetching KaTeX or Shiki at all.
- **Scrolling updates your reading place and the minimap once per frame**, not once per event.

### 🪶 Lighter

- **Reopened tabs past a handful go back to sleep**, and are read again when you switch to them: a long session no longer keeps every document, annotation set and file watcher in memory.
- **Saves no longer run on the thread that draws the window.**

### 🔒 Security

- Dependencies updated across the board; the last high-severity advisory is fixed. Three low-severity KaTeX advisories remain, with no fix published yet.
- The Content Security Policy stays in force: maths now loads without `eval`.

### 📜 License

- remarkdown is now [MIT licensed](LICENSE).

### 🔧 Fixes

- Class diagrams with nested namespaces (`Company.Billing`) keep their parent group, matching what mermaid draws.
- A relationship labelled `end` in an ER diagram is quoted, so the diagram still draws.
- Inline formulas and footnote references in the editor's saved markdown no longer merge with the line above.

---

## 0.9.1 — 🧭 Find your place

*Released 2026-11-28 · [v0.9.1](https://github.com/kaislate/remarkdown/releases/tag/v0.9.1)*

**When something points at a line in your document, remarkdown now takes you there.** Assistants, terminals, diffs and logs talk about "line 42". The page still never shows you line numbers unless you ask, but it now understands them. This is also the first stable release for Mac and Linux. ([#32](https://github.com/kaislate/remarkdown/issues/32), [#33](https://github.com/kaislate/remarkdown/issues/33))

### 🧭 Open right where you're pointed

- Open a document as `notes.md:42` and it opens scrolled to that line. The spot washes in highlight yellow for a moment, so it's plain where you landed.
- `notes.md:40-55` marks the whole range. `notes.md:42:7` (line and column, as many tools print it) and `notes.md#L42` work too.
- Already open? Its tab comes forward and goes to the line.
- If the document is being edited, it stays where it is and tells you how to get there once you're done. With **Open documents ready to edit** on, a document opened at a line opens ready to read there instead.

### 🔗 Links land on their section

- A link to `other.md#setup` opens the other document at its **Setup** heading. Headings are named the way GitHub names them, so `#getting-started` finds "Getting started", and a second "Notes" heading is `#notes-1`.
- `#setup` within a page now finds the heading too. Before, only footnotes worked.
- `other.md#L42` opens the other document at line 42.

### 🎯 Go to… (`Ctrl+G`)

- Press `Ctrl+G` (`⌘G` on a Mac), or right-click the page and choose **Go to…**.
- Type a line number, a range like `40-55`, or a few letters of a heading. Matching headings are listed as you type: pick one with the arrow keys and Enter.

### 📋 Copy link to this spot

- Right-click a paragraph and choose **Copy link to this spot**. You get the document and its lines, such as `C:\Notes\notes.md:42-48`, ready to paste to an assistant or a colleague.
- With text selected, it copies the lines the selection covers. It works in reader mode too.

### 🔢 Line numbers, only when you want them

- **Settings → Reading → Show line numbers on hover** (off by default) shows the file's lines faintly in the margin beside the paragraph you point at. There's no gutter, so the page stays a page.

### 👋 What's new

- After updating, a short **What's new** walk-through shows each of these once, with a button to try Go to… and a switch for line numbers. It's in **Settings → About** after that.

### ⚡ Faster, and safer

- **Double-clicked documents open faster**, most of all when many saved tabs reopen: with 30 saved tabs, from about 1.5 s to about 0.7 s on Windows. Big documents type, save and colour their code faster in edit mode, and the reader scrolls and draws with less work.
- **Security fixes from an October audit.** A document you open (or a diagram, picture or annotations file next to it) can no longer take over the window, reach files or network shares, or freeze the app. The app now has a Content Security Policy.
- **No picture can get your Windows login.** On Windows, a picture from a server on your network (such as `http://fileserver/x.png`) could make remarkdown answer that server's login request with your Windows account, without asking. remarkdown now never signs in to a server by itself. Pictures from servers that don't ask for a login still load.
- **A link to a `.mkd`, `.mdown`, `.mkdn` or `.mdwn` file** now opens it.
- **A picture written as `//host/x.png`** no longer loads. It's a path to another computer's share on Mac and Linux.

### 🔒 On security, for this release

- Line suffixes are taken off a launch argument before anything looks at the disk: on Windows `notes.md:42` is otherwise a hidden stream inside the file. The path then goes through the same checks as before. Only the line numbers travel with it.
- The `#section` of a link is only ever compared with the opened page's own headings. It never changes which file opens.
- There is deliberately no `remarkdown://` link scheme yet: any web page could start one, which is how similar features in other apps have been abused.

---

## 0.9.0 — 🍎🐧 remarkdown on Mac and Linux

*Pre-release 2026-10-31 · [v0.9.0](https://github.com/kaislate/remarkdown/releases/tag/v0.9.0)*

**Nothing changes on Windows.** remarkdown now also comes for Mac and Linux, and the same reader, annotator and editor work on all three.

### ⬇️ What you download

- **Mac:** a `.dmg` for Apple silicon and Intel (macOS 12 or later). It isn't signed with an Apple Developer ID yet, so the first time you open it macOS blocks it. Try to open it once, then go to **System Settings → Privacy & Security**, scroll down, click **Open Anyway** and confirm. You only do this once.
- **Linux:** an **AppImage** for most distros, and an **rpm** for Fedora (`sudo dnf install ./remarkdown-*.rpm`). The AppImage adds itself to your app launcher the first time it runs, and never makes itself your default app.
- Updates install in place from **Menu → Check for updates…**, on the Mac and on Linux (AppImage and rpm).

### 🍎 On a Mac

- The window has the native red, yellow and green buttons.
- Shortcuts show ⌘ where they show Ctrl elsewhere.
- Smooth scrolling is off by default, because a Mac already scrolls smoothly. You can turn it on in Settings.
- **⌘Q** saves any pending edit before it quits.

### 🐧 On Linux

- On tiling desktops such as Hyprland, remarkdown hides its own window buttons. On GNOME they show.
- With smooth scrolling on, one wheel notch glides an eighth of a page.

### 📂 Show in folder

- **Show in folder** now opens Finder on a Mac and your file manager on Linux, as it opens Explorer on Windows.

### 🔧 Fixes

- Running the tests in WebKit (the engine Mac and Linux use) found a few problems. The one you'd notice: **Paste** from the editor's right-click menu now goes where the caret was.

---

## 0.8.0 — 📖 Reader mode, and every diagram editable

*Released 2026-10-20 · [v0.8.0](https://github.com/kaislate/remarkdown/releases/tag/v0.8.0)*

**Two big things this time.** Focus mode grows up into **reader mode**: nothing on screen but the page, on paper you can choose. And edit mode can now change **every kind of diagram** and make **every kind of block**: headings, lists, quotes, pictures and formulas, all without typing any markdown.

### 👋 Pick how you want to use it

- A new **"How do you want to use remarkdown?"** window offers three starting layouts, each with a real screenshot:
  - **Reader**: files open in reader mode on Textured paper, with no tools in the way. This is the recommended layout.
  - **Annotator**: highlighter, re.marks, pen and margin notes.
  - **Writer**: documents open ready to edit, with tabs in a sidebar.
- **Customize this layout** lets you adjust that layout's options before you start.
- **Updating starts you fresh.** The first launch of 0.8.0 resets your settings and closes your open tabs, so everyone begins with this window and the new defaults. Your annotations, recent files and reading progress are all kept, and your old settings are saved beside the new ones as `settings.before-0.8.0.json`.
- To see this window again later, go to **Settings → About → Choose a starting layout…**
- On a first run, Continue sends you into reader mode with a slow ink swap. The hand-drawn tutorial waits until you first leave reader mode.

### 📖 Reader mode

- **Nothing but the page.** The tool rail, toggles and banners are gone, and the menu shrinks to three quiet lines. The text is set as a comfortable ~62-character column with roomy lines. **Esc** leaves. If a popover is open, Esc closes that first.
- **Six page styles**:
  - **Default**.
  - **Paper**.
  - **Textured**: a cream page with fine grain, written in blue-black ink. It's new, and it's the default for the Reader layout.
  - **Sepia**.
  - **Night**.
  - **E-ink**: no motion at all.
- In every page style, diagrams, code, tables, callouts and formulas follow the page's colours.
- **Contents on the left** (the default) lists the headings beside the page, marks the section you're reading and shows the minutes left. You can switch it to a quiet line at the top. In windows too narrow for the list, the line comes back.
- **The minimap stays** beside the page, in the page's colours. You can turn it off.
- **The page dries in like ink.** Switching into or out of reader mode soaks the old view away in irregular ink blots instead of a hard cut. It's instant with reduced motion and on E-ink.
- **Ink from the pointer** (*Settings → Reading*):
  - **Leak** is the default: rest the mouse and a grey spot slowly spreads into the paper, then dries away once you move on.
  - **Trail** leaves drops along the pointer's path.
  - **Pen** draws a fine wet line.
  - **Off** turns it off.
- **Your annotations stay visible** in reader mode, read-only. Pins open their re.mark to read; nothing can be dragged or deleted by accident.

### 🧭 Moving around

- **Smooth scrolling, Microsoft Edge style.** Each wheel notch or arrow / Page key sets the page gliding, and it eases to a stop.
  - **Glide** sets how long that lasts: Short (Edge's own timing), Medium (the default) or Long.
  - Touchpads, Ctrl/Shift+wheel and scroll boxes inside the page are left alone.
- **Contents glide you to a section** instead of jumping. A marker slides to the heading you picked, and a drop of ink runs from the list to the heading and settles under it. Both can be turned off.
- **The minimap's box is exact** in reading and edit mode, even in documents full of diagrams.

### ✍️ Edit mode can make everything now

- **Text style menu** in the toolbar: Normal text, Heading 1–3, Bulleted list, Numbered list, Quote and Divider line. It always shows the style where the cursor is.
  - **Shortcuts:** `Ctrl+Alt+0`–`3`, plus `Ctrl+Shift+7` / `8` / `9` for numbered list, bulleted list and quote.
  - **Typing markdown works too.** `# `, `- `, `1. `, `> ` or `---` at the start of a line does the same, and Backspace undoes it.
- **🖼 Picture button.** Pick an image file; it's linked relative to your document (folders with spaces are fine) and shown in place. Click a picture to describe it for people who can't see it.
- **∑ Formula button.**
  - Select text to turn it into a formula, or use it on an empty line for a formula block.
  - Formulas are drawn as you edit; click one to change it, with a live preview.
- **Nothing gets mangled on save any more.**
  - Formulas (`$…$`, `$$…$$`), front matter and your list markers (`-`, `*`, `+`) are written back exactly as they were. Before, edit mode could turn front matter into a heading and squash formula blocks onto one line.
  - The reader folds front matter away under **Document details**.
- **Footnotes** get **Bold** / *Italic* buttons (`Ctrl+B` / `Ctrl+I`) and a preview of how they'll read.
- **Code colours follow the page:** light code on light pages, dark on dark, in the reader and the editor. Code inside callouts and lists is now coloured while you edit too.
- **Your words are never silently overwritten.**
  - If another program changes a file while you're editing it, saving stops and asks what to do: keep your version, use the other one, or save yours as a copy. That includes a tab editing in the background.
  - Whatever you pick, your own text is never lost.

### 🧜 Every diagram can be changed

- **Click a part and change it in plain words.** No diagram syntax needed, and only the lines you touched change. Every type except flowchart and sequence is new to visual editing in this release:
  - **Flowchart:** every shape, groups, colours, line styles, bold / italic labels.
  - **Sequence:** every arrow, blocks such as loop / alt / opt / par, activations, boxes, numbering.
  - **State:** forks, joins, choices, groups, notes.
  - **Class** and **Database (ER):** members, keys, relationships in plain words.
  - **Pie**, **Gantt** and **Timeline:** Gantt date formats picked by example.
  - **Mind map:** Tab and Shift+Tab to indent.
  - **Board (kanban):** columns, cards, assignee, ticket, priority.
- **Charts edit as tables.** **Bar & line**, **Journey**, **Quadrant**, **Radar**, **Flows (Sankey)** and **Packet** charts open a table of their values, steps, points, flows or fields.
- **The rest are edited through their text.** Git graphs, C4, architecture, block and requirement diagrams get **Edit diagram text**, with a live drawing beside the text.
  - A broken diagram offers **Fix the diagram text**, and says what's wrong.
  - The "coming soon" note is gone.
- **The Diagram menu** is a grid of 16 small drawings with plain names: flowchart, sequence, pie, timeline, gantt, states, classes, database, mind map, board, bar & line, journey, quadrant, radar, flows and packet. Most start with a small example to change.

### 🖍 Annotations

- **Undo and redo** for highlights, re.marks and drawings: `Ctrl+Z` / `Ctrl+Y`, or the right-click menu.
  - A message says what was undone.
  - Typing into a re.mark counts as one step.
  - Each tab keeps its own history.
- **Arrows and brackets are tidied up** when **Tidy up shapes** is on. That covers an arrow in one stroke or a line plus a separate head, and a bracket beside a passage.
- **Margin notes are out of preview.** They now appear in windows from 1000 px wide (before, it was 1440 px).
- **Highlights across paragraphs survive a reload.** They used to come back orphaned. Ones saved by older versions are recovered where their text is unique.
- **Highlights dragged across a diagram** no longer break when the diagram redraws.

### 🗂 Tabs, menus and settings

- **Tabs on the left:** a sidebar of names that shrinks to initials and opens when you point at it, or stays pinned open.
- **Hide the tabs** with `Ctrl+Shift+B` or from the menu; your documents stay open and `Ctrl+Tab` still switches. You can also have the tab bar appear only once a second document is open.
- **Right-click menus everywhere**, fitted to what you clicked. The browser's menu never shows.
  - **Tabs:** close others, close tabs to the right, show in folder, copy path.
  - **Recent files:** open in a new tab or window, remove from the list.
  - **Selected text:** copy, highlight, add a re.mark.
  - **The page:** undo / redo, edit, reader mode.
  - **Text boxes:** cut, copy, paste.
- **Middle-click a recent file** to open it in a new tab.
- **A new Settings window**:
  - Sections down the left and search across all of them.
  - A small moving picture of what every option does.
  - Plain-words names.
  - Version, update check and reset under **About**.
- **The tutorial points at the controls wherever they are.** Its hand-drawn arrows are drawn to each control's real position in any layout, and there are new tips for edit, contents, reader mode and tabs.
- **Crisp window buttons:** centred icons, flat colour on hover, and Maximize turns into Restore while the window is maximized.

### 🐞 Fixes

- The reading column keeps clear of the left-hand controls when tabs are on the left.
- Clicking the contents icon opens the list again.
- A settings file that fails to load is never replaced with defaults.
- The menu over a reader page is no longer dimmed along with the page.
- In reader mode, `Ctrl+W` and `Ctrl+O` no longer close or open tabs you can't see.

### 🧪 Under the hood

- 120+ commits since 0.7.0.
- Every diagram parser is checked against mermaid's own reading of the diagram, and every edit is property-tested: the lines you didn't touch stay byte-identical, and mermaid can still draw the result.
- 2,331 unit and component tests, 166 Playwright end-to-end tests, 26 Rust tests.

### ⬇️ Installers

- `remarkdown_0.8.0_x64-setup.exe` — NSIS installer (recommended)
- `remarkdown_0.8.0_x64_en-US.msi` — MSI for `msiexec` / Group Policy / silent installs

Installed copies from 0.5.0-beta on will offer this update automatically.

---

## 0.7.0 — Tabs, and your files open themselves

*Released 2026-10-18 · [v0.7.0](https://github.com/kaislate/remarkdown/releases/tag/v0.7.0)*

**Double-click a `.md` file and remarkdown opens *that file*.** Not the welcome page, not a blank window — the one you clicked. If remarkdown is already running, it comes to the front and opens it there.

### 🗂️ Tabs that really stay open

- Open several documents and switch between them in a **tab bar up in the title band**.
- Every tab keeps its **exact scroll position**, its **edit mode**, and its **undo history** — switch away mid-edit, come back, and `Ctrl+Z` still works. Nothing is reloaded when you switch.
- Tabs **grow in**, **shrink out**, neighbours glide into place, and an underline slides to the tab you pick. (All instant if Windows animations are turned off.)
- `Ctrl+Tab` / `Ctrl+Shift+Tab` to switch, `Ctrl+W` to close, `Ctrl+O` to open, middle-click to close, **+** to open another file.
- Your tabs **come back the next time you launch**.
- Prefer it the old way? **Settings → Startup & files → When opening a file**: in a new tab (default), replace the current document, or open a new window.

### 📌 Make remarkdown your default for `.md`

- The installer now **registers remarkdown for `.md` and `.markdown`** — it appears under right-click → *Open with*.
- **Settings → Startup & files** shows whether remarkdown is your default and has a **Make remarkdown the default…** button. Windows only lets *you* make that final click, so the button takes you straight there: on **Windows 11** to remarkdown's page in *Default apps*, on **Windows 10** to the *How do you want to open this file?* dialog.

### 🧜 Sturdier diagrams

- Diagrams now **follow theme switches** (no more dark diagrams on a light page).
- **Wide charts** (gantt, timeline, C4, packet) scroll sideways instead of shrinking to unreadable text.
- A broken diagram shows a **friendly message** with the technical details tucked away, and no longer leaves hidden junk in the page.
- **Editing a flowchart or sequence diagram changes only what you touched** — comments, styling directives, chains and everything else stay exactly as written. Typed `;`, `#`, `&` and `<` no longer break or cut off your text.
- Backspace next to a diagram selects it first (like a picture in Word) instead of quietly eating into it.

### 🍔 Fixes

- The hamburger menu unfolds out of its button and **no longer hides under the round buttons** beside it (#23).
- Double-clicked files open themselves (#24).

Thanks to **@jaynothin** for reporting #23 and #24 — keep them coming.

### ⬇️ Installers

- `remarkdown_0.7.0_x64-setup.exe` — NSIS installer (recommended)
- `remarkdown_0.7.0_x64_en-US.msi` — MSI for `msiexec` / Group Policy / silent installs

Installed copies of 0.6.0 will offer this update automatically.

---

## 0.6.0 — Edit Mode

*Released 2026-06-11 · [v0.6.0](https://github.com/kaislate/remarkdown/releases/tag/v0.6.0)*

**The biggest release remarkdown has ever shipped.** 145 commits, ten editor phases, and one headline: **remarkdown is no longer just a reader.**

Hit the pencil — or `Ctrl+E` — and the article you're reading becomes a live editor. No syntax. No split panes. No preview button. *A markdown editor for people who don't know what markdown is.* Toggle back, and every highlight, re.mark, and drawing re-anchors onto your edited text automatically.

### ✍️ What edit mode brings

- **🧜 A full visual mermaid diagram editor.** Click any **flowchart** node to rename it, switch between 8 shapes, connect it to other nodes (or spawn a brand-new connected node), or delete it. Click an edge to label it, restyle it (arrow / line / dotted / thick), or remove it. Flip the entire layout TD / LR / BT / RL from a floating direction picker. **Sequence diagrams** are editable too — participants, messages, and notes all get click-to-edit popovers, plus an action bar for adding new ones. Never write `A-->|Yes|B` by hand again.
- **📋 GFM table editing** — insert a table from the toolbar, type straight into cells, add/remove rows and columns from a floating actions menu. Serialized markdown comes back column-aligned and pretty.
- **💬 Obsidian-style callouts** — one-click insert, fully round-tripped.
- **💻 Code blocks** — live Shiki syntax highlighting *while you type*, with a language pill picker (aliases like `ts`, `py`, `rs` just work).
- **☑️ Task lists** — checkboxes toggle with a click, in read mode AND edit mode.
- **🦶 Footnotes** — insert from the toolbar, edit label + body in a popover, refs and definitions stay paired.
- **✨ Inline marks** — bold / italic / strikethrough / ~subscript~ / ^superscript^ from a floating bubble menu (`Ctrl+,` / `Ctrl+.` for sub/sup).
- **💾 Safe by design** — atomic, debounced autosave through the same battle-tested write path as annotation sidecars; the file watcher pauses while you edit and resumes when you're done.

### 🛡 Mermaid editing, hardened

The visual diagram editor went through a dedicated robustness pass before shipping:

- The serializer is now **validated against mermaid's own grammar** in the test suite — a popover edit can never commit source that mermaid refuses to render (empty labels, quotes, pipes: all covered).
- Diagram re-renders are **race-guarded** — rapid edits always settle on your last input, and popovers anchor to the rendered SVG instead of racing it.
- **Parallel edges** (two `A --> B` arrows) now select, edit, and delete independently; node ids with underscores resolve correctly.
- Edit-mode rendering moved to `securityLevel: strict`, matching read mode — no HTML-label/click-binding surface from untrusted documents.

### 📦 MSI installers are back

0.6.0 drops the `-beta` suffix from the version — and with a clean semver, **Windows `.msi` packages can be generated again** and ship alongside the NSIS `.exe`:

- `remarkdown_0.6.0_x64-setup.exe` — NSIS installer (recommended for most users)
- `remarkdown_0.6.0_x64_en-US.msi` — **new!** for `msiexec`, Group Policy, and silent-install workflows

Both are Ed25519-signed and verified by the in-app updater before installing.

### 🐧🍎 Linux & macOS — TESTERS WANTED

A full compatibility review found **no blockers** for Linux or macOS: the Rust backend has zero Windows-only code paths (the atomic-write code already carries dedicated Unix fsync handling), file watching uses the cross-platform `notify` crate, the frameless window is supported by Tauri on all three OSes, and the platform icons are already bundled.

What we need now is **real machines**: window-manager quirks, the CSS Custom Highlight API on WebKitGTK, drag-and-drop from different file managers, font fallbacks.

**Run Linux or macOS? [Open an issue](https://github.com/kaislate/remarkdown/issues) with your distro/OS version** and we'll get you a build. Once verified, remarkdown releases for all three platforms.

### 🔁 Updating

Installed 0.5.x? **Hamburger menu → Check for updates…** and 0.6.0 installs itself. Running 0.4.x or earlier (pre-updater)? Grab an installer above and run it once — every future release arrives automatically.

### 🧪 Under the hood

- 690+ Vitest unit/component tests (300 added since 0.5.4-beta), Playwright E2E, Rust tests, 0 svelte-check warnings
- New test infrastructure renders **real mermaid** in jsdom, so diagram click-routing is tested against mermaid's actual SVG output

---

*Read well. Mark well. **Edit well.** Keep your thoughts where your source lives.* 🖍 📝 ✏️ ✍️

---

## 0.5.4-beta

*Released 2026-04-30 · [v0.5.4-beta](https://github.com/kaislate/remarkdown/releases/tag/v0.5.4-beta)*

### 📜 Right-margin marginalia column [prototype]
**Settings → Highlights & re.marks → Marginalia column.** When enabled and the window is wide enough, every re.mark gets its own card in the right margin, vertically aligned with its anchor. Each card shows the sentence(s) of context around the anchor (using your existing 1–5 sentence-context setting) plus the re.mark's body, and clicking flips the card into a writing surface — autofocused, save-on-input, commits on Esc / Enter / click-outside. Anchors inside `<li>` items cap their context to the bullet by default (toggleable via **Cap context to a single bullet**).

### ✨ Liquid-glass cards with a flowing connector
Every marginalia card is a layered glass panel — radial top-left highlight, diagonal sheen, accent-purple wash, translucent dark base, with a multi-layer inset bevel that simulates a 2.5D waterfall edge. **No stroked border**, no harsh outline. Click to edit and a stream of luminous orbs flows from the in-document re.mark dot into the card, growing in size as they approach the anchor (eventually matching the pin's exact size). The textarea inside is a recessed paper-style notepad with faint accent ruling, custom caret, and a subtle pen-down spring on appear.

### 🪂 Push-down collision avoidance
re.marks that anchor close together no longer get hidden behind each other — the card below shoves down by enough to clear, and its connector becomes a soft diagonal slope from the in-doc pin to the card's accent dot. The active card pushes neighbours below it down further to clear the textarea, so a card you're editing never hides the next one. Earlier (top-of-page) cards stack above later ones; clicking any card brings it to the front of the stack.

### 🎯 Open new documents in Focus mode
**Settings → Reading → Open new documents in Focus mode.** When on, every doc you open auto-enters Focus mode (chrome hidden, distraction-free reading) instead of starting in chrome-visible mode. Edit-reload of the currently-open doc keeps your chrome state intact so an external edit doesn't yank the UI from under you mid-read.

### 🗺 Minimap popout in Focus mode
**Settings → Reading → Minimap popout in Focus mode.** When both Focus mode and the setting are on, the minimap stays available — slid offscreen by default, but a 24px-wide invisible peek-zone strip on the right edge of the screen reveals it on hover. Mouse leaves the minimap and it slides back out. The peek-zone overlaps the minimap by 8px so there's no hover-gap snap-back.

### 🎨 Title-bar window controls bloom on hover
The flat hover squares are gone. Each control now has a colour-coded glowing orb that scales up behind the icon, with an outer ripple ring that pulses outward. Each carries its own per-icon micro-animation:

- **Minimize** — warm amber orb; the dash slides down 4px
- **Maximize** — cool cyan orb; the square scales up 1.25×
- **Close** — vivid red orb; the X rotates 90° + glows + scales

`prefers-reduced-motion` users get fast 0.1s transitions instead of spring overshoots so the affordance still works without motion.

### ⚙️ Settings panel reorganized
Six balanced sections instead of four lopsided ones, with visible hairline separators and brighter section headings. Update settings now have their own home (instead of being squatters in *Reading*), Drawing settings split out from Highlights & re.marks, and the Welcome / Tutorial flags moved from *Reading* into a new *Startup & files* section.

### 🐞 Bug fixes
- **`Cap context to a single bullet`** — re.marks anchored inside list items used to walk back through earlier paragraphs to fill the sentence budget; they now stay within the bullet by default
- **Card vertical alignment** — every marginalia card was sitting 4px below its anchor due to a stale `DOT_OFFSET` constant after the glass redesign bumped padding from 8px to 12px

🐛 Bug reports welcome at https://github.com/kaislate/remarkdown/issues

---

## 0.5.3-beta

*Released 2026-04-28 · [v0.5.3-beta](https://github.com/kaislate/remarkdown/releases/tag/v0.5.3-beta)*

### 📑 Per-document reading progress
remarkdown now remembers where you stopped reading in every document. Open `notes.md`, scroll halfway, close it, come back next week — it lands you back at 50%. Progress also surfaces as a percentage badge in **Open Recent** so at a glance you can see which docs you're partway through and which you haven't started. Stored in a single `reading-progress.json` in the OS app-data dir; no per-file metadata leakage.

### 🗂 Table-of-contents popover
A new `ListBullets` pill above the Focus toggle opens a glass-styled list of every `h1`–`h4` in the active document. Click an entry to smooth-scroll to that heading. Useful for long specs / technical articles where the minimap alone isn't enough to find a specific section by name.

### 📰 Aggregated changelog when multiple versions behind
The Update modal now fetches GitHub Releases on open. If you're three versions behind, you see the changelog for **every** release you'd be skipping, oldest at the top. Pre-release entries are filtered out unless you enable **Settings → Updates → Include pre-release changelog entries**.

### 🍔 Hamburger menu backdrop + X-cursor
Opening the hamburger now dims the rest of the UI with a translucent backdrop and replaces your cursor with a small X-in-circle follower. Move toward the menu — the X collapses as it crosses onto the popover; click anywhere on the backdrop and the menu closes. Click-outside-to-close was the missing UX; the X-cursor is the [tucano.com](https://tucano.com) treatment, ported.

### 🌙 Animated re.marks dot
Hover the bottom-left **re.marks** pill: the period in the wordmark fades out and is replaced by an orbiting dot that traces an ellipse around the entire word — passing **in front of** the letters on the lower half of the orbit and **behind** them on the upper half. Same accent purple + soft halo as the in-document `.note-pin`. The pill itself moved next to the Table of Contents button and grew to match the 38px height of the rest of the bottom-left cluster.

### 🐞 Bug fixes
- **Mermaid in the minimap** — the minimap was re-rendering from raw HTML and never picked up the runtime mermaid → SVG swap, so the indicator would drift through diagram regions. The minimap now mirrors the live article DOM via a debounced `MutationObserver`; mermaid + any future runtime transform shows up at the correct scale and the scroll indicator tracks accurately.
- **Welcome screen always up to date** — older installs were stuck on a stale `welcome.md` from when they first launched (the bundled doc was only written if the file didn't exist). The bundled bytes are now diffed against the on-disk copy on every launch and re-synced when they don't match. Annotations on the welcome screen are intentionally dropped during the sync so the new content reads cleanly.
- **X-cursor responsiveness** — the cursor follower used to wait for a mousemove event to collapse, so a stationary click on the backdrop left it hanging. It now collapses immediately on click, and the shrink animation runs at half the duration of the grow.
- **Zoom rail height** — trimmed 2px so the bottom-left cluster (Zoom, Focus, ToC, re.marks) reads as one consistent height.

🐛 Bug reports welcome at https://github.com/kaislate/remarkdown/issues

---

## 0.5.2-beta

*Released 2026-04-27 · [v0.5.2-beta](https://github.com/kaislate/remarkdown/releases/tag/v0.5.2-beta)*

### 🧩 Mermaid diagrams
Fenced code blocks tagged ` ```mermaid ` now render as actual SVG diagrams. Same syntax Obsidian, GitHub, and Notion understand: flowcharts, sequence diagrams, state machines, mind maps, gantt charts, etc. Bad syntax falls back to a visible error message inside the diagram block. Mermaid is lazy-loaded (~600KB chunk only ships when a doc with diagrams is opened).

### 💬 Obsidian-style callouts
Blockquotes prefixed with `[!type]` render as themed colored boxes with type-specific icons. Supported: `note`, `info`, `tip`/`hint`, `success`/`done`, `question`/`help`/`faq`, `warning`/`caution`/`attention`, `failure`/`fail`/`missing`, `danger`/`error`, `bug`, `example`, `quote`/`cite`, `abstract`/`summary`/`tldr`. Foldable variants: `[!type]+` opens by default, `[!type]-` starts collapsed — click the chevron to toggle.

The welcome.md doc has been updated with a Diagrams + Callouts section so you can see them both in action.

### 🔄 Orphan re-attach
When an external edit moves text far enough that an annotation can't be re-anchored automatically, it goes to the Orphan panel as before — but each orphan now has a **Re-attach** button. Click it: the panel closes, an accent banner appears at the top of the article, the cursor flips to an I-beam, and the next text you select becomes the annotation's new home. Works for highlights, re.marks, and all 7 drawing shape variants. Esc cancels.

### 👁 File watcher
Open `note.md` in remarkdown. Edit it in VS Code. **Within ~1 second remarkdown reloads with the new content.** Annotations survive — those whose anchors still resolve stay put, those that don't go to the Orphan panel (where you can re-attach them via the new UI). A toast surfaces the delta: `File reloaded — N re-anchored, M orphaned`.

### 🟣 Update affordances
- **Hamburger menu** now shows **Update available — vX.Y.Z** in accent purple with a periodic shine when an update is waiting (instead of "Check for updates…").
- **The "Update available" toast no longer auto-dismisses** — it stays until you click the action button or the × dismiss.

🐛 Bug reports welcome at https://github.com/kaislate/remarkdown/issues

---

## 0.5.1-beta

*Released 2026-04-27 · [v0.5.1-beta](https://github.com/kaislate/remarkdown/releases/tag/v0.5.1-beta)*

This update is mostly polish and putting more knobs in your hands. Highlights:

### 🖍 Drawings now stay anchored to your text
Previously, drawings were stuck at the pixel position you drew them — zoom in or change reading width and they'd drift away. Now every drawing anchors to the text or block it covers and follows reflow + zoom faithfully. Existing drawings from earlier builds keep working (they migrate forward automatically).

### 📖 Reader mode
A new BookOpen pill next to the zoom controls toggles a clean reading view. Click it (or press `Esc` to exit) and every chrome layer hides — hamburger menu, watermark, tool rail, re.marks pill, minimap. The title-bar drag region and resize grip stay invisibly clickable so you can still move + resize the window without leaving reader mode.

### 🎨 Drawing roughness slider
**Settings → Annotation → Drawing roughness.** Slide to 0 for crisp clean lines, all the way up to 3 for very sketchy hand-drawn output. Default is 1.4 (the previous fixed look).

### ✨ Auto-transform drawings (opt-in)
By default your drawings now stay as you drew them. Flip on **Settings → Annotation → "Auto-transform drawings into shapes"** and the recognizer kicks in: closed loops around text become clean ellipses, lines under text become underlines, vertical lines in the margin become margin bars, and so on. Off by default so wobbly hand-drawn circles stay wobbly.

### ⌨️ Press `?` to toggle the welcome tutorial
Lost the tour? Press `?` anywhere (outside text inputs) and the hand-drawn overlay returns. Press it again to dismiss.

### 🐞 Bug fixes
- **re.marks pins now follow zoom changes** — they used to stick at their original screen position until the next window resize
- Welcome tutorial arrows correctly land on the chrome they're labelling
- Title bar double-click (toggle maximize) and resize-grip double-click (reset to 1100×780) work cleanly without consuming each other's input
- Tutorial overlay blurs the "Don't show welcome on launch" hint while it's up
- Tutorial dismiss buttons reordered: "Got it" pill on top, "Hide tutorial forever" link below

🐛 Bug reports welcome at https://github.com/kaislate/remarkdown/issues

---

## 0.5.0-beta

*Released 2026-04-25 · [v0.5.0-beta](https://github.com/kaislate/remarkdown/releases/tag/v0.5.0-beta)*

**0.5.0 Beta — first public beta.** Adds in-app auto-update with Ed25519-signed installer verification, the re.marks side panel with configurable 1–5-sentence context, a hand-drawn welcome tutorial overlay, an animated BETA pin on the splash + chrome, a bottom-right resize grip (double-click resets to 1100×780), and a hover morph that animates `re.md` → `remarkdown` on the wordmark. 320+ tests, NSIS installer only for this beta.

⚠️ **If you're on a pre-beta build (0.4.x or earlier):** auto-update wasn't shipped yet, so your installed copy can't pull this beta on its own. Download the installer below once and every release after this will arrive automatically via the in-app updater.

---

## 0.4.1-beta

*Released 2026-04-25 · [v0.4.1-beta](https://github.com/kaislate/remarkdown/releases/tag/v0.4.1-beta)*

Second beta. Adds a full **Settings module**, a **light theme**, and a **vertical filename watermark** in the left margin.

### Install

- **`remarkdown_0.4.1_x64-setup.exe`** — NSIS installer (lighter, recommended)
- **`remarkdown_0.4.1_x64_en-US.msi`** — MSI installer (for managed environments)

> ℹ️ Windows SmartScreen may show an "unrecognized publisher" warning the first time you run an unsigned beta build — click **More info → Run anyway** to proceed. A signed release is planned post-beta.

### What's new since 0.4.0-beta

#### ⚙️ Settings panel — 12 user preferences
Open from the hamburger menu → **Settings…**. Every setting persists to `%APPDATA%\com.remarkdown.app\data\settings.json` (atomic JSON write, Zod-validated on read) and applies live.

| Section | Settings |
|--|--|
| **Appearance** | theme (dark/light), splash on/off, watermark on/off, watermark opacity |
| **Reading** | default zoom, article column width, max recent files, reopen-last-on-launch |
| **Annotation** | default highlight color, default ink color, drawing idle finalize duration |
| **Save** | sidecar write debounce |

A "Reset to defaults" button restores everything in one click.

#### 🌗 Light theme
Full warm-paper palette under `[data-theme="light"]` — same token names as dark, no component branches. Theme switches instantly without reload.

#### 🪞 Vertical filename watermark
Extreme-size filename rotated 90° CCW down the left margin, very low opacity, fades toward the inner column. Toggle and tune the opacity from Settings.

#### Other fixes & polish
- SettingsModal panel switched to a near-opaque background so labels and values read cleanly against any backdrop
- README is now logo-first (the wordmark replaces the redundant H1)
- Zoom no longer persists across sessions — `settings.defaultZoom` is the launch value; within a session `Ctrl +/-/0` mutate it freely

#### Quality
- **246** Vitest unit/component tests (▲ from 213)
- 6 Rust tests, 6 Playwright E2E scenarios
- Zero `svelte-check` warnings across 207 files

### Known limitations

- Windows-only (Tauri 2 supports macOS / Linux; cross-platform builds are deferred)
- Installers are unsigned — expect a SmartScreen prompt
- Re-attaching orphaned annotations, file watching, undo/redo are still post-beta

See the [README](https://github.com/kaislate/remarkdown/blob/main/README.md) for the full feature list. Bug reports welcome via [issues](https://github.com/kaislate/remarkdown/issues).

**Full changelog:** https://github.com/kaislate/remarkdown/compare/v0.4.0-beta...v0.4.1-beta

---

## 0.4.0-beta

*Released 2026-04-24 · [v0.4.0-beta](https://github.com/kaislate/remarkdown/releases/tag/v0.4.0-beta)*

First public beta of **remarkdown** — a desktop reader for markdown documents with PDF-style annotations.

### Install

Download the installer for your preference and run it:

- **`remarkdown_0.4.0_x64-setup.exe`** — NSIS installer (lighter, recommended for most users)
- **`remarkdown_0.4.0_x64_en-US.msi`** — MSI installer (for managed/enterprise environments)

Both produce the same app. Launch **remarkdown** from the Start menu after installing — drop a `.md` file onto the window or use the menu to open one.

> ℹ️ Windows SmartScreen may show an "unrecognized publisher" warning the first time you run an unsigned beta build — click **More info → Run anyway** to proceed. A signed release is planned post-beta.

### What's in the beta

#### Annotation
- 🖍 Highlights in 5 preset colors (CSS Custom Highlight API — no DOM mutation, clean overlap handling)
- 📝 Sticky notes with inline textarea popovers, pinned to the right margin
- ✏️ Freehand drawings with SVG strokes, 5 ink colors, auto-finalize on idle
- 🧹 Eraser tool — single-click delete for any annotation, no confirmation
- 🔎 Robust W3C-style text-quote anchoring with orphan detection panel

#### Reading
- 📂 Drag-drop `.md` files from Explorer to open
- 🕘 Open Recent menu with missing-file detection
- 🗺 VS Code-style minimap for long documents
- 🔍 Zoom with `Ctrl + / - / 0`
- 🎬 Animated splash and frameless dark UI

#### Storage & resilience
- 💾 Atomic, debounced sidecar writes with retry-on-failure and synchronous flush on close
- 🛡 Full error matrix (UTF-8, corrupt sidecar, write retries, size warnings)

#### Quality
- 213 Vitest unit/component tests
- 6 Rust tests
- 6 Playwright E2E scenarios
- Zero `svelte-check` warnings

See the [README](https://github.com/kaislate/remarkdown/blob/main/README.md) for the full feature list and documentation.

### Known limitations

- Windows-only for this beta (Tauri 2 supports macOS / Linux; cross-platform builds are deferred)
- Installers are unsigned — expect a SmartScreen prompt
- Re-attaching orphaned annotations, file watching, undo/redo, and a light theme are deferred to post-beta

Bug reports and feedback welcome via the [issues page](https://github.com/kaislate/remarkdown/issues).
