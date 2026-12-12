---
name: remarkdown
description: Work with a user's remarkdown annotations - highlights, re.marks (margin notes) and drawings kept beside Markdown documents - through the remarkdown-cli command line or its MCP server. Use when a task involves reading, answering, adding or resolving notes on a Markdown file, or when the user mentions remarkdown, re.marks, margin notes, or an annotations file.
---

# remarkdown

remarkdown is a desktop reader/editor for Markdown. Everything the user marks
is saved in a JSON sidecar next to the document:

```
notes.md                     the document
notes.md.remarkdown.json     its annotations (highlights, re.marks, drawings)
```

The sidecar is plain JSON and survives without the app running. Two
interfaces let you work with it: a console command line and an MCP server.

## Getting the tool

The console binary is `remarkdown-cli`. The user installs it from
**remarkdown → Settings → About → Command-line & AI tools → Download** (the app
saves it under its data folder and can copy an MCP config for you), or a
developer builds it with `cargo build --release -p remarkdown-cli`.

## Command line

```bash
remarkdown-cli --annotations notes.md          # one line per annotation
remarkdown-cli --annotations notes.md --json   # full JSON
remarkdown-cli --mcp                          # MCP server on stdin/stdout
remarkdown-cli --help
remarkdown-cli --version
```

`--json` prints:

```json
{
  "path": "C:\\docs\\notes.md",
  "sidecar": "C:\\docs\\notes.md.remarkdown.json",
  "annotations": [
    {
      "id": "01HP8XYZ…", "type": "note", "status": "open",
      "author": "user", "lines": [42, 48], "text": "the marked words",
      "body": "Is this claim sourced?", "createdAt": "…", "updatedAt": "…"
    }
  ]
}
```

Notes:
- Only Markdown documents are accepted: `.md`, `.markdown`, `.mkd`, `.mdown`,
  `.mkdn`, `.mdwn`.
- Paths may be absolute or relative to the working directory. Network shares
  and automount roots are refused (reading one can sign in to another host).
- Annotation types: `highlight`, `note` (a re.mark: a note pinned to text),
  `drawing`.
- `lines` is the source range (1-based, inclusive): refer to places as
  `notes.md:42` or `notes.md:42-48`, the same way the app's "Copy link to this
  spot" does.

## MCP server

Run `remarkdown-cli --mcp`: a Model Context Protocol server over stdio
(JSON-RPC per line). No port is opened; the client that launched it owns the
connection. A typical client configuration:

```json
{
  "mcpServers": {
    "remarkdown": {
      "command": "C:\\path\\to\\remarkdown-cli.exe",
      "args": ["--mcp"]
    }
  }
}
```

### Tools

| Tool | Arguments | What it does |
|---|---|---|
| `read_annotations` | `path` | Every annotation on a document, as the `--json` output above |
| `read_lines` | `path`, optional `start` / `end` | Part of the document, numbered as annotations' lines are (400 at a time) |
| `add_note` | `path`, `body`, `text` or `replyTo`, optional `author` | Adds a re.mark on the exact `text`, or a reply to an annotation (same anchor), status `open`, author `ai` by default |
| `set_note_status` | `path`, `id`, `status` (`open` or `resolved`) | Marks a note resolved or reopens it |
| `export_review` | `path` | The annotations as a readable Markdown review with a JSON block at the end |
| `import_review` | `path`, `markdown` | Merges such a review back: by id, updating notes and status, adding new ones |

A failed tool returns `isError: true` with a readable message - read it and
adjust, don't retry blindly.

## How to work well with annotations

1. **Read first.** Call `read_annotations` before answering or writing, so you
   know what the user already marked and what has been answered.
2. **Quote to anchor.** `add_note`'s `text` must be the exact words the note is
   about (a short, unique run of the passage). remarkdown finds it again even
   after edits, but an exact quote resolves cleanly the first time.
3. **Answer as notes, then resolve.** Reply with
   `add_note { replyTo: "<the note's id>", body: "…" }` (say who you are:
   `author: "ai"`), and call `set_note_status … "resolved"` only once the
   user's question is actually answered. The reply sits on the same passage
   as what it answers, and shows in remarkdown as part of that thread.
4. **Refer to places as `path:lines`.** It is the vocabulary the app, the
   terminal and the user share; `lines` from `read_annotations` gives it.
5. **Don't hand-edit the sidecar while the app is open** if you can use the
   tools. If the app has the file open, it refuses to overwrite a version it
   didn't write and asks the user which to keep - a good safety net, but a
   confusing interruption. Prefer the MCP tools, and if a write is refused
   with "changed while this was being written", re-read and retry or ask.
6. **Keep it local.** Annotations can contain the user's private notes: only
   send them where the task needs them, and never to an unrelated service.
7. **Respect the file.** Never rename or delete `*.remarkdown.json`, and never
   point `path` at anything but a Markdown document.

## Example session

```
User: "What did I flag in chapter 3? Answer the ones you can."

1. read_annotations { path: "docs/chapter3.md" }
   → 3 notes, 2 highlights; one note asks "Is this claim sourced?" at lines 42-48.
2. Search / reason about the passage (read the document itself if needed).
3. add_note { path: "docs/chapter3.md", text: "Is this claim sourced?",
              body: "Yes - see Smith 2024, section 3. The figure is on p. 12." }
4. set_note_status { path: "docs/chapter3.md", id: "<the note's id>", status: "resolved" }
```
