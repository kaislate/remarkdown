//! The document core: reading a Markdown document and its annotations, and
//! writing them back - capped, checked and atomic. Here, in the shared core,
//! because the app's commands and the headless CLI both do exactly this;
//! commands.rs keeps the Tauri wrappers.

use sha2::{Digest, Sha256};
use std::fs;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::doc_paths::{check_readable, document_path, is_document_path, is_sidecar_name, why_unreadable};
use crate::error::CommandError;

pub fn sidecar_path_for(md_path: &Path) -> PathBuf {
    let mut s = md_path.as_os_str().to_owned();
    s.push(".remarkdown.json");
    PathBuf::from(s)
}

// Paths reach these commands from the frontend, and a document or sidecar
// can come from someone else (a cloned repo, a tarball). Reads are capped so
// a link to /dev/zero or a FIFO can't hang the app or eat all its memory.
// Neither limit is anywhere near a real file: the largest markdown files
// people keep are a few MB, and a 50 MB one would already take minutes to
// render. Annotation files warn at 2 MB (save.ts), and drawings are what
// make them big; 64 MB is 30 times that.
pub const DOCUMENT_LIMIT: u64 = 50 * 1024 * 1024;
pub const SIDECAR_LIMIT: u64 = 64 * 1024 * 1024;

#[derive(Debug)]
pub enum ReadRefused {
    /// A folder, FIFO, device, socket... anything but an ordinary file.
    NotAFile,
    TooLarge,
    Io(std::io::Error),
}

impl From<std::io::Error> for ReadRefused {
    fn from(e: std::io::Error) -> Self { ReadRefused::Io(e) }
}

/// Opens `path` to read. On macOS and Linux it doesn't wait: opening a FIFO
/// blocks until something writes to it, and a path looked at a moment ago
/// can have been swapped for one since. O_NONBLOCK changes nothing for an
/// ordinary file.
pub fn open_to_read(path: &Path) -> std::io::Result<fs::File> {
    let mut options = fs::OpenOptions::new();
    options.read(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.custom_flags(libc::O_NONBLOCK);
    }
    options.open(path)
}

/// Reads `path` whole, if it's an ordinary file of at most `limit` bytes.
/// Symlinks are followed, so a linked file still opens.
pub fn read_capped(path: &Path, limit: u64) -> Result<Vec<u8>, ReadRefused> {
    use std::io::Read;
    // Check before opening, and the opened file too, in case the path
    // changed between (see open_to_read).
    if !fs::metadata(path)?.is_file() {
        return Err(ReadRefused::NotAFile);
    }
    let file = open_to_read(path)?;
    let meta = file.metadata()?;
    if !meta.is_file() {
        return Err(ReadRefused::NotAFile);
    }
    // A file can grow after metadata() looks at it, so the read itself is
    // capped too: one byte past the limit is enough to know it's too big.
    let mut bytes = Vec::with_capacity(meta.len().min(limit) as usize);
    file.take(limit + 1).read_to_end(&mut bytes)?;
    if bytes.len() as u64 > limit {
        return Err(ReadRefused::TooLarge);
    }
    Ok(bytes)
}

#[derive(Debug, Serialize)]
pub struct ReadDocumentResult {
    pub path: String,
    pub dir: String,
    pub markdown: String,
    pub sidecar_raw: Option<String>,
    /// sha256 of the sidecar bytes as read: what a save must still find on
    /// disk (write_sidecar's expected_sha256), so an annotation file changed
    /// by another program meanwhile is never silently overwritten.
    pub sidecar_sha256: Option<String>,
    /// A sidecar is there but will never load: it's too large, isn't an
    /// ordinary file, or isn't text. The frontend offers to back it up, as
    /// for a corrupt one.
    pub sidecar_unreadable: bool,
    pub sha256: String,
    pub bytes: u64,
}

pub fn write_sidecar_blocking(
    md_path: String,
    json: String,
    expected: SidecarExpect,
) -> Result<String, CommandError> {
    let md = document_path(&md_path)?;
    let sc = sidecar_path_for(&md);
    if expected != SidecarExpect::Any {
        check_sidecar_unchanged(&sc, &expected)?;
    }
    crate::sidecar::atomic_write_user_file(&sc, json.as_bytes())?;
    Ok(sha256_hex(json.as_bytes()))
}

// Whether the annotations file is still the version `expected` names.
fn check_sidecar_unchanged(sc: &Path, expected: &SidecarExpect) -> Result<(), CommandError> {
    // Hashed as it streams in, like the document's check. Not opening
    // anything but an ordinary file keeps a FIFO from blocking forever; a
    // file that can't be hashed (locked, say) is an error, not a reason to
    // write over whatever it holds.
    let disk = match fs::symlink_metadata(sc) {
        // A link (a cloned repo can ship one): never read through one that
        // leaves this machine, which would reach the host and may sign in
        // to it. The write replaces the link with a plain file anyway.
        Ok(meta) if meta.file_type().is_symlink() => {
            if crate::path_safety::links_off_this_machine(sc) {
                return Err(CommandError::Conflict(String::new()));
            }
            open_to_read(sc).and_then(sha256_of_reader)?
        }
        Ok(meta) if meta.is_file() => open_to_read(sc).and_then(sha256_of_reader)?,
        // Not an ordinary file: the write replaces it, as before.
        Ok(_) => return Ok(()),
        // Gone since it was read: the document's own rule, write it (our
        // annotations are the only copy left).
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        Err(e) => return Err(e.into()),
    };
    let still_ours = match expected {
        SidecarExpect::Sha(sha) => *sha == disk,
        SidecarExpect::Absent => false,
        SidecarExpect::Any => true,
    };
    if still_ours {
        Ok(())
    } else {
        Err(CommandError::Conflict(disk))
    }
}

