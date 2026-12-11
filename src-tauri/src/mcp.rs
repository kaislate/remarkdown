//! A Model Context Protocol server on stdin/stdout, for AI IDE sessions:
//!
//!   remarkdown --mcp
//!
//! JSON-RPC 2.0, one message per line (the MCP stdio transport). It reads
//! and writes the same sidecar files beside documents as the app does
//! (atomically, through the same path checks), and starts no window and no
//! network listener: the IDE that launched it owns the connection.
//!
//! Tools: read_annotations, add_note, set_note_status. The app running on a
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
                "properties": { "path": { "type": "string", "description": "Absolute path of the Markdown document" } },
                "required": ["path"]
            }
        },
        {
            "name": "add_note",
            "description": "Leave a re.mark (a margin note) on a passage of a Markdown document. It shows in remarkdown beside the text.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "path": { "type": "string" },
                    "text": { "type": "string", "description": "The exact text the note is about" },
                    "body": { "type": "string", "description": "The note itself" },
                    "author": { "type": "string", "description": "Who wrote it (default ai)" }
                },
                "required": ["path", "text", "body"]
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
        }
    ])
}

/// One request (or notification) in, one response out: None for a
/// notification, which has no id to answer.
pub fn handle(msg: &Value) -> Option<Value> {
    let method = msg.get("method")?.as_str()?;
    let id = msg.get("id").cloned();
    let reply = |result: Value| id.clone().map(|id| json!({ "jsonrpc": "2.0", "id": id, "result": result }));
    let error = |code: i64, message: String| {
        id.clone()
            .map(|id| json!({ "jsonrpc": "2.0", "id": id, "error": { "code": code, "message": message } }))
    };
    match method {
        "initialize" => reply(json!({
            // The client's own proposal is echoed, as MCP asks.
            "protocolVersion": msg.pointer("/params/protocolVersion").cloned().unwrap_or(json!("2025-06-18")),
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
    let path = args.get("path").and_then(Value::as_str).ok_or("path is needed")?;
    match name {
        "read_annotations" => {
            let summary = crate::cli::summary_of(path)?;
            serde_json::to_string_pretty(&summary).map_err(|e| e.to_string())
        }
        "add_note" => {
            let text = args.get("text").and_then(Value::as_str).ok_or("text is needed")?;
            let body = args.get("body").and_then(Value::as_str).ok_or("body is needed")?;
            let author = args.get("author").and_then(Value::as_str).unwrap_or("ai");
            let note = json!({
                "id": new_id(),
                "type": "note",
                "anchor": { "text": text, "prefix": "", "suffix": "", "blockHint": "" },
                "body": body,
                "author": author,
                "status": "open",
                "createdAt": now_iso(),
                "updatedAt": now_iso(),
            });
            let id = note["id"].as_str().unwrap_or_default().to_string();
            change(path, |list| {
                if list.len() >= MAX_ANNOTATIONS {
                    return Err(format!("the annotations file already holds {MAX_ANNOTATIONS}"));
                }
                list.push(note);
                Ok(())
            })?;
            Ok(format!("Added re.mark {id} on \"{text}\"."))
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
        other => Err(format!("unknown tool: {other}")),
    }
}

fn io_message(e: crate::commands::CommandError) -> String {
    match e {
        crate::commands::CommandError::Io(m) => m,
        other => format!("{other}"),
    }
}

// Reads the document's annotations, lets `f` change them, writes them back
// (atomically). The document's own sha and size are kept current, as the app
// does when it saves.
fn change(path: &str, f: impl FnOnce(&mut Vec<Value>) -> Result<(), String>) -> Result<(), String> {
    let read = crate::commands::read_document_blocking(path.to_string()).map_err(io_message)?;
    let name = read.path.split(['\\', '/']).last().unwrap_or(&read.path).to_string();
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
    crate::sidecar::atomic_write_user_file(std::path::Path::new(&format!("{}.remarkdown.json", read.path)), json.as_bytes())
        .map_err(|e| e.to_string())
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

/// The stdio loop: a line in, a line out, until stdin closes.
pub fn serve() -> i32 {
    use std::io::{BufRead, Write};
    let stdin = std::io::stdin();
    let mut out = std::io::stdout().lock();
    for line in stdin.lock().lines() {
        let Ok(line) = line else { break };
        if line.trim().is_empty() {
            continue;
        }
        let reply = match serde_json::from_str::<Value>(&line) {
            Ok(msg) => handle(&msg),
            Err(e) => Some(json!({
                "jsonrpc": "2.0", "id": null,
                "error": { "code": -32700, "message": format!("parse error: {e}") },
            })),
        };
        let Some(reply) = reply else { continue };
        if serde_json::to_writer(&mut out, &reply).is_err() {
            return 1;
        }
        if out.write_all(b"\n").and_then(|_| out.flush()).is_err() {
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
        assert_eq!(names, ["read_annotations", "add_note", "set_note_status"]);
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
        let app = crate::commands::read_document_blocking(path.clone()).unwrap();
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
    fn ids_are_unique_and_dates_are_rfc3339() {
        assert_ne!(new_id(), new_id());
        let at = now_iso();
        assert_eq!(at.len(), 20);
        assert!(at.ends_with('Z'));
        assert_eq!(&at[4..5], "-");
        assert_eq!(&at[10..11], "T");
    }
}
