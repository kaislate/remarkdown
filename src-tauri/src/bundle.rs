//! `.remd` packages: one shareable file holding a document, its annotations
//! and the local files it links or embeds.
//!
//!   notes.remd  (gzip'd tar)
//!     manifest.json        format, title, main document, file list + sha256
//!     content/notes.md
//!     content/notes.md.remarkdown.json
//!     content/images/diagram.png
//!     content/embedded-note.md (+ its .remarkdown.json)
//!
//! It is not a zip: a plain gzip'd tar is streamable, easy to inspect with
//! ordinary tools, and the manifest carries the truth (format, roles,
//! checksums). Extracting only writes files the manifest lists, after every
//! path and checksum checks out; nothing is ever written outside the chosen
//! folder.
//!
//! `content/` mirrors the folder the document is in, so relative links
//! between the document, its notes and its pictures keep working once
//! unpacked. Files outside the document's folder are not included and are
//! reported back in `skipped`.

use flate2::read::GzDecoder;
use flate2::GzBuilder;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, HashSet, VecDeque};
use std::fs;
use std::io::{Read, Write};
use std::path::{Component, Path, PathBuf};
use time::format_description::well_known::Rfc3339;
use time::OffsetDateTime;

use crate::doc_paths::{check_readable, document_path, is_document_path, is_package_path, DOCUMENT_EXTS};
use crate::document::{read_capped, sha256_hex, sidecar_path_for, ReadRefused, DOCUMENT_LIMIT, SIDECAR_LIMIT};
use crate::error::CommandError;
use crate::path_safety;
use crate::sidecar::atomic_write_user_file;

pub const PACKAGE_FORMAT: &str = "remarkdown/package/v1";
pub const PACKAGE_SUFFIX: &str = ".remd";
/// The unpacked folder's suffix: `notes.remarkdown/`.
pub const UNPACK_SUFFIX: &str = ".remarkdown";

