//! Headless modes of the same binary:
//!
//!   remarkdown --annotations <file> [--json]   what's marked in a document
//!   remarkdown --mcp                           the MCP server (mcp.rs)
//!   remarkdown --help / --version
//!
//! Neither starts a window. On Windows the release binary is built for the
//! GUI subsystem (no console of its own), so a text mode first attaches to
//! the terminal that started it; when an IDE starts --mcp, stdin/stdout are
//! pipes it inherited, which work as they are.

use serde_json::{json, Value};

use crate::commands::CommandError;

#[derive(Debug, PartialEq)]
pub enum Mode {
    /// No headless flag: open the window, as always.
    Gui,
    Annotations { path: String, json: bool },
    Mcp,
    Help,
    Version,
}

pub const USAGE: &str = "\
remarkdown - read, mark up and edit Markdown

  remarkdown <file.md>[:line]      open a document (the line is optional)
  remarkdown --annotations <file>  list what's marked in a document
             [--json]             as JSON instead of lines of text
  remarkdown --mcp                run the MCP server on stdin/stdout
  remarkdown --version            print the version
  remarkdown --help               this text

Annotations live beside the document in <file>.md.remarkdown.json.";

pub fn parse(args: &[String]) -> Result<Mode, String> {
    let mut mode = Mode::Gui;
    let mut json = false;
    let mut i = 0;
    while i < args.len() {
        match args[i].as_str() {
            "--help" | "-h" => return Ok(Mode::Help),
            "--version" | "-V" => return Ok(Mode::Version),
            "--json" => json = true,
            "--mcp" => mode = Mode::Mcp,
            "--annotations" => {
                let path = args
                    .get(i + 1)
                    .ok_or_else(|| "--annotations needs a document".to_string())?;
                mode = Mode::Annotations { path: path.clone(), json };
                i += 1;
            }
            other if other.starts_with('-') => return Err(format!("unknown option: {other}")),
            // A plain path is for the window, as always.
            _ => {}
        }
        i += 1;
    }
    if let Mode::Annotations { path, .. } = mode {
        // --json may come after the path.
        return Ok(Mode::Annotations { path, json });
    }
    Ok(mode)
}

pub fn describe(ann: &Value) -> String {
    let get = |key: &str| ann.get(key).cloned().unwrap_or(Value::Null);
    let text = |v: Value| v.as_str().map(str::to_string).unwrap_or_default();
    let where_ = match get("lines") {
        Value::Array(a) if a.len() == 2 => {
            let a0 = a[0].as_u64().unwrap_or(0);
            let a1 = a[1].as_u64().unwrap_or(a0);
            if a0 == a1 {
                format!("line {a0}")
            } else {
                format!("lines {a0}-{a1}")
            }
        }
        _ => String::new(),
    };
    let kind = match text(get("type")).as_str() {
        "note" => "re.mark".to_string(),
        other => other.to_string(),
    };
    let status = text(get("status"));
    let body = match get("type").as_str() {
        Some("note") => text(get("body")),
        _ => text(get("text")),
    };
    [
        where_,
        kind,
        status,
        body.replace('\n', " "),
    ]
    .into_iter()
    .filter(|s| !s.is_empty())
    .collect::<Vec<_>>()
    .join("  ")
}

/// What `--annotations` prints for one document: its path and every
/// annotation (the fields an assistant cares about; anything else stays in
/// the file).
pub fn summary_of(path: &str) -> Result<Value, String> {
    let read = crate::commands::read_document_blocking(path.to_string())
        .map_err(|e| match e {
            CommandError::Io(m) => m,
            other => format!("{other}"),
        })?;
    let parsed: Value = match &read.sidecar_raw {
        Some(raw) => serde_json::from_str(raw).map_err(|e| format!("the annotations file is not JSON: {e}"))?,
        None => json!({ "annotations": [] }),
    };
    let empty = Vec::new();
    let list = parsed
        .get("annotations")
        .and_then(Value::as_array)
        .unwrap_or(&empty)
        .iter()
        .map(|a| {
            let mut out = serde_json::Map::new();
            for key in ["id", "type", "color", "status", "author", "tags", "replyTo", "lines", "createdAt", "updatedAt", "body"] {
                if let Some(v) = a.get(key) {
                    out.insert(key.to_string(), v.clone());
                }
            }
            // The words it is on: a text anchor, or a drawing's.
            if let Some(text) = a.pointer("/anchor/text").or_else(|| a.pointer("/shape/anchor/text")) {
                out.insert("text".to_string(), text.clone());
            }
            Value::Object(out)
        })
        .collect::<Vec<_>>();
    Ok(json!({
        "path": read.path,
        "sidecar": format!("{}.remarkdown.json", read.path),
        "annotations": list,
    }))
}

pub fn run(mode: Mode) -> i32 {
    match mode {
        Mode::Gui => 0,
        Mode::Help => {
            println!("{USAGE}");
            0
        }
        Mode::Version => {
            println!("remarkdown {}", env!("CARGO_PKG_VERSION"));
            0
        }
        Mode::Mcp => crate::mcp::serve(),
        Mode::Annotations { path, json } => match summary_of(&path) {
            Ok(summary) if json => {
                println!("{}", serde_json::to_string_pretty(&summary).unwrap_or_default());
                0
            }
            Ok(summary) => {
                let list = summary["annotations"].as_array().cloned().unwrap_or_default();
                if list.is_empty() {
                    println!("{}: nothing marked", summary["path"].as_str().unwrap_or(&path));
                } else {
                    for a in &list {
                        println!("{}", describe(a));
                    }
                }
                0
            }
            Err(e) => {
                eprintln!("remarkdown: {e}");
                1
            }
        },
    }
}

