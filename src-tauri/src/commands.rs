use serde::Serialize;
use std::fs;
use std::path::{Path, PathBuf};
use tauri_plugin_dialog::DialogExt;
#[cfg(test)]
use sha2::{Digest, Sha256};

use remarkdown::doc_paths::{check_readable, document_path, is_document_path};
// The document core (reading, writing, the path and size checks) lives in the
// shared library now: the console CLI uses it without this webview stack.
use remarkdown::document::{
    open_to_read, read_capped, read_document_blocking, sha256_hex, sha256_of_reader,
    sidecar_path_for, write_sidecar_blocking, ReadDocumentResult, SidecarExpect, DOCUMENT_LIMIT,
};
#[cfg(test)]
use remarkdown::document::{ReadRefused, SIDECAR_LIMIT};
// The error lives in the shared core now (src/error.rs); kept under this path
// so every module here still reads `crate::commands::CommandError`.
pub use remarkdown::error::CommandError;

// Commands that read or write a file the frontend names run on a thread of
// their own instead of the main one: a file on a network share answers as
// slowly as the server likes (a sidecar can be a link to one), and the
// window can't redraw while a main-thread command waits. Nor on one of the
// async runtime's workers, where `#[tauri::command(async)]` runs a plain fn:
// there are only as many of those as the machine has cores, every async
// command shares them, and a share that has stopped answering (a stalled
// NFS mount, a link into /net) would hold one for good.
async fn on_blocking_thread<T: Send + 'static>(
    work: impl FnOnce() -> T + Send + 'static,
) -> Result<T, CommandError> {
    tauri::async_runtime::spawn_blocking(work)
        .await
        .map_err(|e| CommandError::Io(e.to_string()))
}

// ── Vault: a folder of Markdown ──────────────────────────────────────────
// The folder the user picked, read for the quick switcher, search, tags and
// backlinks. Only Markdown files are ever returned, links are not followed,
// and the root (chosen in a folder dialog) must be a local folder: listing a
// network one reaches that machine.
const VAULT_FILE_LIMIT: usize = 20_000;
// Only this much of each file is read for a search or a tag count.
const VAULT_READ_LIMIT: u64 = 2 * 1024 * 1024;
const SEARCH_RESULT_LIMIT: usize = 200;
const TAG_LIMIT: usize = 200;
// Distinct tags counted before the rest are ignored (see vault_tags_blocking).
const TAG_TRACK_LIMIT: usize = 5_000;

#[derive(Serialize)]
pub struct VaultFile {
    pub path: String,
    /// From the vault root, with forward slashes.
    pub rel: String,
    pub name: String,
    /// Front matter `aliases` (or `alias`): other names `[[…]]` can use.
    pub aliases: Vec<String>,
}

// The aliases a document declares in its front matter. Deliberately small: a
// line `aliases:` then `- one` items, an inline `[a, b]`, or one value.
fn aliases_of(text: &str) -> Vec<String> {
    const LIMIT: usize = 20;
    let unquote = |s: &str| s.trim().trim_matches(|c| c == '"' || c == '\'').trim().to_string();
    // A comma outside quotes separates inline items (`["a, b", c]`).
    fn split_inline(s: &str) -> Vec<String> {
        let mut out = Vec::new();
        let mut cur = String::new();
        let mut quote: Option<char> = None;
        for c in s.chars() {
            match quote {
                Some(q) if c == q => quote = None,
                Some(_) => cur.push(c),
                None if c == '"' || c == '\'' => quote = Some(c),
                None if c == ',' => {
                    out.push(std::mem::take(&mut cur));
                }
                None => cur.push(c),
            }
        }
        out.push(cur);
        out
    }
    let mut out = Vec::new();
    // A byte-order mark is not a `-`.
    let text = text.strip_prefix('\u{feff}').unwrap_or(text);
    let mut lines = text.lines();
    if lines.next().map(str::trim_end) != Some("---") {
        return out;
    }
    let mut in_list = false;
    for line in lines {
        if line.trim_end() == "---" || out.len() >= LIMIT {
            break;
        }
        let trimmed = line.trim();
        if in_list {
            if let Some(item) = trimmed.strip_prefix("- ") {
                let a = unquote(item);
                if !a.is_empty() {
                    out.push(a);
                }
                continue;
            }
            // A non-item line ends the list (blank lines and comments aside).
            if trimmed.is_empty() || trimmed.starts_with('#') {
                continue;
            }
            in_list = false;
        }
        let rest = trimmed
            .strip_prefix("aliases:")
            .or_else(|| trimmed.strip_prefix("alias:"));
        let Some(rest) = rest else { continue };
        let rest = rest.trim();
        // `aliases: # none`, `aliases: |` (a block scalar): no list here.
        if rest.is_empty() {
            in_list = true;
        } else if rest.starts_with('#') || rest.starts_with('|') || rest.starts_with('>') {
            continue;
        } else if rest.starts_with('[') {
            for part in split_inline(rest.trim_matches(|c| c == '[' || c == ']')) {
                let a = unquote(&part);
                if !a.is_empty() && out.len() < LIMIT {
                    out.push(a);
                }
            }
        } else {
            let a = unquote(rest);
            if !a.is_empty() {
                out.push(a);
            }
        }
    }
    out
}

#[derive(Debug, PartialEq, Serialize)]
pub struct VaultLink {
    pub from: String,
    pub to: String,
}

// The targets of [[…]] and ![[…]] in a text (before any | or #).
fn wiki_targets(text: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut from = 0;
    while let Some(i) = text[from..].find("[[") {
        let start = from + i + 2;
        let Some(j) = text[start..].find("]]") else { break };
        let target = text[start..start + j]
            .split(['|', '#'])
            .next()
            .unwrap_or("")
            .trim();
        if !target.is_empty() {
            out.push(target.to_string());
        }
        from = start + j + 2;
    }
    out
}

/// Which notes link to which, for the graph view: each [[…]] resolved the way
/// a click resolves it (file name, path without extension, or an alias).
#[tauri::command]
pub async fn vault_links(root: String) -> Result<Vec<VaultLink>, CommandError> {
    use std::sync::atomic::Ordering;
    let mine = SEARCH_GENERATION.fetch_add(1, Ordering::SeqCst) + 1;
    on_blocking_thread(move || -> Result<Vec<VaultLink>, CommandError> {
        let root = check_vault_root(&root)?;
        Ok(vault_links_blocking(&root, || {
            SEARCH_GENERATION.load(Ordering::SeqCst) == mine
        })?)
    })
    .await?
}

// Bounds: a vault of files full of [[…]] must not fill memory, and a graph
// of more edges than this is a hairball anyway.
const MAX_LINK_TARGETS_PER_FILE: usize = 2_000;
const MAX_GRAPH_EDGES: usize = 20_000;

fn vault_links_blocking(root: &Path, keep_going: impl Fn() -> bool) -> std::io::Result<Vec<VaultLink>> {
    let files = vault_files(root)?;
    // What a [[name]] can mean (lower-cased): the file's name, its path from
    // the vault without the extension, or one of its aliases. Several notes
    // can claim one name.
    let mut by_name: std::collections::HashMap<String, Vec<PathBuf>> = std::collections::HashMap::new();
    let known: std::collections::HashMap<String, PathBuf> = files
        .iter()
        .map(|p| (p.to_string_lossy().to_lowercase(), p.clone()))
        .collect();
    for path in &files {
        let rel = rel_to(root, path);
        let stem = path.file_stem().unwrap_or_default().to_string_lossy().to_lowercase();
        by_name.entry(stem).or_default().push(path.clone());
        let no_ext = rel.rsplit_once('.').map(|(a, _)| a).unwrap_or(&rel).to_lowercase();
        by_name.entry(no_ext).or_default().push(path.clone());
        if let Ok(bytes) = read_prefix(path, 4096) {
            // Lossy: the cut may fall in the middle of a character.
            for alias in aliases_of(&String::from_utf8_lossy(&bytes)) {
                by_name.entry(alias.to_lowercase()).or_default().push(path.clone());
            }
        }
    }
    for list in by_name.values_mut() {
        list.sort();
        list.dedup();
    }

    // Which note a name means, seen from one: the same rule as the app's
    // (resolveVaultAlias in src/stores/vault.ts) - a real file of that name,
    // then the one in the same folder, then a name only one note claims.
    let resolve = |target: &str, from: &Path| -> Option<PathBuf> {
        let dir = from.parent();
        let literal = {
            let named = Path::new(target);
            let file = if named.extension().is_some() { target.to_string() } else { format!("{target}.md") };
            dir?.join(file)
        };
        if let Some(found) = known.get(&literal.to_string_lossy().to_lowercase()) {
            return Some(found.clone());
        }
        let name = Path::new(target)
            .file_stem()
            .map(|s| s.to_string_lossy().into_owned())
            .unwrap_or_else(|| target.to_string())
            .to_lowercase();
        let list = by_name.get(&name)?;
        let near = list.iter().filter(|p| p.parent() == dir).count();
        if near == 1 {
            return list.iter().find(|p| p.parent() == dir).cloned();
        }
        (list.len() == 1).then(|| list[0].clone())
    };

    let mut out: Vec<VaultLink> = Vec::new();
    let mut seen: std::collections::HashSet<(String, String)> = std::collections::HashSet::new();
    for path in &files {
        if !keep_going() || out.len() >= MAX_GRAPH_EDGES {
            break;
        }
        if !readable_document(path) {
            continue;
        }
        let Ok(bytes) = read_prefix(path, VAULT_READ_LIMIT) else { continue };
        let text = String::from_utf8_lossy(&bytes);
        let from = path.to_string_lossy().into_owned();
        for target in wiki_targets(&text).into_iter().take(MAX_LINK_TARGETS_PER_FILE) {
            let Some(to) = resolve(&target, path) else { continue };
            if to == *path {
                continue;
            }
            let to = to.to_string_lossy().into_owned();
            if seen.insert((from.clone(), to.clone())) {
                out.push(VaultLink { from: from.clone(), to });
            }
        }
    }
    out.sort_by(|a, b| a.from.cmp(&b.from).then(a.to.cmp(&b.to)));
    Ok(out)
}

/// Creates `path` with `markdown` only if nothing is there, and says whether
/// it did. A daily note must never replace one that exists - even one that
/// can't be read right now (locked, syncing) - and checking then writing
/// would leave a gap for another program to slip in.
#[tauri::command]
pub async fn create_document_if_missing(path: String, markdown: String) -> Result<bool, CommandError> {
    on_blocking_thread(move || create_document_if_missing_blocking(path, markdown)).await?
}

fn create_document_if_missing_blocking(path: String, markdown: String) -> Result<bool, CommandError> {
    use std::io::Write;
    let p = document_path(&path)?;
    match fs::OpenOptions::new().write(true).create_new(true).open(&p) {
        Ok(mut file) => {
            file.write_all(markdown.as_bytes())?;
            file.sync_all()?;
            Ok(true)
        }
        Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => Ok(false),
        Err(e) => Err(e.into()),
    }
}

#[derive(Serialize)]
pub struct CssSnippet {
    pub name: String,
    pub css: String,
}

const SNIPPET_LIMIT: usize = 20;
const SNIPPET_BYTES: u64 = 256 * 1024;

fn snippets_dir(app: &tauri::AppHandle) -> Result<PathBuf, CommandError> {
    use tauri::Manager;
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|e| CommandError::Io(format!("no app_data_dir: {e}")))?
        .join("snippets");
    fs::create_dir_all(&dir)?;
    Ok(dir)
}

