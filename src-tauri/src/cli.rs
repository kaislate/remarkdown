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

use crate::error::CommandError;

#[derive(Debug, PartialEq)]
pub enum Mode {
    /// No headless flag: open the window, as always.
    Gui,
    Annotations { path: String, json: bool },
    History { path: String },
    ShowVersion { path: String, id: String },
    DiffVersions { path: String, from: String, to: String },
    ExportPackage { path: String, output: String },
    UnpackPackage { package: String, folder: Option<String> },
    Mcp,
    Help,
    Version,
}

pub const USAGE: &str = "\
remarkdown - read, mark up and edit Markdown

  remarkdown <file.md>[:line]      open a document (the line is optional)
  remarkdown --annotations <file>  list what's marked in a document
             [--json]             as JSON instead of lines of text
  remarkdown --history <file>      list the document's versions as JSON
  remarkdown --show-version <file> <id>
                                   print one version's Markdown
  remarkdown --diff-versions <file> <from> <to>
                                   unified diff between two versions
  remarkdown --export-package <file.md> <out.remd>
                                   pack a document, its annotations and linked files
  remarkdown --unpack-package <file.remd> [folder]
                                   unpack a package beside it (or into folder) and print its main document
  remarkdown --mcp                run the MCP server on stdin/stdout
  remarkdown --version            print the version
  remarkdown --help               this text

Annotations live beside the document in <file>.md.remarkdown.json.
Versions live beside it in <file>.md.remarkdown.history/ (index.json and
content-addressed blobs), readable with any file tool.
Packages (.remd) are gzip'd tar files with a manifest.json and content/.";

