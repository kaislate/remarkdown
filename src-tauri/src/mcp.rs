//! A Model Context Protocol server on stdin/stdout, for AI IDE sessions:
//!
//!   remarkdown --mcp
//!
//! JSON-RPC 2.0, one message per line (the MCP stdio transport). It reads
//! and writes the same sidecar files beside documents as the app does
//! (atomically, through the same path checks), and starts no window and no
//! network listener: the IDE that launched it owns the connection.
//!
//! Tools: read_annotations, add_note, set_note_status, read_lines,
//! export_review, import_review, and the version history (list_versions,
//! read_version, diff_versions, restore_version). The app running on a
//! document notices a sidecar changed under it and asks before overwriting
//! (lib/save.ts), so the two can be open at once without losing notes.

use serde_json::{json, Value};

// Must agree with MAX_ANNOTATIONS in src/lib/sidecar.ts: the app refuses a
// sidecar over it whole, so the server never writes one.
const MAX_ANNOTATIONS: usize = 20_000;

fn tools() -> Value {
    json!([
        {
            "name": "read_annotations",
            "description": "Read the highlights, re.marks (margin notes) and drawings on a Markdown document, with their source lines and status.",
            "inputSchema": {
                "type": "object",
                "properties": { "path": { "type": "string", "description": "Path of the Markdown document (absolute, or from the server's working directory)" } },
                "required": ["path"]
            }
        },
        {
            "name": "add_note",
            "description": "Leave a re.mark (a margin note) on a passage of a Markdown document, or reply to an existing annotation (replyTo: its id - then the anchor is the one it answers). It shows in remarkdown beside the text.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "path": { "type": "string" },
                    "text": { "type": "string", "description": "The exact text the note is about (not needed with replyTo)" },
                    "body": { "type": "string", "description": "The note itself" },
                    "replyTo": { "type": "string", "description": "The id of the annotation this answers" },
                    "author": { "type": "string", "description": "Who wrote it (default ai)" }
                },
                "required": ["path", "body"]
            }
        },
        {
            "name": "set_note_status",
            "description": "Mark a re.mark open or resolved.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "path": { "type": "string" },
                    "id": { "type": "string" },
                    "status": { "type": "string", "enum": ["open", "resolved"] }
                },
                "required": ["path", "id", "status"]
            }
        },
        {
            "name": "read_lines",
            "description": "Read part of a Markdown document by line (up to 400 at a time), numbered as the annotations' lines are.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "path": { "type": "string" },
                    "start": { "type": "number", "description": "First line (1-based, default 1)" },
                    "end": { "type": "number", "description": "Last line (default start+199)" }
                },
                "required": ["path"]
            }
        },
        {
            "name": "export_review",
            "description": "Every annotation on a document as a readable Markdown review with a JSON block at the end (for a person, or to import back).",
            "inputSchema": {
                "type": "object",
                "properties": { "path": { "type": "string" } },
                "required": ["path"]
            }
        },
        {
            "name": "import_review",
            "description": "Merge a review (as export_review writes it) back into a document's annotations: notes' words and status updated by id, new ones added.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "path": { "type": "string" },
                    "markdown": { "type": "string", "description": "The review file's text" }
                },
                "required": ["path", "markdown"]
            }
        },
        {
            "name": "list_versions",
            "description": "List a Markdown document's saved versions, newest first: id, savedAt, source (autosave/manual/restore/external/baseline), bytes, label and pinned. Versions live in <file>.remarkdown.history/ and are plain Markdown blobs.",
            "inputSchema": {
                "type": "object",
                "properties": { "path": { "type": "string", "description": "Path of the Markdown document" } },
                "required": ["path"]
            }
        },
        {
            "name": "read_version",
            "description": "Read one saved version of a Markdown document: its metadata and full Markdown text, by the id list_versions returned.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "path": { "type": "string" },
                    "id": { "type": "string", "description": "A version id from list_versions" }
                },
                "required": ["path", "id"]
            }
        },
        {
            "name": "diff_versions",
            "description": "Show a unified diff between two saved versions of a Markdown document (from -> to).",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "path": { "type": "string" },
                    "from": { "type": "string", "description": "Version id to diff from" },
                    "to": { "type": "string", "description": "Version id to diff to" }
                },
                "required": ["path", "from", "to"]
            }
        },
        {
            "name": "restore_version",
            "description": "Restore a saved version as the document's current text. Non-destructive: the text being replaced is snapshotted first and the restore is recorded as a new version. Use only when the user asks to restore.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "path": { "type": "string" },
                    "id": { "type": "string", "description": "Version id to restore" }
                },
                "required": ["path", "id"]
            }
        },
        {
            "name": "export_package",
            "description": "Write a .remd package for a Markdown document: the document, its annotations file, its local linked images/files and embedded ![[...]] notes with their annotations, in one shareable file.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "path": { "type": "string", "description": "Path of the Markdown document" },
                    "output": { "type": "string", "description": "Where to write the .remd package" }
                },
                "required": ["path", "output"]
            }
        }
    ])
}