/// The user's own CSS, from every .css file in the snippets folder (loaded
/// over the app's styles by the page).
#[tauri::command]
pub async fn load_css_snippets(app: tauri::AppHandle) -> Result<Vec<CssSnippet>, CommandError> {
    on_blocking_thread(move || -> Result<Vec<CssSnippet>, CommandError> {
        let dir = snippets_dir(&app)?;
        let mut files: Vec<PathBuf> = fs::read_dir(&dir)?
            .flatten()
            .map(|e| e.path())
            .filter(|p| p.extension().is_some_and(|e| e.eq_ignore_ascii_case("css")))
            .collect();
        files.sort();
        let mut out = Vec::new();
        for path in files.into_iter().take(SNIPPET_LIMIT) {
            let Ok(bytes) = read_capped(&path, SNIPPET_BYTES) else { continue };
            let Ok(css) = String::from_utf8(bytes) else { continue };
            out.push(CssSnippet {
                name: path.file_name().unwrap_or_default().to_string_lossy().into_owned(),
                css,
            });
        }
        Ok(out)
    })
    .await?
}

/// Where snippets go (created if needed), for the Settings row to show.
#[tauri::command]
pub async fn css_snippets_dir(app: tauri::AppHandle) -> Result<String, CommandError> {
    on_blocking_thread(move || Ok(snippets_dir(&app)?.to_string_lossy().into_owned())).await?
}

#[tauri::command]
pub async fn open_folder_dialog(app: tauri::AppHandle) -> Result<Option<String>, CommandError> {
    let (tx, rx) = tokio::sync::oneshot::channel();
    app.dialog().file().pick_folder(move |path| {
        let _ = tx.send(path.map(|p| p.to_string()));
    });
    match rx.await {
        Ok(path) => Ok(path),
        Err(_) => Err(CommandError::Io("dialog closed unexpectedly".into())),
    }
}

fn check_vault_root(root: &str) -> Result<PathBuf, CommandError> {
    let p = PathBuf::from(root);
    if !p.is_absolute() {
        return Err(CommandError::Io("not a folder".into()));
    }
    // The string first: merely looking a network path up connects to it (and
    // on Windows signs in to it with the user's account).
    if remarkdown::path_safety::is_network_or_device_path(root)
        || remarkdown::path_safety::is_automount_path(root)
    {
        return Err(CommandError::Io("a folder on another machine is not scanned".into()));
    }
    // Reaching one through a link (a junction to a share, a folder in /net)
    // is the same reach, and is checked before the folder is looked at too.
    if remarkdown::path_safety::links_off_this_machine(&p) {
        return Err(CommandError::Io("a folder on another machine is not scanned".into()));
    }
    if !p.is_dir() {
        return Err(CommandError::Io("not a folder".into()));
    }
    Ok(p)
}

// Reads the first `limit` bytes of a file (a huge note is still searched, up
// to the limit, rather than skipped whole).
fn read_prefix(path: &Path, limit: u64) -> std::io::Result<Vec<u8>> {
    use std::io::Read;
    let file = open_to_read(path)?;
    let meta = file.metadata()?;
    if !meta.is_file() {
        return Err(std::io::Error::other("not an ordinary file"));
    }
    let mut out = Vec::with_capacity(meta.len().min(limit) as usize);
    file.take(limit).read_to_end(&mut out)?;
    Ok(out)
}

// The same check read_document does, for a file the vault listed a moment
// ago: it may have been swapped for a link since.
fn readable_document(path: &Path) -> bool {
    remarkdown::doc_paths::check_readable(path, remarkdown::doc_paths::is_document_path).is_ok()
}

// Every file under `root`, handed to `visit` (which returns false to stop).
// Symlinked folders are not followed (a link can lead anywhere) and
// dot-folders / node_modules are skipped: a vault is a folder of notes, not
// a disk.
fn walk_tree(root: &Path, mut visit: impl FnMut(&Path) -> bool) -> std::io::Result<()> {
    let mut stack = vec![root.to_path_buf()];
    while let Some(dir) = stack.pop() {
        let Ok(entries) = fs::read_dir(&dir) else { continue };
        for entry in entries.flatten() {
            let path = entry.path();
            let Ok(kind) = entry.file_type() else { continue };
            let name = entry.file_name().to_string_lossy().into_owned();
            if kind.is_dir() {
                if name.starts_with('.')
                    || name == "node_modules"
                    || remarkdown::history::is_history_dir_name(&name)
                {
                    continue;
                }
                stack.push(path);
            } else if kind.is_file() && !visit(&path) {
                return Ok(());
            }
        }
    }
    Ok(())
}

fn vault_files(root: &Path) -> std::io::Result<Vec<PathBuf>> {
    let mut found = Vec::new();
    walk_tree(root, |path| {
        if remarkdown::doc_paths::is_document_path(path) {
            found.push(path.to_path_buf());
        }
        found.len() < VAULT_FILE_LIMIT
    })?;
    found.sort();
    Ok(found)
}

#[derive(Serialize)]
pub struct AnnotationMatch {
    /// The Markdown document the annotations belong to.
    pub document: String,
    pub rel: String,
    pub id: String,
    pub kind: String,
    pub text: String,
    pub body: String,
    pub lines: Option<[u32; 2]>,
}

#[tauri::command]
pub async fn search_annotations(root: String, query: String) -> Result<Vec<AnnotationMatch>, CommandError> {
    use std::sync::atomic::Ordering;
    let mine = SEARCH_GENERATION.fetch_add(1, Ordering::SeqCst) + 1;
    on_blocking_thread(move || -> Result<Vec<AnnotationMatch>, CommandError> {
        let root = check_vault_root(&root)?;
        Ok(search_annotations_blocking(&root, &query, || {
            SEARCH_GENERATION.load(Ordering::SeqCst) == mine
        })?)
    })
    .await?
}

// Every annotation in the vault whose marked text or note contains `query`,
// with the document and lines to open it at. `keep_going` is asked per file:
// false means a newer search replaced this one.
fn search_annotations_blocking(
    root: &Path,
    query: &str,
    keep_going: impl Fn() -> bool,
) -> std::io::Result<Vec<AnnotationMatch>> {
    let needle = query.trim().to_lowercase();
    let mut out = Vec::new();
    if needle.is_empty() {
        return Ok(out);
    }
    let sidecar_ext = ".remarkdown.json";
    walk_tree(root, |path| {
        if !keep_going() {
            return false;
        }
        let name = path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
        if !name.to_ascii_lowercase().ends_with(sidecar_ext) {
            return true;
        }
        let document = PathBuf::from(&path.to_string_lossy()[..path.to_string_lossy().len() - sidecar_ext.len()]);
        if !remarkdown::doc_paths::is_document_path(&document) || !readable_document(&document) {
            return true;
        }
        // A sidecar can be a link to another machine: never read through one.
        if remarkdown::path_safety::links_off_this_machine(path) {
            return true;
        }
        let Ok(bytes) = read_prefix(path, VAULT_READ_LIMIT) else { return true };
        let Ok(value) = serde_json::from_slice::<serde_json::Value>(&bytes) else { return true };
        let Some(list) = value.get("annotations").and_then(serde_json::Value::as_array) else { return true };
        let rel = rel_to(root, &document);
        for a in list {
            let text = a
                .pointer("/anchor/text")
                .or_else(|| a.pointer("/shape/anchor/text"))
                .and_then(serde_json::Value::as_str)
                .unwrap_or("");
            let body = a.get("body").and_then(serde_json::Value::as_str).unwrap_or("");
            if !text.to_lowercase().contains(&needle) && !body.to_lowercase().contains(&needle) {
                continue;
            }
            // Saturated: a crafted sidecar can write a number past u32.
            let line = |v: Option<&serde_json::Value>| v?.as_u64().map(|n| n.min(u32::MAX as u64) as u32);
            let lines = a.get("lines").and_then(serde_json::Value::as_array).and_then(|l| {
                Some([line(l.first())?, line(l.get(1))?])
            });
            out.push(AnnotationMatch {
                document: document.to_string_lossy().into_owned(),
                rel: rel.clone(),
                id: a.get("id").and_then(serde_json::Value::as_str).unwrap_or("").to_string(),
                kind: a.get("type").and_then(serde_json::Value::as_str).unwrap_or("").to_string(),
                text: text.chars().take(500).collect(),
                body: body.chars().take(500).collect(),
                lines,
            });
            if out.len() >= SEARCH_RESULT_LIMIT {
                return false;
            }
        }
        true
    })?;
    Ok(out)
}

fn rel_to(root: &Path, path: &Path) -> String {
    let s = path.strip_prefix(root).unwrap_or(path).to_string_lossy().into_owned();
    // '/' as the vault's separator, on Windows too (elsewhere a backslash is
    // part of the file name).
    if cfg!(windows) {
        s.replace('\\', "/")
    } else {
        s
    }
}

#[tauri::command]
pub async fn list_markdown_files(root: String) -> Result<Vec<VaultFile>, CommandError> {
    on_blocking_thread(move || -> Result<Vec<VaultFile>, CommandError> {
        let root = check_vault_root(&root)?;
        Ok(vault_files(&root)?
            .into_iter()
            .map(|path| VaultFile {
                rel: rel_to(&root, &path),
                name: path.file_stem().map(|s| s.to_string_lossy().into_owned()).unwrap_or_default(),
                // The front matter is at the top: its first few KB say all.
                aliases: read_prefix(&path, 4096)
                    .ok()
                    .and_then(|bytes| String::from_utf8(bytes).ok())
                    .map(|text| aliases_of(&text))
                    .unwrap_or_default(),
                path: path.to_string_lossy().into_owned(),
            })
            .collect())
    })
    .await?
}

#[derive(Serialize)]
pub struct VaultMatch {
    pub path: String,
    pub rel: String,
    /// 1-based, as the app's source lines are.
    pub line: u32,
    pub text: String,
}

// The newest search; an older one that is still running sees it changed and
// stops (typing must not queue whole-vault reads).
static SEARCH_GENERATION: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);

#[tauri::command]
pub async fn search_vault(
    root: String,
    query: String,
    path: Option<String>,
) -> Result<Vec<VaultMatch>, CommandError> {
    use std::sync::atomic::Ordering;
    let mine = SEARCH_GENERATION.fetch_add(1, Ordering::SeqCst) + 1;
    on_blocking_thread(move || -> Result<Vec<VaultMatch>, CommandError> {
        let root = check_vault_root(&root)?;
        Ok(search_vault_blocking(&root, &query, path.as_deref(), || {
            SEARCH_GENERATION.load(Ordering::SeqCst) == mine
        })?)
    })
    .await?
}

// `in_path`: only files whose vault path contains it (the path: filter,
// applied before the result cap so a narrow folder isn't lost past it).
// `keep_going` is asked between files: false means a newer search replaced
// this one.
fn search_vault_blocking(
    root: &Path,
    query: &str,
    in_path: Option<&str>,
    keep_going: impl Fn() -> bool,
) -> std::io::Result<Vec<VaultMatch>> {
    let needle = query.trim().to_lowercase();
    let in_path = in_path.unwrap_or("").trim().to_lowercase();
    let mut out = Vec::new();
    if needle.is_empty() {
        return Ok(out);
    }
    for path in vault_files(root)? {
        if !keep_going() {
            return Ok(out);
        }
        let rel = rel_to(root, &path);
        if !in_path.is_empty() && !rel.to_lowercase().contains(&in_path) {
            continue;
        }
        if !readable_document(&path) {
            continue;
        }
        let Ok(bytes) = read_prefix(&path, VAULT_READ_LIMIT) else { continue };
        let Ok(text) = String::from_utf8(bytes) else { continue };
        for (i, line) in text.lines().enumerate() {
            if !line.to_lowercase().contains(&needle) {
                continue;
            }
            out.push(VaultMatch {
                path: path.to_string_lossy().into_owned(),
                rel: rel.clone(),
                line: (i + 1) as u32,
                // Long enough to hold a whole ordinary line (a backlink can be
                // far along it); the lists show it shortened.
                text: line.trim().chars().take(2000).collect(),
            });
            if out.len() >= SEARCH_RESULT_LIMIT {
                return Ok(out);
            }
        }
    }
    Ok(out)
}