const MANIFEST_LIMIT: u64 = 8 * 1024 * 1024;
const ASSET_LIMIT: u64 = 128 * 1024 * 1024;
const PACKAGE_FILE_LIMIT: u64 = 256 * 1024 * 1024;
#[cfg(not(test))]
const PACKAGE_TOTAL_LIMIT: u64 = 512 * 1024 * 1024;
// Small in tests, so the over-the-limit package is cheap to build.
#[cfg(test)]
const PACKAGE_TOTAL_LIMIT: u64 = 8 * 1024 * 1024;
const MAX_PACKAGE_FILES: usize = 1000;
const MAX_EMBEDDED_NOTES: usize = 100;
const MAX_ENTRIES: usize = 4096;
const MAX_SKIPPED: usize = 100;
const MAX_WALK_FILES: usize = 5000;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ManifestFile {
    path: String,
    role: String,
    sha256: String,
    bytes: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Manifest {
    format: String,
    title: String,
    main: String,
    created_at: String,
    generator: String,
    files: Vec<ManifestFile>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportResult {
    pub package_path: String,
    pub title: String,
    pub main: String,
    pub file_count: usize,
    pub notes: usize,
    pub assets: usize,
    pub bytes: u64,
    pub sidecar_included: bool,
    /// Local targets that were left out (missing, outside the folder, too
    /// large, or a link). Relative to the document where possible.
    pub skipped: Vec<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportResult {
    pub main_path: String,
    pub folder: String,
    pub title: String,
    pub file_count: usize,
    pub package_path: String,
    pub from_cache: bool,
}

struct Included {
    role: &'static str,
    bytes: Vec<u8>,
}

// ── Small path helpers ──────────────────────────────────────────────────────

fn norm_abs(p: &Path) -> PathBuf {
    let mut out = PathBuf::new();
    for c in p.components() {
        match c {
            Component::CurDir => {}
            Component::ParentDir => {
                out.pop();
            }
            other => out.push(other.as_os_str()),
        }
    }
    out
}

/// Resolves a relative link target against `base`, refusing anything that
/// climbs out of `base`. Backslashes count as separators everywhere so a
/// Windows-written link is packaged the same on every OS.
fn join_inside(base: &Path, rel: &str) -> Option<PathBuf> {
    let rel = rel.replace('\\', "/");
    let mut out = base.to_path_buf();
    let mut depth = 0usize;
    for part in rel.split('/') {
        match part {
            "" | "." => {}
            ".." => {
                if depth == 0 {
                    return None;
                }
                depth -= 1;
                out.pop();
            }
            other => {
                depth += 1;
                out.push(other);
            }
        }
    }
    Some(out)
}

fn rel_posix(base: &Path, path: &Path) -> Option<String> {
    let rel = path.strip_prefix(base).ok()?;
    let mut parts = Vec::new();
    for c in rel.components() {
        match c {
            Component::Normal(s) => parts.push(s.to_string_lossy().into_owned()),
            _ => return None,
        }
    }
    if parts.is_empty() {
        return None;
    }
    Some(parts.join("/"))
}

fn is_sha(s: &str) -> bool {
    s.len() == 64 && s.bytes().all(|b| b.is_ascii_hexdigit())
}

/// A path inside a package or manifest: relative, forward slashes only, no
/// empty/`.`/`..` parts, nothing Windows would read as a drive or stream.
fn validate_rel(raw: &str) -> Result<String, CommandError> {
    let bad = |why: &str| Err(CommandError::Io(format!("package path {raw:?} is not safe: {why}")));
    if raw.is_empty() || raw.len() > 1024 {
        return bad("empty or too long");
    }
    if raw.contains('\\') || raw.contains(':') || raw.chars().any(|c| c.is_control()) {
        return bad("not a plain relative path");
    }
    // Characters Windows refuses in a file name: a package must unpack the
    // same on every OS.
    if raw.chars().any(|c| matches!(c, '<' | '>' | '"' | '|' | '?' | '*')) {
        return bad("has a character Windows does not allow in a file name");
    }
    for part in raw.split('/') {
        if part.is_empty() || part == "." || part == ".." {
            return bad("has an empty or parent part");
        }
        if part.ends_with('.') || part.ends_with(' ') {
            return bad("a part ends with a dot or space");
        }
        if is_windows_device_name(part) {
            return bad("a part is a Windows device name");
        }
        // Hidden files and folders (.git/config, .env, .vscode/...): never
        // put in a package or unpacked from one. A .git folder unpacked
        // into a folder can run commands the next time git looks at it.
        if part.starts_with('.') {
            return bad("a hidden file or folder");
        }
        // A forged version history would show made-up versions as real.
        if crate::history::is_history_dir_name(part) {
            return bad("a version history folder");
        }
    }
    if is_program_or_shortcut(raw) {
        return bad("a program or a shortcut");
    }
    Ok(raw.to_string())
}

/// Files that run, or that Windows Explorer acts on just by showing them
/// (a shortcut's icon can be fetched from a share, sending the user's
/// sign-in to it). A package carries documents and what they show, never
/// these.
fn is_program_or_shortcut(path: &str) -> bool {
    const RISKY: &[&str] = &[
        "exe", "com", "scr", "pif", "bat", "cmd", "ps1", "psm1", "vbs", "vbe", "js", "jse", "wsf", "wsh",
        "hta", "msi", "msp", "jar", "reg", "inf", "scf", "lnk", "url", "website", "library-ms",
        "searchconnector-ms", "appref-ms", "application", "cpl", "dll", "sys", "desktop", "command",
        "app", "sh", "py", "pyw",
    ];
    let name = path.rsplit('/').next().unwrap_or(path).to_ascii_lowercase();
    name.rsplit_once('.').is_some_and(|(_, ext)| RISKY.contains(&ext))
}

/// Export writes plain ustar headers: a path must fit one (up to 255 bytes,
/// split at a `/`), or the tar writer would fall back to a GNU long name,
/// which the importer refuses.
fn fits_in_package(rel: &str) -> bool {
    tar::Header::new_ustar().set_path(format!("content/{rel}")).is_ok()
}

/// `CON`, `nul.png`, `COM1.txt`, `lpt9`...: Windows opens the device, not a
/// file, whatever the extension (writing `NUL` would silently drop the data).
fn is_windows_device_name(part: &str) -> bool {
    let stem = part.split('.').next().unwrap_or(part).trim_end().to_ascii_uppercase();
    match stem.as_str() {
        "CON" | "PRN" | "AUX" | "NUL" | "CONIN$" | "CONOUT$" => true,
        _ => {
            let b = stem.as_bytes();
            b.len() == 4
                && (stem.starts_with("COM") || stem.starts_with("LPT"))
                && b[3].is_ascii_digit()
        }
    }
}

// ── Reading what a document points at ──────────────────────────────────────

fn strip_place(target: &str) -> String {
    let t = target.trim();
    let t = t.split('#').next().unwrap_or("");
    let t = t.split('?').next().unwrap_or("");
    t.trim().to_string()
}

fn percent_decode(s: &str) -> String {
    percent_encoding::percent_decode_str(s).decode_utf8_lossy().into_owned()
}

fn looks_like_url(t: &str) -> bool {
    if t.starts_with("//") || t.starts_with('/') || t.starts_with('\\') {
        return true;
    }
    // A URL scheme (`https:`, `mailto:`, `data:`) - but a Windows drive
    // (`C:\...` or `C:/...`) is a path, which is then refused as outside the
    // document's folder anyway.
    if t.len() >= 3 && t.as_bytes()[1] == b':' && t.as_bytes()[0].is_ascii_alphabetic() {
        return false;
    }
    let Some(colon) = t.find(':') else { return false };
    let scheme = &t[..colon];
    !scheme.is_empty()
        && scheme.chars().next().is_some_and(|c| c.is_ascii_alphabetic())
        && scheme.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '+' | '-' | '.'))
}

/// A destination after `](`, up to the closing `)` or whitespace/title.
fn read_inline_dest(s: &str) -> (&str, &str) {
    let t = s.trim_start();
    if let Some(rest) = t.strip_prefix('<') {
        if let Some(end) = rest.find('>') {
            return (&rest[..end], &rest[end + 1..]);
        }
        return ("", "");
    }
    let mut depth = 0usize;
    let mut end = 0usize;
    for (i, c) in t.char_indices() {
        match c {
            '(' => depth += 1,
            ')' => {
                if depth == 0 {
                    end = i;
                    break;
                }
                depth -= 1;
            }
            c if c.is_whitespace() && depth == 0 => {
                end = i;
                break;
            }
            _ => {}
        }
        end = i + c.len_utf8();
    }
    (&t[..end], &t[end..])
}

#[derive(Default)]
struct Targets {
    /// Local paths from Markdown links/images, reference definitions and
    /// `<img src>`.
    local: Vec<String>,
    /// `![[...]]` embeds (notes or files).
    embeds: Vec<String>,
}

fn collect_targets(markdown: &str) -> Targets {
    let mut out = Targets::default();

    // Wiki links: every `[[...]]` (an embed when preceded by `!`).
    let mut from = 0;
    while let Some(i) = markdown[from..].find("[[") {
        let start = from + i + 2;
        let Some(j) = markdown[start..].find("]]") else { break };
        let before = if start >= 3 { markdown.as_bytes()[start - 3] } else { 0 };
        let target = markdown[start..start + j]
            .split(['|', '#'])
            .next()
            .unwrap_or("")
            .trim();
        if !target.is_empty() && before == b'!' {
            out.embeds.push(target.to_string());
        }
        from = start + j + 2;
    }

    // Inline Markdown links and pictures: `](destination)`.
    let mut from = 0;
    while let Some(i) = markdown[from..].find("](") {
        let after = from + i + 2;
        let (dest, rest) = read_inline_dest(&markdown[after..]);
        if !dest.is_empty() {
            out.local.push(dest.to_string());
        } else if rest.is_empty() {
            from = after;
            continue;
        }
        from = after + 1;
    }

    // Reference definitions: `[label]: destination`.
    for line in markdown.lines() {
        let t = line.trim_start();
        if !t.starts_with('[') || t.starts_with("[[") {
            continue;
        }
        let Some(close) = t.find("]:") else { continue };
        if t[1..close].contains(']') {
            continue;
        }
        let (dest, _) = read_inline_dest(&t[close + 2..]);
        if !dest.is_empty() {
            out.local.push(dest.to_string());
        }
    }

    // HTML `<img src="...">` (the raw tag is allowed in Markdown).
    let lower = markdown.to_ascii_lowercase();
    let mut at = 0;
    while let Some(i) = lower[at..].find("<img") {
        let tag_start = at + i;
        let Some(end_rel) = lower[tag_start..].find('>') else { break };
        let tag = &markdown[tag_start..tag_start + end_rel];
        if let Some(src_at) = tag.find("src=") {
            let after = &tag[src_at + 4..];
            let quote = after.chars().next();
            if let Some(q @ ('"' | '\'')) = quote {
                if let Some(end) = after[1..].find(q) {
                    out.local.push(after[1..1 + end].to_string());
                }
            } else {
                let end = after.find(|c: char| c.is_whitespace()).unwrap_or(after.len());
                if end > 0 {
                    out.local.push(after[..end].to_string());
                }
            }
        }
        at = tag_start + end_rel + 1;
    }

    out
}

fn is_doc_name(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    DOCUMENT_EXTS.iter().any(|ext| lower.ends_with(&format!(".{ext}")))
}

fn has_any_extension(target: &str) -> bool {
    let last = target.rsplit('/').next().unwrap_or(target);
    last.contains('.') && !last.starts_with('.')
}

fn parse_sidecar_ok(path: &Path) -> Option<Vec<u8>> {
    match fs::symlink_metadata(path) {
        Ok(meta) if meta.is_file() => {}
        _ => return None,
    }
    match read_capped(path, SIDECAR_LIMIT) {
        Ok(bytes) => Some(bytes),
        Err(ReadRefused::TooLarge) | Err(ReadRefused::NotAFile) | Err(ReadRefused::Io(_)) => None,
    }
}

/// Every regular file under `root`, skipping hidden folders, `node_modules`,
/// history folders and links. Bounded, so a huge folder can't stall an
/// export; used only to resolve wiki names (`![[Note]]`).
fn walk_files(root: &Path) -> Vec<PathBuf> {
    let mut out = Vec::new();
    let mut stack = vec![root.to_path_buf()];
    while let Some(dir) = stack.pop() {
        let Ok(entries) = fs::read_dir(&dir) else { continue };
        for entry in entries.flatten() {
            if out.len() >= MAX_WALK_FILES {
                break;
            }
            let name = entry.file_name().to_string_lossy().into_owned();
            let Ok(kind) = entry.file_type() else { continue };
            if kind.is_dir() {
                if name.starts_with('.')
                    || name == "node_modules"
                    || crate::history::is_history_dir_name(&name)
                {
                    continue;
                }
                stack.push(entry.path());
            } else if kind.is_file() {
                out.push(entry.path());
            }
        }
    }
    out.sort();
    out
}

fn lookup_note_by_name(name: &str, from: &Path, doc_dir: &Path, files: &[PathBuf]) -> Option<PathBuf> {
    let name = name.replace('\\', "/");
    let lower = name.to_ascii_lowercase();
    let same_dir = from.parent().unwrap_or(doc_dir);
    let candidates: Vec<String> = if is_doc_name(&lower) {
        vec![lower.clone()]
    } else {
        DOCUMENT_EXTS.iter().map(|ext| format!("{lower}.{ext}")).collect()
    };
    // The folder's own files first (the same folder as the linking note,
    // then anywhere under the document's folder): by path from the folder
    // or by the file's own name, the way `[[Note]]` resolves in the app.
    // The real on-disk spelling is kept, so the package lists it unchanged.
    let mut near_rel: Option<PathBuf> = None;
    let mut by_rel: Option<PathBuf> = None;
    let mut near_name: Option<PathBuf> = None;
    let mut by_name: Option<PathBuf> = None;
    for file in files {
        let Some(rel) = rel_posix(doc_dir, file) else { continue };
        let rel_lower = rel.to_ascii_lowercase();
        let fname = file.file_name().map(|n| n.to_string_lossy().to_ascii_lowercase()).unwrap_or_default();
        let is_near = file.parent() == Some(same_dir);
        if candidates.contains(&rel_lower) {
            if is_near {
                near_rel.get_or_insert_with(|| file.clone());
            } else {
                by_rel.get_or_insert_with(|| file.clone());
            }
        }
        if candidates.contains(&fname) {
            if is_near {
                near_name.get_or_insert_with(|| file.clone());
            } else {
                by_name.get_or_insert_with(|| file.clone());
            }
        }
    }
    near_rel.or(by_rel).or(near_name).or(by_name)
}

/// Resolves a target written inside `note` (which may live in a subfolder)
/// against the document's folder, refusing anything that climbs out of it.
fn resolve_note_target(doc_dir: &Path, note: &Path, rel: &str) -> Option<PathBuf> {
    let note_dir = note.parent().unwrap_or(doc_dir);
    let base = rel_posix(doc_dir, note_dir).unwrap_or_default();
    let combined = if base.is_empty() { rel.to_string() } else { format!("{base}/{rel}") };
    join_inside(doc_dir, &combined)
}

fn lookup_file_by_name(name: &str, doc_dir: &Path, files: &[PathBuf]) -> Option<PathBuf> {
    let lower = name.replace('\\', "/").to_ascii_lowercase();
    let direct = join_inside(doc_dir, name)?;
    if direct.is_file() {
        return Some(direct);
    }
    files
        .iter()
        .find(|f| {
            rel_posix(doc_dir, f).is_some_and(|r| r.to_ascii_lowercase() == lower)
                || f.file_name().is_some_and(|n| n.to_string_lossy().to_ascii_lowercase() == lower)
        })
        .cloned()
}

// ── Export ──────────────────────────────────────────────────────────────────

struct Collector {
    doc_dir: PathBuf,
    // The document's folder with every link resolved: a file is only taken
    // when its own resolved path is inside it, so a linked folder on the
    // way (pics -> ../..) can't reach the user's other files.
    real_dir: Option<PathBuf>,
    included: BTreeMap<String, Included>,
    skipped: HashSet<String>,
    skipped_order: Vec<String>,
    files: Option<Vec<PathBuf>>,
}

impl Collector {
    fn skip(&mut self, what: &str) {
        if self.skipped.len() < MAX_SKIPPED && self.skipped.insert(what.to_string()) {
            self.skipped_order.push(what.to_string());
        }
    }

    fn add_file(&mut self, path: &Path, role: &'static str, label: &str) -> bool {
        let Some(rel) = rel_posix(&self.doc_dir, path) else {
            self.skip(label);
            return false;
        };
        // A name the importer refuses (a Windows device name, `a:b.png` on
        // Linux) would make the whole package unopenable: leave it out.
        if validate_rel(&rel).is_err() || !fits_in_package(&rel) {
            self.skip(label);
            return false;
        }
        if let Some(existing) = self.included.get_mut(&rel) {
            // A document already included as an asset keeps the better role.
            if existing.role != "document" && existing.role != "note" && role == "document" {
                existing.role = role;
            }
            return true;
        }
        // Only ordinary files inside the folder, never a link: a document
        // must not be able to pull in a private file through one.
        let meta = match fs::symlink_metadata(path) {
            Ok(m) if m.is_file() => m,
            _ => {
                self.skip(label);
                return false;
            }
        };
        if path_safety::links_off_this_machine(path) {
            self.skip(label);
            return false;
        }
        let inside = match (&self.real_dir, fs::canonicalize(path)) {
            (Some(dir), Ok(real)) => real.starts_with(dir),
            _ => false,
        };
        if !inside {
            self.skip(label);
            return false;
        }
        let limit = if role == "document" || role == "note" || role == "annotations" {
            DOCUMENT_LIMIT
        } else {
            ASSET_LIMIT
        };
        if meta.len() > limit {
            self.skip(label);
            return false;
        }
        match read_capped(path, limit) {
            Ok(bytes) => {
                self.included.insert(rel, Included { role, bytes });
                true
            }
            Err(_) => {
                self.skip(label);
                false
            }
        }
    }

    fn add_sidecar(&mut self, doc_path: &Path) -> bool {
        let sc = sidecar_path_for(doc_path);
        let Some(rel) = rel_posix(&self.doc_dir, &sc) else { return false };
        if let Ok(meta) = fs::symlink_metadata(&sc) {
            if meta.file_type().is_symlink() {
                self.skip(&format!("{rel} (link)"));
                return false;
            }
        }
        match parse_sidecar_ok(&sc) {
            Some(bytes) => {
                self.included.insert(rel, Included { role: "annotations", bytes });
                true
            }
            None => {
                if fs::symlink_metadata(&sc).is_ok() {
                    self.skip(&rel);
                }
                false
            }
        }
    }

    fn vault_files(&mut self) -> &[PathBuf] {
        if self.files.is_none() {
            self.files = Some(walk_files(&self.doc_dir));
        }
        self.files.as_deref().unwrap_or(&[])
    }

    /// Adds a local target from a Markdown link/image: a file path relative
    /// to `note`'s folder. Returns the resolved path when it was included.
    fn add_target(&mut self, note: &Path, raw: &str) -> Option<PathBuf> {
        let cleaned = strip_place(raw);
        if cleaned.is_empty() || looks_like_url(&cleaned) {
            return None;
        }
        let decoded = percent_decode(&cleaned);
        let Some(joined) = resolve_note_target(&self.doc_dir, note, &decoded) else {
            self.skip(&cleaned);
            return None;
        };
        let rel_from_doc = rel_posix(&self.doc_dir, &joined);
        if rel_from_doc.is_none() {
            // Outside the document's folder: can't be carried without
            // rewriting the document's links.
            self.skip(&cleaned);
            return None;
        }
        match fs::symlink_metadata(&joined) {
            Ok(meta) if meta.is_file() => {
                let rel = rel_from_doc.unwrap();
                let role = if is_doc_name(&rel) { "note" } else { "asset" };
                if self.add_file(&joined, role, &cleaned) {
                    Some(joined)
                } else {
                    None
                }
            }
            _ => {
                self.skip(&cleaned);
                None
            }
        }
    }
}

/// Builds the package in memory (manifest + gzip'd tar bytes).
fn build_package(doc_path: &Path) -> Result<(Manifest, Vec<u8>, ExportResult), CommandError> {
    let doc_path = norm_abs(doc_path);
    let doc_dir = doc_path
        .parent()
        .ok_or_else(|| CommandError::Io("the document has no folder".into()))?
        .to_path_buf();
    let main_bytes = match read_capped(&doc_path, DOCUMENT_LIMIT) {
        Ok(b) => b,
        Err(ReadRefused::TooLarge) => {
            return Err(CommandError::Io("the document is too large to package (over 50 MB)".into()))
        }
        Err(ReadRefused::NotAFile) => return Err(CommandError::Io("it isn't an ordinary file".into())),
        Err(ReadRefused::Io(e)) => return Err(e.into()),
    };
    let main_rel = rel_posix(&doc_dir, &doc_path)
        .ok_or_else(|| CommandError::Io("the document is not in its own folder".into()))?;
    validate_rel(&main_rel).map_err(|_| {
        CommandError::Io("the document's name can't be opened on every computer; rename it to package it".into())
    })?;
    let title = doc_path
        .file_stem()
        .map(|s| s.to_string_lossy().into_owned())
        .unwrap_or_else(|| "document".into());

    let mut c = Collector {
        real_dir: fs::canonicalize(&doc_dir).ok(),
        doc_dir: doc_dir.clone(),
        included: BTreeMap::new(),
        skipped: HashSet::new(),
        skipped_order: Vec::new(),
        files: None,
    };
    c.included.insert(main_rel.clone(), Included { role: "document", bytes: main_bytes });
    let sidecar_included = c.add_sidecar(&doc_path);

    // Notes whose Markdown is scanned for what they link or embed.
    let mut queue: VecDeque<(PathBuf, bool)> = VecDeque::new();
    let mut scanned: HashSet<PathBuf> = HashSet::new();
    let mut embedded_notes = 0usize;
    queue.push_back((doc_path.clone(), true));
    scanned.insert(doc_path.clone());

    while let Some((note, is_main)) = queue.pop_front() {
        let Some(rel) = rel_posix(&c.doc_dir, &note) else { continue };
        let Some(text_bytes) = c.included.get(&rel).map(|i| i.bytes.clone()) else { continue };
        let Ok(text) = String::from_utf8(text_bytes) else { continue };
        let targets = collect_targets(&text);

        // Markdown links and images: local files the note links or embeds.
        for raw in targets.local {
            // A document linked from the main note is scanned too, so its
            // own pictures and embeds travel as well (up to the file cap).
            let resolved = c.add_target(&note, &raw);
            if let Some(p) = resolved {
                if is_doc_name(&p.to_string_lossy()) && scanned.insert(p.clone()) {
                    queue.push_back((p, false));
                }
            }
        }

        // `![[...]]`: embedded notes (with their annotations) and files.
        for raw in targets.embeds {
            let cleaned = strip_place(&raw);
            if cleaned.is_empty() || looks_like_url(&cleaned) {
                continue;
            }
            let decoded = percent_decode(&cleaned);
            let has_ext = has_any_extension(&decoded);
            let wants_note = !has_ext || is_doc_name(&decoded);
            let files = c.vault_files().to_vec();
            let found: Option<PathBuf> = if wants_note {
                lookup_note_by_name(&decoded, &note, &c.doc_dir, &files)
                    .or_else(|| lookup_file_by_name(&decoded, &c.doc_dir, &files))
            } else {
                lookup_file_by_name(&decoded, &c.doc_dir, &files)
            };
            // Fall back to a path relative to the note itself.
            let found = found.or_else(|| {
                resolve_note_target(&c.doc_dir, &note, &decoded).filter(|p| {
                    rel_posix(&c.doc_dir, p).is_some()
                        && fs::symlink_metadata(p).is_ok_and(|m| m.is_file())
                })
            });
            let Some(path) = found else {
                c.skip(&raw);
                continue;
            };
            let is_note = is_doc_name(&path.to_string_lossy());
            if is_note {
                if embedded_notes >= MAX_EMBEDDED_NOTES {
                    c.skip(&raw);
                    continue;
                }
                if c.add_file(&path, "note", &raw) {
                    embedded_notes += 1;
                    c.add_sidecar(&path);
                    if scanned.insert(path.clone()) {
                        queue.push_back((path, false));
                    }
                }
            } else {
                c.add_file(&path, "asset", &raw);
            }
        }
        let _ = is_main;
        if c.included.len() >= MAX_PACKAGE_FILES {
            c.skip("(file limit reached)");
            break;
        }
    }

    // The manifest, sorted by path.
    let files: Vec<ManifestFile> = c
        .included
        .iter()
        .map(|(path, f)| ManifestFile {
            path: path.clone(),
            role: f.role.to_string(),
            sha256: sha256_hex(&f.bytes),
            bytes: f.bytes.len() as u64,
        })
        .collect();
    let manifest = Manifest {
        format: PACKAGE_FORMAT.to_string(),
        title: title.clone(),
        main: main_rel.clone(),
        created_at: OffsetDateTime::now_utc().format(&Rfc3339).unwrap_or_default(),
        generator: format!("remarkdown {}", env!("CARGO_PKG_VERSION")),
        files: files.clone(),
    };
    let manifest_bytes = serde_json::to_vec_pretty(&manifest).map_err(|e| CommandError::Io(e.to_string()))?;

    // gzip'd tar: manifest.json first, then content/<path> sorted.
    let mut tar_buf = Vec::new();
    {
        let gz = GzBuilder::new().mtime(0).write(&mut tar_buf, flate2::Compression::default());
        let mut builder = tar::Builder::new(gz);
        let mut add = |name: &str, bytes: &[u8]| -> Result<(), CommandError> {
            // ustar, never GNU long names (the importer refuses those);
            // add_file only takes paths that fit (fits_in_package).
            let mut header = tar::Header::new_ustar();
            header.set_entry_type(tar::EntryType::Regular);
            header.set_size(bytes.len() as u64);
            header.set_mode(0o644);
            header.set_mtime(0);
            header.set_cksum();
            builder
                .append_data(&mut header, name, bytes)
                .map_err(|e| CommandError::Io(format!("could not write package: {e}")))?;
            Ok(())
        };
        add("manifest.json", &manifest_bytes)?;
        for (path, f) in &c.included {
            add(&format!("content/{path}"), &f.bytes)?;
        }
        let gz = builder.into_inner().map_err(|e| CommandError::Io(e.to_string()))?;
        gz.finish().map_err(|e| CommandError::Io(e.to_string()))?;
    }

    let counts = |role: &str| files.iter().filter(|f| f.role == role).count();
    let result = ExportResult {
        package_path: String::new(),
        title,
        main: main_rel,
        file_count: files.len(),
        notes: counts("note"),
        assets: counts("asset"),
        bytes: tar_buf.len() as u64,
        sidecar_included,
        skipped: c.skipped_order,
    };
    Ok((manifest, tar_buf, result))
}

/// Writes a `.remd` package for the document at `doc_path` to `dest_path`.
pub fn export_package_blocking(doc_path: String, dest_path: String) -> Result<ExportResult, CommandError> {
    let md = document_path(&doc_path)?;
    let dest = PathBuf::from(&dest_path);
    if !dest.is_absolute() {
        return Err(CommandError::Io("the package path must be absolute".into()));
    }
    if !dest_path.to_ascii_lowercase().ends_with(PACKAGE_SUFFIX) {
        return Err(CommandError::Io("packages end in .remd".into()));
    }
    if norm_abs(&dest) == norm_abs(&md) {
        return Err(CommandError::Io("the package can't replace the document".into()));
    }
    let parent = dest.parent().ok_or_else(|| CommandError::Io("the package has no folder".into()))?;
    if !parent.is_dir() {
        return Err(CommandError::Io("the package's folder doesn't exist".into()));
    }
    if fs::symlink_metadata(&dest).is_ok_and(|m| m.is_dir()) {
        return Err(CommandError::Io("there is a folder with that name".into()));
    }
    // As read_document: a link named like a document is only followed to a
    // document (not to a key or a password file).
    check_readable(&md, is_document_path)?;
    let (_manifest, bytes, mut result) = build_package(&md)?;
    atomic_write_user_file(&dest, &bytes)?;
    result.package_path = dest.to_string_lossy().into_owned();
    Ok(result)
}

// ── Unpacking ───────────────────────────────────────────────────────────────

fn pkg_err(msg: impl Into<String>) -> CommandError {
    CommandError::Io(msg.into())
}

/// Pass 1: checks every entry name and type and reads the manifest.
fn read_manifest(pkg: &Path) -> Result<Manifest, CommandError> {
    let file = fs::File::open(pkg).map_err(|e| pkg_err(format!("could not read the package: {e}")))?;
    let decoder = GzDecoder::new(std::io::BufReader::new(file));
    let mut archive = tar::Archive::new(decoder);
    // Raw: tar's own handling reads a GNU long-name or PAX header whole
    // into memory before any check here sees it (a few hundred KB of
    // package can ask for gigabytes). Export never writes them (plain
    // ustar headers), so they are refused below like any other special
    // entry.
    let entries = archive
        .entries()
        .map_err(|e| pkg_err(format!("not a remarkdown package: {e}")))?
        .raw(true);
    let mut manifest_bytes: Option<Vec<u8>> = None;
    let mut content_names: HashSet<String> = HashSet::new();
    let mut count = 0usize;
    // What the entries' headers say they hold, all together. Each one is
    // decompressed (if only to skip it), so a package of many large entries
    // is refused before it is read through, not after.
    let mut declared: u64 = 0;
    for entry in entries {
        let mut entry = entry.map_err(|e| pkg_err(format!("damaged package: {e}")))?;
        count += 1;
        if count > MAX_ENTRIES {
            return Err(pkg_err("the package has too many entries"));
        }
        let raw_bytes = entry.path_bytes().into_owned();
        let raw = std::str::from_utf8(&raw_bytes).map_err(|_| pkg_err("the package has a non-text path"))?;
        let raw = raw.replace('\\', "/");
        let kind = entry.header().entry_type();
        if kind.is_dir() {
            // A folder holds no data; one that says it does would still be
            // decompressed through to skip it.
            if entry.size() > 0 {
                return Err(pkg_err(format!("the package has a folder entry with data ({raw})")));
            }
            continue;
        }
        if !kind.is_file() {
            return Err(pkg_err(format!("the package holds a link or special file ({raw})")));
        }
        if entry.size() > PACKAGE_FILE_LIMIT {
            return Err(pkg_err(format!("{raw} in the package is too large")));
        }
        declared = declared.saturating_add(entry.size());
        if declared > PACKAGE_TOTAL_LIMIT + MANIFEST_LIMIT {
            return Err(pkg_err("the package is too large to unpack (over 512 MB)"));
        }
        if raw == "manifest.json" {
            if manifest_bytes.is_some() {
                return Err(pkg_err("the package has two manifests"));
            }
            let mut buf = Vec::new();
            entry
                .by_ref()
                .take(MANIFEST_LIMIT + 1)
                .read_to_end(&mut buf)
                .map_err(|e| pkg_err(format!("damaged package: {e}")))?;
            if buf.len() as u64 > MANIFEST_LIMIT {
                return Err(pkg_err("the package manifest is too large"));
            }
            manifest_bytes = Some(buf);
        } else if let Some(rel) = raw.strip_prefix("content/") {
            let rel = validate_rel(rel)?;
            if !content_names.insert(rel.to_ascii_lowercase()) {
                return Err(pkg_err(format!("the package lists {rel} twice")));
            }
        } else {
            return Err(pkg_err(format!("the package has an unexpected entry ({raw})")));
        }
    }
    let bytes = manifest_bytes.ok_or_else(|| pkg_err("not a remarkdown package: no manifest"))?;
    let manifest: Manifest =
        serde_json::from_slice(&bytes).map_err(|e| pkg_err(format!("the package manifest is unreadable: {e}")))?;
    if manifest.format != PACKAGE_FORMAT {
        return Err(pkg_err(format!(
            "this package's format ({}) is not supported by this version of remarkdown",
            manifest.format
        )));
    }
    if manifest.files.is_empty() || manifest.files.len() > MAX_PACKAGE_FILES {
        return Err(pkg_err("the package manifest has an impossible file list"));
    }
    let main = validate_rel(&manifest.main)?;
    let mut listed: HashSet<String> = HashSet::new();
    let mut total: u64 = 0;
    let mut has_main = false;
    for f in &manifest.files {
        let path = validate_rel(&f.path)?;
        if path != f.path {
            return Err(pkg_err("the package manifest has an unsafe path"));
        }
        if !listed.insert(path.to_ascii_lowercase()) {
            return Err(pkg_err(format!("the package lists {path} twice")));
        }
        if !is_sha(&f.sha256) {
            return Err(pkg_err(format!("{path} has a bad checksum in the manifest")));
        }
        if f.bytes > PACKAGE_FILE_LIMIT {
            return Err(pkg_err(format!("{path} is too large to unpack")));
        }
        total = total.saturating_add(f.bytes);
        if total > PACKAGE_TOTAL_LIMIT {
            return Err(pkg_err("the package is too large to unpack (over 512 MB)"));
        }
        if f.path == main && f.role == "document" {
            has_main = true;
        }
    }
    if !has_main {
        return Err(pkg_err("the package manifest doesn't name a main document"));
    }
    if !is_doc_name(&main) {
        return Err(pkg_err("the package's main file is not a Markdown document"));
    }
    if !listed.contains(&main.to_ascii_lowercase()) {
        return Err(pkg_err("the package's main document is missing from its file list"));
    }
    for f in &manifest.files {
        if !content_names.contains(&f.path.to_ascii_lowercase()) {
            return Err(pkg_err(format!("the package is missing {}", f.path)));
        }
    }
    Ok(manifest)
}

/// Pass 2: verifies every file's size and sha256 while writing it into a
/// fresh staging folder, then moves the folder into place.
fn extract_manifest(pkg: &Path, manifest: &Manifest, dest: &Path) -> Result<(), CommandError> {
    let parent = dest.parent().ok_or_else(|| pkg_err("the package folder has no parent"))?;
    fs::create_dir_all(parent)?;
    let tmp = tempfile::Builder::new()
        .prefix(".remd-unpack-")
        .tempdir_in(parent)
        .map_err(|e| pkg_err(format!("could not create the package folder: {e}")))?;
    let staging = tmp.path().to_path_buf();

    let mut want: BTreeMap<String, &ManifestFile> =
        manifest.files.iter().map(|f| (f.path.clone(), f)).collect();
    // Windows: what the package came with from the internet (its Mark of
    // the Web) goes onto every file taken out of it, so Windows still warns
    // about them as it would about the package.
    #[cfg(windows)]
    let zone = fs::read(format!("{}:Zone.Identifier", pkg.display())).ok();
    {
        let file = fs::File::open(pkg).map_err(|e| pkg_err(format!("could not read the package: {e}")))?;
        let decoder = GzDecoder::new(std::io::BufReader::new(file));
        let mut archive = tar::Archive::new(decoder);
        let entries = archive.entries().map_err(|e| pkg_err(format!("damaged package: {e}")))?.raw(true);
        for entry in entries {
            let mut entry = entry.map_err(|e| pkg_err(format!("damaged package: {e}")))?;
            if !entry.header().entry_type().is_file() {
                continue;
            }
            let raw_bytes = entry.path_bytes().into_owned();
            let Ok(raw) = std::str::from_utf8(&raw_bytes) else { continue };
            let raw = raw.replace('\\', "/");
            let Some(rel) = raw.strip_prefix("content/") else { continue };
            let Some(expected) = want.remove(rel) else { continue };
            let target = staging.join(rel);
            if let Some(dir) = target.parent() {
                fs::create_dir_all(dir)?;
            }
            let mut out = fs::File::create(&target)?;
            let mut hasher = Sha256::new();
            let mut written: u64 = 0;
            let mut buf = [0u8; 64 * 1024];
            loop {
                let n = entry.read(&mut buf).map_err(|e| pkg_err(format!("damaged package: {e}")))?;
                if n == 0 {
                    break;
                }
                written += n as u64;
                if written > expected.bytes {
                    return Err(pkg_err(format!("{} in the package is larger than its manifest says", expected.path)));
                }
                hasher.update(&buf[..n]);
                out.write_all(&buf[..n])?;
            }
            out.sync_all()?;
            drop(out);
            #[cfg(windows)]
            if let Some(zone) = &zone {
                let _ = fs::write(format!("{}:Zone.Identifier", target.display()), zone);
            }
            if written != expected.bytes {
                return Err(pkg_err(format!("{} in the package is incomplete", expected.path)));
            }
            let got = hasher.finalize().iter().map(|b| format!("{b:02x}")).collect::<String>();
            if got != expected.sha256 {
                return Err(pkg_err(format!("{} in the package is damaged (checksum mismatch)", expected.path)));
            }
        }
    }
    if let Some(missing) = want.keys().next() {
        return Err(pkg_err(format!("the package is missing {missing}")));
    }
    let staging = tmp.keep();
    match fs::rename(&staging, dest) {
        Ok(()) => Ok(()),
        Err(e) => {
            let _ = fs::remove_dir_all(&staging);
            Err(pkg_err(format!("could not put the package folder in place: {e}")))
        }
    }
}

fn unique_folder(parent: &Path, base: &str) -> PathBuf {
    let first = parent.join(base);
    if !first.exists() {
        return first;
    }
    for i in 2..10_000u32 {
        let candidate = parent.join(format!("{base} {i}"));
        if !candidate.exists() {
            return candidate;
        }
    }
    let stamp = (OffsetDateTime::now_utc().unix_timestamp_nanos() / 1_000_000) as i64;
    parent.join(format!("{base} {stamp}"))
}

fn package_stem(pkg: &Path) -> String {
    pkg.file_stem()
        .map(|s| s.to_string_lossy().into_owned())
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| "package".into())
}

