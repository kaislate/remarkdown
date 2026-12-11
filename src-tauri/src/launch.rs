use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::Mutex;

use tauri::{AppHandle, Emitter, Manager, WebviewUrl, WebviewWindowBuilder};

use crate::commands::CommandError;

/// Files handed to us by the OS (double-click, "Open with", command line)
/// that the frontend hasn't picked up yet, each with the lines to show if
/// it was named with one (`notes.md:42`). Filled from argv at startup and
/// from the single-instance callback when a second launch forwards its
/// argv; drained by the `take_pending_opens` command. Queuing (rather than
/// emitting the paths directly) means a double-click that lands while the
/// webview is still booting is never lost.
#[derive(Default)]
pub struct PendingOpens(Mutex<Vec<PendingOpen>>);

impl PendingOpens {
    pub fn push(&self, opens: Vec<PendingOpen>) {
        self.0.lock().unwrap().extend(opens);
    }
    pub fn take(&self) -> Vec<PendingOpen> {
        std::mem::take(&mut *self.0.lock().unwrap())
    }
}

/// A file to open, and the source lines to land on (1-based, inclusive).
/// Only these numbers ever travel with a path: never the text that came
/// after it.
#[derive(Debug, Clone, PartialEq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PendingOpen {
    pub path: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub line: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub end_line: Option<u32>,
}

impl PendingOpen {
    // Only tests build one without a real file behind it.
    #[cfg(test)]
    pub fn plain(path: impl Into<String>) -> Self {
        PendingOpen { path: path.into(), line: None, end_line: None }
    }
}

/// `notes.md:42` -> (`notes.md`, lines 42-42). Tools name a place in a file
/// as `:42`, `:42-50`, `:42:7` (line and column; the column is ignored),
/// `#L42` or `#L42-L50`. A suffix counts only straight after a document
/// extension and only when the rest is exactly one of those, so a drive
/// (`C:\...`) or anything else stays part of the path, as written.
///
/// This runs BEFORE anything looks at the disk: on Windows `notes.md:42`
/// names the NTFS stream "42" inside notes.md, so checking the whole
/// argument first would read a stream instead of the file. What isn't a
/// place is left alone, and a stream name stays refused later on
/// (doc_paths.rs).
pub fn split_place(arg: &str) -> (&str, Option<(u32, u32)>) {
    for (i, c) in arg.char_indices() {
        if c != ':' && c != '#' {
            continue;
        }
        let (path, rest) = (&arg[..i], &arg[i + 1..]);
        if !has_document_extension(path) {
            continue;
        }
        let place = if c == ':' { colon_place(rest) } else { hash_place(rest) };
        if let Some((a, b)) = place {
            return (path, Some((a.min(b), a.max(b))));
        }
    }
    (arg, None)
}

fn has_document_extension(path: &str) -> bool {
    let lower = path.to_ascii_lowercase();
    remarkdown::doc_paths::DOCUMENT_EXTS.iter().any(|ext| lower.ends_with(&format!(".{ext}")))
}

/// A line number: one to seven digits, not zero.
fn line_number(s: &str) -> Option<u32> {
    if s.is_empty() || s.len() > 7 || !s.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    s.parse().ok().filter(|n| *n > 0)
}

// `42`, `42-50`, `42:7`.
fn colon_place(rest: &str) -> Option<(u32, u32)> {
    if let Some((a, b)) = rest.split_once('-') {
        return Some((line_number(a)?, line_number(b)?));
    }
    if let Some((a, col)) = rest.split_once(':') {
        line_number(col)?;
        let a = line_number(a)?;
        return Some((a, a));
    }
    let a = line_number(rest)?;
    Some((a, a))
}

// `L42`, `L42-L50`, `L42-50`.
fn hash_place(rest: &str) -> Option<(u32, u32)> {
    let rest = rest.strip_prefix('L')?;
    if let Some((a, b)) = rest.split_once('-') {
        return Some((line_number(a)?, line_number(b.strip_prefix('L').unwrap_or(b))?));
    }
    let a = line_number(rest)?;
    Some((a, a))
}

/// argv -> existing files to open. Skips argv[0] (the exe) and `-flags`,
/// takes a line suffix off each (split_place), resolves relative paths
/// against `cwd` (the launching process's working dir), drops anything
/// that isn't an existing file, and de-dupes while preserving first-seen
/// order (the first mention's place wins).
pub fn extract_open_paths(argv: &[String], cwd: &Path) -> Vec<PendingOpen> {
    existing_files(argv.iter().skip(1).filter(|arg| !arg.starts_with('-')).map(|arg| {
        let (path, place) = split_place(arg);
        let p = Path::new(path);
        (if p.is_absolute() { p.to_path_buf() } else { cwd.join(p) }, place)
    }))
}