#[derive(Debug, PartialEq, Serialize)]
pub struct VaultTag {
    pub tag: String,
    pub count: u32,
}

#[tauri::command]
pub async fn vault_tags(root: String) -> Result<Vec<VaultTag>, CommandError> {
    on_blocking_thread(move || -> Result<Vec<VaultTag>, CommandError> {
        let root = check_vault_root(&root)?;
        Ok(vault_tags_blocking(&root)?)
    })
    .await?
}

fn vault_tags_blocking(root: &Path) -> std::io::Result<Vec<VaultTag>> {
    let mut counts: std::collections::HashMap<String, u32> = std::collections::HashMap::new();
    for path in vault_files(root)? {
        if !readable_document(&path) {
            continue;
        }
        let Ok(bytes) = read_prefix(&path, VAULT_READ_LIMIT) else { continue };
        let Ok(text) = String::from_utf8(bytes) else { continue };
        let chars: Vec<char> = text.chars().collect();
        for i in 0..chars.len() {
            if chars[i] != '#' {
                continue;
            }
            // At a word start (not a#b, nor ##).
            if i > 0 && (chars[i - 1].is_alphanumeric() || chars[i - 1] == '#') {
                continue;
            }
            let mut tag = String::new();
            for c in &chars[i + 1..] {
                if c.is_alphanumeric() || matches!(c, '-' | '_' | '/') {
                    tag.push(*c);
                } else {
                    break;
                }
            }
            // Empty is a heading marker (`# Title`); digits alone are a
            // colour or an issue number, not a tag.
            if tag.is_empty() || tag.chars().next().is_some_and(|c| c.is_ascii_digit()) {
                continue;
            }
            let tag = tag.to_lowercase();
            // A tag-dense vault must not fill memory before the list is cut.
            if counts.len() >= TAG_TRACK_LIMIT && !counts.contains_key(&tag) {
                continue;
            }
            *counts.entry(tag).or_default() += 1;
        }
    }
    let mut tags: Vec<VaultTag> = counts.into_iter().map(|(tag, count)| VaultTag { tag, count }).collect();
    tags.sort_by(|a, b| b.count.cmp(&a.count).then(a.tag.cmp(&b.tag)));
    tags.truncate(TAG_LIMIT);
    Ok(tags)
}

// A pasted picture is written beside the document, like one picked with the
// Image button, so the markdown keeps a relative link. Only pictures, and
// not unbounded ones.
const IMAGE_EXTS: [&str; 8] = ["png", "jpg", "jpeg", "gif", "webp", "svg", "bmp", "avif"];
const IMAGE_LIMIT: usize = 32 * 1024 * 1024;

/// Saves a picture pasted into the editor next to the document and returns
/// its path. `data` is base64 (the clipboard gives bytes; JSON gives text).
#[tauri::command]
pub async fn save_pasted_image(doc_path: String, name: String, data: String) -> Result<String, CommandError> {
    on_blocking_thread(move || save_pasted_image_blocking(doc_path, name, data)).await?
}

fn save_pasted_image_blocking(doc_path: String, name: String, data: String) -> Result<String, CommandError> {
    use base64::Engine;
    let md = document_path(&doc_path)?;
    let ext = name.rsplit('.').next().unwrap_or("").to_ascii_lowercase();
    if !IMAGE_EXTS.contains(&ext.as_str()) {
        return Err(CommandError::Io("only pictures can be pasted in (png, jpg, gif, webp, svg, bmp, avif)".into()));
    }
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(data.as_bytes())
        .map_err(|e| CommandError::Io(format!("the picture did not arrive whole: {e}")))?;
    if bytes.is_empty() {
        return Err(CommandError::Io("the picture is empty".into()));
    }
    if bytes.len() > IMAGE_LIMIT {
        return Err(CommandError::Io("the picture is too large (over 32 MB)".into()));
    }
    let dir = md
        .parent()
        .ok_or_else(|| CommandError::Io("the document has no folder".into()))?;
    // A name that is safe on every platform, and not taken.
    let stem = name.rsplit_once('.').map(|(s, _)| s).unwrap_or("pasted-image");
    let stem: String = stem
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | ' ') { c } else { '-' })
        .take(60)
        .collect();
    let stem = if stem.trim().is_empty() { "pasted-image".to_string() } else { stem.trim().to_string() };
    let mut at = dir.join(format!("{stem}.{ext}"));
    for i in 1..1000 {
        if !at.exists() {
            break;
        }
        at = dir.join(format!("{stem}-{i}.{ext}"));
    }
    remarkdown::sidecar::atomic_write_user_file(&at, &bytes)?;
    Ok(at.to_string_lossy().into_owned())
}

#[tauri::command]
pub async fn open_file_dialog(app: tauri::AppHandle) -> Result<Option<String>, CommandError> {
    let (tx, rx) = tokio::sync::oneshot::channel();
    let mut all: Vec<&str> = crate::default_app::EXTS.to_vec();
    all.push(remarkdown::doc_paths::PACKAGE_EXT);
    app.dialog()
        .file()
        .add_filter("Documents and packages", &all)
        .add_filter("Markdown", &crate::default_app::EXTS)
        .pick_file(move |path| {
            let _ = tx.send(path.map(|p| p.to_string()));
        });
    match rx.await {
        Ok(Some(path)) => Ok(Some(path)),
        Ok(None) => Ok(None), // user cancelled the dialog
        Err(_) => Err(CommandError::Io("dialog closed unexpectedly".into())),
    }
}

/// The Save / Save As / Share dialog: returns the chosen path, or None when
/// the user cancels. The page names the file and the extension; the dialog
/// only offers that one kind, so a package can't be saved as `notes.md` by
/// accident.
#[tauri::command]
pub async fn save_file_dialog(
    app: tauri::AppHandle,
    default_name: Option<String>,
    extension: Option<String>,
    description: Option<String>,
    start_dir: Option<String>,
    more_types: Option<Vec<SaveFileType>>,
    title: Option<String>,
) -> Result<Option<String>, CommandError> {
    let (tx, rx) = tokio::sync::oneshot::channel();
    let title = title.filter(|t| !t.trim().is_empty()).unwrap_or_else(|| "Save".into());
    let mut dialog = app.dialog().file().set_title(title);
    if let Some(name) = default_name {
        dialog = dialog.set_file_name(name);
    }
    if let Some(dir) = start_dir {
        if !dir.is_empty() {
            dialog = dialog.set_directory(dir);
        }
    }
    if let Some(ext) = extension {
        let ext = ext.trim_start_matches('.').to_ascii_lowercase();
        if !ext.is_empty() {
            let description = description.unwrap_or_else(|| ext.clone());
            dialog = dialog.add_filter(&description, &[&ext]);
        }
    }
    // Further file types the user can pick in the dialog (Save As offers a
    // .remd package beside Markdown). The caller tells them apart by the
    // returned path's extension.
    for t in more_types.unwrap_or_default().into_iter().take(8) {
        let ext = t.extension.trim_start_matches('.').to_ascii_lowercase();
        if ext.is_empty() || !ext.chars().all(|c| c.is_ascii_alphanumeric()) {
            continue;
        }
        let description = if t.description.trim().is_empty() { ext.clone() } else { t.description };
        dialog = dialog.add_filter(&description, &[&ext]);
    }
    dialog.save_file(move |path| {
        let _ = tx.send(path.map(|p| p.to_string()));
    });
    match rx.await {
        Ok(path) => Ok(path),
        Err(_) => Err(CommandError::Io("dialog closed unexpectedly".into())),
    }
}

#[derive(serde::Deserialize)]
pub struct SaveFileType {
    pub extension: String,
    pub description: String,
}

/// Picks a picture to put in a document (the editor's Image button).
#[tauri::command]
pub async fn open_image_dialog(app: tauri::AppHandle, start_dir: Option<String>) -> Result<Option<String>, CommandError> {
    let (tx, rx) = tokio::sync::oneshot::channel();
    let mut dialog = app
        .dialog()
        .file()
        .set_title("Choose a picture")
        .add_filter("Pictures", &["png", "jpg", "jpeg", "gif", "webp", "svg", "bmp", "avif"]);
    if let Some(dir) = start_dir {
        dialog = dialog.set_directory(dir);
    }
    dialog.pick_file(move |path| {
        let _ = tx.send(path.map(|p| p.to_string()));
    });
    match rx.await {
        Ok(path) => Ok(path),
        Err(_) => Err(CommandError::Io("dialog closed unexpectedly".into())),
    }
}


#[tauri::command]
pub async fn read_document(path: String) -> Result<ReadDocumentResult, CommandError> {
    on_blocking_thread(move || read_document_blocking(path)).await?
}

/// Writes the annotations file and returns the sha256 of what was written.
/// With `expected` naming a version, refuses (Conflict) when the file on
/// disk is no longer it: another program (or an assistant) edited it
/// meanwhile, and its version must not be silently overwritten.
#[tauri::command]
pub async fn write_sidecar(
    md_path: String,
    json: String,
    expected: SidecarExpect,
) -> Result<String, CommandError> {
    on_blocking_thread(move || write_sidecar_blocking(md_path, json, expected)).await?
}


#[tauri::command]
pub async fn push_recent(
    app: tauri::AppHandle,
    path: String,
    max: Option<usize>,
) -> Result<Vec<String>, CommandError> {
    // Recent files are probed and offered again at every launch, so only a
    // document read_document would open is kept.
    document_path(&path)?;
    on_blocking_thread(move || {
        crate::recent::push(&app, path, max.unwrap_or(crate::recent::DEFAULT_MAX_RECENT))
    })
    .await?
}

#[tauri::command]
pub async fn list_recent(app: tauri::AppHandle) -> Result<Vec<String>, CommandError> {
    on_blocking_thread(move || crate::recent::list(&app)).await?
}

#[tauri::command]
pub async fn clear_recent(app: tauri::AppHandle) -> Result<(), CommandError> {
    on_blocking_thread(move || crate::recent::clear(&app)).await?
}

#[tauri::command]
pub async fn remove_recent(app: tauri::AppHandle, path: String) -> Result<Vec<String>, CommandError> {
    on_blocking_thread(move || crate::recent::remove(&app, &path)).await?
}

#[tauri::command]
pub async fn check_paths_exist(paths: Vec<String>) -> Result<Vec<bool>, CommandError> {
    on_blocking_thread(move || check_paths_exist_blocking(paths)).await
}

fn check_paths_exist_blocking(paths: Vec<String>) -> Vec<bool> {
    // Only documents are ever asked about; anything else reads as missing,
    // as does a path read_document would refuse (a pipe, a link elsewhere).
    paths
        .iter()
        .map(|p| document_path(p).is_ok_and(|p| check_readable(&p, is_document_path).is_ok()))
        .collect()
}

/// What reopening a saved tab would find. The frontend puts saved tabs in
/// the tab bar before any is read; this tells it which to leave out first:
/// files that are gone (quietly, like check_paths_exist) and files that are
/// there but that read_document would refuse (with its error, to say so).
#[derive(Debug, Serialize)]
pub enum SavedTabCheck {
    Missing,
    Readable,
    Unreadable(CommandError),
}