/// One request (or notification) in, one response out: None for a
/// notification, which has no id to answer.
pub fn handle(msg: &Value) -> Option<Value> {
    if !msg.is_object() {
        return Some(json!({
            "jsonrpc": "2.0", "id": null,
            "error": { "code": -32600, "message": "invalid request: not an object" },
        }));
    }
    let id = msg.get("id").cloned();
    let Some(method) = msg.get("method").and_then(Value::as_str) else {
        return id.map(|id| json!({
            "jsonrpc": "2.0", "id": id,
            "error": { "code": -32600, "message": "invalid request: no method" },
        }));
    };
    let reply = |result: Value| id.clone().map(|id| json!({ "jsonrpc": "2.0", "id": id, "result": result }));
    let error = |code: i64, message: String| {
        id.clone()
            .map(|id| json!({ "jsonrpc": "2.0", "id": id, "error": { "code": code, "message": message } }))
    };
    match method {
        "initialize" => reply(json!({
            // The client's own proposal is echoed, as MCP asks (a version
            // we know of, at least).
            "protocolVersion": msg
                .pointer("/params/protocolVersion")
                .and_then(Value::as_str)
                .unwrap_or("2025-06-18"),
            "capabilities": { "tools": {} },
            "serverInfo": { "name": "remarkdown", "version": env!("CARGO_PKG_VERSION") },
        })),
        "ping" => reply(json!({})),
        "tools/list" => reply(json!({ "tools": tools() })),
        "tools/call" => {
            let name = msg.pointer("/params/name").and_then(Value::as_str).unwrap_or("");
            let args = msg.pointer("/params/arguments").cloned().unwrap_or(json!({}));
            reply(match call(name, &args) {
                Ok(text) => json!({ "content": [{ "type": "text", "text": text }] }),
                // A failed tool is a result, not a protocol error: the model reads it.
                Err(e) => json!({ "content": [{ "type": "text", "text": e }], "isError": true }),
            })
        }
        // Everything else (notifications/initialized, cancelled, an unknown
        // request) is either not answered or an error.
        _ => error(-32601, format!("unknown method: {method}")),
    }
}

