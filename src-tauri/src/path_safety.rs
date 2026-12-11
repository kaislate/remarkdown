//! What a path is, before anything is allowed to look at it: a network or
//! device path, an automounted folder, a link that leads off this machine.
//!
//! Pure (std only), and shared: the app's asset protocol and sidecar writes
//! use it, and so does the headless CLI, which must not link the webview
//! stack. On Windows merely looking a network path up connects to the host
//! and signs in with the user's password hash, so these are string and
//! component tests made before any filesystem call.

use std::path::{Component, Path, PathBuf};

/// A path Windows reaches over the network, or a device path: \\host\share,
/// \\?\…, \\.\… (either slash, in any mix) and NT's own \??\ prefix. On
/// Windows merely looking one up connects to the host and signs in with the
/// user's password hash. A plain string test, so it reads the same on
/// every host; a document's pictures never take these forms.
pub fn is_network_or_device_path(path: &str) -> bool {
    let b = path.trim_start().as_bytes();
    let sep = |i: usize| matches!(b.get(i), Some(b'\\' | b'/'));
    (sep(0) && sep(1)) || (sep(0) && b.get(1..3) == Some(b"??") && sep(3))
}

/// A folder macOS mounts from another host the first time anything looks
/// in it: /net/<host> and /Network/…, as Linux's autofs often does for /net
/// too. That includes the pictures of a document opened from /net itself:
/// nothing here knows which host the document came from, and macOS has had
/// /net off by default since 10.15. Other automount roots (/afs, a custom
/// autofs map) aren't known. macOS also reaches the same folders through
/// /System/Volumes/Data, its data volume's own path.
pub fn is_automount_path(path: &str) -> bool {
    let parts: Vec<Component> = Path::new(path).components().take(5).collect();
    let named = |i: usize, names: &[&str]| {
        matches!(parts.get(i), Some(Component::Normal(name))
            if names.iter().any(|n| name.eq_ignore_ascii_case(n)))
    };
    let first = if named(1, &["System"]) && named(2, &["Volumes"]) && named(3, &["Data"]) { 4 } else { 1 };
    parts.first() == Some(&Component::RootDir) && named(first, &["net", "network"])
}

/// Whether a link's target stays on this machine's disks: a drive, a
/// mounted volume, or a path with no prefix that isn't a network one.
pub fn is_local_disk(target: &Path) -> bool {
    match target.components().next() {
        Some(Component::Prefix(p)) => match p.kind() {
            std::path::Prefix::Disk(_) | std::path::Prefix::VerbatimDisk(_) => true,
            std::path::Prefix::Verbatim(name) => name
                .to_string_lossy()
                .to_ascii_lowercase()
                .starts_with("volume{"),
            _ => false,
        },
        _ => !is_network_or_device_path(&target.to_string_lossy()),
    }
}

/// What a step of a path is on disk, looked at without following it.
pub enum Entry {
    Missing,
    Plain,
    /// A symlink or a junction, and where it leads (None: unreadable).
    Link(Option<PathBuf>),
}

pub fn on_disk(at: &Path) -> Entry {
    match std::fs::symlink_metadata(at) {
        Err(_) => Entry::Missing,
        Ok(meta) if !meta.file_type().is_symlink() => Entry::Plain,
        Ok(_) => Entry::Link(std::fs::read_link(at).ok()),
    }
}

/// Whether opening `path` would pass through a link (a symlink or a
/// junction) to a network share or into an automounted folder, at the
/// picture or any folder above it. Each step is looked at without following
/// it, and a link only after its target has been checked, so nothing beyond
/// a bad link is ever touched. The walk goes on from where a link really
/// leads, the way the OS follows one, so a `..` in a later link climbs from
/// there.
pub fn links_to_network(path: &Path, look: &impl Fn(&Path) -> Entry) -> bool {
    // What's left to walk, last part first.
    let mut rest: Vec<PathBuf> = steps(path);
    let mut at = PathBuf::new();
    let mut links = 0;
    while let Some(part) = rest.pop() {
        if part.as_os_str() == ".." {
            at.pop();
            continue;
        }
        // A drive or root replaces what came before, as push does.
        at.push(&part);
        if !matches!(part.components().next(), Some(Component::Normal(_))) {
            continue;
        }
        // Looking in /net/<host> is what mounts it. (On Windows a link's
        // target is on a drive, so this never matches there.)
        if is_automount_path(&at.to_string_lossy()) {
            return true;
        }
        let target = match look(&at) {
            // Missing as we read it, but after a link maybe not as Windows
            // reads it, so then it's refused. A plain missing picture is
            // left for the open to report.
            Entry::Missing => return links > 0,
            Entry::Plain => continue,
            Entry::Link(None) => return true,
            Entry::Link(Some(target)) => target,
        };
        links += 1;
        if links > 32 || !is_local_disk(&target) {
            return true;
        }
        // A relative target is relative to the link's folder; a rooted one
        // (\x on Windows) keeps that folder's drive.
        at.pop();
        rest.extend(steps(&target));
    }
    false
}

/// Whether the file at `path` is a link that leads to a network share or
/// into an automounted folder, checked as a picture's path is and before
/// anything follows it. For a file the app opens by itself, with no click:
/// the sidecar next to a document. A file that isn't a link is left alone
/// wherever it is, as the document beside it was read from there already;
/// a link beside a document opened from /net is refused, as a picture
/// there is.
pub fn links_off_this_machine(path: &Path) -> bool {
    is_link_off_this_machine(path, &on_disk)
}

/// [`links_off_this_machine`] with the disk lookup given (for tests that
/// pretend one).
pub fn is_link_off_this_machine(path: &Path, look: &impl Fn(&Path) -> Entry) -> bool {
    matches!(look(path), Entry::Link(_)) && links_to_network(path, look)
}

// A path's parts, last first, with `.` dropped.
fn steps(path: &Path) -> Vec<PathBuf> {
    path.components()
        .filter(|c| !matches!(c, Component::CurDir))
        .map(|c| PathBuf::from(c.as_os_str()))
        .rev()
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn knows_a_network_or_device_path_in_any_spelling() {
        for p in [
            r"\\attacker.example\s\pixel.png",
            "//attacker.example/s/pixel.png",
            r"\/attacker.example/s/pixel.png",
            r"\\?\UNC\attacker.example\s\pixel.png",
            r"\\.\pipe\pixel",
            "//?/C:/Users/me/pixel.png",
            r"\??\UNC\attacker.example\s\pixel.png",
            " \\\\attacker.example\\s\\pixel.png",
        ] {
            assert!(is_network_or_device_path(p), "{p:?}");
        }
        for p in ["C:/Users/me/a.png", r"C:\Users\me\a.png", "/home/me/a.png", "img/a.png", "?/a.png"] {
            assert!(!is_network_or_device_path(p), "{p:?}");
        }
    }

    #[test]
    fn knows_an_automounted_folder() {
        for p in ["/net/attacker.example/export/x.png", "/Network/Servers/attacker.example/x.png", "/net"] {
            assert!(is_automount_path(p), "{p:?}");
        }
        for p in ["/Users/me/net/x.png", "/network.png", "/System/net/x.png", "net/x.png", "C:/net/x.png"] {
            assert!(!is_automount_path(p), "{p:?}");
        }
    }
}