#[tauri::command]
pub async fn check_saved_tabs(paths: Vec<String>) -> Result<Vec<SavedTabCheck>, CommandError> {
    // Each file on its own worker: they're all read at once rather than
    // one after another.
    let checks: Vec<_> = paths
        .into_iter()
        .map(|p| tauri::async_runtime::spawn_blocking(move || check_saved_tab_blocking(&p)))
        .collect();
    let mut out = Vec::with_capacity(checks.len());
    for check in checks {
        out.push(check.await.map_err(|e| CommandError::Io(e.to_string()))?);
    }
    Ok(out)
}

fn check_saved_tab_blocking(path: &str) -> SavedTabCheck {
    let Ok(md_path) = document_path(path) else { return SavedTabCheck::Missing };
    if check_readable(&md_path, is_document_path).is_err() {
        return SavedTabCheck::Missing;
    }
    // Opened, not read: this runs before the document the user double-clicked
    // is read, so reading every saved tab here would hold it up by their
    // size. A saved tab was read fine last time; one that has since stopped
    // being text says so when its tab is read. (Its annotations file is
    // looked at then too.)
    let opened = open_to_read(&md_path).and_then(|f| f.metadata());
    match opened {
        Ok(meta) if !meta.is_file() => {
            SavedTabCheck::Unreadable(CommandError::Io("it isn't an ordinary file".into()))
        }
        Ok(meta) if meta.len() > DOCUMENT_LIMIT => {
            SavedTabCheck::Unreadable(CommandError::Io("the file is too large (over 50 MB)".into()))
        }
        Ok(_) => SavedTabCheck::Readable,
        Err(e) => SavedTabCheck::Unreadable(e.into()),
    }
}

#[tauri::command]
pub async fn load_settings(app: tauri::AppHandle) -> Result<Option<String>, CommandError> {
    on_blocking_thread(move || crate::settings::load_json(&app)).await?
}

#[tauri::command]
pub async fn save_settings(app: tauri::AppHandle, json: String) -> Result<(), CommandError> {
    on_blocking_thread(move || crate::settings::save_json(&app, &json)).await?
}

#[tauri::command]
pub async fn load_session(app: tauri::AppHandle) -> Result<Option<String>, CommandError> {
    on_blocking_thread(move || crate::session_file::load_json(&app)).await?
}

#[tauri::command]
pub async fn save_session(app: tauri::AppHandle, json: String) -> Result<(), CommandError> {
    on_blocking_thread(move || crate::session_file::save_json(&app, &json)).await?
}

#[tauri::command]
pub async fn load_reading_progress(app: tauri::AppHandle) -> Result<Option<String>, CommandError> {
    on_blocking_thread(move || crate::reading_progress::load_json(&app)).await?
}

#[tauri::command]
pub async fn save_reading_progress(app: tauri::AppHandle, json: String) -> Result<(), CommandError> {
    on_blocking_thread(move || crate::reading_progress::save_json(&app, &json)).await?
}

#[tauri::command]
pub async fn ensure_welcome_doc(app: tauri::AppHandle) -> Result<String, CommandError> {
    on_blocking_thread(move || {
        let p = crate::welcome::ensure(&app)?;
        Ok(p.to_string_lossy().into_owned())
    })
    .await?
}

/// Moves a sidecar that couldn't be loaded aside, and returns where to.
/// None when there is no sidecar any more (the user moved or deleted it):
/// there's nothing left to protect, so that isn't an error.
#[tauri::command]
pub async fn backup_corrupt_sidecar(md_path: String) -> Result<Option<String>, CommandError> {
    on_blocking_thread(move || backup_corrupt_sidecar_blocking(md_path)).await?
}

fn backup_corrupt_sidecar_blocking(md_path: String) -> Result<Option<String>, CommandError> {
    set_aside_blocking(md_path, "corrupt")
}

/// Moves the annotations file aside as `<name>.<suffix>-<time>`, returning
/// where it went (None: there was none any more).
fn set_aside_blocking(md_path: String, suffix: &str) -> Result<Option<String>, CommandError> {
    let md = document_path(&md_path)?;
    let sc = sidecar_path_for(&md);
    let timestamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let mut backup = sc.clone();
    let backup_name = format!(
        "{}.{}-{}",
        sc.file_name().and_then(|n| n.to_str()).unwrap_or("sidecar.json"),
        suffix,
        timestamp
    );
    backup.set_file_name(backup_name);
    match fs::rename(&sc, &backup) {
        Ok(()) => Ok(Some(backup.to_string_lossy().into_owned())),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e.into()),
    }
}

/// Sets the annotations file aside before this tab's version is written over
/// it, after a conflict: the other program's version is kept, never lost.
#[tauri::command]
pub async fn set_aside_sidecar(md_path: String) -> Result<Option<String>, CommandError> {
    on_blocking_thread(move || set_aside_blocking(md_path, "theirs")).await?
}

/// Writes edit-mode markdown and returns the sha256 of what was written.
/// With `expected_sha256`, refuses (Conflict) when the file on disk has
/// changed since the editor last read or wrote it, so another program's
/// edits are never silently overwritten. A file that has disappeared is
/// simply recreated — the user's text is the only copy left.
#[tauri::command]
pub async fn write_document(
    path: String,
    markdown: String,
    expected_sha256: Option<String>,
) -> Result<String, CommandError> {
    on_blocking_thread(move || write_document_blocking(path, markdown, expected_sha256)).await?
}

fn write_document_blocking(
    path: String,
    markdown: String,
    expected_sha256: Option<String>,
) -> Result<String, CommandError> {
    let p = document_path(&path)?;
    if let Some(expected) = expected_sha256 {
        // Hashed as it streams in, so checking a large file costs no memory.
        // Not opening anything but an ordinary file keeps a FIFO from
        // blocking forever (the rename below would fail on a folder anyway).
        if let Ok(meta) = fs::metadata(&p) {
            if !meta.is_file() {
                return Err(CommandError::Io("it isn't an ordinary file".into()));
            }
            if let Ok(disk) = open_to_read(&p).and_then(sha256_of_reader) {
                if disk != expected {
                    return Err(CommandError::Conflict(disk));
                }
            }
        }
    }
    remarkdown::sidecar::atomic_write_user_file(&p, markdown.as_bytes())?;
    Ok(sha256_hex(markdown.as_bytes()))
}

// �� Version history ����������������─────────────────────────────────────────
// The storage is the shared core (src-tauri/src/history.rs); these are the
// Tauri wrappers. The app records a version after a successful write, and
// reads the timeline for the panel. Nothing here changes the document except
// restore_version, which is the explicit "go back" action.

#[tauri::command]
pub async fn list_versions(path: String) -> Result<Vec<remarkdown::history::Version>, CommandError> {
    on_blocking_thread(move || remarkdown::history::list_versions_blocking(path)).await?
}

#[tauri::command]
pub async fn read_version(
    path: String,
    id: String,
) -> Result<remarkdown::history::VersionContent, CommandError> {
    on_blocking_thread(move || remarkdown::history::read_version_blocking(path, id)).await?
}

#[tauri::command]
pub async fn record_version(
    path: String,
    markdown: String,
    source: String,
    label: Option<String>,
) -> Result<remarkdown::history::Version, CommandError> {
    on_blocking_thread(move || {
        remarkdown::history::record_version_blocking(path, markdown, source, label)
    })
    .await?
}

#[tauri::command]
pub async fn set_version_pinned(
    path: String,
    id: String,
    pinned: bool,
) -> Result<remarkdown::history::Version, CommandError> {
    on_blocking_thread(move || remarkdown::history::set_version_pinned_blocking(path, id, pinned))
        .await?
}

#[tauri::command]
pub async fn diff_versions(path: String, from: String, to: String) -> Result<String, CommandError> {
    on_blocking_thread(move || remarkdown::history::diff_versions_blocking(path, from, to)).await?
}

#[tauri::command]
pub async fn restore_version(
    path: String,
    id: String,
) -> Result<remarkdown::history::Version, CommandError> {
    on_blocking_thread(move || remarkdown::history::restore_version_blocking(path, id)).await?
}

// ── .remd packages ──────────────────────────────────────────────────────────

#[tauri::command]
pub async fn export_package(
    doc_path: String,
    dest_path: String,
) -> Result<remarkdown::bundle::ExportResult, CommandError> {
    on_blocking_thread(move || remarkdown::bundle::export_package_blocking(doc_path, dest_path)).await?
}

/// Unpacks a `.remd` package and returns the main document's path.
/// `mode`: "beside" (next to the package), "folder" (inside `folder`), or
/// "cache" (in the app's data folder, reused when already unpacked).
#[tauri::command]
pub async fn unpack_package(
    app: tauri::AppHandle,
    package_path: String,
    mode: String,
    folder: Option<String>,
) -> Result<remarkdown::bundle::ImportResult, CommandError> {
    use tauri::Manager;
    let cache_root = if mode == "cache" {
        Some(
            app.path()
                .app_data_dir()
                .map_err(|e| CommandError::Io(format!("no app_data_dir: {e}")))?
                .join("packages")
                .to_string_lossy()
                .into_owned(),
        )
    } else {
        None
    };
    on_blocking_thread(move || {
        remarkdown::bundle::unpack_package_blocking(package_path, mode, folder, cache_root)
    })
    .await?
}

/// Where a New Document lives until the user picks a path for it: a plain
/// file in the app's own data folder (`drafts/Untitled-N.md`). Autosave
/// writes there, so an unnamed document can never overwrite one of the
/// user's files; Save As writes the chosen file and moves the tab to it.
#[tauri::command]
pub async fn new_draft_path(app: tauri::AppHandle) -> Result<String, CommandError> {
    let dir = drafts_dir(&app)?;
    on_blocking_thread(move || new_draft_blocking(&dir)).await?
}

fn drafts_dir(app: &tauri::AppHandle) -> Result<PathBuf, CommandError> {
    use tauri::Manager;
    Ok(app
        .path()
        .app_data_dir()
        .map_err(|e| CommandError::Io(format!("no app_data_dir: {e}")))?
        .join("drafts"))
}

/// Creates the draft file (empty) and returns its path. `create_new` makes
/// taking a name atomic, and never opens an existing file, link or folder:
/// the document opens straight away, and read_document refuses a missing one.
fn new_draft_blocking(dir: &Path) -> Result<String, CommandError> {
    fs::create_dir_all(dir)?;
    for n in 1..=10_000 {
        let name = if n == 1 { "Untitled.md".to_string() } else { format!("Untitled {n}.md") };
        let path = dir.join(name);
        match fs::OpenOptions::new().write(true).create_new(true).open(&path) {
            Ok(_) => return Ok(path.to_string_lossy().into_owned()),
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(e) => return Err(e.into()),
        }
    }
    Err(CommandError::Io("too many drafts in the drafts folder".into()))
}

/// The drafts a previous run left behind with something in them, newest
/// first, so they can be reopened (a crash, or a draft closed unsaved).
/// Empty ones are removed on the way: they hold nothing to recover.
#[tauri::command]
pub async fn list_drafts(app: tauri::AppHandle) -> Result<Vec<String>, CommandError> {
    let dir = drafts_dir(&app)?;
    on_blocking_thread(move || list_drafts_blocking(&dir)).await?
}

fn list_drafts_blocking(dir: &Path) -> Result<Vec<String>, CommandError> {
    let entries = match fs::read_dir(dir) {
        Ok(e) => e,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(e) => return Err(e.into()),
    };
    let mut found: Vec<(std::time::SystemTime, PathBuf)> = Vec::new();
    for entry in entries.flatten() {
        let path = entry.path();
        // Only plain .md files the app made: never a link or a folder.
        let Ok(meta) = fs::symlink_metadata(&path) else { continue };
        if !meta.file_type().is_file() || !is_document_path(&path) {
            continue;
        }
        let blank = meta.len() == 0
            || (meta.len() <= 4096
                && fs::read(&path).map(|b| b.iter().all(u8::is_ascii_whitespace)).unwrap_or(false));
        if blank && fs::symlink_metadata(sidecar_path_for(&path)).is_err() {
            let _ = fs::remove_file(&path);
            continue;
        }
        let modified = meta.modified().unwrap_or(std::time::UNIX_EPOCH);
        found.push((modified, path));
    }
    found.sort_by_key(|(modified, _)| std::cmp::Reverse(*modified));
    Ok(found.into_iter().map(|(_, p)| p.to_string_lossy().into_owned()).collect())
}