fn call(name: &str, args: &Value) -> Result<String, String> {
    // The tool first: a name we don't know is not a missing path.
    if !matches!(
        name,
        "read_annotations"
            | "add_note"
            | "set_note_status"
            | "read_lines"
            | "export_review"
            | "import_review"
            | "list_versions"
            | "read_version"
            | "diff_versions"
            | "restore_version"
            | "export_package"
    ) {
        return Err(format!("unknown tool: {name}"));
    }
    let path = args.get("path").and_then(Value::as_str).ok_or("path is needed")?;
    match name {
        "read_annotations" => {
            let summary = crate::cli::summary_of(path)?;
            serde_json::to_string_pretty(&summary).map_err(|e| e.to_string())
        }
        "add_note" => {
            let body = args.get("body").and_then(Value::as_str).ok_or("body is needed")?;
            let author = args.get("author").and_then(Value::as_str).unwrap_or("ai");
            let reply_to = args.get("replyTo").and_then(Value::as_str).map(str::to_string);
            let text = args.get("text").and_then(Value::as_str);
            if reply_to.is_none() && text.is_none() {
                return Err("text is needed (or replyTo, to answer an annotation)".into());
            }
            let id = new_id();
            let said = id.clone();
            let now = now_iso();
            let mut about = String::new();
            change(path, |list| {
                // A reply sits on what it answers: the same anchor.
                let anchor = match &reply_to {
                    Some(parent) => list
                        .iter()
                        .find(|a| a.get("id").and_then(Value::as_str) == Some(parent.as_str()))
                        .and_then(|a| a.get("anchor"))
                        .cloned()
                        .ok_or(format!("no annotation {parent} to reply to"))?,
                    None => json!({
                        "text": text.unwrap_or_default(), "prefix": "", "suffix": "", "blockHint": "",
                    }),
                };
                about = anchor.get("text").and_then(Value::as_str).unwrap_or_default().to_string();
                if list.len() >= MAX_ANNOTATIONS {
                    return Err(format!("the annotations file already holds {MAX_ANNOTATIONS}"));
                }
                let mut note = json!({
                    "id": id,
                    "type": "note",
                    "anchor": anchor,
                    "body": body,
                    "author": author,
                    "status": "open",
                    "createdAt": now,
                    "updatedAt": now,
                });
                if let Some(parent) = &reply_to {
                    note["replyTo"] = json!(parent);
                }
                list.push(note);
                Ok(())
            })?;
            Ok(match reply_to {
                Some(parent) => format!("Replied to {parent} with re.mark {said}."),
                None => format!("Added re.mark {said} on \"{about}\"."),
            })
        }
        "set_note_status" => {
            let id = args.get("id").and_then(Value::as_str).ok_or("id is needed")?;
            let status = args.get("status").and_then(Value::as_str).ok_or("status is needed")?;
            if status != "open" && status != "resolved" {
                return Err("status is open or resolved".into());
            }
            change(path, |list| {
                let a = list
                    .iter_mut()
                    .find(|a| a.get("id").and_then(Value::as_str) == Some(id))
                    .ok_or(format!("no annotation {id}"))?;
                let obj = a.as_object_mut().ok_or("the annotation is not an object")?;
                obj.insert("status".into(), json!(status));
                obj.insert("updatedAt".into(), json!(now_iso()));
                Ok(())
            })?;
            Ok(format!("{id} is {status}."))
        }
        "read_lines" => {
            let start = args.get("start").and_then(Value::as_u64).unwrap_or(1).max(1);
            let end = args.get("end").and_then(Value::as_u64).unwrap_or(start + 199);
            read_lines(path, start, end)
        }
        "export_review" => export_review(path),
        "import_review" => {
            let markdown = args.get("markdown").and_then(Value::as_str).ok_or("markdown is needed")?;
            import_review(path, markdown)
        }
        "list_versions" => {
            let path = crate::cli::resolve_document(path)?;
            let list = crate::history::list_versions_blocking(path).map_err(io_message)?;
            serde_json::to_string_pretty(&list).map_err(|e| e.to_string())
        }
        "read_version" => {
            let id = args.get("id").and_then(Value::as_str).ok_or("id is needed")?;
            let path = crate::cli::resolve_document(path)?;
            let content = crate::history::read_version_blocking(path, id.to_string()).map_err(io_message)?;
            serde_json::to_string_pretty(&content).map_err(|e| e.to_string())
        }
        "diff_versions" => {
            let from = args.get("from").and_then(Value::as_str).ok_or("from is needed")?;
            let to = args.get("to").and_then(Value::as_str).ok_or("to is needed")?;
            let path = crate::cli::resolve_document(path)?;
            crate::history::diff_versions_blocking(path, from.to_string(), to.to_string()).map_err(io_message)
        }
        "restore_version" => {
            let id = args.get("id").and_then(Value::as_str).ok_or("id is needed")?;
            let path = crate::cli::resolve_document(path)?;
            let version = crate::history::restore_version_blocking(path, id.to_string()).map_err(io_message)?;
            serde_json::to_string_pretty(&json!({
                "restored": id,
                "version": version,
                "message": "Restored the version; the previous text is in the history."
            }))
            .map_err(|e| e.to_string())
        }
        "export_package" => {
            let output = args.get("output").and_then(Value::as_str).ok_or("output is needed")?;
            let path = crate::cli::resolve_document(path)?;
            let output = crate::cli::resolve_document(output)?;
            let result = crate::bundle::export_package_blocking(path, output).map_err(io_message)?;
            serde_json::to_string_pretty(&result).map_err(|e| e.to_string())
        }
        other => Err(format!("unknown tool: {other}")),
    }
}

// At most this many lines per read_lines call: an assistant asks for what it
// needs, and one answer stays small.
const MAX_LINES: u64 = 400;

fn read_lines(path: &str, start: u64, end: u64) -> Result<String, String> {
    let path = crate::cli::resolve_document(path)?;
    let read = crate::document::read_document_blocking(path).map_err(io_message)?;
    let lines: Vec<&str> = read.markdown.lines().collect();
    if start as usize > lines.len() {
        return Err(format!("the document has {} lines", lines.len()));
    }
    let end = end.min(lines.len() as u64).max(start);
    let shown = (end - start + 1).min(MAX_LINES);
    let mut out: Vec<String> = (start..start + shown)
        .map(|n| format!("{n:>5}  {}", lines[(n - 1) as usize]))
        .collect();
    if end > start + shown - 1 {
        out.push(format!("… (more: ask again from line {})", start + shown));
    }
    Ok(out.join("\n"))
}