/// Makes the parent terminal this process's console (Windows, GUI
/// subsystem). Does nothing when standard output is already a pipe or file,
/// or when there is no console to attach to (started from Explorer).
#[cfg(windows)]
pub fn attach_console() {
    use windows_sys::Win32::Foundation::{GetLastError, INVALID_HANDLE_VALUE};
    use windows_sys::Win32::Storage::FileSystem::{
        CreateFileW, FILE_GENERIC_READ, FILE_GENERIC_WRITE, FILE_SHARE_READ, FILE_SHARE_WRITE,
        OPEN_EXISTING,
    };
    use windows_sys::Win32::System::Console::{
        AttachConsole, GetStdHandle, SetStdHandle, ATTACH_PARENT_PROCESS, STD_ERROR_HANDLE,
        STD_OUTPUT_HANDLE,
    };
    unsafe {
        // An IDE or a shell redirect gave us a pipe or a file already.
        let out = GetStdHandle(STD_OUTPUT_HANDLE);
        if !out.is_null() && out != INVALID_HANDLE_VALUE {
            return;
        }
        if AttachConsole(ATTACH_PARENT_PROCESS) == 0 {
            return;
        }
        let name: Vec<u16> = "CONOUT$\0".encode_utf16().collect();
        let h = CreateFileW(
            name.as_ptr(),
            FILE_GENERIC_READ | FILE_GENERIC_WRITE,
            FILE_SHARE_READ | FILE_SHARE_WRITE,
            std::ptr::null(),
            OPEN_EXISTING,
            0,
            std::ptr::null_mut(),
        );
        if h != INVALID_HANDLE_VALUE {
            SetStdHandle(STD_OUTPUT_HANDLE, h);
            SetStdHandle(STD_ERROR_HANDLE, h);
        }
        let _ = GetLastError(); // CreateFileW's error, if it failed, is not ours to clear
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn argv(s: &[&str]) -> Vec<String> {
        s.iter().map(|x| x.to_string()).collect()
    }

    #[test]
    fn a_plain_path_is_for_the_window() {
        assert_eq!(parse(&argv(&["C:/notes/a.md"])), Ok(Mode::Gui));
        assert_eq!(parse(&argv(&["a.md:42"])), Ok(Mode::Gui));
        assert_eq!(parse(&[]), Ok(Mode::Gui));
    }

    #[test]
    fn annotations_reads_a_document_as_text_or_json() {
        assert_eq!(
            parse(&argv(&["--annotations", "a.md"])),
            Ok(Mode::Annotations { path: "a.md".into(), json: false })
        );
        assert_eq!(
            parse(&argv(&["--json", "--annotations", "a.md"])),
            Ok(Mode::Annotations { path: "a.md".into(), json: true })
        );
        // Either order.
        assert_eq!(
            parse(&argv(&["--annotations", "a.md", "--json"])),
            Ok(Mode::Annotations { path: "a.md".into(), json: true })
        );
    }

    #[test]
    fn help_version_and_mcp() {
        assert_eq!(parse(&argv(&["--help"])), Ok(Mode::Help));
        assert_eq!(parse(&argv(&["--version"])), Ok(Mode::Version));
        assert_eq!(parse(&argv(&["--mcp"])), Ok(Mode::Mcp));
    }

    #[test]
    fn misuse_says_so() {
        assert!(parse(&argv(&["--annotations"])).is_err());
        assert!(parse(&argv(&["--nope"])).is_err());
    }

    #[test]
    fn a_summary_names_the_path_and_the_marked_words() {
        let dir = tempfile::tempdir().unwrap();
        let md = dir.path().join("a.md");
        std::fs::write(&md, b"# hi\n").unwrap();
        let sc = dir.path().join("a.md.remarkdown.json");
        std::fs::write(
            &sc,
            br#"{"$schema":"remarkdown/v1","annotations":[{"id":"n1","type":"note","anchor":{"text":"hi","prefix":"","suffix":"","blockHint":"h:1"},"body":"look here","status":"open","lines":[1,1],"somethingElse":true}]}"#,
        )
        .unwrap();
        let summary = summary_of(&md.to_string_lossy()).unwrap();
        assert_eq!(summary["annotations"][0]["body"], "look here");
        assert_eq!(summary["annotations"][0]["lines"], json!([1, 1]));
        assert_eq!(summary["annotations"][0]["text"], "hi");
        // A field the app doesn't know stays in the file, not in the summary.
        assert!(summary["annotations"][0].get("somethingElse").is_none());
        let line = describe(&summary["annotations"][0]);
        assert_eq!(line, "line 1  re.mark  open  look here");
    }

    #[test]
    fn a_document_with_no_sidecar_has_no_annotations() {
        let dir = tempfile::tempdir().unwrap();
        let md = dir.path().join("b.md");
        std::fs::write(&md, b"# b\n").unwrap();
        let summary = summary_of(&md.to_string_lossy()).unwrap();
        assert_eq!(summary["annotations"], json!([]));
    }
}