/// Finder's file:// URLs (a Mac "Open With" or a drop on the Dock icon) ->
/// existing file paths, by the same rules as argv. Anything that isn't a
/// local file URL is dropped. Pure, so it's tested on every OS even though
/// only a Mac ever calls it.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub fn paths_from_file_urls(urls: &[tauri::Url]) -> Vec<PendingOpen> {
    existing_files(
        urls.iter()
            .filter(|u| u.scheme() == "file")
            .filter_map(|u| u.to_file_path().ok())
            .map(|p| (p, None)),
    )
}

/// Absolute candidates -> the ones that are existing files, by normalized
/// path, de-duped in first-seen order.
fn existing_files(candidates: impl Iterator<Item = (PathBuf, Option<(u32, u32)>)>) -> Vec<PendingOpen> {
    let mut out: Vec<PendingOpen> = Vec::new();
    for (abs, place) in candidates.map(|(p, place)| (normalize(&p), place)) {
        if !abs.is_file() {
            continue;
        }
        let path = abs.to_string_lossy().into_owned();
        if !out.iter().any(|o| o.path == path) {
            out.push(PendingOpen { path, line: place.map(|p| p.0), end_line: place.map(|p| p.1) });
        }
    }
    out
}

/// Lexically resolve `.` and `..` so `.\a.md`, `sub\..\a.md` and `a.md`
/// name the same file (the frontend de-dupes open tabs by path).
fn normalize(p: &Path) -> PathBuf {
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

static NEXT_WINDOW: AtomicU32 = AtomicU32::new(1);

/// Labels for "new window per file" windows. Atomic, so concurrent opens
/// can't both pick the same free label.
pub fn next_window_label() -> String {
    format!("doc-{}", NEXT_WINDOW.fetch_add(1, Ordering::Relaxed))
}

/// Queue `paths` and bring a window forward. Called from the single-
/// instance callback when the user double-clicks a file (or re-launches
/// the app) while it's already running. Emits even when `paths` is empty
/// so a plain re-launch just focuses the existing window.
pub fn enqueue_and_notify(app: &AppHandle, opens: Vec<PendingOpen>) {
    app.state::<PendingOpens>().push(opens);
    let windows = app.webview_windows();
    let target = windows
        .values()
        .find(|w| w.is_focused().unwrap_or(false))
        .or_else(|| windows.get("main"))
        .or_else(|| windows.values().next());
    if let Some(w) = target {
        let _ = w.unminimize();
        let _ = w.show();
        let _ = w.set_focus();
        let _ = app.emit_to(w.label(), "open-requested", ());
    }
}

#[tauri::command]
pub fn take_pending_opens(app: AppHandle) -> Vec<PendingOpen> {
    app.state::<PendingOpens>().take()
}

/// Where a Mac window's traffic lights sit (logical px from the top-left),
/// the same in every window: tauri.macos.conf.json places the first
/// window's there too (a test keeps the two in step). The page's left
/// column steps down by --chrome-inset-top (theme.css) to clear them.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
const MAC_TRAFFIC_LIGHTS: (f64, f64) = (15.0, 20.0);

/// Opens `path` in a new top-level window ("new window per file" mode).
/// The path reaches the new webview through an init-script global rather
/// than the URL, so Windows paths need no URL encoding; so do the lines to
/// land on, if any (numbers only). Must be async: creating a window from a
/// synchronous command deadlocks on Windows.
#[tauri::command]
pub async fn open_document_window(
    app: AppHandle,
    path: String,
    line: Option<u32>,
    end_line: Option<u32>,
) -> Result<(), CommandError> {
    let label = next_window_label();
    let path_js = serde_json::to_string(&path).map_err(|e| CommandError::Io(e.to_string()))?;
    let at_js = match line {
        Some(l) => format!("window.__RMD_OPEN_AT__ = {{ line: {l}, endLine: {} }};", end_line.unwrap_or(l).max(l)),
        None => String::new(),
    };
    let builder = WebviewWindowBuilder::new(&app, label, WebviewUrl::App("index.html".into()))
        .title("remarkdown")
        .inner_size(1100.0, 780.0)
        .min_inner_size(600.0, 400.0);
    // A Mac window keeps its own traffic lights, over the page in the
    // top-left corner, like the first window (tauri.macos.conf.json);
    // everywhere else the window is frameless and the page draws its own.
    #[cfg(target_os = "macos")]
    let builder = builder
        .decorations(true)
        .title_bar_style(tauri::TitleBarStyle::Overlay)
        .hidden_title(true)
        .traffic_light_position(tauri::LogicalPosition::new(MAC_TRAFFIC_LIGHTS.0, MAC_TRAFFIC_LIGHTS.1));
    #[cfg(not(target_os = "macos"))]
    let builder = builder.decorations(false);
    let dev_url = crate::navigation::dev_url(&app);
    crate::navigation::lock_to_app(builder, dev_url)
        .initialization_script(crate::desktop_env::init_script())
        .initialization_script(format!("window.__RMD_OPEN__ = {path_js};{at_js}"))
        .build()
        .map_err(|e| CommandError::Io(e.to_string()))?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn paths(v: Vec<PendingOpen>) -> Vec<String> {
        v.into_iter().map(|o| o.path).collect()
    }

    #[test]
    fn line_suffixes_after_a_document_extension_are_places() {
        assert_eq!(split_place("a.md:42"), ("a.md", Some((42, 42))));
        assert_eq!(split_place("a.md:42-50"), ("a.md", Some((42, 50))));
        assert_eq!(split_place("a.md:42:7"), ("a.md", Some((42, 42))));
        assert_eq!(split_place("a.md#L42"), ("a.md", Some((42, 42))));
        assert_eq!(split_place("a.md#L42-L50"), ("a.md", Some((42, 50))));
        assert_eq!(split_place("a.md#L42-50"), ("a.md", Some((42, 50))));
        assert_eq!(split_place("Notes.MARKDOWN:3"), ("Notes.MARKDOWN", Some((3, 3))));
        // A backwards range is the same lines.
        assert_eq!(split_place("a.md:50-42"), ("a.md", Some((42, 50))));
    }

    #[test]
    fn anything_else_is_left_as_written() {
        // A drive colon is not a line.
        assert_eq!(split_place(r"C:\x\a.md"), (r"C:\x\a.md", None));
        // Not digits: a stream name on Windows, which stays refused.
        assert_eq!(split_place("a.md:abc"), ("a.md:abc", None));
        // Only directly after a document extension.
        assert_eq!(split_place("a.txt:4"), ("a.txt:4", None));
        assert_eq!(split_place("a:4"), ("a:4", None));
        // At most seven digits; line 0 isn't a line.
        assert_eq!(split_place("a.md:12345678"), ("a.md:12345678", None));
        assert_eq!(split_place("a.md:0"), ("a.md:0", None));
        assert_eq!(split_place("a.md#L"), ("a.md#L", None));
        assert_eq!(split_place("a.md#setup"), ("a.md#setup", None));
        assert_eq!(split_place("a.md:4-"), ("a.md:4-", None));
    }

    #[test]
    fn argv_with_a_line_opens_the_file_at_it() {
        let dir = tempfile::tempdir().unwrap();
        let a = dir.path().join("a.md");
        std::fs::write(&a, "x").unwrap();
        let argv = vec!["exe".to_string(), format!("{}:42-50", a.to_string_lossy())];
        let got = extract_open_paths(&argv, dir.path());
        assert_eq!(got, vec![PendingOpen { path: a.to_string_lossy().into_owned(), line: Some(42), end_line: Some(50) }]);
        let rel = extract_open_paths(&["exe".into(), "a.md#L7".into()], dir.path());
        assert_eq!((rel[0].line, rel[0].end_line), (Some(7), Some(7)));
    }

    #[test]
    fn the_same_file_twice_keeps_the_first_place() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("a.md"), "x").unwrap();
        let got = extract_open_paths(&["exe".into(), "a.md:3".into(), "a.md".into(), "a.md:9".into()], dir.path());
        assert_eq!(got.len(), 1);
        assert_eq!(got[0].line, Some(3));
    }

    #[test]
    fn a_missing_file_with_a_line_is_dropped() {
        let dir = tempfile::tempdir().unwrap();
        assert!(extract_open_paths(&["exe".into(), "gone.md:4".into()], dir.path()).is_empty());
    }

    #[test]
    fn pending_opens_reach_the_page_in_camel_case() {
        let o = PendingOpen { path: "a.md".into(), line: Some(1), end_line: Some(2) };
        assert_eq!(serde_json::to_value(&o).unwrap(), serde_json::json!({ "path": "a.md", "line": 1, "endLine": 2 }));
        let plain = serde_json::to_value(PendingOpen::plain("b.md")).unwrap();
        assert_eq!(plain, serde_json::json!({ "path": "b.md" }));
    }

    #[test]
    fn skips_exe_and_flags_and_keeps_existing_files() {
        let dir = tempfile::tempdir().unwrap();
        let a = dir.path().join("a.md");
        std::fs::write(&a, "x").unwrap();
        let argv = vec![
            "remarkdown.exe".to_string(),
            "--flag".to_string(),
            a.to_string_lossy().into_owned(),
        ];
        assert_eq!(paths(extract_open_paths(&argv, dir.path())), vec![a.to_string_lossy().into_owned()]);
    }

    #[test]
    fn resolves_relative_paths_against_cwd() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("b.md"), "x").unwrap();
        let argv = vec!["exe".to_string(), "b.md".to_string()];
        assert_eq!(
            paths(extract_open_paths(&argv, dir.path())),
            vec![dir.path().join("b.md").to_string_lossy().into_owned()]
        );
    }

    #[test]
    fn drops_missing_and_dedupes_preserving_order() {
        let dir = tempfile::tempdir().unwrap();
        let a = dir.path().join("a.md");
        let b = dir.path().join("b.md");
        std::fs::write(&a, "x").unwrap();
        std::fs::write(&b, "x").unwrap();
        let sa = a.to_string_lossy().into_owned();
        let sb = b.to_string_lossy().into_owned();
        let argv = vec!["exe".into(), sb.clone(), "missing.md".into(), sa.clone(), sb.clone()];
        assert_eq!(paths(extract_open_paths(&argv, dir.path())), vec![sb, sa]);
    }

    #[test]
    fn directories_are_not_files() {
        let dir = tempfile::tempdir().unwrap();
        let argv = vec!["exe".to_string(), dir.path().to_string_lossy().into_owned()];
        assert!(paths(extract_open_paths(&argv, dir.path())).is_empty());
    }

    #[test]
    fn dot_segments_resolve_to_the_same_path() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::create_dir(dir.path().join("sub")).unwrap();
        std::fs::write(dir.path().join("a.md"), "x").unwrap();
        let plain = paths(extract_open_paths(&["exe".into(), "a.md".into()], dir.path()));
        let dotted = paths(extract_open_paths(&["exe".into(), "./a.md".into()], dir.path()));
        let parent = paths(extract_open_paths(&["exe".into(), "sub/../a.md".into()], dir.path()));
        assert_eq!(plain.len(), 1);
        assert_eq!(dotted, plain);
        assert_eq!(parent, plain);
    }

    // A backslash only separates on Windows. On a Mac or Linux it's part of
    // the file name, so `.\a.md` there names a different, missing file.
    #[cfg(windows)]
    #[test]
    fn backslash_dot_segments_resolve_to_the_same_path() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::create_dir(dir.path().join("sub")).unwrap();
        std::fs::write(dir.path().join("a.md"), "x").unwrap();
        let plain = paths(extract_open_paths(&["exe".into(), "a.md".into()], dir.path()));
        let dotted = paths(extract_open_paths(&["exe".into(), r".\a.md".into()], dir.path()));
        let parent = paths(extract_open_paths(&["exe".into(), r"sub\..\a.md".into()], dir.path()));
        assert_eq!(plain.len(), 1);
        assert_eq!(dotted, plain);
        assert_eq!(parent, plain);
    }

    // Finder hands over file:// URLs, percent-encoded: spaces, accents and
    // apostrophes must come back as the real path.
    #[test]
    fn file_url_for_an_existing_file_becomes_its_path() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::create_dir(dir.path().join("My Notes")).unwrap();
        let file = dir.path().join("My Notes").join("Ünïcode's.md");
        std::fs::write(&file, "x").unwrap();
        let url = tauri::Url::from_file_path(&file).unwrap();
        assert!(url.as_str().contains("My%20Notes"));
        assert_eq!(paths(paths_from_file_urls(&[url])), vec![file.to_string_lossy().into_owned()]);
    }

    #[test]
    fn non_file_urls_and_missing_files_are_dropped() {
        let dir = tempfile::tempdir().unwrap();
        let missing = tauri::Url::from_file_path(dir.path().join("gone.md")).unwrap();
        let web = tauri::Url::parse("https://example.com/a.md").unwrap();
        let folder = tauri::Url::from_file_path(dir.path()).unwrap();
        assert!(paths(paths_from_file_urls(&[web, missing, folder])).is_empty());
    }

    #[test]
    fn file_urls_are_deduped_in_order() {
        let dir = tempfile::tempdir().unwrap();
        let a = dir.path().join("a.md");
        let b = dir.path().join("b.md");
        std::fs::write(&a, "x").unwrap();
        std::fs::write(&b, "x").unwrap();
        let ua = tauri::Url::from_file_path(&a).unwrap();
        let ub = tauri::Url::from_file_path(&b).unwrap();
        assert_eq!(
            paths(paths_from_file_urls(&[ub.clone(), ua.clone(), ub])),
            vec![b.to_string_lossy().into_owned(), a.to_string_lossy().into_owned()]
        );
    }

    #[test]
    fn window_labels_are_unique() {
        let a = next_window_label();
        let b = next_window_label();
        assert_ne!(a, b);
        assert!(a.starts_with("doc-"));
    }

    // RFC 7396, the way Tauri lays tauri.macos.conf.json over tauri.conf.json:
    // objects merge key by key, anything else (arrays included) is replaced.
    fn merge_patch(target: &mut serde_json::Value, patch: &serde_json::Value) {
        let Some(patch) = patch.as_object() else {
            *target = patch.clone();
            return;
        };
        if !target.is_object() {
            *target = serde_json::Value::Object(Default::default());
        }
        let t = target.as_object_mut().unwrap();
        for (k, v) in patch {
            if v.is_null() {
                t.remove(k);
            } else {
                merge_patch(t.entry(k.clone()).or_insert(serde_json::Value::Null), v);
            }
        }
    }

    // Only a Mac build ever reads tauri.macos.conf.json, so it's checked
    // here, on every OS: it must still be a valid config once merged, keep
    // the window exactly as everywhere else bar the title bar (the window
    // list is replaced whole, so a forgotten field would silently go), and
    // put the traffic lights where document windows put them.
    #[test]
    fn mac_config_is_the_same_window_with_the_traffic_lights() {
        let base: serde_json::Value = serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();
        let mac: serde_json::Value = serde_json::from_str(include_str!("../tauri.macos.conf.json")).unwrap();
        let mut merged = base.clone();
        merge_patch(&mut merged, &mac);

        let config: tauri::Config = serde_json::from_value(merged.clone()).unwrap();
        let w = &config.app.windows[0];
        assert!(w.decorations);
        assert_eq!(w.title_bar_style, tauri::TitleBarStyle::Overlay);
        assert!(w.hidden_title);
        let p = w.traffic_light_position.as_ref().unwrap();
        assert_eq!((p.x, p.y), MAC_TRAFFIC_LIGHTS);
        assert_eq!(config.bundle.macos.signing_identity.as_deref(), Some("-"));
        assert_eq!(config.bundle.macos.minimum_system_version.as_deref(), Some("12.0"));

        let mut window = merged["app"]["windows"][0].as_object().unwrap().clone();
        for k in ["titleBarStyle", "hiddenTitle", "trafficLightPosition"] {
            window.remove(k);
        }
        window.insert("decorations".into(), false.into());
        assert_eq!(serde_json::Value::Object(window), base["app"]["windows"][0]);
        // Nothing else in the app section changes.
        assert_eq!(merged["app"]["security"], base["app"]["security"]);
    }

    // Likewise for Linux: the merged config must parse, both package types
    // must point at the launcher template, and that template must pass the
    // file (%F), or file managers would open the app without it.
    #[test]
    fn linux_config_points_deb_and_rpm_at_a_launcher_that_passes_the_file() {
        let base: serde_json::Value = serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();
        let linux: serde_json::Value = serde_json::from_str(include_str!("../tauri.linux.conf.json")).unwrap();
        let mut merged = base;
        merge_patch(&mut merged, &linux);

        let config: tauri::Config = serde_json::from_value(merged).unwrap();
        let template = std::path::PathBuf::from("./linux/remarkdown.desktop");
        assert_eq!(config.bundle.linux.deb.desktop_template, Some(template.clone()));
        assert_eq!(config.bundle.linux.rpm.desktop_template, Some(template));
        assert_eq!(config.bundle.file_associations.as_ref().unwrap()[0].mime_type.as_deref(), Some("text/markdown"));

        let desktop = include_str!("../linux/remarkdown.desktop");
        assert!(desktop.lines().any(|l| l == "Exec={{exec}} %F"));
        assert!(desktop.lines().any(|l| l == "MimeType={{mime_type}};"));
    }

    #[test]
    fn queue_drains_once() {
        let q = PendingOpens::default();
        q.push(vec![PendingOpen::plain("a"), PendingOpen::plain("b")]);
        q.push(vec![PendingOpen::plain("c")]);
        assert_eq!(paths(q.take()), vec!["a".to_string(), "b".to_string(), "c".to_string()]);
        assert!(q.take().is_empty());
    }
}