// The annotations whole (not the summary), with the same checks as a read.
fn read_sidecar(path: &str) -> Result<(String, Vec<Value>), String> {
    let path = crate::cli::resolve_document(path)?;
    let read = crate::document::read_document_blocking(path).map_err(io_message)?;
    if read.sidecar_unreadable {
        return Err("the annotations file can't be read (not text, too large, or not an ordinary file)".into());
    }
    let parsed: Value = match &read.sidecar_raw {
        Some(raw) => serde_json::from_str(raw).map_err(|e| format!("the annotations file is not JSON: {e}"))?,
        None => json!({ "annotations": [] }),
    };
    let list = parsed
        .get("annotations")
        .and_then(Value::as_array)
        .cloned()
        .ok_or("the annotations file has no annotations list")?;
    Ok((read.path, list))
}

const REVIEW_SCHEMA: &str = "remarkdown/review/v1";

// The same layout as the app's export (src/lib/review-export.ts): readable
// prose, then one JSON block that is what import reads.
fn export_review(path: &str) -> Result<String, String> {
    let (path, annotations) = read_sidecar(path)?;
    let name = path.split(['\\', '/']).next_back().unwrap_or(&path).to_string();
    let mut out = format!(
        "# Review: {name}\n\nExported from remarkdown. Edit anything above the JSON block if you like;\nwhat Import reads is the JSON block at the end, so leave it in place.\n\n"
    );
    for (i, a) in annotations.iter().enumerate() {
        let kind = a.get("type").and_then(Value::as_str).unwrap_or("annotation");
        let at = a.get("lines").and_then(Value::as_array).and_then(|l| Some((l.first()?.as_u64()?, l.get(1)?.as_u64()?)));
        let at = match at {
            Some((a, b)) if a == b => format!(" · line {a}"),
            Some((a, b)) => format!(" · lines {a}-{b}"),
            None => String::new(),
        };
        let status = a.get("status").and_then(Value::as_str).map(|s| format!(" · {s}")).unwrap_or_default();
        out.push_str(&format!("## {}. {kind}{at}{status}\n\n", i + 1));
        let text = a
            .pointer("/anchor/text")
            .or_else(|| a.pointer("/shape/anchor/text"))
            .and_then(Value::as_str)
            .unwrap_or("(no text)");
        for line in text.split('\n') {
            out.push_str(&format!("> {line}\n"));
        }
        out.push('\n');
        if kind == "note" {
            out.push_str(a.get("body").and_then(Value::as_str).filter(|b| !b.is_empty()).unwrap_or("_(empty re.mark)_"));
            out.push_str("\n\n");
        }
    }
    let document = json!({ "$schema": REVIEW_SCHEMA, "document": name, "annotations": annotations });
    out.push_str(&format!(
        "```json\n{}\n```\n",
        serde_json::to_string_pretty(&document).map_err(|e| e.to_string())?
    ));
    Ok(out)
}

fn parse_review(markdown: &str) -> Result<Vec<Value>, String> {
    let text = markdown.trim_end();
    let nl = text.rfind("\n```json");
    let start = match nl {
        Some(i) => i + 1,
        None if text.starts_with("```json") => 0,
        None => return Err("no JSON block at the end (was this made by Export review?)".into()),
    };
    let block = text[start..]
        .strip_prefix("```json")
        .and_then(|b| b.trim_start().strip_suffix("```"))
        .ok_or("the JSON block is not the last thing in the file")?;
    let value: Value = serde_json::from_str(block.trim()).map_err(|e| format!("the JSON block is not valid JSON: {e}"))?;
    value
        .get("annotations")
        .and_then(Value::as_array)
        .cloned()
        .ok_or_else(|| "the JSON block is not a review export".to_string())
}

// What import changes, as the app does it (src/lib/review-export.ts): an
// annotation we have keeps its anchor and takes the review's words and
// status; one we don't have is added whole.
fn merge_review(current: &[Value], incoming: Vec<Value>) -> Vec<Value> {
    let mut out: Vec<Value> = current.to_vec();
    for inc in incoming {
        let id = inc.get("id").and_then(Value::as_str).unwrap_or_default().to_string();
        match out.iter_mut().find(|a| a.get("id").and_then(Value::as_str) == Some(id.as_str())) {
            Some(cur) => {
                if let (Some(cur), Some(inc)) = (cur.as_object_mut(), inc.as_object()) {
                    for key in ["body", "status", "tags", "author", "replyTo", "lines"] {
                        if let Some(v) = inc.get(key) {
                            cur.insert(key.to_string(), v.clone());
                        }
                    }
                    cur.insert("updatedAt".into(), json!(now_iso()));
                }
            }
            None => out.push(inc),
        }
    }
    out
}