fn file_short_hash(pkg: &Path) -> Result<String, CommandError> {
    let mut file = fs::File::open(pkg)?;
    let mut hasher = Sha256::new();
    let mut buf = [0u8; 64 * 1024];
    loop {
        let n = file.read(&mut buf)?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
    }
    let hex = hasher.finalize().iter().map(|b| format!("{b:02x}")).collect::<String>();
    // 128 bits: a cached unpack is reused by name, so a package made to
    // share another's name and prefix must not be able to stand in for it.
    Ok(hex[..32].to_string())
}

/// Unpacks a `.remd` package according to `mode`:
///   "beside"  - next to the package, in `<name>.remarkdown/` (a fresh name
///               if that exists)
///   "folder"  - inside the folder named by `folder`, as `<name>.remarkdown/`
///   "cache"   - `cache_root/<name>-<hash>/`, reused when already unpacked
/// Returns the main document's path so the caller can open it.
pub fn unpack_package_blocking(
    package_path: String,
    mode: String,
    folder: Option<String>,
    cache_root: Option<String>,
) -> Result<ImportResult, CommandError> {
    // The name checks first: they don't touch the path, and touching one
    // on a share would sign in to it.
    if path_safety::is_network_or_device_path(&package_path) || path_safety::is_automount_path(&package_path) {
        return Err(pkg_err("a package on another machine is not unpacked here"));
    }
    let pkg = PathBuf::from(&package_path);
    check_readable(&pkg, is_package_path)?;
    let pkg = norm_abs(&pkg);
    if path_safety::links_off_this_machine(&pkg) {
        return Err(pkg_err("a package on another machine is not unpacked here"));
    }
    if !pkg.is_file() {
        return Err(pkg_err("the package is not a file"));
    }
    let manifest = read_manifest(&pkg)?;
    let stem = package_stem(&pkg);
    let (dest, from_cache) = match mode.as_str() {
        "beside" => {
            let parent = pkg.parent().ok_or_else(|| pkg_err("the package has no folder"))?;
            (unique_folder(parent, &format!("{stem}{UNPACK_SUFFIX}")), false)
        }
        "folder" => {
            let base = folder.ok_or_else(|| pkg_err("no folder was chosen for the package"))?;
            if path_safety::is_network_or_device_path(&base) || path_safety::is_automount_path(&base) {
                return Err(pkg_err("a folder on another machine is not used"));
            }
            let base = PathBuf::from(&base);
            if !base.is_absolute() || path_safety::links_off_this_machine(&base) {
                return Err(pkg_err("a folder on another machine is not used"));
            }
            if !base.is_dir() {
                return Err(pkg_err("the chosen folder does not exist"));
            }
            (unique_folder(&base, &format!("{stem}{UNPACK_SUFFIX}")), false)
        }
        "cache" => {
            let root = match cache_root {
                Some(r) => PathBuf::from(r),
                None => std::env::temp_dir().join("remarkdown-packages"),
            };
            if !root.is_absolute() {
                return Err(pkg_err("the cache folder must be absolute"));
            }
            fs::create_dir_all(&root)?;
            let dest = root.join(format!("{stem}-{}", file_short_hash(&pkg)?));
            let main = dest.join(&manifest.main);
            if main.is_file() {
                let out = ImportResult {
                    main_path: main.to_string_lossy().into_owned(),
                    folder: dest.to_string_lossy().into_owned(),
                    title: manifest.title.clone(),
                    file_count: manifest.files.len(),
                    package_path: package_path.clone(),
                    from_cache: true,
                };
                return Ok(out);
            }
            // A broken/partial earlier unpack: start over.
            if dest.exists() {
                let _ = fs::remove_dir_all(&dest);
            }
            (dest, false)
        }
        other => return Err(pkg_err(format!("unknown package open mode: {other}"))),
    };
    extract_manifest(&pkg, &manifest, &dest)?;
    let main_path = dest.join(&manifest.main);
    Ok(ImportResult {
        main_path: main_path.to_string_lossy().into_owned(),
        folder: dest.to_string_lossy().into_owned(),
        title: manifest.title,
        file_count: manifest.files.len(),
        package_path,
        from_cache,
    })
}