/// Removes a draft (and its annotations file) once it is no longer needed:
/// saved under a name the user chose, or closed while still empty. Refuses
/// anything that is not a plain .md file directly in the drafts folder, so
/// this can never delete one of the user's own documents.
#[tauri::command]
pub async fn discard_draft(app: tauri::AppHandle, path: String) -> Result<(), CommandError> {
    let dir = drafts_dir(&app)?;
    on_blocking_thread(move || discard_draft_blocking(&dir, Path::new(&path))).await?
}

fn discard_draft_blocking(dir: &Path, path: &Path) -> Result<(), CommandError> {
    let meta = match fs::symlink_metadata(path) {
        Ok(m) => m,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        Err(e) => return Err(e.into()),
    };
    let inside = match (path.parent().map(fs::canonicalize), fs::canonicalize(dir)) {
        (Some(Ok(parent)), Ok(dir)) => parent == dir,
        _ => false,
    };
    if !inside || !meta.file_type().is_file() || !is_document_path(path) {
        return Err(CommandError::Io(format!("{} is not a draft", path.display())));
    }
    fs::remove_file(path)?;
    let sidecar = sidecar_path_for(path);
    if fs::symlink_metadata(&sidecar).map(|m| m.file_type().is_file()).unwrap_or(false) {
        let _ = fs::remove_file(sidecar);
    }
    Ok(())
}