fn import_review(path: &str, markdown: &str) -> Result<String, String> {
    let incoming = parse_review(markdown)?;
    let count = incoming.len();
    change(path, |list| {
        *list = merge_review(list, incoming);
        Ok(())
    })?;
    Ok(format!("Merged {count} annotations from the review."))
}

fn io_message(e: crate::error::CommandError) -> String {
    match e {
        crate::error::CommandError::Io(m) => m,
        other => format!("{other}"),
    }
}

// Reads the document's annotations, lets `f` change them, writes them back
// (atomically, and only if the file is still the one read). The document's
// own sha and size are kept current, as the app does when it saves.
fn change(path: &str, f: impl FnOnce(&mut Vec<Value>) -> Result<(), String>) -> Result<(), String> {
    let path = crate::cli::resolve_document(path)?;
    let read = crate::document::read_document_blocking(path.clone()).map_err(io_message)?;
    // A file that can't be read is not an empty one: writing here would
    // replace annotations this server never saw.
    if read.sidecar_unreadable {
        return Err("the annotations file can't be read (not text, too large, or not an ordinary file); open the document in remarkdown to back it up first".into());
    }
    let expected = match &read.sidecar_sha256 {
        Some(sha) => crate::document::SidecarExpect::Sha(sha.clone()),
        None => crate::document::SidecarExpect::Absent,
    };
    let name = read.path.split(['\\', '/']).next_back().unwrap_or(&read.path).to_string();
    let mut sidecar: Value = match &read.sidecar_raw {
        Some(raw) => serde_json::from_str(raw).map_err(|e| format!("the annotations file is not JSON: {e}"))?,
        None => json!({
            "_comment": format!("remarkdown annotations for: {name}"),
            "$schema": "remarkdown/v1",
            "document": { "path": name, "sha256": read.sha256, "lastSeenBytes": read.bytes },
            "annotations": [],
        }),
    };
    if let Some(doc) = sidecar.get_mut("document").and_then(Value::as_object_mut) {
        doc.insert("sha256".into(), json!(read.sha256));
        doc.insert("lastSeenBytes".into(), json!(read.bytes));
    }
    let list = sidecar
        .get_mut("annotations")
        .and_then(Value::as_array_mut)
        .ok_or("the annotations file has no annotations list")?;
    f(list)?;
    if list.len() > MAX_ANNOTATIONS {
        return Err(format!("that would be more than {MAX_ANNOTATIONS} annotations"));
    }
    let json = serde_json::to_string_pretty(&sidecar).map_err(|e| e.to_string())? + "\n";
    // The app refuses a sidecar over its limit whole; never write one.
    if json.len() as u64 > crate::document::SIDECAR_LIMIT {
        return Err("that would make the annotations file too large for remarkdown to open".into());
    }
    // Through the app's own guarded write: it refuses with Conflict if the
    // file changed since the read above (the running app saved meanwhile).
    crate::document::write_sidecar_blocking(path, json, expected).map_err(|e| match e {
        crate::error::CommandError::Conflict(_) => {
            "the annotations file changed while this was being written; read it again and retry".to_string()
        }
        other => io_message(other),
    })?;
    Ok(())
}

// A unique id: time in ms, this process, and a counter (the app only needs
// it to be a string no other annotation has).
fn new_id() -> String {
    use std::sync::atomic::{AtomicU32, Ordering};
    static N: AtomicU32 = AtomicU32::new(0);
    let ms = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    format!("ai-{ms:x}-{:x}-{}", std::process::id(), N.fetch_add(1, Ordering::Relaxed))
}

// RFC 3339 in UTC, from the civil-date algorithm (no date crate is used).
fn now_iso() -> String {
    let secs = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let (days, rem) = (secs / 86_400, secs % 86_400);
    let (h, m, s) = (rem / 3600, (rem % 3600) / 60, rem % 60);
    // Days since 1970-01-01 to a civil date (Howard Hinnant's algorithm).
    let z = days as i64 + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let mo = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = if mo <= 2 { y + 1 } else { y };
    format!("{y:04}-{mo:02}-{d:02}T{h:02}:{m:02}:{s:02}Z")
}

/// One line, at most `max` bytes: the rest of a longer line is read and
/// dropped (`true` says so). None at the end of input. A client that sends
/// one gigantic line can't make the server hold it.
fn read_line_capped(r: &mut impl std::io::BufRead, max: usize) -> std::io::Result<Option<(Vec<u8>, bool)>> {
    let mut out = Vec::new();
    let mut too_long = false;
    loop {
        let available = r.fill_buf()?;
        if available.is_empty() {
            return Ok(if out.is_empty() && !too_long { None } else { Some((out, too_long)) });
        }
        let (take, done) = match available.iter().position(|b| *b == b'\n') {
            Some(i) => (i + 1, true),
            None => (available.len(), false),
        };
        if !too_long {
            if out.len() + take > max {
                too_long = true;
            } else {
                out.extend_from_slice(&available[..take]);
            }
        }
        r.consume(take);
        if done {
            return Ok(Some((out, too_long)));
        }
    }
}

