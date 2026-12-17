//! Document version history: content-addressed snapshots beside the document.
//!
//! Every version is a plain Markdown file named by its sha256, listed in a
//! small `index.json`. Identical text is stored once, so a document saved a
//! hundred times with one changed word costs one extra blob, not a hundred
//! copies. The folder sits next to the document:
//!
//!   notes.md.remarkdown.history/
//!     index.json
//!     blobs/<sha256>.md
//!
//! Everything here is in the shared core (no Tauri) so the app, the CLI and
//! the MCP server all read and write the same history. A document is hostile
//! input, so reads are capped and a history folder that is a link is refused;
//! writes are atomic and never follow a link.

use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};
use time::format_description::well_known::Rfc3339;
use time::OffsetDateTime;

use crate::doc_paths::{check_readable, document_path, is_document_path};
use crate::document::{read_capped, sha256_hex, ReadRefused, DOCUMENT_LIMIT};
use crate::error::CommandError;
use crate::path_safety;
use crate::sidecar::atomic_write_user_file;

/// Appended to the document's own name, beside it: `notes.md.remarkdown.history`.
pub const HISTORY_SUFFIX: &str = ".remarkdown.history";
pub const HISTORY_FORMAT: &str = "remarkdown/history/v1";

/// The index lists at most this many versions. Pruning keeps it far below.
pub const MAX_VERSIONS: usize = 10_000;
/// Autosaves closer together than this are one version (the state before the
/// burst is kept; the file on disk is always the newest state).
pub const AUTOSAVE_COALESCE_MS: i64 = 2 * 60 * 1000;
/// Keep at least this many recent versions whatever their source.
pub const KEEP_RECENT: usize = 100;
/// Keep one version per day for this long.
pub const KEEP_DAYS: i64 = 30;
/// Manual saves and restores beyond the recent window, kept up to this many.
pub const KEEP_MANUAL: usize = 500;
const INDEX_LIMIT: u64 = 16 * 1024 * 1024;
const DAY_MS: i64 = 24 * 60 * 60 * 1000;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Version {
    /// `<epoch-ms>-<sha8>`: sortable, unique, and safe as a file name part.
    pub id: String,
    pub sha256: String,
    pub bytes: u64,
    pub saved_at: String,
    pub saved_at_ms: i64,
    /// `baseline`, `autosave`, `manual`, `external`, `restore` or `restore-pre`.
    pub source: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub label: Option<String>,
    #[serde(default)]
    pub pinned: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VersionContent {
    pub version: Version,
    pub markdown: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct HistoryIndex {
    #[serde(default = "history_format")]
    format: String,
    #[serde(default)]
    versions: Vec<Version>,
}

fn history_format() -> String {
    HISTORY_FORMAT.to_string()
}

impl Default for HistoryIndex {
    fn default() -> Self {
        Self { format: history_format(), versions: Vec::new() }
    }
}

/// The history folder beside `md`. It may not exist yet.
pub fn history_dir_for(md: &Path) -> PathBuf {
    let mut s = md.as_os_str().to_owned();
    s.push(HISTORY_SUFFIX);
    PathBuf::from(s)
}

/// True for a folder that holds a document's history. The vault's walkers
/// skip these, so snapshots never show up as notes of their own.
pub fn is_history_dir_name(name: &str) -> bool {
    name.to_ascii_lowercase().ends_with(HISTORY_SUFFIX)
}

fn now() -> (String, i64) {
    let now = OffsetDateTime::now_utc();
    let ms = (now.unix_timestamp_nanos() / 1_000_000) as i64;
    let stamp = now.format(&Rfc3339).unwrap_or_else(|_| ms.to_string());
    (stamp, ms)
}

fn index_path(dir: &Path) -> PathBuf {
    dir.join("index.json")
}

fn blobs_dir(dir: &Path) -> PathBuf {
    dir.join("blobs")
}

fn blob_path(dir: &Path, sha: &str) -> PathBuf {
    blobs_dir(dir).join(format!("{sha}.md"))
}

fn is_sha(s: &str) -> bool {
    s.len() == 64 && s.bytes().all(|b| b.is_ascii_hexdigit())
}

fn read_index(dir: &Path) -> Result<HistoryIndex, CommandError> {
    let path = index_path(dir);
    match fs::symlink_metadata(&path) {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(HistoryIndex::default()),
        Err(e) => return Err(e.into()),
        // An index is ours; a link is never followed. A cloned repo could
        // ship one pointing at a huge file, or at a share.
        Ok(meta) if meta.file_type().is_symlink() => {
            return Err(CommandError::Io("the history index is a link".into()))
        }
        Ok(_) => {}
    }
    let bytes = match read_capped(&path, INDEX_LIMIT) {
        Ok(bytes) => bytes,
        Err(ReadRefused::NotAFile) => {
            return Err(CommandError::Io("the history index isn't an ordinary file".into()))
        }
        Err(ReadRefused::TooLarge) => {
            return Err(CommandError::Io("the history index is too large".into()))
        }
        Err(ReadRefused::Io(e)) => return Err(e.into()),
    };
    match serde_json::from_slice::<HistoryIndex>(&bytes) {
        Ok(mut index) => {
            index.format = HISTORY_FORMAT.to_string();
            // A hand-edited or older index can name a bad sha; those entries
            // can never be read, so they are dropped rather than kept.
            // Ids and labels are shown and passed around: a planted index
            // with huge ones (or a huge list) is trimmed, not trusted.
            index.versions.retain(|v| {
                is_sha(&v.sha256)
                    && !v.id.is_empty()
                    && v.id.len() <= 64
                    && v.label.as_ref().map_or(true, |l| l.len() <= 200)
            });
            index.versions.truncate(MAX_VERSIONS);
            Ok(index)
        }
        Err(e) => {
            // Never overwrite a history we can't understand: keep the file
            // (the blobs are still there) and start a fresh index beside it.
            let (_, ms) = now();
            let backup = dir.join(format!("index.corrupt-{ms}.json"));
            let _ = fs::rename(&path, &backup);
            eprintln!("[remarkdown] history index unreadable ({e}); kept it at {}", backup.display());
            Ok(HistoryIndex::default())
        }
    }
}

fn write_index(dir: &Path, index: &HistoryIndex) -> Result<(), CommandError> {
    let json = serde_json::to_vec_pretty(index).map_err(|e| CommandError::Io(e.to_string()))?;
    atomic_write_user_file(&index_path(dir), &json)?;
    Ok(())
}

/// A folder that must be a plain directory, never a link. The history is
/// created beside a document that may come from a cloned repo or a tarball,
/// and a link here could send every snapshot somewhere else.
fn ensure_plain_dir(dir: &Path) -> Result<(), CommandError> {
    match fs::symlink_metadata(dir) {
        Ok(meta) if meta.file_type().is_symlink() => {
            Err(CommandError::Io(format!("{} is a link", dir.display())))
        }
        Ok(meta) if !meta.is_dir() => Err(CommandError::Io(format!("{} isn't a folder", dir.display()))),
        Ok(_) => Ok(()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
            fs::create_dir_all(dir)?;
            Ok(())
        }
        Err(e) => Err(e.into()),
    }
}

fn ensure_history_dir(md: &Path) -> Result<PathBuf, CommandError> {
    let dir = history_dir_for(md);
    ensure_plain_dir(&dir)?;
    ensure_plain_dir(&blobs_dir(&dir))?;
    Ok(dir)
}

fn existing_history_dir(md: &Path) -> Result<PathBuf, CommandError> {
    let dir = history_dir_for(md);
    match fs::symlink_metadata(&dir) {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
            Err(CommandError::Io("this document has no history yet".into()))
        }
        Err(e) => Err(e.into()),
        Ok(meta) if meta.file_type().is_symlink() => {
            Err(CommandError::Io("the history folder is a link".into()))
        }
        Ok(meta) if !meta.is_dir() => Err(CommandError::Io("the history path isn't a folder".into())),
        Ok(_) => Ok(dir),
    }
}

fn write_blob(dir: &Path, sha: &str, bytes: &[u8]) -> Result<(), CommandError> {
    if !is_sha(sha) {
        return Err(CommandError::Io("a version has an invalid sha256".into()));
    }
    let path = blob_path(dir, sha);
    match fs::symlink_metadata(&path) {
        Ok(meta) if meta.is_file() => return Ok(()),
        Ok(meta) if meta.file_type().is_symlink() && path_safety::links_off_this_machine(&path) => {
            return Err(CommandError::Io("a version blob is a link off this machine".into()))
        }
        _ => {}
    }
    atomic_write_user_file(&path, bytes)?;
    Ok(())
}

fn read_blob(dir: &Path, sha: &str) -> Result<Vec<u8>, CommandError> {
    if !is_sha(sha) {
        return Err(CommandError::Io("a version has an invalid sha256".into()));
    }
    // A history folder can arrive with a cloned repo or a synced folder, so
    // nothing in it is followed: not a linked blobs folder, not a linked
    // blob (which could point at any file of the user's), and what is read
    // must be the text its name says it is.
    let blobs = blobs_dir(dir);
    match fs::symlink_metadata(&blobs) {
        Ok(m) if m.is_dir() => {}
        Ok(_) => return Err(CommandError::Io("the history's blobs folder isn't a plain folder".into())),
        Err(e) => return Err(e.into()),
    }
    let path = blob_path(dir, sha);
    match fs::symlink_metadata(&path) {
        Ok(m) if m.is_file() => {}
        Ok(_) => return Err(CommandError::Io("a version blob isn't a plain file".into())),
        Err(e) => return Err(e.into()),
    }
    let bytes = match read_capped(&path, DOCUMENT_LIMIT) {
        Ok(bytes) => bytes,
        Err(ReadRefused::NotAFile) => return Err(CommandError::Io("a version blob isn't a file".into())),
        Err(ReadRefused::TooLarge) => return Err(CommandError::Io("a version blob is too large".into())),
        Err(ReadRefused::Io(e)) => return Err(e.into()),
    };
    if !sha256_hex(&bytes).eq_ignore_ascii_case(sha) {
        return Err(CommandError::Io("a version blob doesn't match its checksum".into()));
    }
    Ok(bytes)
}

/// Records `markdown` as a version of the document at `path`.
///
/// `source` is what the app calls the event (`autosave`, `manual`, ...).
/// Identical content is never stored twice; an autosave within
/// [`AUTOSAVE_COALESCE_MS`] of the previous autosave is folded into it, so a
/// burst of typing is one version rather than hundreds.
pub fn record_version_blocking(
    path: String,
    markdown: String,
    source: String,
    label: Option<String>,
) -> Result<Version, CommandError> {
    let md = document_path(&path)?;
    // Only a document that is there: a history folder is never made beside
    // a path that names no file (or names a link to something else).
    check_readable(&md, is_document_path)?;
    let bytes = markdown.as_bytes();
    if bytes.len() as u64 > DOCUMENT_LIMIT {
        return Err(CommandError::Io("the document is too large to version (over 50 MB)".into()));
    }
    let sha = sha256_hex(bytes);
    let dir = ensure_history_dir(&md)?;
    let mut index = read_index(&dir)?;
    let (saved_at, saved_at_ms) = now();

    if let Some(last) = index.versions.first() {
        // A restore is a deliberate act worth seeing on the timeline, even
        // when the text happens to equal the last version already there.
        if last.sha256 == sha && source != "restore" {
            return Ok(last.clone());
        }
        if source == "autosave"
            && last.source == "autosave"
            && !last.pinned
            && saved_at_ms.saturating_sub(last.saved_at_ms) < AUTOSAVE_COALESCE_MS
        {
            return Ok(last.clone());
        }
    }

    write_blob(&dir, &sha, bytes)?;
    let mut id = format!("{saved_at_ms:013}-{}", &sha[..8]);
    if index.versions.iter().any(|v| v.id == id) {
        let mut n = 1;
        loop {
            let candidate = format!("{id}-{n}");
            if !index.versions.iter().any(|v| v.id == candidate) {
                id = candidate;
                break;
            }
            n += 1;
        }
    }
    let version = Version {
        id,
        sha256: sha,
        bytes: bytes.len() as u64,
        saved_at,
        saved_at_ms,
        source,
        label,
        pinned: false,
    };
    index.versions.insert(0, version.clone());
    prune(&mut index, saved_at_ms);
    write_index(&dir, &index)?;
    remove_unreferenced_blobs(&dir, &index);
    Ok(version)
}

/// Lists versions, newest first. A document with no history is an empty list,
/// not an error.
pub fn list_versions_blocking(path: String) -> Result<Vec<Version>, CommandError> {
    let md = document_path(&path)?;
    let dir = match fs::symlink_metadata(history_dir_for(&md)) {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(e) => return Err(e.into()),
        Ok(_) => existing_history_dir(&md)?,
    };
    Ok(read_index(&dir)?.versions)
}

pub fn read_version_blocking(path: String, id: String) -> Result<VersionContent, CommandError> {
    let md = document_path(&path)?;
    let dir = existing_history_dir(&md)?;
    let index = read_index(&dir)?;
    let version = index
        .versions
        .into_iter()
        .find(|v| v.id == id)
        .ok_or_else(|| CommandError::Io("no such version".into()))?;
    let bytes = read_blob(&dir, &version.sha256)?;
    let markdown = String::from_utf8(bytes).map_err(|_| CommandError::NotUtf8)?;
    Ok(VersionContent { version, markdown })
}

/// Pins or unpins a version. Pinned versions are never pruned.
pub fn set_version_pinned_blocking(path: String, id: String, pinned: bool) -> Result<Version, CommandError> {
    let md = document_path(&path)?;
    let dir = existing_history_dir(&md)?;
    let mut index = read_index(&dir)?;
    let version = index
        .versions
        .iter_mut()
        .find(|v| v.id == id)
        .ok_or_else(|| CommandError::Io("no such version".into()))?;
    version.pinned = pinned;
    let out = version.clone();
    write_index(&dir, &index)?;
    Ok(out)
}

/// A unified diff from one version to another, for the CLI and MCP.
pub fn diff_versions_blocking(path: String, from: String, to: String) -> Result<String, CommandError> {
    let from = read_version_blocking(path.clone(), from)?;
    let to = read_version_blocking(path, to)?;
    // Bounded: two very different, very large versions would otherwise
    // take as long as they take (past the deadline it gives a coarser diff).
    let diff = similar::TextDiff::configure()
        .timeout(std::time::Duration::from_secs(2))
        .diff_lines(&from.markdown, &to.markdown);
    Ok(diff
        .unified_diff()
        .context_radius(3)
        .header(&format!("version {}", from.version.id), &format!("version {}", to.version.id))
        .to_string())
}

/// Restores a version. The text before the restore is snapshotted first, and
/// the restored text is recorded as a new version, so a restore is itself
/// undoable from the timeline.
pub fn restore_version_blocking(path: String, id: String) -> Result<Version, CommandError> {
    let md = document_path(&path)?;
    // Only over a document: never a link to some other kind of file, a pipe
    // or a device (whose read would never end).
    check_readable(&md, is_document_path)?;
    let content = read_version_blocking(path.clone(), id)?;
    // Keep what is on disk now, if it can be read, before replacing it.
    if let Ok(bytes) = read_capped(&md, DOCUMENT_LIMIT) {
        if let Ok(text) = String::from_utf8(bytes) {
            let _ = record_version_blocking(path.clone(), text, "restore-pre".into(), None);
        }
    }
    atomic_write_user_file(&md, content.markdown.as_bytes())?;
    record_version_blocking(path, content.markdown, "restore".into(), Some(format!("restored {}", content.version.id)))
}

fn prune(index: &mut HistoryIndex, now_ms: i64) {
    let mut keep: HashSet<String> = HashSet::new();
    for v in index.versions.iter().filter(|v| v.pinned) {
        keep.insert(v.id.clone());
    }
    // The newest versions, whatever their source.
    for v in index.versions.iter().take(KEEP_RECENT) {
        keep.insert(v.id.clone());
    }
    // One version per day for the last month.
    let today = now_ms.div_euclid(DAY_MS);
    let mut days = HashSet::new();
    for v in &index.versions {
        let day = v.saved_at_ms.div_euclid(DAY_MS);
        if day <= today && today - day <= KEEP_DAYS && days.insert(day) {
            keep.insert(v.id.clone());
        }
    }
    // A manual save or restore is a deliberate act; keep a generous run of
    // them even when they fall outside the recent window.
    for v in index
        .versions
        .iter()
        .filter(|v| v.source == "manual" || v.source == "restore")
        .take(KEEP_MANUAL)
    {
        keep.insert(v.id.clone());
    }
    index.versions.retain(|v| keep.contains(&v.id));
    if index.versions.len() > MAX_VERSIONS {
        index.versions.truncate(MAX_VERSIONS);
    }
}

fn remove_unreferenced_blobs(dir: &Path, index: &HistoryIndex) {
    let referenced: HashSet<&str> = index.versions.iter().map(|v| v.sha256.as_str()).collect();
    let Ok(entries) = fs::read_dir(blobs_dir(dir)) else {
        return;
    };
    for entry in entries.flatten().take(MAX_VERSIONS * 2) {
        let path = entry.path();
        let Some(stem) = path.file_stem().and_then(|s| s.to_str()) else {
            continue;
        };
        if !is_sha(stem) || referenced.contains(stem) {
            continue;
        }
        // Only our own blob names are ever removed; a link is left alone.
        if entry.file_type().map(|t| t.is_file()).unwrap_or(false) {
            let _ = fs::remove_file(&path);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    fn doc(dir: &Path, name: &str, text: &str) -> String {
        let path = dir.join(name);
        fs::write(&path, text).unwrap();
        path.to_string_lossy().into_owned()
    }

    fn record(path: &str, text: &str, source: &str) -> Version {
        record_version_blocking(path.to_string(), text.to_string(), source.to_string(), None).unwrap()
    }

    #[test]
    fn records_reads_and_restores_versions() {
        let dir = tempdir().unwrap();
        let path = doc(dir.path(), "notes.md", "one\n");
        let first = record(&path, "one\n", "baseline");
        let second = record(&path, "two\n", "manual");
        assert_eq!(first.sha256, sha256_hex(b"one\n"));
        assert_eq!(second.sha256, sha256_hex(b"two\n"));

        let list = list_versions_blocking(path.clone()).unwrap();
        assert_eq!(list.len(), 2);
        assert_eq!(list[0].id, second.id);
        let read = read_version_blocking(path.clone(), first.id.clone()).unwrap();
        assert_eq!(read.markdown, "one\n");

        fs::write(&path, "two\n").unwrap();
        let restored = restore_version_blocking(path.clone(), first.id.clone()).unwrap();
        assert_eq!(restored.source, "restore");
        assert_eq!(fs::read_to_string(&path).unwrap(), "one\n");
        // The pre-restore text is in the timeline too (the manual "two"
        // entry already holds it, so the identical snapshot is not repeated).
        let list = list_versions_blocking(path).unwrap();
        assert!(list.iter().any(|v| v.sha256 == sha256_hex(b"two\n")));
        assert!(list.iter().any(|v| v.source == "restore" && v.sha256 == first.sha256));
    }

    #[test]
    fn identical_content_is_stored_once() {
        let dir = tempdir().unwrap();
        let path = doc(dir.path(), "notes.md", "same\n");
        let first = record(&path, "same\n", "baseline");
        let again = record(&path, "same\n", "manual");
        assert_eq!(first.id, again.id);
        let blobs = fs::read_dir(blobs_dir(&history_dir_for(Path::new(&path)))).unwrap().count();
        assert_eq!(blobs, 1);
        assert_eq!(list_versions_blocking(path).unwrap().len(), 1);
    }

    #[test]
    fn autosaves_are_coalesced_but_manual_saves_are_not() {
        let dir = tempdir().unwrap();
        let path = doc(dir.path(), "notes.md", "a\n");
        record(&path, "a\n", "autosave");
        record(&path, "b\n", "autosave");
        assert_eq!(list_versions_blocking(path.clone()).unwrap().len(), 1);
        record(&path, "c\n", "manual");
        record(&path, "d\n", "autosave");
        assert_eq!(list_versions_blocking(path).unwrap().len(), 3);
    }

    #[test]
    fn pinned_versions_survive_pruning() {
        let dir = tempdir().unwrap();
        let path = doc(dir.path(), "notes.md", "start\n");
        let pinned = record(&path, "pinned\n", "manual");
        set_version_pinned_blocking(path.clone(), pinned.id.clone(), true).unwrap();
        for i in 0..(KEEP_RECENT + 20) {
            record(&path, &format!("v{i}\n"), "manual");
        }
        let list = list_versions_blocking(path).unwrap();
        assert!(list.iter().any(|v| v.id == pinned.id && v.pinned));
        assert!(list.len() <= KEEP_RECENT + KEEP_MANUAL + KEEP_DAYS as usize + 1);
    }

    #[test]
    fn diff_names_both_versions() {
        let dir = tempdir().unwrap();
        let path = doc(dir.path(), "notes.md", "one\n");
        let a = record(&path, "one\n", "manual");
        let b = record(&path, "two\n", "manual");
        let diff = diff_versions_blocking(path, a.id, b.id).unwrap();
        assert!(diff.contains("-one"));
        assert!(diff.contains("+two"));
    }

    #[test]
    fn a_history_folder_that_is_a_link_is_refused() {
        let dir = tempdir().unwrap();
        let path = doc(dir.path(), "notes.md", "x\n");
        let elsewhere = tempdir().unwrap();
        let link = history_dir_for(Path::new(&path));
        #[cfg(unix)]
        std::os::unix::fs::symlink(elsewhere.path(), &link).unwrap();
        #[cfg(windows)]
        {
            // Creating symlinks needs a privilege on Windows; a junction does
            // not, but std has no API for one. Skip when it can't be made.
            if std::os::windows::fs::symlink_dir(elsewhere.path(), &link).is_err() {
                return;
            }
        }
        assert!(record_version_blocking(path.clone(), "x\n".into(), "manual".into(), None).is_err());
        assert!(list_versions_blocking(path).is_err());
    }

    #[test]
    fn refuses_a_document_that_is_not_markdown() {
        let dir = tempdir().unwrap();
        let path = dir.path().join("notes.txt");
        fs::write(&path, "x").unwrap();
        assert!(record_version_blocking(
            path.to_string_lossy().into_owned(),
            "x".into(),
            "manual".into(),
            None
        )
        .is_err());
    }

    #[test]
    fn a_blob_whose_text_is_not_its_checksum_is_refused() {
        let dir = tempdir().unwrap();
        let path = doc(dir.path(), "notes.md", "one
");
        let v = record(&path, "one
", "manual");
        let hist = history_dir_for(Path::new(&path));
        fs::write(blob_path(&hist, &v.sha256), "something else").unwrap();
        assert!(read_version_blocking(path, v.id).is_err());
    }

    #[cfg(unix)]
    #[test]
    fn a_blob_that_is_a_link_is_never_followed() {
        let dir = tempdir().unwrap();
        let path = doc(dir.path(), "notes.md", "one
");
        let v = record(&path, "one
", "manual");
        let secret = dir.path().join("secret.txt");
        fs::write(&secret, "one
").unwrap();
        let blob = blob_path(&history_dir_for(Path::new(&path)), &v.sha256);
        fs::remove_file(&blob).unwrap();
        std::os::unix::fs::symlink(&secret, &blob).unwrap();
        assert!(read_version_blocking(path, v.id).is_err());
    }

    #[test]
    fn no_history_is_made_for_a_document_that_isnt_there() {
        let dir = tempdir().unwrap();
        let path = dir.path().join("deep").join("missing.md");
        assert!(record_version_blocking(path.to_string_lossy().into_owned(), "x".into(), "manual".into(), None).is_err());
        assert!(!dir.path().join("deep").exists());
    }

    #[cfg(unix)]
    #[test]
    fn restore_refuses_a_document_that_links_to_another_kind_of_file() {
        let dir = tempdir().unwrap();
        let path = doc(dir.path(), "notes.md", "one
");
        let v = record(&path, "one
", "manual");
        let secret = dir.path().join("id_rsa");
        fs::write(&secret, "KEY").unwrap();
        fs::remove_file(&path).unwrap();
        std::os::unix::fs::symlink(&secret, &path).unwrap();
        assert!(restore_version_blocking(path, v.id).is_err());
        assert_eq!(fs::read_to_string(&secret).unwrap(), "KEY");
    }

    #[test]
    fn a_planted_index_with_huge_entries_is_trimmed() {
        let dir = tempdir().unwrap();
        let path = doc(dir.path(), "notes.md", "one
");
        let v = record(&path, "one
", "manual");
        let hist = history_dir_for(Path::new(&path));
        let mut index = read_index(&hist).unwrap();
        let mut bad = index.versions[0].clone();
        bad.id = "x".repeat(10_000);
        index.versions.push(bad);
        write_index(&hist, &index).unwrap();
        let listed = list_versions_blocking(path).unwrap();
        assert_eq!(listed.iter().map(|x| x.id.clone()).collect::<Vec<_>>(), vec![v.id]);
    }
}