/// Reads just the manifest's title and main document name, for showing a
/// package before unpacking. Not needed for opening; kept for tests.
#[cfg(test)]
fn manifest_of(pkg: &Path) -> Result<Manifest, CommandError> {
    read_manifest(pkg)
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    fn write(dir: &Path, rel: &str, content: &[u8]) -> String {
        let path = dir.join(rel);
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent).unwrap();
        }
        fs::write(&path, content).unwrap();
        path.to_string_lossy().into_owned()
    }

    fn export(doc: &str, dest: &Path) -> ExportResult {
        export_package_blocking(doc.to_string(), dest.to_string_lossy().into_owned()).unwrap()
    }

    #[test]
    fn exports_document_annotations_assets_and_embedded_notes() {
        let dir = tempdir().unwrap();
        let root = dir.path();
        write(root, "images/diagram.png", b"\x89PNG fake");
        write(root, "notes.md", b"# Notes\r\n\r\n![pic](images/diagram.png)\r\n\r\n![[Aside]]\r\n\r\n[missing](nope.pdf)\r\n");
        write(root, "notes.md.remarkdown.json", br#"{"annotations":[]}"#);
        write(root, "Aside.md", b"# Aside\n\nSee `x`.\n");
        write(root, "Aside.md.remarkdown.json", br#"{"annotations":[{"id":"a"}]}"#);
        // Something not referenced must not be in the package.
        write(root, "secret.md", b"private\n");

        let pkg_path = root.join("Notes.remd");
        let res = export(&root.join("notes.md").to_string_lossy(), &pkg_path);
        assert_eq!(res.title, "notes");
        assert_eq!(res.main, "notes.md");
        assert!(res.sidecar_included);
        assert_eq!(res.notes, 1);
        assert_eq!(res.assets, 1);
        assert!(res.skipped.iter().any(|s| s == "nope.pdf"), "{:?}", res.skipped);
        // manifest + 5 files: doc, doc sidecar, image, note, note sidecar.
        assert_eq!(res.file_count, 5);
        assert!(res.bytes > 0);

        let manifest = manifest_of(&pkg_path).unwrap();
        assert_eq!(manifest.format, PACKAGE_FORMAT);
        assert_eq!(manifest.main, "notes.md");
        let paths: Vec<&str> = manifest.files.iter().map(|f| f.path.as_str()).collect();
        assert!(paths.contains(&"notes.md"));
        assert!(paths.contains(&"notes.md.remarkdown.json"));
        assert!(paths.contains(&"images/diagram.png"));
        assert!(paths.contains(&"Aside.md"));
        assert!(paths.contains(&"Aside.md.remarkdown.json"));
        assert!(!paths.iter().any(|p| p.contains("secret")));
    }

    #[test]
    fn round_trip_beside_package_keeps_links_working() {
        let dir = tempdir().unwrap();
        let root = dir.path();
        write(root, "deep/images/pic.jpg", b"jpeg");
        let doc = write(root, "deep/Plan.md", b"# Plan\n\n![](images/pic.jpg)\n");
        write(root, "deep/Plan.md.remarkdown.json", br#"{"annotations":[]}"#);
        let pkg = root.join("Plan.remd");
        export(&doc, &pkg);

        let imported = unpack_package_blocking(
            pkg.to_string_lossy().into_owned(),
            "beside".into(),
            None,
            None,
        )
        .unwrap();
        let folder = PathBuf::from(&imported.folder);
        assert_eq!(folder, root.join("Plan.remarkdown"));
        assert_eq!(imported.title, "Plan");
        assert!(!imported.from_cache);
        assert_eq!(PathBuf::from(&imported.main_path), folder.join("Plan.md"));
        assert_eq!(fs::read(folder.join("Plan.md")).unwrap(), fs::read(&doc).unwrap());
        // content/ mirrors the document's own folder (deep/), not the parent.
        assert_eq!(fs::read(folder.join("images/pic.jpg")).unwrap(), b"jpeg");
        assert!(folder.join("Plan.md.remarkdown.json").is_file());

        // A second unpack beside the same package picks a fresh name.
        let again = unpack_package_blocking(
            pkg.to_string_lossy().into_owned(),
            "beside".into(),
            None,
            None,
        )
        .unwrap();
        assert_eq!(PathBuf::from(&again.folder), root.join("Plan.remarkdown 2"));
    }

    #[test]
    fn cache_mode_reuses_the_unpacked_folder() {
        let dir = tempdir().unwrap();
        let root = dir.path();
        let doc = write(root, "A.md", b"# A\n");
        let pkg = root.join("A.remd");
        export(&doc, &pkg);
        let cache = root.join("cache");
        let first = unpack_package_blocking(
            pkg.to_string_lossy().into_owned(),
            "cache".into(),
            None,
            Some(cache.to_string_lossy().into_owned()),
        )
        .unwrap();
        assert!(!first.from_cache);
        assert!(first.main_path.ends_with("A.md"));
        let second = unpack_package_blocking(
            pkg.to_string_lossy().into_owned(),
            "cache".into(),
            None,
            Some(cache.to_string_lossy().into_owned()),
        )
        .unwrap();
        assert!(second.from_cache);
        assert_eq!(second.folder, first.folder);
    }

    #[test]
    fn folder_mode_unpacks_where_asked() {
        let dir = tempdir().unwrap();
        let root = dir.path();
        let doc = write(root, "A.md", b"# A\n");
        let pkg = root.join("A.remd");
        export(&doc, &pkg);
        let target = root.join("chosen");
        fs::create_dir(&target).unwrap();
        let imported = unpack_package_blocking(
            pkg.to_string_lossy().into_owned(),
            "folder".into(),
            Some(target.to_string_lossy().into_owned()),
            None,
        )
        .unwrap();
        assert_eq!(PathBuf::from(&imported.folder), target.join("A.remarkdown"));
        assert!(PathBuf::from(&imported.main_path).is_file());
    }

    #[test]
    fn a_tampered_package_is_refused_and_leaves_nothing_behind() {
        let dir = tempdir().unwrap();
        let root = dir.path();
        let doc = write(root, "A.md", b"# A\n");
        let pkg = root.join("A.remd");
        export(&doc, &pkg);
        // Repack with a modified file but the original manifest checksum.
        let manifest = manifest_of(&pkg).unwrap();
        let bytes = fs::read(&pkg).unwrap();
        let mut decoder = GzDecoder::new(&bytes[..]);
        let mut tar_bytes = Vec::new();
        decoder.read_to_end(&mut tar_bytes).unwrap();
        let mut archive = tar::Archive::new(&tar_bytes[..]);
        let mut out = Vec::new();
        {
            let gz = GzBuilder::new().mtime(0).write(&mut out, flate2::Compression::default());
            let mut builder = tar::Builder::new(gz);
            for entry in archive.entries().unwrap() {
                let mut entry = entry.unwrap();
                let path = entry.path().unwrap().to_string_lossy().into_owned();
                let mut data = Vec::new();
                entry.read_to_end(&mut data).unwrap();
                if path == "content/A.md" {
                    data = b"# Evil\n".to_vec();
                }
                let mut header = tar::Header::new_gnu();
                header.set_size(data.len() as u64);
                header.set_mode(0o644);
                header.set_cksum();
                builder.append_data(&mut header, &path, &data[..]).unwrap();
            }
            builder.into_inner().unwrap().finish().unwrap();
        }
        let bad = root.join("bad.remd");
        fs::write(&bad, &out).unwrap();
        let err = unpack_package_blocking(bad.to_string_lossy().into_owned(), "beside".into(), None, None);
        assert!(err.is_err());
        assert!(!root.join("bad.remarkdown").exists(), "no folder left behind");
        // The manifest was read fine (only the payload changed).
        assert_eq!(manifest.files.iter().filter(|f| f.role == "document").count(), 1);
    }

    #[test]
    fn a_package_with_a_sneaky_path_is_refused() {
        let dir = tempdir().unwrap();
        let root = dir.path();
        let mut tar_bytes = Vec::new();
        {
            let gz = GzBuilder::new().write(&mut tar_bytes, flate2::Compression::default());
            let mut builder = tar::Builder::new(gz);
            let manifest = r#"{"format":"remarkdown/package/v1","title":"x","main":"../evil.md","createdAt":"","generator":"t","files":[]}"#;
            let mut header = tar::Header::new_gnu();
            header.set_size(manifest.len() as u64);
            header.set_mode(0o644);
            header.set_cksum();
            builder.append_data(&mut header, "manifest.json", manifest.as_bytes()).unwrap();
            builder.into_inner().unwrap().finish().unwrap();
        }
        let bad = root.join("sneaky.remd");
        fs::write(&bad, &tar_bytes).unwrap();
        let err = unpack_package_blocking(bad.to_string_lossy().into_owned(), "beside".into(), None, None);
        assert!(err.is_err());
    }

    #[test]
    fn refuses_a_destination_that_is_not_a_package_name() {
        let dir = tempdir().unwrap();
        let root = dir.path();
        let doc = write(root, "A.md", b"# A\n");
        let out = export_package_blocking(
            doc,
            root.join("A.zip").to_string_lossy().into_owned(),
        );
        assert!(out.is_err());
    }

    #[test]
    fn ref_targets_html_images_and_spaces_are_found() {
        let targets = collect_targets(
            "![a](<my image.png> \"t\")\n![b](sub/x.png)\n[ref]: <docs/read me.txt>\n<img src='pics/c.png'>\n![[Other Note]]\n[[not embedded]]",
        );
        assert!(targets.local.contains(&"my image.png".to_string()));
        assert!(targets.local.contains(&"sub/x.png".to_string()));
        assert!(targets.local.contains(&"docs/read me.txt".to_string()));
        assert!(targets.local.contains(&"pics/c.png".to_string()));
        assert_eq!(targets.embeds, vec!["Other Note".to_string()]);
        assert!(!targets.local.iter().any(|t| t.contains("not embedded")));
    }

    #[test]
    fn linked_files_outside_the_folder_are_skipped_not_copied() {
        let outer = tempdir().unwrap();
        let root = outer.path();
        write(root, "outside.png", b"secret");
        write(root, "sub/notes.md", b"![out](../outside.png)\n![in](inside.png)\n");
        write(root, "sub/inside.png", b"ok");
        let pkg = root.join("notes.remd");
        let res = export(&root.join("sub/notes.md").to_string_lossy(), &pkg);
        assert_eq!(res.assets, 1);
        assert!(res.skipped.iter().any(|s| s == "../outside.png"), "{:?}", res.skipped);
        let manifest = manifest_of(&pkg).unwrap();
        let paths: Vec<&str> = manifest.files.iter().map(|f| f.path.as_str()).collect();
        assert!(paths.contains(&"inside.png"));
        assert!(!paths.iter().any(|p| p.contains("outside")));
    }

    #[test]
    fn package_paths_validate() {
        assert!(validate_rel("notes.md").is_ok());
        assert!(validate_rel("images/a b.png").is_ok());
        assert!(validate_rel("../x").is_err());
        assert!(validate_rel("/abs").is_err());
        assert!(validate_rel("a\\b").is_err());
        assert!(validate_rel("C:x").is_err());
        assert!(validate_rel("a//b").is_err());
        assert!(validate_rel("dir./x").is_err());
        for bad in ["CON", "nul.png", "img/aux.jpg", "COM1.txt", "lpt9", "con .md", "a?.png", "b*.md", "c|d", "e\"f"] {
            assert!(validate_rel(bad).is_err(), "{bad} should be refused");
        }
        for bad in [".git/config", "docs/.env", "notes.md.remarkdown.history/index.json", "run.exe", "a/b.LNK", "x.url", "setup.bat"] {
            assert!(validate_rel(bad).is_err(), "{bad} should be refused");
        }
        for ok in ["console.md", "com10.txt", "lpt.png", "nully.md", "auxiliary/x.png", "com.md", "notes.md.remarkdown.json", "a.pdf"] {
            assert!(validate_rel(ok).is_ok(), "{ok} should be accepted");
        }
    }

    fn raw_package(root: &Path, entries: &[(&str, u64)]) -> PathBuf {
        let mut tar_bytes = Vec::new();
        {
            let gz = GzBuilder::new().write(&mut tar_bytes, flate2::Compression::fast());
            let mut builder = tar::Builder::new(gz);
            let manifest = r#"{"format":"remarkdown/package/v1","title":"x","main":"a.md","createdAt":"","generator":"t","files":[]}"#;
            let mut header = tar::Header::new_gnu();
            header.set_size(manifest.len() as u64);
            header.set_mode(0o644);
            header.set_cksum();
            builder.append_data(&mut header, "manifest.json", manifest.as_bytes()).unwrap();
            for (name, size) in entries {
                let mut header = tar::Header::new_gnu();
                header.set_size(*size);
                header.set_mode(0o644);
                header.set_cksum();
                builder.append_data(&mut header, name, std::io::repeat(0).take(*size)).unwrap();
            }
            builder.into_inner().unwrap().finish().unwrap();
        }
        let pkg = root.join("bomb.remd");
        fs::write(&pkg, &tar_bytes).unwrap();
        pkg
    }

    #[test]
    fn a_package_whose_entries_add_up_past_the_limit_is_refused_early() {
        let dir = tempdir().unwrap();
        // Three entries under the per-file cap that together pass the total
        // (with the manifest's allowance).
        let size = (PACKAGE_TOTAL_LIMIT + MANIFEST_LIMIT) / 3 + 1;
        assert!(size < PACKAGE_FILE_LIMIT);
        let pkg = raw_package(dir.path(), &[("content/a.bin", size), ("content/b.bin", size), ("content/c.bin", size)]);
        let err = match read_manifest(&pkg) {
            Err(CommandError::Io(msg)) => msg,
            other => panic!("expected a refusal, got {:?}", other.map(|m| m.main)),
        };
        assert!(err.contains("too large"), "{err}");
    }

    #[test]
    fn a_package_naming_a_windows_device_is_refused() {
        let dir = tempdir().unwrap();
        let pkg = raw_package(dir.path(), &[("content/NUL.png", 4)]);
        assert!(read_manifest(&pkg).is_err());
    }

    // Only Unix lets a file be named like this; Windows can't make one.
    #[cfg(unix)]
    #[test]
    fn export_leaves_out_a_file_the_importer_would_refuse() {
        let outer = tempdir().unwrap();
        let root = outer.path();
        write(root, "notes.md", b"![ok](ok.png)
![bad](<a:b.png>)
![dev](nul.png)
");
        write(root, "ok.png", b"ok");
        write(root, "a:b.png", b"bad");
        write(root, "nul.png", b"dev");
        let pkg = root.join("notes.remd");
        let res = export(&root.join("notes.md").to_string_lossy(), &pkg);
        let manifest = manifest_of(&pkg).unwrap();
        let paths: Vec<&str> = manifest.files.iter().map(|f| f.path.as_str()).collect();
        assert!(paths.contains(&"ok.png"));
        assert!(!paths.contains(&"a:b.png") && !paths.contains(&"nul.png"), "{paths:?}");
        assert!(res.skipped.len() >= 2, "{:?}", res.skipped);
        // And what was packaged opens.
        unpack_package_blocking(pkg.to_string_lossy().into_owned(), "beside".into(), None, None).unwrap();
    }

    fn package_of(root: &Path, entries: Vec<(tar::Header, String, Vec<u8>)>) -> PathBuf {
        let mut tar_bytes = Vec::new();
        {
            let gz = GzBuilder::new().write(&mut tar_bytes, flate2::Compression::fast());
            let mut builder = tar::Builder::new(gz);
            for (mut header, name, data) in entries {
                header.set_size(data.len() as u64);
                header.set_mode(0o644);
                header.set_cksum();
                builder.append_data(&mut header, name, &data[..]).unwrap();
            }
            builder.into_inner().unwrap().finish().unwrap();
        }
        let pkg = root.join("odd.remd");
        fs::write(&pkg, &tar_bytes).unwrap();
        pkg
    }

    #[test]
    fn a_gnu_long_name_entry_is_refused_before_it_is_read() {
        let dir = tempdir().unwrap();
        // Over 100 bytes: the GNU header makes tar write a long-name entry.
        let long = format!("content/{}.png", "a".repeat(150));
        let pkg = package_of(dir.path(), vec![(tar::Header::new_gnu(), long, b"x".to_vec())]);
        let err = match read_manifest(&pkg) {
            Err(CommandError::Io(m)) => m,
            _ => panic!("expected a refusal"),
        };
        assert!(err.contains("link or special file"), "{err}");
    }

    #[test]
    fn a_folder_entry_that_claims_data_is_refused() {
        let dir = tempdir().unwrap();
        let mut header = tar::Header::new_gnu();
        header.set_entry_type(tar::EntryType::Directory);
        let pkg = package_of(dir.path(), vec![(header, "content/pics/".into(), vec![0u8; 1024])]);
        assert!(read_manifest(&pkg).is_err());
    }

    #[test]
    fn a_deep_path_is_packed_with_plain_headers_and_opens_again() {
        let outer = tempdir().unwrap();
        let root = outer.path();
        let deep = format!("{}/{}/pic.png", "d".repeat(60), "e".repeat(60));
        write(root, "notes.md", format!("![p]({deep})
").as_bytes());
        write(root, &deep, b"png");
        let pkg = root.join("notes.remd");
        let res = export(&root.join("notes.md").to_string_lossy(), &pkg);
        assert_eq!(res.assets, 1, "{:?}", res.skipped);
        let out = unpack_package_blocking(pkg.to_string_lossy().into_owned(), "beside".into(), None, None).unwrap();
        assert!(Path::new(&out.folder).join(&deep).is_file());
    }

    #[test]
    fn export_skips_hidden_files_and_programs_a_note_links_to() {
        let outer = tempdir().unwrap();
        let root = outer.path();
        write(root, "notes.md", b"![a](.env)
[b](tool.exe)
![c](ok.png)
");
        write(root, ".env", b"SECRET=1");
        write(root, "tool.exe", b"MZ");
        write(root, "ok.png", b"png");
        let pkg = root.join("notes.remd");
        let res = export(&root.join("notes.md").to_string_lossy(), &pkg);
        let manifest = manifest_of(&pkg).unwrap();
        let paths: Vec<&str> = manifest.files.iter().map(|f| f.path.as_str()).collect();
        assert!(paths.contains(&"ok.png"));
        assert!(!paths.iter().any(|p| p.contains(".env") || p.contains("tool.exe")), "{paths:?}");
        assert_eq!(res.skipped.len(), 2, "{:?}", res.skipped);
    }

    #[cfg(unix)]
    #[test]
    fn export_never_reaches_through_a_linked_folder() {
        let outer = tempdir().unwrap();
        let root = outer.path();
        write(root, "private/id_rsa.png", b"KEY");
        write(root, "docs/notes.md", b"![k](pics/private/id_rsa.png)
");
        std::os::unix::fs::symlink(root, root.join("docs/pics")).unwrap();
        let pkg = root.join("notes.remd");
        let res = export(&root.join("docs/notes.md").to_string_lossy(), &pkg);
        assert_eq!(res.assets, 0);
        let manifest = manifest_of(&pkg).unwrap();
        assert!(!manifest.files.iter().any(|f| f.path.contains("id_rsa")));
    }

    #[cfg(unix)]
    #[test]
    fn export_refuses_a_document_that_links_to_another_kind_of_file() {
        let outer = tempdir().unwrap();
        let root = outer.path();
        write(root, "id_rsa", b"KEY");
        std::os::unix::fs::symlink(root.join("id_rsa"), root.join("notes.md")).unwrap();
        let out = export_package_blocking(
            root.join("notes.md").to_string_lossy().into_owned(),
            root.join("notes.remd").to_string_lossy().into_owned(),
        );
        assert!(out.is_err());
    }

    #[cfg(windows)]
    #[test]
    fn unpacked_files_keep_the_packages_mark_of_the_web() {
        let outer = tempdir().unwrap();
        let root = outer.path();
        write(root, "notes.md", b"![p](pic.png)
");
        write(root, "pic.png", b"png");
        let pkg = root.join("notes.remd");
        export(&root.join("notes.md").to_string_lossy(), &pkg);
        let zone = b"[ZoneTransfer]
ZoneId=3
";
        if fs::write(format!("{}:Zone.Identifier", pkg.display()), zone).is_err() {
            return; // not NTFS
        }
        let out = unpack_package_blocking(pkg.to_string_lossy().into_owned(), "beside".into(), None, None).unwrap();
        let pic = Path::new(&out.folder).join("pic.png");
        assert_eq!(fs::read(format!("{}:Zone.Identifier", pic.display())).unwrap(), zone);
    }
}