fn write_reply(out: &mut impl std::io::Write, reply: &Value) -> std::io::Result<()> {
    serde_json::to_writer(&mut *out, reply)?;
    out.write_all(b"\n")?;
    out.flush()
}

/// The stdio loop: a line in, a line out, until stdin closes.
pub fn serve() -> i32 {
    const MAX_LINE: usize = 8 * 1024 * 1024;
    let stdin = std::io::stdin();
    let mut input = stdin.lock();
    let mut out = std::io::stdout().lock();
    loop {
        let (line, too_long) = match read_line_capped(&mut input, MAX_LINE) {
            Ok(Some(v)) => v,
            Ok(None) => break,
            Err(_) => return 1,
        };
        let parse_error = |message: String| {
            Some(json!({
                "jsonrpc": "2.0", "id": null,
                "error": { "code": -32700, "message": message },
            }))
        };
        let reply = if too_long {
            parse_error(format!("a message is over {MAX_LINE} bytes"))
        } else {
            match std::str::from_utf8(&line) {
                Ok(text) if text.trim().is_empty() => continue,
                Ok(text) => match serde_json::from_str::<Value>(text) {
                    Ok(msg) => handle(&msg),
                    Err(e) => parse_error(format!("parse error: {e}")),
                },
                Err(_) => parse_error("a message is not UTF-8".into()),
            }
        };
        let Some(reply) = reply else { continue };
        if write_reply(&mut out, &reply).is_err() {
            return 1;
        }
    }
    0
}

#[cfg(test)]
mod tests {
    use super::*;

    fn request(v: Value) -> Option<Value> {
        handle(&v)
    }

    fn doc_with_sidecar() -> (tempfile::TempDir, String) {
        let dir = tempfile::tempdir().unwrap();
        let md = dir.path().join("a.md");
        std::fs::write(&md, b"# Title\n\nThe words.\n").unwrap();
        let path = md.to_string_lossy().into_owned();
        (dir, path)
    }