// The app-state commands below write their file with an fsync (sidecar.rs),
// which can take tens of milliseconds on a slow disk or a synced folder. They
// run on a worker thread for it, like the document commands, so the window
// never waits: a sync command runs on the main thread, the one that draws.
pub fn sha256_hex(bytes: &[u8]) -> String {
    let mut hasher = Sha256::new();
    hasher.update(bytes);
    hex(&hasher.finalize())
}

pub fn sha256_of_reader(mut reader: impl std::io::Read) -> std::io::Result<String> {
    let mut hasher = Sha256::new();
    let mut buf = [0u8; 64 * 1024];
    loop {
        let n = match reader.read(&mut buf) {
            Ok(0) => break,
            Ok(n) => n,
            Err(e) if e.kind() == std::io::ErrorKind::Interrupted => continue,
            Err(e) => return Err(e),
        };
        hasher.update(&buf[..n]);
    }
    Ok(hex(&hasher.finalize()))
}

// Lowercase hex, two digits a byte (a digest's usual spelling).
pub fn hex(bytes: &[u8]) -> String {
    use std::fmt::Write;
    let mut s = String::with_capacity(bytes.len() * 2);
    for b in bytes {
        let _ = write!(s, "{b:02x}");
    }
    s
}
// A document's bytes, refused the way read_document refuses them.
fn read_document_bytes(md_path: &Path) -> Result<Vec<u8>, CommandError> {
    match read_capped(md_path, DOCUMENT_LIMIT) {
        Ok(bytes) => Ok(bytes),
        Err(ReadRefused::NotAFile) => Err(CommandError::Io("it isn't an ordinary file".into())),
        Err(ReadRefused::TooLarge) => {
            Err(CommandError::Io("the file is too large (over 50 MB)".into()))
        }
        Err(ReadRefused::Io(e)) => Err(e.into()),
    }
}

pub fn read_document_blocking(path: String) -> Result<ReadDocumentResult, CommandError> {
    let md_path = document_path(&path)?;
    check_readable(&md_path, is_document_path)?;
    let bytes = read_document_bytes(&md_path)?;
    let sha256 = sha256_hex(&bytes);
    let byte_len = bytes.len() as u64;
    let markdown = String::from_utf8(bytes).map_err(|_| CommandError::NotUtf8)?;

    let sc_path = sidecar_path_for(&md_path);
    let mut sidecar_unreadable = false;
    let mut sidecar_sha256 = None;
    // Looked at without following it. The sidecar is read with no click,
    // and a cloned repo keeps its links: following one to a share would
    // sign in to that host (and wait on it), and one into /net would mount
    // it. Such a link is never followed and will never load.
    let sidecar_raw = if fs::symlink_metadata(&sc_path).is_err() {
        None
    } else if crate::path_safety::links_off_this_machine(&sc_path) {
        sidecar_unreadable = true;
        None
    } else {
        // A sidecar that will never load (too large, not an ordinary file,
        // not text) doesn't keep the document from opening; the frontend
        // offers to back it up. Any other error may pass (a file another
        // program has open, a cloud file not downloaded yet), and backing
        // the sidecar up would hide its annotations from the user, so the
        // document fails to open with the error, as it always has. Only a
        // sidecar that has gone since it was looked at counts as none. One
        // that links to a file that isn't a sidecar (check_readable) is
        // never read, and will never load either.
        let read = match why_unreadable(&sc_path, is_sidecar_name) {
            Ok(None) => read_capped(&sc_path, SIDECAR_LIMIT),
            Ok(Some(_)) => Err(ReadRefused::NotAFile),
            Err(e) => Err(ReadRefused::Io(e)),
        };
        match read {
            Ok(raw) => {
                // Hashed before it is turned into text: a save compares the
                // file's bytes on disk with this.
                let sha = sha256_hex(&raw);
                match String::from_utf8(raw) {
                    Ok(text) => {
                        sidecar_sha256 = Some(sha);
                        Some(text)
                    }
                    Err(_) => {
                        sidecar_unreadable = true;
                        None
                    }
                }
            }
            Err(ReadRefused::NotAFile | ReadRefused::TooLarge) => {
                sidecar_unreadable = true;
                None
            }
            Err(ReadRefused::Io(e)) if e.kind() == std::io::ErrorKind::NotFound => None,
            Err(ReadRefused::Io(e)) => return Err(e.into()),
        }
    };

    let dir = md_path
        .parent()
        .map(|p| p.to_string_lossy().into_owned())
        .unwrap_or_default();

    Ok(ReadDocumentResult {
        path: md_path.to_string_lossy().into_owned(),
        dir,
        markdown,
        sidecar_raw,
        sidecar_sha256,
        sidecar_unreadable,
        sha256,
        bytes: byte_len,
    })
}

/// What a tab believes the annotations file holds, for write_sidecar.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum SidecarExpect {
    /// It read or wrote this sha.
    Sha(String),
    /// It saw no file at all: one that appeared since is someone else's.
    Absent,
    /// Nothing to check (a file this tab never read, or one just set aside).
    Any,
}


#[cfg(test)]
mod digest_tests {
    use super::*;

    // The spelling stored in sidecars and version history: lowercase hex of
    // the SHA-256, the same for bytes and for a reader.
    #[test]
    fn sha256_is_the_standard_lowercase_hex() {
        let abc = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";
        assert_eq!(sha256_hex(b"abc"), abc);
        assert_eq!(sha256_of_reader(&b"abc"[..]).unwrap(), abc);
        assert_eq!(
            sha256_hex(b""),
            "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"
        );
    }
}