#[tauri::command]
pub async fn open_package_dialog(app: tauri::AppHandle) -> Result<Option<String>, CommandError> {
    let (tx, rx) = tokio::sync::oneshot::channel();
    app.dialog()
        .file()
        .set_title("Open a package")
        .add_filter("remarkdown package", &[remarkdown::doc_paths::PACKAGE_EXT])
        .pick_file(move |path| {
            let _ = tx.send(path.map(|p| p.to_string()));
        });
    match rx.await {
        Ok(path) => Ok(path),
        Err(_) => Err(CommandError::Io("dialog closed unexpectedly".into())),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    #[test]
    fn file_commands_leave_the_async_runtime_its_workers() {
        // One more stuck read than the runtime has workers. Each waits for
        // all the others to have started, which they only can if none of
        // them is holding a worker.
        let stuck = std::thread::available_parallelism().map_or(1, |n| n.get()) + 1;
        let all_started = std::sync::Arc::new(std::sync::Barrier::new(stuck));
        let (done, finished) = std::sync::mpsc::channel();
        for _ in 0..stuck {
            let all_started = all_started.clone();
            let done = done.clone();
            tauri::async_runtime::spawn(async move {
                let _ = on_blocking_thread(move || {
                    all_started.wait();
                })
                .await;
                let _ = done.send(());
            });
        }
        for _ in 0..stuck {
            finished
                .recv_timeout(std::time::Duration::from_secs(10))
                .expect("a read waited for a worker another read was holding");
        }
    }

    #[test]
    fn read_document_returns_markdown_and_sha() {
        let dir = tempdir().unwrap();
        let md = dir.path().join("a.md");
        fs::write(&md, b"# Hello\n").unwrap();

        let result = read_document_blocking(md.to_string_lossy().into_owned()).unwrap();
        assert_eq!(result.markdown, "# Hello\n");
        assert_eq!(result.bytes, 8);
        assert_eq!(result.sidecar_raw, None);
        assert_eq!(result.sha256.len(), 64);
    }

    #[test]
    fn read_document_returns_sidecar_if_present() {
        let dir = tempdir().unwrap();
        let md = dir.path().join("a.md");
        let sc = dir.path().join("a.md.remarkdown.json");
        fs::write(&md, b"# Hello\n").unwrap();
        fs::write(&sc, b"{\"x\":1}").unwrap();

        let result = read_document_blocking(md.to_string_lossy().into_owned()).unwrap();
        assert_eq!(result.sidecar_raw.as_deref(), Some("{\"x\":1}"));
    }

    #[test]
    fn read_document_rejects_non_utf8() {
        let dir = tempdir().unwrap();
        let md = dir.path().join("a.md");
        fs::write(&md, [0xff, 0xfe, 0xfd]).unwrap();

        let result = read_document_blocking(md.to_string_lossy().into_owned());
        assert!(matches!(result, Err(CommandError::NotUtf8)));
    }

    #[test]
    fn read_document_refuses_a_folder() {
        let dir = tempdir().unwrap();
        let folder = dir.path().join("notes.md");
        fs::create_dir(&folder).unwrap();

        let result = read_document_blocking(folder.to_string_lossy().into_owned());
        // check_readable refuses it before read_capped would.
        assert!(matches!(result, Err(CommandError::Io(ref m)) if m.contains("not a file")));
    }

    #[test]
    fn read_document_refuses_a_document_over_the_limit() {
        let dir = tempdir().unwrap();
        let md = dir.path().join("huge.md");
        fs::File::create(&md).unwrap().set_len(DOCUMENT_LIMIT + 1).unwrap();

        let result = read_document_blocking(md.to_string_lossy().into_owned());
        assert!(matches!(result, Err(CommandError::Io(ref m)) if m.contains("too large")));
    }

    #[test]
    fn read_document_skips_a_sidecar_that_is_a_folder() {
        let dir = tempdir().unwrap();
        let md = dir.path().join("a.md");
        fs::write(&md, b"# Hello\n").unwrap();
        fs::create_dir(dir.path().join("a.md.remarkdown.json")).unwrap();

        let result = read_document_blocking(md.to_string_lossy().into_owned()).unwrap();
        assert_eq!(result.markdown, "# Hello\n");
        assert_eq!(result.sidecar_raw, None);
        assert!(result.sidecar_unreadable);
    }

    #[test]
    fn read_document_skips_a_sidecar_over_the_limit() {
        let dir = tempdir().unwrap();
        let md = dir.path().join("a.md");
        fs::write(&md, b"# Hello\n").unwrap();
        let sc = dir.path().join("a.md.remarkdown.json");
        fs::File::create(&sc).unwrap().set_len(SIDECAR_LIMIT + 1).unwrap();

        let result = read_document_blocking(md.to_string_lossy().into_owned()).unwrap();
        assert_eq!(result.sidecar_raw, None);
        assert!(result.sidecar_unreadable);
    }

    #[test]
    fn read_document_opens_with_a_sidecar_that_is_not_text() {
        // A sidecar is someone else's file as often as the document is; a
        // broken one must not keep the document from opening.
        let dir = tempdir().unwrap();
        let md = dir.path().join("a.md");
        fs::write(&md, b"# Hello\n").unwrap();
        fs::write(dir.path().join("a.md.remarkdown.json"), [0xff, 0xfe, 0x00]).unwrap();

        let result = read_document_blocking(md.to_string_lossy().into_owned()).unwrap();
        assert_eq!(result.markdown, "# Hello\n");
        assert_eq!(result.sidecar_raw, None);
        assert!(result.sidecar_unreadable);
    }

    // A sidecar that can't be read right now may be fine a moment later, so
    // it isn't treated as broken (which would set it aside on the next
    // save): the document fails to open with the error, as it always has.
    #[cfg(unix)]
    #[test]
    fn read_document_fails_on_a_sidecar_it_may_not_read() {
        use std::os::unix::fs::PermissionsExt;
        let dir = tempdir().unwrap();
        let md = dir.path().join("a.md");
        fs::write(&md, b"# Hello\n").unwrap();
        let sc = dir.path().join("a.md.remarkdown.json");
        fs::write(&sc, b"{}").unwrap();
        fs::set_permissions(&sc, fs::Permissions::from_mode(0o000)).unwrap();
        if fs::read(&sc).is_ok() {
            return; // running as root: nothing is unreadable
        }

        let result = read_document_blocking(md.to_string_lossy().into_owned());
        assert!(matches!(result, Err(CommandError::Io(_))));
    }

    #[cfg(windows)]
    #[test]
    fn read_document_fails_while_another_program_has_the_sidecar_locked() {
        // What antivirus or a sync client does for a moment.
        use std::os::windows::fs::OpenOptionsExt;
        let dir = tempdir().unwrap();
        let md = dir.path().join("a.md");
        fs::write(&md, b"# Hello\n").unwrap();
        let sc = dir.path().join("a.md.remarkdown.json");
        fs::write(&sc, b"{}").unwrap();
        let lock = fs::OpenOptions::new().read(true).share_mode(0).open(&sc).unwrap();

        let result = read_document_blocking(md.to_string_lossy().into_owned());
        assert!(matches!(result, Err(CommandError::Io(_))));
        drop(lock);
        assert_eq!(fs::read(&sc).unwrap(), b"{}");
    }

    #[test]
    fn a_normal_sidecar_is_not_flagged_unreadable() {
        let dir = tempdir().unwrap();
        let md = dir.path().join("a.md");
        fs::write(&md, b"# Hello\n").unwrap();

        let result = read_document_blocking(md.to_string_lossy().into_owned()).unwrap();
        assert!(!result.sidecar_unreadable);
    }

    #[test]
    fn read_capped_reads_up_to_the_limit_and_refuses_one_byte_more() {
        let dir = tempdir().unwrap();
        let f = dir.path().join("f");
        fs::write(&f, b"12345").unwrap();
        assert_eq!(read_capped(&f, 5).unwrap(), b"12345");
        assert!(matches!(read_capped(&f, 4), Err(ReadRefused::TooLarge)));
    }

    #[cfg(unix)]
    #[test]
    fn read_document_skips_a_sidecar_that_is_a_fifo() {
        // Reading a FIFO waits forever for a writer; it must never be opened.
        let dir = tempdir().unwrap();
        let md = dir.path().join("a.md");
        fs::write(&md, b"# Hello\n").unwrap();
        let sc = dir.path().join("a.md.remarkdown.json");
        let status = std::process::Command::new("mkfifo").arg(&sc).status().unwrap();
        assert!(status.success());

        let result = read_document_blocking(md.to_string_lossy().into_owned()).unwrap();
        assert_eq!(result.sidecar_raw, None);
        assert!(result.sidecar_unreadable);
    }

    // read_capped looks at the path before opening it, but a local process
    // can swap a FIFO in between; the open itself mustn't wait for a writer.
    #[cfg(unix)]
    #[test]
    fn open_to_read_does_not_wait_for_a_fifo_writer() {
        let dir = tempdir().unwrap();
        let fifo = dir.path().join("f");
        let status = std::process::Command::new("mkfifo").arg(&fifo).status().unwrap();
        assert!(status.success());

        let (tx, rx) = std::sync::mpsc::channel();
        std::thread::spawn(move || {
            let _ = tx.send(open_to_read(&fifo).and_then(|f| f.metadata()).map(|m| m.is_file()));
        });
        let opened = rx
            .recv_timeout(std::time::Duration::from_secs(5))
            .expect("opening the FIFO waited for a writer");
        assert!(!opened.unwrap());
    }

    #[test]
    fn open_to_read_reads_an_ordinary_file() {
        use std::io::Read;
        let dir = tempdir().unwrap();
        let f = dir.path().join("f");
        fs::write(&f, b"hello").unwrap();
        let mut text = String::new();
        open_to_read(&f).unwrap().read_to_string(&mut text).unwrap();
        assert_eq!(text, "hello");
    }

    // A sidecar is read with no click, and a cloned repo keeps its links:
    // one to a share would sign in to that host the moment it was followed.
    #[cfg(windows)]
    #[test]
    fn read_document_does_not_follow_a_sidecar_linked_to_a_share() {
        let dir = tempdir().unwrap();
        let md = dir.path().join("notes.md");
        fs::write(&md, b"# Hello\n").unwrap();
        // .invalid never resolves, so a test that did follow it stays offline.
        let share = Path::new(r"\\attacker.invalid\s\x.md.remarkdown.json");
        if std::os::windows::fs::symlink_file(share, dir.path().join("notes.md.remarkdown.json")).is_err() {
            return; // no right to make links here (Windows without Developer Mode)
        }
        let result = read_document_blocking(md.to_string_lossy().into_owned()).unwrap();
        assert_eq!(result.sidecar_raw, None);
        assert!(result.sidecar_unreadable);
    }

    #[cfg(unix)]
    #[test]
    fn read_document_does_not_follow_a_sidecar_linked_into_net() {
        let dir = tempdir().unwrap();
        let md = dir.path().join("notes.md");
        fs::write(&md, b"# Hello\n").unwrap();
        let mount = "/net/attacker.invalid/x.md.remarkdown.json";
        std::os::unix::fs::symlink(mount, dir.path().join("notes.md.remarkdown.json")).unwrap();
        let result = read_document_blocking(md.to_string_lossy().into_owned()).unwrap();
        assert_eq!(result.sidecar_raw, None);
        assert!(result.sidecar_unreadable);
    }

    #[cfg(unix)]
    #[test]
    fn read_document_skips_a_sidecar_linked_to_a_device() {
        let dir = tempdir().unwrap();
        let md = dir.path().join("a.md");
        fs::write(&md, b"# Hello\n").unwrap();
        std::os::unix::fs::symlink("/dev/zero", dir.path().join("a.md.remarkdown.json")).unwrap();

        let result = read_document_blocking(md.to_string_lossy().into_owned()).unwrap();
        assert!(result.sidecar_unreadable);
    }

    #[cfg(unix)]
    #[test]
    fn write_document_refuses_to_check_a_fifo() {
        let dir = tempdir().unwrap();
        let path = dir.path().join("n.md");
        let status = std::process::Command::new("mkfifo").arg(&path).status().unwrap();
        assert!(status.success());

        let p = path.to_string_lossy().into_owned();
        let result = write_document_blocking(p, "mine".into(), Some(sha_of(b"old")));
        assert!(matches!(result, Err(CommandError::Io(_))));
    }

    #[test]
    fn check_paths_exist_returns_per_path_flags() {
        let dir = tempdir().unwrap();
        let real = dir.path().join("real.md");
        fs::write(&real, b"x").unwrap();
        let fake = dir.path().join("fake.md");
        let result = check_paths_exist_blocking(vec![
            real.to_string_lossy().into_owned(),
            fake.to_string_lossy().into_owned(),
        ]);
        assert_eq!(result, vec![true, false]);
    }

    // Restoring the last session: a saved tab whose file is gone is skipped
    // quietly; one that is there but can't be read reports read_document's
    // error, so it can be said and the tab left out.
    #[test]
    fn check_saved_tab_tells_missing_readable_and_unreadable_apart() {
        let dir = tempdir().unwrap();
        let ok = dir.path().join("ok.md");
        fs::write(&ok, b"# fine
").unwrap();
        let latin1 = dir.path().join("latin1.md");
        fs::write(&latin1, [b'c', b'a', b'f', 0xe9]).unwrap();
        let huge = dir.path().join("huge.md");
        fs::File::create(&huge).unwrap().set_len(DOCUMENT_LIMIT + 1).unwrap();
        let gone = dir.path().join("gone.md");
        let other = dir.path().join("picture.png");
        fs::write(&other, b"x").unwrap();
        let at = |p: &std::path::Path| check_saved_tab_blocking(&p.to_string_lossy());

        assert!(matches!(at(&ok), SavedTabCheck::Readable));
        // Not read, only opened (it would hold up the launched document):
        // that it isn't text is found when its tab is read.
        assert!(matches!(at(&latin1), SavedTabCheck::Readable));
        assert!(matches!(at(&huge), SavedTabCheck::Unreadable(CommandError::Io(ref m)) if m.contains("too large")));
        assert!(matches!(at(&gone), SavedTabCheck::Missing));
        assert!(matches!(at(&other), SavedTabCheck::Missing));
    }

    #[test]
    fn check_saved_tab_answers_as_the_frontend_expects() {
        assert_eq!(serde_json::to_string(&SavedTabCheck::Missing).unwrap(), "\"Missing\"");
        assert_eq!(serde_json::to_string(&SavedTabCheck::Readable).unwrap(), "\"Readable\"");
        assert_eq!(
            serde_json::to_string(&SavedTabCheck::Unreadable(CommandError::NotUtf8)).unwrap(),
            "{\"Unreadable\":\"NotUtf8\"}"
        );
    }

    #[test]
    fn backup_corrupt_sidecar_renames_the_file() {
        let dir = tempdir().unwrap();
        let md = dir.path().join("a.md");
        let sc = dir.path().join("a.md.remarkdown.json");
        fs::write(&md, b"# hi\n").unwrap();
        fs::write(&sc, b"{ corrupt").unwrap();

        let result = backup_corrupt_sidecar_blocking(md.to_string_lossy().into_owned()).unwrap().unwrap();
        assert!(result.contains(".corrupt-"));
        assert!(!sc.exists());
        assert!(std::path::Path::new(&result).exists());
    }

    #[test]
    fn backup_corrupt_sidecar_with_no_sidecar_left_has_nothing_to_do() {
        // The user moved the broken file away themselves: nothing to protect,
        // so saving annotations must not be held up.
        let dir = tempdir().unwrap();
        let md = dir.path().join("a.md");
        fs::write(&md, b"# hi\n").unwrap();

        let result = backup_corrupt_sidecar_blocking(md.to_string_lossy().into_owned()).unwrap();
        assert_eq!(result, None);
    }

    #[test]
    fn a_vault_lists_only_markdown_below_it() {
        let dir = tempdir().unwrap();
        fs::create_dir_all(dir.path().join("sub/deep")).unwrap();
        fs::write(dir.path().join("a.md"), b"# a\n").unwrap();
        fs::write(dir.path().join("sub/b.markdown"), b"# b\n").unwrap();
        fs::write(dir.path().join("sub/deep/c.md"), b"# c\n").unwrap();
        fs::write(dir.path().join("sub/notes.txt"), b"x").unwrap();
        fs::create_dir_all(dir.path().join(".hidden")).unwrap();
        fs::write(dir.path().join(".hidden/d.md"), b"# d\n").unwrap();
        let files: Vec<String> = vault_files(dir.path())
            .unwrap()
            .iter()
            .map(|p| rel_to(dir.path(), p))
            .collect();
        assert_eq!(files, ["a.md", "sub/b.markdown", "sub/deep/c.md"]);
    }

    #[test]
    fn a_vault_search_is_case_insensitive_and_names_the_line() {
        let dir = tempdir().unwrap();
        fs::create_dir_all(dir.path().join("sub")).unwrap();
        fs::write(dir.path().join("a.md"), b"# Title\n\nSomething HERE and there\n").unwrap();
        fs::write(dir.path().join("sub/b.md"), b"nothing here\n").unwrap();
        let hits = search_vault_blocking(dir.path(), "here", None, || true).unwrap();
        assert_eq!(hits.len(), 2);
        assert_eq!((hits[0].rel.as_str(), hits[0].line), ("a.md", 3));
        assert_eq!(hits[0].text, "Something HERE and there");
        assert_eq!((hits[1].rel.as_str(), hits[1].line), ("sub/b.md", 1));
        // An empty query finds nothing (it would find all of it).
        assert!(search_vault_blocking(dir.path(), "  ", None, || true).unwrap().is_empty());
        // path: narrows before the result cap.
        let sub = search_vault_blocking(dir.path(), "here", Some("SUB"), || true).unwrap();
        assert_eq!(sub.len(), 1);
        assert_eq!(sub[0].rel, "sub/b.md");
        // A newer search (keep_going false) stops the walk.
        assert!(search_vault_blocking(dir.path(), "here", None, || false).unwrap().is_empty());
    }

    #[test]
    fn annotations_are_searched_across_the_vault() {
        let dir = tempdir().unwrap();
        fs::create_dir_all(dir.path().join("sub")).unwrap();
        fs::write(dir.path().join("a.md"), b"# a\n").unwrap();
        fs::write(
            dir.path().join("a.md.remarkdown.json"),
            br#"{"annotations":[{"id":"n1","type":"note","anchor":{"text":"the marked words","prefix":"","suffix":"","blockHint":"p:1"},"body":"a question about caching","lines":[3,4]}]}"#,
        )
        .unwrap();
        fs::write(dir.path().join("sub/b.md"), b"# b\n").unwrap();
        fs::write(
            dir.path().join("sub/b.md.remarkdown.json"),
            br#"{"annotations":[{"id":"h1","type":"highlight","anchor":{"text":"Caching is hard","prefix":"","suffix":"","blockHint":"p:1"}}]}"#,
        )
        .unwrap();
        let hits = search_annotations_blocking(dir.path(), "caching", || true).unwrap();
        let mut found: Vec<(String, String, Option<[u32; 2]>)> =
            hits.into_iter().map(|h| (h.rel, h.id, h.lines)).collect();
        found.sort();
        assert_eq!(
            found,
            [
                ("a.md".to_string(), "n1".to_string(), Some([3, 4])),
                ("sub/b.md".to_string(), "h1".to_string(), None),
            ]
        );
        // A sidecar whose document is gone is not searched.
        fs::remove_file(dir.path().join("sub/b.md")).unwrap();
        assert_eq!(search_annotations_blocking(dir.path(), "caching", || true).unwrap().len(), 1);
    }

    #[test]
    fn aliases_come_from_the_front_matter() {
        assert_eq!(
            aliases_of("---\ntitle: x\naliases:\n  - One\n  - 'Two words'\n---\nbody"),
            ["One", "Two words"]
        );
        assert_eq!(aliases_of("---\nalias: [A, B]\n---\n"), ["A", "B"]);
        assert_eq!(aliases_of("---\naliases: Solo\n---\n"), ["Solo"]);
        // No front matter, or the key outside it: none.
        assert!(aliases_of("# no front matter\naliases: x").is_empty());
        assert!(aliases_of("---\ntitle: x\n---\naliases: not-in-matter").is_empty());
        // A blank line inside the list doesn't end it; the next key does.
        assert_eq!(aliases_of("---\naliases:\n  - A\n\n  - B\ntitle: x\n---\n"), ["A", "B"]);
        // YAML corners: a byte-order mark, a comment as the value, a block
        // scalar, and commas inside quotes.
        assert_eq!(aliases_of("\u{feff}---\naliases: [A]\n---\n"), ["A"]);
        assert!(aliases_of("---\naliases: # none\n---\n").is_empty());
        assert!(aliases_of("---\naliases: |\n  text\n---\n").is_empty());
        assert_eq!(aliases_of("---\naliases: [\"a, b\", c]\n---\n"), ["a, b", "c"]);
    }

    #[test]
    fn a_daily_note_is_never_replaced() {
        let dir = tempdir().unwrap();
        let path = dir.path().join("2026-12-12.md");
        let p = path.to_string_lossy().into_owned();
        assert!(create_document_if_missing_blocking(p.clone(), "# mine\n".into()).unwrap());
        assert_eq!(fs::read_to_string(&path).unwrap(), "# mine\n");
        // One that exists (even with other words) is left exactly as it is.
        assert!(!create_document_if_missing_blocking(p, "# other\n".into()).unwrap());
        assert_eq!(fs::read_to_string(&path).unwrap(), "# mine\n");
        // Not a document: refused.
        let other = dir.path().join("x.txt");
        assert!(create_document_if_missing_blocking(other.to_string_lossy().into_owned(), "x".into()).is_err());
    }

    #[test]
    fn the_vaults_links_resolve_by_name_path_and_alias() {
        let dir = tempdir().unwrap();
        fs::create_dir_all(dir.path().join("sub")).unwrap();
        fs::write(dir.path().join("A.md"), b"# A\n\n[[B]] and [[sub/C]] and [[Alias of D]] and [[missing]]\n").unwrap();
        fs::write(dir.path().join("B.md"), b"# B\n\n![[A]]\n").unwrap();
        fs::write(dir.path().join("sub/C.md"), b"# C\n").unwrap();
        fs::write(dir.path().join("D.md"), b"---\naliases: [Alias of D]\n---\n# D\n").unwrap();
        let pairs: Vec<(String, String)> = vault_links_blocking(dir.path(), || true)
            .unwrap()
            .iter()
            .map(|l| {
                let name = |p: &str| p.rsplit(['\\', '/']).next().unwrap_or(p).to_string();
                (name(&l.from), name(&l.to))
            })
            .collect();
        // By full path: B, D, sub/C. Unresolved targets are left out.
        assert_eq!(
            pairs,
            [
                ("A.md".to_string(), "B.md".to_string()),
                ("A.md".to_string(), "D.md".to_string()),
                ("A.md".to_string(), "C.md".to_string()),
                ("B.md".to_string(), "A.md".to_string()),
            ]
        );
    }

    #[test]
    fn a_link_name_two_notes_claim_is_left_out_but_the_same_folders_one_is_not() {
        let dir = tempdir().unwrap();
        fs::create_dir_all(dir.path().join("a")).unwrap();
        fs::create_dir_all(dir.path().join("b")).unwrap();
        fs::write(dir.path().join("a/Index.md"), b"# a\n").unwrap();
        fs::write(dir.path().join("b/Index.md"), b"# b\n").unwrap();
        fs::write(dir.path().join("From.md"), b"[[Index]]\n").unwrap();
        // Two notes could be meant: no edge rather than a coin flip.
        assert!(vault_links_blocking(dir.path(), || true).unwrap().is_empty());
        // From inside a/, that folder's Index is the one.
        fs::write(dir.path().join("a/Near.md"), b"[[Index]]\n").unwrap();
        let links = vault_links_blocking(dir.path(), || true).unwrap();
        assert_eq!(links.len(), 1);
        assert!(links[0].from.ends_with("Near.md"), "{}", links[0].from);
        assert!(links[0].to.ends_with("Index.md"), "{}", links[0].to);
    }

    #[test]
    fn link_syntax_corners_do_not_hang_or_double() {
        let dir = tempdir().unwrap();
        fs::write(dir.path().join("A.md"), b"[[B|label]] [[B#Section]] [[A]] [[unclosed\n").unwrap();
        fs::write(dir.path().join("B.md"), b"# B\n").unwrap();
        let links = vault_links_blocking(dir.path(), || true).unwrap();
        let pairs: Vec<(String, String)> = links
            .iter()
            .map(|l| {
                let name = |p: &str| p.rsplit(['\\', '/']).next().unwrap_or(p).to_string();
                (name(&l.from), name(&l.to))
            })
            .collect();
        // B twice (label and section) is one edge; the self-link is dropped;
        // the unclosed one is not a link.
        assert_eq!(pairs, [("A.md".to_string(), "B.md".to_string())]);
    }

    #[test]
    fn a_vault_root_is_checked_before_it_is_looked_at() {
        let dir = tempdir().unwrap();
        assert!(check_vault_root(&dir.path().to_string_lossy()).is_ok());
        let file = dir.path().join("a.md");
        fs::write(&file, b"x").unwrap();
        assert!(check_vault_root(&file.to_string_lossy()).is_err()); // not a folder
        assert!(check_vault_root("relative/folder").is_err());
        #[cfg(windows)]
        assert!(check_vault_root(r"\\attacker.invalid\share").is_err());
        #[cfg(unix)]
        assert!(check_vault_root("/net/attacker.invalid/x").is_err());
    }

    // A folder that is really another machine's (a link into /net) is
    // refused before it is looked at.
    #[cfg(unix)]
    #[test]
    fn a_vault_root_linking_into_net_is_refused() {
        let dir = tempdir().unwrap();
        let link = dir.path().join("vault");
        std::os::unix::fs::symlink("/net/attacker.invalid/export", &link).unwrap();
        assert!(check_vault_root(&link.to_string_lossy()).is_err());
    }

    #[test]
    fn a_big_note_is_read_up_to_the_limit() {
        let dir = tempdir().unwrap();
        let big = dir.path().join("big.md");
        fs::write(&big, vec![b'a'; (VAULT_READ_LIMIT + 10) as usize]).unwrap();
        let got = read_prefix(&big, VAULT_READ_LIMIT).unwrap();
        assert_eq!(got.len() as u64, VAULT_READ_LIMIT);
    }

    #[test]
    fn tags_are_counted_in_lower_case_without_headings_or_numbers() {
        let dir = tempdir().unwrap();
        fs::write(dir.path().join("a.md"), b"# Title\n\n#idea and #Todo, #idea again\n").unwrap();
        fs::write(dir.path().join("b.md"), b"#TODO\n\nsee #123 and a#b\n").unwrap();
        let tags = vault_tags_blocking(dir.path()).unwrap();
        assert_eq!(tags[0], VaultTag { tag: "idea".into(), count: 2 });
        assert_eq!(tags[1], VaultTag { tag: "todo".into(), count: 2 });
        // `# Title` is a heading, #123 a number, a#b not at a word start.
        assert_eq!(tags.len(), 2);
    }

    #[test]
    fn a_pasted_picture_is_saved_beside_the_document() {
        use base64::Engine;
        let dir = tempdir().unwrap();
        let md = dir.path().join("notes.md");
        fs::write(&md, b"# n\n").unwrap();
        let png = base64::engine::general_purpose::STANDARD.encode(b"\x89PNG\r\n\x1a\nhi");
        let saved = save_pasted_image_blocking(
            md.to_string_lossy().into_owned(),
            "pasted image.png".into(),
            png.clone(),
        )
        .unwrap();
        let saved_path = std::path::Path::new(&saved);
        assert_eq!(saved_path.parent().unwrap(), dir.path());
        assert_eq!(saved_path.file_name().unwrap(), "pasted image.png");
        assert_eq!(fs::read(&saved).unwrap(), b"\x89PNG\r\n\x1a\nhi");
        // The same name again gets a new one; nothing is overwritten.
        let again = save_pasted_image_blocking(md.to_string_lossy().into_owned(), "pasted image.png".into(), png).unwrap();
        assert_ne!(again, saved);
        assert!(again.ends_with("pasted image-1.png"));
    }

    #[test]
    fn only_pictures_of_a_sane_size_are_pasted() {
        use base64::Engine;
        let dir = tempdir().unwrap();
        let md = dir.path().join("notes.md");
        fs::write(&md, b"# n\n").unwrap();
        let p = md.to_string_lossy().into_owned();
        let b64 = |b: &[u8]| base64::engine::general_purpose::STANDARD.encode(b);
        assert!(matches!(save_pasted_image_blocking(p.clone(), "evil.exe".into(), b64(b"MZ")), Err(CommandError::Io(_))));
        assert!(matches!(save_pasted_image_blocking(p.clone(), "a.png".into(), "not base64!!".into()), Err(CommandError::Io(_))));
        assert!(matches!(save_pasted_image_blocking(p.clone(), "a.png".into(), b64(b"")), Err(CommandError::Io(_))));
        let huge = vec![0u8; IMAGE_LIMIT + 1];
        assert!(matches!(save_pasted_image_blocking(p.clone(), "a.png".into(), b64(&huge)), Err(CommandError::Io(_))));
        // Not a document: nothing is written beside it.
        let other = dir.path().join("notes.txt");
        fs::write(&other, b"x").unwrap();
        assert!(save_pasted_image_blocking(other.to_string_lossy().into_owned(), "a.png".into(), b64(b"x")).is_err());
    }

    #[test]
    fn write_document_writes_markdown_atomically() {
        let dir = tempdir().unwrap();
        let path = dir.path().join("note.md");
        let body = "# Hello\n\nWorld.\n";
        write_document_blocking(path.to_string_lossy().into_owned(), body.to_string(), None).unwrap();
        assert_eq!(std::fs::read_to_string(&path).unwrap(), body);
    }

    fn sha_of(bytes: &[u8]) -> String {
        let mut h = Sha256::new();
        h.update(bytes);
        remarkdown::document::hex(&h.finalize())
    }

    #[test]
    fn write_document_returns_the_new_sha() {
        let dir = tempdir().unwrap();
        let path = dir.path().join("n.md");
        let sha = write_document_blocking(path.to_string_lossy().into_owned(), "abc".into(), None).unwrap();
        assert_eq!(sha, sha_of(b"abc"));
    }

    #[test]
    fn write_document_refuses_when_the_file_changed_on_disk() {
        let dir = tempdir().unwrap();
        let path = dir.path().join("n.md");
        fs::write(&path, b"theirs").unwrap();
        let p = path.to_string_lossy().into_owned();
        let err = write_document_blocking(p, "mine".into(), Some(sha_of(b"what I loaded"))).unwrap_err();
        assert!(matches!(err, CommandError::Conflict(ref disk) if *disk == sha_of(b"theirs")));
        assert_eq!(fs::read_to_string(&path).unwrap(), "theirs");
    }

    #[test]
    fn write_document_writes_when_the_disk_matches() {
        let dir = tempdir().unwrap();
        let path = dir.path().join("n.md");
        fs::write(&path, b"v1").unwrap();
        let p = path.to_string_lossy().into_owned();
        write_document_blocking(p, "v2".into(), Some(sha_of(b"v1"))).unwrap();
        assert_eq!(fs::read_to_string(&path).unwrap(), "v2");
    }

    // A script that got into the page can only reach Markdown documents
    // through the commands, never other files.
    #[test]
    fn read_document_refuses_a_file_that_is_not_markdown() {
        let dir = tempdir().unwrap();
        let secret = dir.path().join("id_rsa");
        fs::write(&secret, b"private").unwrap();
        let result = read_document_blocking(secret.to_string_lossy().into_owned());
        assert!(matches!(result, Err(CommandError::Io(ref m)) if m.contains("not a Markdown file")));
    }

    #[test]
    fn write_document_refuses_a_file_that_is_not_markdown() {
        let dir = tempdir().unwrap();
        let target = dir.path().join("autostart.bat");
        let result = write_document_blocking(target.to_string_lossy().into_owned(), "evil".into(), None);
        assert!(matches!(result, Err(CommandError::Io(_))));
        assert!(!target.exists());
    }

    #[test]
    fn sidecar_commands_refuse_a_file_that_is_not_markdown() {
        let dir = tempdir().unwrap();
        let txt = dir.path().join("notes.txt");
        let txt_sidecar = dir.path().join("notes.txt.remarkdown.json");
        fs::write(&txt_sidecar, b"{ corrupt").unwrap();
        let p = txt.to_string_lossy().into_owned();
        assert!(matches!(write_sidecar_blocking(p.clone(), "{}".into(), SidecarExpect::Any), Err(CommandError::Io(_))));
        assert_eq!(fs::read_to_string(&txt_sidecar).unwrap(), "{ corrupt");
        assert!(matches!(backup_corrupt_sidecar_blocking(p), Err(CommandError::Io(_))));
        assert!(txt_sidecar.exists());
    }

    #[test]
    fn write_sidecar_writes_next_to_a_document() {
        let dir = tempdir().unwrap();
        let md = dir.path().join("a.md");
        let sha = write_sidecar_blocking(md.to_string_lossy().into_owned(), "{\"x\":1}".into(), SidecarExpect::Any).unwrap();
        assert_eq!(fs::read_to_string(dir.path().join("a.md.remarkdown.json")).unwrap(), "{\"x\":1}");
        assert_eq!(sha, sha_of(b"{\"x\":1}"));
    }

    #[test]
    fn write_sidecar_refuses_when_the_annotations_file_changed_on_disk() {
        let dir = tempdir().unwrap();
        let md = dir.path().join("a.md");
        let sc = dir.path().join("a.md.remarkdown.json");
        fs::write(&sc, b"theirs").unwrap();
        let p = md.to_string_lossy().into_owned();
        let err = write_sidecar_blocking(p.clone(), "mine".into(), SidecarExpect::Sha(sha_of(b"what I loaded"))).unwrap_err();
        assert!(matches!(err, CommandError::Conflict(ref disk) if *disk == sha_of(b"theirs")));
        assert_eq!(fs::read_to_string(&sc).unwrap(), "theirs");
        // With the sha it actually has, the write goes through.
        let sha = write_sidecar_blocking(p, "mine".into(), SidecarExpect::Sha(sha_of(b"theirs"))).unwrap();
        assert_eq!(fs::read_to_string(&sc).unwrap(), "mine");
        assert_eq!(sha, sha_of(b"mine"));
    }

    #[test]
    fn write_sidecar_with_an_expected_sha_creates_a_missing_file() {
        let dir = tempdir().unwrap();
        let md = dir.path().join("a.md");
        write_sidecar_blocking(md.to_string_lossy().into_owned(), "{}".into(), SidecarExpect::Sha(sha_of(b"old"))).unwrap();
        assert_eq!(fs::read_to_string(dir.path().join("a.md.remarkdown.json")).unwrap(), "{}");
    }

    // The AI workflow: a tab opened with no annotations file, then an
    // assistant writes one. Saving the tab's (empty) annotations over it
    // would throw the assistant's work away.
    #[test]
    fn write_sidecar_refuses_a_file_that_appeared_since_none_was_seen() {
        let dir = tempdir().unwrap();
        let md = dir.path().join("a.md");
        let sc = dir.path().join("a.md.remarkdown.json");
        fs::write(&sc, b"theirs").unwrap();
        let p = md.to_string_lossy().into_owned();
        let err = write_sidecar_blocking(p.clone(), "mine".into(), SidecarExpect::Absent).unwrap_err();
        assert!(matches!(err, CommandError::Conflict(_)));
        assert_eq!(fs::read_to_string(&sc).unwrap(), "theirs");
        // With none there, as it saw, the write goes through.
        fs::remove_file(&sc).unwrap();
        write_sidecar_blocking(p, "mine".into(), SidecarExpect::Absent).unwrap();
        assert_eq!(fs::read_to_string(&sc).unwrap(), "mine");
    }

    // A cloned repo keeps its links, and reading one that leaves this
    // machine reaches the host (and may sign in to it): never followed.
    #[cfg(unix)]
    #[test]
    fn write_sidecar_does_not_follow_a_link_into_net() {
        let dir = tempdir().unwrap();
        let md = dir.path().join("a.md");
        let sc = dir.path().join("a.md.remarkdown.json");
        std::os::unix::fs::symlink("/net/attacker.invalid/x.json", &sc).unwrap();
        let err = write_sidecar_blocking(
            md.to_string_lossy().into_owned(),
            "{}".into(),
            SidecarExpect::Absent,
        )
        .unwrap_err();
        assert!(matches!(err, CommandError::Conflict(_)));
    }

    #[cfg(windows)]
    #[test]
    fn write_sidecar_does_not_follow_a_link_to_a_share() {
        let dir = tempdir().unwrap();
        let md = dir.path().join("a.md");
        let sc = dir.path().join("a.md.remarkdown.json");
        // .invalid never resolves, so a test that did follow it stays offline.
        if std::os::windows::fs::symlink_file(Path::new(r"\\attacker.invalid\s\x.json"), &sc).is_err() {
            return; // no right to make links here (Windows without Developer Mode)
        }
        let err = write_sidecar_blocking(
            md.to_string_lossy().into_owned(),
            "{}".into(),
            SidecarExpect::Absent,
        )
        .unwrap_err();
        assert!(matches!(err, CommandError::Conflict(_)));
    }

    #[test]
    fn the_expected_sidecar_state_travels_as_the_frontend_writes_it() {
        assert_eq!(serde_json::to_string(&SidecarExpect::Absent).unwrap(), "\"absent\"");
        assert_eq!(serde_json::to_string(&SidecarExpect::Any).unwrap(), "\"any\"");
        assert_eq!(serde_json::to_string(&SidecarExpect::Sha("ab".into())).unwrap(), "{\"sha\":\"ab\"}");
    }

    #[test]
    fn read_document_reports_the_sidecars_sha() {
        let dir = tempdir().unwrap();
        let md = dir.path().join("a.md");
        fs::write(&md, b"# hi\n").unwrap();
        fs::write(dir.path().join("a.md.remarkdown.json"), b"{\"x\":1}").unwrap();
        let result = read_document_blocking(md.to_string_lossy().into_owned()).unwrap();
        assert_eq!(result.sidecar_sha256.as_deref(), Some(sha_of(b"{\"x\":1}").as_str()));
        // No sidecar, no sha.
        let alone = dir.path().join("b.md");
        fs::write(&alone, b"# b\n").unwrap();
        assert_eq!(read_document_blocking(alone.to_string_lossy().into_owned()).unwrap().sidecar_sha256, None);
    }

    #[test]
    fn check_paths_exist_reports_only_documents() {
        let dir = tempdir().unwrap();
        let other = dir.path().join("secret.txt");
        fs::write(&other, b"x").unwrap();
        assert_eq!(check_paths_exist_blocking(vec![other.to_string_lossy().into_owned()]), vec![false]);
    }

    #[test]
    fn write_document_with_an_expected_sha_creates_a_missing_file() {
        let dir = tempdir().unwrap();
        let path = dir.path().join("gone.md");
        let p = path.to_string_lossy().into_owned();
        write_document_blocking(p, "mine".into(), Some(sha_of(b"old"))).unwrap();
        assert_eq!(fs::read_to_string(&path).unwrap(), "mine");
    }

    // git and tar check out symlinks on macOS and Linux, so a repo can ship
    // a document or a sidecar that points at a secret.
    #[cfg(unix)]
    #[test]
    fn read_document_does_not_read_through_a_link_to_another_kind_of_file() {
        use std::os::unix::fs::symlink;
        let dir = tempdir().unwrap();
        let secret = dir.path().join("credentials");
        fs::write(&secret, b"private").unwrap();
        let md = dir.path().join("notes.md");
        symlink(&secret, &md).unwrap();
        assert!(matches!(read_document_blocking(md.to_string_lossy().into_owned()), Err(CommandError::Io(_))));

        let real = dir.path().join("README.md");
        fs::write(&real, b"# hi").unwrap();
        symlink(&secret, dir.path().join("README.md.remarkdown.json")).unwrap();
        // The document still opens; its sidecar is offered for backing up.
        let result = read_document_blocking(real.to_string_lossy().into_owned()).unwrap();
        assert_eq!(result.sidecar_raw, None);
        assert!(result.sidecar_unreadable);
    }

    #[cfg(unix)]
    #[test]
    fn read_document_follows_a_link_to_another_document() {
        use std::os::unix::fs::symlink;
        let dir = tempdir().unwrap();
        let shared = dir.path().join("shared.md");
        fs::write(&shared, b"# shared").unwrap();
        fs::write(dir.path().join("shared.md.remarkdown.json"), b"{}").unwrap();
        let md = dir.path().join("notes.md");
        symlink(&shared, &md).unwrap();
        symlink(dir.path().join("shared.md.remarkdown.json"), dir.path().join("notes.md.remarkdown.json")).unwrap();
        let result = read_document_blocking(md.to_string_lossy().into_owned()).unwrap();
        assert_eq!(result.markdown, "# shared");
        assert_eq!(result.sidecar_raw.as_deref(), Some("{}"));
    }

    #[test]
    fn a_new_draft_is_created_empty_and_takes_the_next_free_name() {
        let dir = tempdir().unwrap();
        let drafts = dir.path().join("drafts");
        let a = new_draft_blocking(&drafts).unwrap();
        let b = new_draft_blocking(&drafts).unwrap();
        assert!(a.ends_with("Untitled.md"));
        assert!(b.ends_with("Untitled 2.md"));
        assert_eq!(fs::read(&a).unwrap(), b"");
        // It opens straight away: read_document refuses a missing file.
        assert_eq!(read_document_blocking(a).unwrap().markdown, "");
    }

    #[test]
    fn listing_drafts_keeps_the_ones_with_work_and_clears_the_blank_ones() {
        let dir = tempdir().unwrap();
        let drafts = dir.path().join("drafts");
        let empty = new_draft_blocking(&drafts).unwrap();
        let spaces = new_draft_blocking(&drafts).unwrap();
        fs::write(&spaces, "  

").unwrap();
        let work = new_draft_blocking(&drafts).unwrap();
        fs::write(&work, "# my notes").unwrap();
        let annotated = new_draft_blocking(&drafts).unwrap();
        fs::write(sidecar_path_for(Path::new(&annotated)), "{}").unwrap();
        fs::write(drafts.join("notes.txt"), "not a document").unwrap();

        let mut listed = list_drafts_blocking(&drafts).unwrap();
        listed.sort();
        let mut want = vec![work, annotated];
        want.sort();
        assert_eq!(listed, want);
        assert!(!Path::new(&empty).exists());
        assert!(!Path::new(&spaces).exists());
        assert!(list_drafts_blocking(&dir.path().join("missing")).unwrap().is_empty());
    }

    #[test]
    fn discarding_a_draft_removes_it_and_its_annotations() {
        let dir = tempdir().unwrap();
        let drafts = dir.path().join("drafts");
        let draft = new_draft_blocking(&drafts).unwrap();
        let sidecar = sidecar_path_for(Path::new(&draft));
        fs::write(&sidecar, "{}").unwrap();
        discard_draft_blocking(&drafts, Path::new(&draft)).unwrap();
        assert!(!Path::new(&draft).exists());
        assert!(!sidecar.exists());
        // Already gone is fine.
        discard_draft_blocking(&drafts, Path::new(&draft)).unwrap();
    }

    #[test]
    fn discarding_refuses_anything_outside_the_drafts_folder() {
        let dir = tempdir().unwrap();
        let drafts = dir.path().join("drafts");
        fs::create_dir_all(&drafts).unwrap();
        let mine = dir.path().join("mine.md");
        fs::write(&mine, "# keep me").unwrap();
        assert!(discard_draft_blocking(&drafts, &mine).is_err());
        let sneaky = drafts.join("..").join("mine.md");
        assert!(discard_draft_blocking(&drafts, &sneaky).is_err());
        let nested = drafts.join("sub");
        fs::create_dir_all(&nested).unwrap();
        let deep = nested.join("x.md");
        fs::write(&deep, "x").unwrap();
        assert!(discard_draft_blocking(&drafts, &deep).is_err());
        let txt = drafts.join("x.txt");
        fs::write(&txt, "x").unwrap();
        assert!(discard_draft_blocking(&drafts, &txt).is_err());
        assert!(mine.exists() && deep.exists() && txt.exists());
    }
}
