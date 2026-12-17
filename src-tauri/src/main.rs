#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod addon;
mod appimage;
mod asset_protocol;
mod commands;
mod default_app;
mod desktop_env;
mod fresh_start;
mod launch;
mod linux_gpu;
#[cfg(target_os = "macos")]
mod mac;
mod navigation;
mod reading_progress;
mod recent;
mod session_file;
mod settings;
mod shell;
mod startup_trace;
mod welcome;

use remarkdown::cli;
use tauri::Manager;

// An AppImage isn't registered with the desktop the way the rpm is, so on first
// run it writes its own launcher entry. Never fatal: a read-only home just
// means no launcher entry.
#[cfg(target_os = "linux")]
fn integrate_appimage() {
    let Some(appimage) = std::env::var_os("APPIMAGE").filter(|v| !v.is_empty()) else { return };
    let Some(data_home) =
        appimage::data_home(std::env::var_os("XDG_DATA_HOME"), std::env::var_os("HOME"))
    else {
        return;
    };
    let icon = include_bytes!("../icons/128x128@2x.png");
    match appimage::integrate(std::path::Path::new(&appimage), &data_home, icon) {
        Ok(appimage::Integration::Written) => {
            // Optional: refreshes the "Open with" cache where the tool exists.
            let _ = std::process::Command::new("update-desktop-database")
                .arg(data_home.join("applications"))
                .stdout(std::process::Stdio::null())
                .stderr(std::process::Stdio::null())
                .status();
        }
        Ok(appimage::Integration::ManagedElsewhere) => {
            eprintln!("[remarkdown] another tool already made a launcher entry for this AppImage");
        }
        Ok(appimage::Integration::Skipped) => {
            eprintln!("[remarkdown] the AppImage path has a control character; no launcher entry");
        }
        Ok(appimage::Integration::Unchanged) => {}
        Err(e) => eprintln!("[remarkdown] could not add the AppImage to the launcher: {e}"),
    }
}