    #[test]
    fn initialize_answers_with_our_name_and_tools() {
        let r = request(json!({"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18"}})).unwrap();
        assert_eq!(r["result"]["serverInfo"]["name"], "remarkdown");
        assert_eq!(r["result"]["protocolVersion"], "2025-06-18");
        assert!(r["result"]["capabilities"]["tools"].is_object());
    }

    #[test]
    fn a_notification_is_not_answered() {
        assert_eq!(request(json!({"jsonrpc":"2.0","method":"notifications/initialized"})), None);
    }

    #[test]
    fn an_unknown_method_is_an_error() {
        let r = request(json!({"jsonrpc":"2.0","id":7,"method":"nope"})).unwrap();
        assert_eq!(r["error"]["code"], -32601);
    }

    #[test]
    fn tools_are_listed() {
        let r = request(json!({"jsonrpc":"2.0","id":2,"method":"tools/list"})).unwrap();
        let names: Vec<&str> = r["result"]["tools"].as_array().unwrap().iter().map(|t| t["name"].as_str().unwrap()).collect();
        assert_eq!(
            names,
            [
                "read_annotations",
                "add_note",
                "set_note_status",
                "read_lines",
                "export_review",
                "import_review",
                "list_versions",
                "read_version",
                "diff_versions",
                "restore_version",
                "export_package"
            ]
        );
        for t in r["result"]["tools"].as_array().unwrap() {
            assert!(t["inputSchema"]["required"].as_array().unwrap().contains(&json!("path")));
        }
    }

    #[test]
    fn a_note_added_through_the_server_is_read_back() {
        let (_dir, path) = doc_with_sidecar();
        let add = request(json!({"jsonrpc":"2.0","id":3,"method":"tools/call","params":{
            "name":"add_note","arguments":{"path":path,"text":"The words.","body":"Check this."}
        }})).unwrap();
        assert_eq!(add["result"]["isError"], json!(null));
        let read = request(json!({"jsonrpc":"2.0","id":4,"method":"tools/call","params":{
            "name":"read_annotations","arguments":{"path":path}
        }})).unwrap();
        let text = read["result"]["content"][0]["text"].as_str().unwrap();
        let summary: Value = serde_json::from_str(text).unwrap();
        let a = &summary["annotations"][0];
        assert_eq!(a["type"], "note");
        assert_eq!(a["body"], "Check this.");
        assert_eq!(a["author"], "ai");
        assert_eq!(a["status"], "open");
        assert_eq!(a["text"], "The words.");

        // And the app reads the same file: it is a valid sidecar.
        let app = crate::document::read_document_blocking(path.clone()).unwrap();
        assert!(app.sidecar_raw.unwrap().contains("Check this."));

        let id = a["id"].as_str().unwrap();
        let done = request(json!({"jsonrpc":"2.0","id":5,"method":"tools/call","params":{
            "name":"set_note_status","arguments":{"path":path,"id":id,"status":"resolved"}
        }})).unwrap();
        assert_eq!(done["result"]["isError"], json!(null));
        let again = crate::cli::summary_of(&path).unwrap();
        assert_eq!(again["annotations"][0]["status"], "resolved");
    }

    #[test]
    fn a_reply_lands_on_the_note_it_answers() {
        let (_dir, path) = doc_with_sidecar();
        call("add_note", &json!({ "path": path, "text": "The words.", "body": "a question" })).unwrap();
        let first = crate::cli::summary_of(&path).unwrap()["annotations"][0]["id"].as_str().unwrap().to_string();
        let said = call("add_note", &json!({ "path": path, "replyTo": first, "body": "the answer" })).unwrap();
        assert!(said.contains("Replied"), "{said}");
        let read = crate::cli::summary_of(&path).unwrap();
        assert_eq!(read["annotations"][1]["replyTo"], first);
        // The same anchor as what it answers.
        assert_eq!(read["annotations"][1]["text"], "The words.");
        assert_eq!(read["annotations"][1]["body"], "the answer");
        // A reply to nothing says so, and writes nothing.
        assert!(call("add_note", &json!({ "path": path, "replyTo": "nope", "body": "x" })).is_err());
        assert_eq!(crate::cli::summary_of(&path).unwrap()["annotations"].as_array().unwrap().len(), 2);
    }

    #[test]
    fn versions_can_be_listed_read_diffed_and_restored() {
        let (_dir, path) = doc_with_sidecar();
        let first = crate::history::record_version_blocking(
            path.clone(), "# Title\n\nFirst.\n".into(), "manual".into(), None,
        )
        .unwrap();
        let second = crate::history::record_version_blocking(
            path.clone(), "# Title\n\nSecond.\n".into(), "manual".into(), None,
        )
        .unwrap();
        let list = call("list_versions", &json!({ "path": path })).unwrap();
        let versions: Vec<Value> = serde_json::from_str(&list).unwrap();
        assert_eq!(versions.len(), 2);
        assert_eq!(versions[0]["id"], second.id);

        let read = call("read_version", &json!({ "path": path, "id": first.id })).unwrap();
        let content: Value = serde_json::from_str(&read).unwrap();
        assert_eq!(content["markdown"], "# Title\n\nFirst.\n");

        let diff = call("diff_versions", &json!({ "path": path, "from": first.id, "to": second.id })).unwrap();
        assert!(diff.contains("-First.") && diff.contains("+Second."), "{diff}");

        let restored = call("restore_version", &json!({ "path": path, "id": first.id })).unwrap();
        assert!(restored.contains("Restored"));
        let now = std::fs::read_to_string(&path).unwrap();
        assert_eq!(now, "# Title\n\nFirst.\n");
    }

    #[test]
    fn packages_can_be_exported_through_mcp() {
        let (dir, path) = doc_with_sidecar();
        let media = dir.path().join("pic.png");
        std::fs::write(&media, b"png").unwrap();
        let doc = std::fs::read_to_string(&path).unwrap();
        std::fs::write(&path, format!("{doc}\n![pic](pic.png)\n")).unwrap();
        let out = dir.path().join("out.remd");
        let result = call(
            "export_package",
            &json!({ "path": path, "output": out.to_string_lossy() }),
        )
        .unwrap();
        assert!(result.contains("\"main\": \"a.md\""), "{result}");
        assert!(result.contains("\"assets\": 1"), "{result}");
        assert!(out.is_file());
        let list = call("list_versions", &json!({ "path": path })).unwrap();
        assert_eq!(list.trim(), "[]");
    }

    #[test]
    fn a_bad_call_is_a_tool_error_not_a_protocol_one() {
        let (_dir, path) = doc_with_sidecar();
        let r = request(json!({"jsonrpc":"2.0","id":6,"method":"tools/call","params":{
            "name":"set_note_status","arguments":{"path":path,"id":"nope","status":"resolved"}
        }})).unwrap();
        assert_eq!(r["result"]["isError"], true);
        assert!(r["result"]["content"][0]["text"].as_str().unwrap().contains("no annotation"));
        assert!(r.get("error").is_none());
    }

    #[test]
    fn an_unknown_tool_says_so_without_a_path() {
        let r = request(json!({"jsonrpc":"2.0","id":9,"method":"tools/call","params":{"name":"nope","arguments":{}}})).unwrap();
        assert!(r["result"]["content"][0]["text"].as_str().unwrap().contains("unknown tool"));
    }

    #[test]
    fn an_invalid_request_is_answered() {
        let not_an_object = handle(&json!([1, 2])).unwrap();
        assert_eq!(not_an_object["error"]["code"], -32600);
        let no_method = handle(&json!({"jsonrpc":"2.0","id":3})).unwrap();
        assert_eq!(no_method["id"], 3);
        assert_eq!(no_method["error"]["code"], -32600);
    }

    // The annotations file exists but can't be read (a folder, here): it is
    // never replaced with a fresh one.
    #[test]
    fn an_unreadable_sidecar_is_not_overwritten() {
        let (dir, path) = doc_with_sidecar();
        let sc = dir.path().join("a.md.remarkdown.json");
        std::fs::create_dir(&sc).unwrap();
        let r = request(json!({"jsonrpc":"2.0","id":10,"method":"tools/call","params":{
            "name":"add_note","arguments":{"path":path,"text":"The words.","body":"x"}
        }})).unwrap();
        assert_eq!(r["result"]["isError"], true);
        assert!(std::fs::metadata(&sc).unwrap().is_dir());
    }

    #[test]
    fn an_over_long_line_is_dropped_whole() {
        let mut input = std::io::Cursor::new(vec![b'x'; 1000]);
        let (line, too_long) = read_line_capped(&mut input, 100).unwrap().unwrap();
        assert!(too_long);
        assert!(line.len() <= 100);
        // The rest was read and dropped, not left for the next round.
        assert!(read_line_capped(&mut input, 100).unwrap().is_none());
    }

    #[test]
    fn ordinary_lines_come_back_whole() {
        let mut input = std::io::Cursor::new(b"one\ntwo".to_vec());
        assert_eq!(read_line_capped(&mut input, 100).unwrap().unwrap(), (b"one\n".to_vec(), false));
        assert_eq!(read_line_capped(&mut input, 100).unwrap().unwrap(), (b"two".to_vec(), false));
    }

    #[test]
    fn lines_are_read_by_range_and_capped() {
        let dir = tempfile::tempdir().unwrap();
        let md = dir.path().join("long.md");
        let body: String = (1..=1000).map(|n| format!("line {n}\n")).collect();
        std::fs::write(&md, body).unwrap();
        let path = md.to_string_lossy().into_owned();
        let r = call("read_lines", &json!({ "path": path, "start": 3, "end": 5 })).unwrap();
        assert_eq!(r, "    3  line 3\n    4  line 4\n    5  line 5");
        // Past the end: what there is.
        assert!(call("read_lines", &json!({ "path": path, "start": 1001 })).is_err());
        // A huge range comes back 400 lines at a time.
        let many = call("read_lines", &json!({ "path": path, "start": 1, "end": 1000 })).unwrap();
        assert_eq!(many.lines().count(), MAX_LINES as usize + 1);
        assert!(many.ends_with("… (more: ask again from line 401)"));
    }

    #[test]
    fn a_review_round_trips_through_the_server() {
        let (_dir, path) = doc_with_sidecar();
        call("add_note", &json!({ "path": path, "text": "The words.", "body": "first" })).unwrap();
        let review = call("export_review", &json!({ "path": path })).unwrap();
        assert!(review.starts_with("# Review: a.md"), "{review}");
        assert!(review.contains("> The words."));
        assert!(review.contains("first"));
        // An assistant edits the JSON block's words; importing updates our note.
        let edited = review.replace("\"body\": \"first\"", "\"body\": \"second\"");
        assert_ne!(edited, review);
        call("import_review", &json!({ "path": path, "markdown": edited })).unwrap();
        let read = crate::cli::summary_of(&path).unwrap();
        assert_eq!(read["annotations"][0]["body"], "second");
        assert_eq!(read["annotations"].as_array().unwrap().len(), 1);
    }

    #[test]
    fn a_review_that_is_not_one_is_refused() {
        let (_dir, path) = doc_with_sidecar();
        assert!(call("import_review", &json!({ "path": path, "markdown": "# just words" })).is_err());
    }

    #[test]
    fn ids_are_unique_and_dates_are_rfc3339() {
        assert_ne!(new_id(), new_id());
        let at = now_iso();
        assert_eq!(at.len(), 20);
        assert!(at.ends_with('Z'));
        assert_eq!(&at[4..5], "-");
        assert_eq!(&at[10..11], "T");
    }
}