pub fn parse(args: &[String]) -> Result<Mode, String> {
    let mut mode = Mode::Gui;
    let mut json = false;
    let mut literal = false;
    let mut i = 0;
    while i < args.len() {
        let arg = args[i].as_str();
        // After `--`, everything is a path (even something starting with -).
        if literal {
            i += 1;
            continue;
        }
        match arg {
            "--" => literal = true,
            "--help" | "-h" => return Ok(Mode::Help),
            "--version" | "-V" => return Ok(Mode::Version),
            "--json" => json = true,
            "--mcp" => mode = Mode::Mcp,
            "--annotations" => {
                // The next word is the document, not another flag.
                let path = args
                    .get(i + 1)
                    .filter(|p| !p.starts_with('-'))
                    .ok_or_else(|| "--annotations needs a document".to_string())?;
                mode = Mode::Annotations { path: path.clone(), json };
                i += 1;
            }
            "--history" => {
                let path = args
                    .get(i + 1)
                    .filter(|p| !p.starts_with('-'))
                    .ok_or_else(|| "--history needs a document".to_string())?;
                mode = Mode::History { path: path.clone() };
                i += 1;
            }
            "--show-version" => {
                let path = args
                    .get(i + 1)
                    .filter(|p| !p.starts_with('-'))
                    .ok_or_else(|| "--show-version needs a document".to_string())?;
                let id = args
                    .get(i + 2)
                    .filter(|p| !p.starts_with('-'))
                    .ok_or_else(|| "--show-version needs a version id".to_string())?;
                mode = Mode::ShowVersion { path: path.clone(), id: id.clone() };
                i += 2;
            }
            "--diff-versions" => {
                let path = args
                    .get(i + 1)
                    .filter(|p| !p.starts_with('-'))
                    .ok_or_else(|| "--diff-versions needs a document".to_string())?;
                let from = args
                    .get(i + 2)
                    .filter(|p| !p.starts_with('-'))
                    .ok_or_else(|| "--diff-versions needs a version id".to_string())?;
                let to = args
                    .get(i + 3)
                    .filter(|p| !p.starts_with('-'))
                    .ok_or_else(|| "--diff-versions needs a second version id".to_string())?;
                mode = Mode::DiffVersions { path: path.clone(), from: from.clone(), to: to.clone() };
                i += 3;
            }
            "--export-package" => {
                let path = args
                    .get(i + 1)
                    .filter(|p| !p.starts_with('-'))
                    .ok_or_else(|| "--export-package needs a document".to_string())?;
                let output = args
                    .get(i + 2)
                    .filter(|p| !p.starts_with('-'))
                    .ok_or_else(|| "--export-package needs an output .remd path".to_string())?;
                mode = Mode::ExportPackage { path: path.clone(), output: output.clone() };
                i += 2;
            }
            "--unpack-package" => {
                let package = args
                    .get(i + 1)
                    .filter(|p| !p.starts_with('-'))
                    .ok_or_else(|| "--unpack-package needs a .remd file".to_string())?;
                let folder = args.get(i + 2).filter(|p| !p.starts_with('-')).cloned();
                i += if folder.is_some() { 2 } else { 1 };
                mode = Mode::UnpackPackage { package: package.clone(), folder };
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
    if json {
        return Err("--json only goes with --annotations".into());
    }
    Ok(mode)
}

/// What may go to a terminal as it is: control characters (and the bidi
/// overrides) from a document's annotations could otherwise move the cursor
/// or reorder the line around it.
fn printable(s: &str) -> String {
    s.chars()
        .map(|c| {
            let bidi = ('\u{202a}'..='\u{202e}').contains(&c) || ('\u{2066}'..='\u{2069}').contains(&c);
            if c.is_control() || bidi {
                ' '
            } else {
                c
            }
        })
        .collect()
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
    .map(|s| printable(&s))
    .filter(|s| !s.is_empty())
    .collect::<Vec<_>>()
    .join("  ")
}

/// The document a CLI or MCP path names, absolute and local. Relative paths
/// are taken from the working directory (the app's own commands only ever get
/// absolute ones from the webview, which never means anything else), and a
/// path on another machine is refused before anything looks at it: reading
/// one makes Windows sign in to it.
pub fn resolve_document(path: &str) -> Result<String, String> {
    let p = std::path::PathBuf::from(path);
    let p = if p.is_absolute() {
        p
    } else {
        std::env::current_dir().unwrap_or_default().join(p)
    };
    #[cfg(windows)]
    if let Some(std::path::Component::Prefix(pre)) = p.components().next() {
        use std::path::Prefix::{UNC, VerbatimUNC};
        if matches!(pre.kind(), UNC(..) | VerbatimUNC(..)) {
            return Err(format!("{} is on another machine: not opened here", p.display()));
        }
    }
    if crate::path_safety::is_automount_path(&p.to_string_lossy()) {
        return Err(format!("{} is an automounted folder: not opened here", p.display()));
    }
    Ok(p.to_string_lossy().into_owned())
}

/// What `--annotations` prints for one document: its path and every
/// annotation (the fields an assistant cares about; anything else stays in
/// the file).
pub fn summary_of(path: &str) -> Result<Value, String> {
    let path = resolve_document(path)?;
    let read = crate::document::read_document_blocking(path)
        .map_err(|e| match e {
            CommandError::Io(m) => m,
            other => format!("{other}"),
        })?;
    // A file that will never load is not an empty one: saying nothing is
    // marked would hide annotations that are there.
    if read.sidecar_unreadable {
        return Err("the annotations file can't be read (not text, too large, or not an ordinary file); open the document in remarkdown to back it up".into());
    }
    let parsed: Value = match &read.sidecar_raw {
        Some(raw) => serde_json::from_str(raw).map_err(|e| format!("the annotations file is not JSON: {e}"))?,
        None => json!({ "annotations": [] }),
    };
    let list = parsed
        .get("annotations")
        .and_then(Value::as_array)
        .ok_or("the annotations file has no annotations list")?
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

fn history_list(path: &str) -> Result<String, String> {
    let path = resolve_document(path)?;
    let list = crate::history::list_versions_blocking(path).map_err(history_message)?;
    serde_json::to_string_pretty(&list).map_err(|e| e.to_string())
}

fn history_show(path: &str, id: &str) -> Result<String, String> {
    let path = resolve_document(path)?;
    let content = crate::history::read_version_blocking(path, id.to_string()).map_err(history_message)?;
    let mut out = content.markdown;
    if !out.ends_with('\n') {
        out.push('\n');
    }
    Ok(out)
}

fn history_diff(path: &str, from: &str, to: &str) -> Result<String, String> {
    let path = resolve_document(path)?;
    crate::history::diff_versions_blocking(path, from.to_string(), to.to_string())
        .map_err(history_message)
}

fn package_export(path: &str, output: &str) -> Result<String, String> {
    let path = resolve_document(path)?;
    let output = resolve_document(output)?;
    let result = crate::bundle::export_package_blocking(path, output).map_err(history_message)?;
    serde_json::to_string_pretty(&result).map_err(|e| e.to_string())
}

fn package_unpack(package: &str, folder: Option<&str>) -> Result<String, String> {
    let package = resolve_document(package)?;
    let (mode, dir) = match folder {
        Some(f) => ("folder", Some(resolve_document(f)?)),
        None => ("beside", None),
    };
    let result = crate::bundle::unpack_package_blocking(package, mode.into(), dir, None)
        .map_err(history_message)?;
    serde_json::to_string_pretty(&result).map_err(|e| e.to_string())
}

fn history_message(e: CommandError) -> String {
    match e {
        CommandError::Io(m) => m,
        other => format!("{other}"),
    }
}

fn run_result(result: Result<String, String>) -> i32 {
    match result {
        Ok(text) => {
            println!("{text}");
            0
        }
        Err(e) => {
            eprintln!("remarkdown: {e}");
            1
        }
    }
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
        Mode::History { path } => run_result(history_list(&path)),
        Mode::ShowVersion { path, id } => run_result(history_show(&path, &id)),
        Mode::DiffVersions { path, from, to } => run_result(history_diff(&path, &from, &to)),
        Mode::ExportPackage { path, output } => run_result(package_export(&path, &output)),
        Mode::UnpackPackage { package, folder } => run_result(package_unpack(&package, folder.as_deref())),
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
    use windows_sys::Win32::Foundation::INVALID_HANDLE_VALUE;
    use windows_sys::Win32::Storage::FileSystem::{
        CreateFileW, FILE_GENERIC_READ, FILE_GENERIC_WRITE, FILE_SHARE_READ, FILE_SHARE_WRITE,
        OPEN_EXISTING,
    };
    use windows_sys::Win32::System::Console::{
        AttachConsole, GetStdHandle, SetStdHandle, ATTACH_PARENT_PROCESS, STD_ERROR_HANDLE,
        STD_OUTPUT_HANDLE,
    };
    let valid = |h: *mut std::ffi::c_void| !h.is_null() && h != INVALID_HANDLE_VALUE;
    let open = |name: &str, access: u32| {
        let wide: Vec<u16> = name.encode_utf16().chain(std::iter::once(0)).collect();
        unsafe {
            CreateFileW(
                wide.as_ptr(),
                access,
                FILE_SHARE_READ | FILE_SHARE_WRITE,
                std::ptr::null(),
                OPEN_EXISTING,
                0,
                std::ptr::null_mut(),
            )
        }
    };
    unsafe {
        let (out, err) = (GetStdHandle(STD_OUTPUT_HANDLE), GetStdHandle(STD_ERROR_HANDLE));
        // An IDE or a shell redirect gave us a pipe or a file already.
        if valid(out) && valid(err) {
            return;
        }
        // The terminal that started us, if there is one. Otherwise (Explorer,
        // Task Scheduler) output goes to NUL: with no console, a print would
        // fail, and the release build aborts on a panic.
        let target = if AttachConsole(ATTACH_PARENT_PROCESS) != 0 {
            open("CONOUT$", FILE_GENERIC_READ | FILE_GENERIC_WRITE)
        } else {
            open("NUL", FILE_GENERIC_WRITE)
        };
        if valid(target) {
            if !valid(out) {
                SetStdHandle(STD_OUTPUT_HANDLE, target);
            }
            if !valid(err) {
                SetStdHandle(STD_ERROR_HANDLE, target);
            }
        }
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
    fn history_flags_read_versions() {
        assert_eq!(
            parse(&argv(&["--history", "a.md"])),
            Ok(Mode::History { path: "a.md".into() })
        );
        assert_eq!(
            parse(&argv(&["--show-version", "a.md", "123"])),
            Ok(Mode::ShowVersion { path: "a.md".into(), id: "123".into() })
        );
        assert_eq!(
            parse(&argv(&["--diff-versions", "a.md", "123", "456"])),
            Ok(Mode::DiffVersions { path: "a.md".into(), from: "123".into(), to: "456".into() })
        );
    }

    #[test]
    fn package_flags_parse() {
        assert_eq!(
            parse(&argv(&["--export-package", "a.md", "a.remd"])),
            Ok(Mode::ExportPackage { path: "a.md".into(), output: "a.remd".into() })
        );
        assert_eq!(
            parse(&argv(&["--unpack-package", "a.remd"])),
            Ok(Mode::UnpackPackage { package: "a.remd".into(), folder: None })
        );
        assert_eq!(
            parse(&argv(&["--unpack-package", "a.remd", "out"])),
            Ok(Mode::UnpackPackage { package: "a.remd".into(), folder: Some("out".into()) })
        );
        assert!(parse(&argv(&["--export-package", "a.md"])).is_err());
        assert!(parse(&argv(&["--unpack-package"])).is_err());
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
        assert!(parse(&argv(&["--history"])).is_err());
        assert!(parse(&argv(&["--show-version", "a.md"])).is_err());
        assert!(parse(&argv(&["--diff-versions", "a.md", "1"])).is_err());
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
    fn a_relative_path_is_made_absolute() {
        let got = resolve_document("some/relative/a.md").unwrap();
        assert!(std::path::Path::new(&got).is_absolute());
        assert!(got.ends_with("a.md"));
    }

    #[cfg(windows)]
    #[test]
    fn a_path_on_another_machine_is_refused() {
        assert!(resolve_document(r"\\attacker.example\s\x.md").is_err());
        assert!(resolve_document(r"C:\Users\me\x.md").is_ok());
    }

    // A file that will never load is not an empty one: saying "nothing
    // marked" would hide the annotations that are in it.
    #[test]
    fn an_unreadable_annotations_file_is_an_error_not_an_empty_list() {
        let dir = tempfile::tempdir().unwrap();
        let md = dir.path().join("a.md");
        std::fs::write(&md, b"# a\n").unwrap();
        std::fs::create_dir(dir.path().join("a.md.remarkdown.json")).unwrap();
        let err = summary_of(&md.to_string_lossy()).unwrap_err();
        assert!(err.contains("can't be read"), "{err}");
    }

    #[test]
    fn control_characters_from_a_document_do_not_reach_the_terminal() {
        let ann = json!({ "type": "note", "body": "a\u{1b}[31mb\u{202e}c" });
        let line = describe(&ann);
        assert!(!line.contains('\u{1b}'), "{line:?}");
        assert!(!line.contains('\u{202e}'), "{line:?}");
        assert!(line.contains('a'), "{line:?}");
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