fn main() {
    // Headless modes (a terminal asking about annotations, an IDE's MCP
    // server) never start a window.
    let argv: Vec<String> = std::env::args_os().map(|a| a.to_string_lossy().into_owned()).collect();
    match cli::parse(&argv[1..]) {
        Ok(cli::Mode::Gui) => {}
        Ok(mode) => {
            // A text answer goes to the terminal that started us; an MCP
            // server already has the pipes its IDE gave it.
            #[cfg(windows)]
            if !matches!(&mode, cli::Mode::Mcp) {
                cli::attach_console();
            }
            std::process::exit(cli::run(mode));
        }
        Err(message) => {
            #[cfg(windows)]
            cli::attach_console();
            eprintln!("remarkdown: {message}");
            eprintln!();
            eprintln!("{}", cli::USAGE);
            std::process::exit(2);
        }
    }
    // Opt-in (REMARKDOWN_STARTUP_TRACE): the clock every startup mark counts from.
    startup_trace::init();
    // Still before any other thread exists, the only time set_var is sound.
    #[cfg(target_os = "linux")]
    if linux_gpu::needs_dmabuf_workaround(std::path::Path::new("/sys/class/drm"), |k| {
        std::env::var(k).ok()
    }) {
        std::env::set_var("WEBKIT_DISABLE_DMABUF_RENDERER", "1");
    }

    let builder = tauri::Builder::default()
        // Must be registered first: when a second copy of the app starts
        // (e.g. the user double-clicks another .md while remarkdown is
        // open), this forwards its argv to us and the second copy exits.
        .plugin(tauri_plugin_single_instance::init(|app, argv, cwd| {
            let paths = launch::extract_open_paths(&argv, std::path::Path::new(&cwd));
            launch::enqueue_and_notify(app, paths);
        }))
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_clipboard_manager::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        // Pictures. Registering "asset" takes the place of Tauri's own
        // handler, which looks a network path up before any check can
        // refuse it (see asset_protocol.rs).
        .register_asynchronous_uri_scheme_protocol("asset", asset_protocol::handle)
        // That makes a page served from it count as one of the app's own,
        // so no window may open one (and no frame may show one: what that
        // rests on is in asset_protocol.rs).
        .plugin(asset_protocol::navigation_guard())
        .manage(launch::PendingOpens::default())
        .on_page_load(|webview, payload| {
            if webview.label() == "main" {
                startup_trace::mark(match payload.event() {
                    tauri::webview::PageLoadEvent::Started => "page-load-started",
                    tauri::webview::PageLoadEvent::Finished => "page-load-finished",
                });
                // The window is built hidden (tauri.conf.json) so the user
                // never sees an empty white webview: show it once its page,
                // and so its background, is loaded.
                if matches!(payload.event(), tauri::webview::PageLoadEvent::Finished) {
                    let _ = webview.window().show();
                }
            }
        })
        .setup(|app| {
            // The first window, from tauri.conf.json ("create": false there),
            // built here rather than by Tauri so it can't leave the app's
            // pages either. Built first, where Tauri would have built it.
            for config in &app.config().app.windows {
                let builder = tauri::WebviewWindowBuilder::from_config(app.handle(), config)?;
                navigation::lock_to_app(builder, navigation::dev_url(app.handle()))
                    .initialization_script(desktop_env::init_script())
                    .build()?;
            }
            startup_trace::mark("window-built");
            // A page that never finishes loading must not leave the window
            // hidden for good: show it anyway after a moment.
            if let Some(main) = app.get_webview_window("main") {
                std::thread::spawn(move || {
                    std::thread::sleep(std::time::Duration::from_secs(5));
                    if !main.is_visible().unwrap_or(true) {
                        let _ = main.show();
                    }
                });
            }
            // Before any window reads them: 0.8.0 resets settings once.
            fresh_start::run(app.handle());
            #[cfg(target_os = "linux")]
            integrate_appimage();
            // Files passed on our own command line (double-click on a cold
            // start). The frontend drains these once it's mounted.
            // args_os: std::env::args() panics on arguments that aren't
            // valid Unicode.
            let argv: Vec<String> = std::env::args_os()
                .map(|a| a.to_string_lossy().into_owned())
                .collect();
            let cwd = std::env::current_dir().unwrap_or_default();
            app.state::<launch::PendingOpens>()
                .push(launch::extract_open_paths(&argv, &cwd));
            startup_trace::mark("setup-end");
            Ok(())
        });
    // The Mac menu bar; Windows and Linux keep their windows menu-free.
    #[cfg(target_os = "macos")]
    let builder = builder.menu(mac::menu).on_menu_event(mac::on_menu_event);
    let app = builder
        .invoke_handler(tauri::generate_handler![
            commands::open_file_dialog,
            commands::save_file_dialog,
            commands::open_image_dialog,
            commands::open_folder_dialog,
            commands::list_markdown_files,
            commands::search_vault,
            commands::search_annotations,
            commands::vault_tags,
            commands::vault_links,
            commands::load_css_snippets,
            commands::css_snippets_dir,
            commands::save_pasted_image,
            commands::read_document,
            commands::write_sidecar,
            commands::write_document,
            commands::list_versions,
            commands::read_version,
            commands::record_version,
            commands::set_version_pinned,
            commands::diff_versions,
            commands::restore_version,
            commands::export_package,
            commands::unpack_package,
            commands::open_package_dialog,
            commands::new_draft_path,
            commands::list_drafts,
            commands::discard_draft,
            commands::create_document_if_missing,
            commands::push_recent,
            commands::list_recent,
            commands::clear_recent,
            commands::remove_recent,
            commands::check_paths_exist,
            commands::check_saved_tabs,
            commands::backup_corrupt_sidecar,
            commands::set_aside_sidecar,
            commands::load_settings,
            commands::save_settings,
            commands::load_reading_progress,
            commands::save_reading_progress,
            commands::ensure_welcome_doc,
            commands::load_session,
            commands::save_session,
            launch::take_pending_opens,
            launch::open_document_window,
            default_app::default_app_status,
            default_app::make_default_app,
            shell::reveal_in_folder,
            shell::open_external,
            desktop_env::desktop_env,
            addon::download_cli,
            startup_trace::startup_trace,
        ])
        .build(tauri::generate_context!())
        .expect("error while running tauri application");
    startup_trace::mark("tauri-built");
    app.run(|app, event| {
        if matches!(event, tauri::RunEvent::Ready) {
            startup_trace::mark("run-ready");
        }
        // Files opened from Finder. Nothing to do anywhere else.
        #[cfg(target_os = "macos")]
        mac::on_run_event(app, event);
        #[cfg(not(target_os = "macos"))]
        let _ = (app, event);
    });
}
