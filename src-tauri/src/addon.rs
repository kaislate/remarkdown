//! Getting the console CLI (the headless commands and the MCP server) from
//! inside the app: it is downloaded from this app's own latest GitHub
//! release, checked against the updater's signature, and only then saved.
//!
//! The URL is the release's fixed "latest" asset, so it always matches the
//! installed app's channel; the signature is what the updater already trusts
//! (minisign, the same public key in tauri.conf.json), so a download is
//! accepted only if it is one we signed. No new port is opened, and nothing
//! runs the file: the user is shown where it went.

use serde::Serialize;
use tauri::Manager;

use crate::commands::CommandError;

const BASE_URL: &str = "https://github.com/kaislate/remarkdown/releases/latest/download/";
// A CLI is a few hundred KB; anything near this is not one.
const MAX_BYTES: u64 = 32 * 1024 * 1024;

/// The asset built for this platform (release.yml builds one per matrix job).
pub fn asset_name() -> &'static str {
    if cfg!(windows) {
        "remarkdown-cli-windows-x64.exe"
    } else if cfg!(target_os = "macos") {
        "remarkdown-cli-macos-universal"
    } else {
        "remarkdown-cli-linux-x64"
    }
}

/// What the console binary is called once saved.
fn saved_name() -> &'static str {
    if cfg!(windows) {
        "remarkdown-cli.exe"
    } else {
        "remarkdown-cli"
    }
}

#[derive(Serialize)]
pub struct AddonInstall {
    pub path: String,
}

/// Downloads the console CLI for this platform, verifies it, and saves it
/// under the app's data folder. Returns where it went.
#[tauri::command]
pub async fn download_cli(app: tauri::AppHandle) -> Result<AddonInstall, CommandError> {
    // The updater installs ring's rustls provider at startup; this is the
    // same one (and the same reqwest), so nothing new is linked.
    if rustls::crypto::CryptoProvider::get_default().is_none() {
        let _ = rustls::crypto::ring::default_provider().install_default();
    }
    let client = reqwest::Client::builder()
        .user_agent(concat!("remarkdown/", env!("CARGO_PKG_VERSION")))
        .build()
        .map_err(|e| CommandError::Io(format!("could not start the download: {e}")))?;
    let asset = asset_name();
    let bytes = get(&client, &format!("{BASE_URL}{asset}")).await?;
    let signature = String::from_utf8(get(&client, &format!("{BASE_URL}{asset}.sig")).await?)
        .map_err(|_| CommandError::Io("the signature is not text".into()))?;
    verify(&bytes, &signature, &updater_pubkey(&app)?)?;

    let dir = app
        .path()
        .app_data_dir()
        .map_err(|e| CommandError::Io(format!("no app_data_dir: {e}")))?
        .join("tools");
    std::fs::create_dir_all(&dir)?;
    let path = dir.join(saved_name());
    remarkdown::sidecar::atomic_write_user_file(&path, &bytes)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o755));
    }
    Ok(AddonInstall { path: path.to_string_lossy().into_owned() })
}

async fn get(client: &reqwest::Client, url: &str) -> Result<Vec<u8>, CommandError> {
    let response = client
        .get(url)
        .send()
        .await
        .map_err(|e| CommandError::Io(format!("could not download {url}: {e}")))?;
    if !response.status().is_success() {
        return Err(CommandError::Io(format!("the download answered {}", response.status())));
    }
    if response.content_length().unwrap_or(0) > MAX_BYTES {
        return Err(CommandError::Io("the download is far too large to be the tool".into()));
    }
    let bytes = response
        .bytes()
        .await
        .map_err(|e| CommandError::Io(format!("could not read the download: {e}")))?;
    if bytes.len() as u64 > MAX_BYTES {
        return Err(CommandError::Io("the download is far too large to be the tool".into()));
    }
    Ok(bytes.to_vec())
}

// The updater's public key, from the app's own configuration (never a copy
// that could drift).
fn updater_pubkey(app: &tauri::AppHandle) -> Result<String, CommandError> {
    app.config()
        .plugins
        .0
        .get("updater")
        .and_then(|u| u.get("pubkey"))
        .and_then(|v| v.as_str())
        .map(str::to_string)
        .ok_or_else(|| CommandError::Io("the app has no updater key configured".into()))
}

// Exactly what tauri-plugin-updater does before installing an update.
fn verify(data: &[u8], signature: &str, pub_key: &str) -> Result<(), CommandError> {
    use base64::Engine;
    let engine = base64::engine::general_purpose::STANDARD;
    let bad = |what: &str| CommandError::Io(format!("the download is not signed by remarkdown ({what})"));
    let key = engine.decode(pub_key).map_err(|_| bad("key"))?;
    let sig = engine.decode(signature.trim()).map_err(|_| bad("signature"))?;
    let key = String::from_utf8(key).map_err(|_| bad("key"))?;
    let sig = String::from_utf8(sig).map_err(|_| bad("signature"))?;
    let public_key = minisign_verify::PublicKey::decode(&key).map_err(|_| bad("key"))?;
    let signature = minisign_verify::Signature::decode(&sig).map_err(|_| bad("signature"))?;
    public_key
        .verify(data, &signature, true)
        .map_err(|_| bad("it does not match"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_asset_names_this_platforms_tool() {
        let name = asset_name();
        if cfg!(windows) {
            assert!(name.ends_with(".exe"), "{name}");
            assert!(name.contains("windows"));
        } else if cfg!(target_os = "macos") {
            assert!(name.contains("macos-universal"));
        } else {
            assert!(name.contains("linux"));
        }
        assert!(saved_name().starts_with("remarkdown-cli"));
    }

    #[test]
    fn a_download_that_is_not_signed_by_us_is_refused() {
        // The real public key, a made-up signature.
        let pubkey = "dW50cnVzdGVkIGNvbW1lbnQ6IG1pbmlzaWduIHB1YmxpYyBrZXk6IEM2Mjg2QUMwMDY3MkI3QUQKUldTdHQzSUd3R29veGdTK1k4L04raU5zMDFXNDJDeHRyTGtFVXZuSmdqNy9rS0kyWWp6cHQ3ajEK";
        let err = verify(b"not the cli", "dW50cnVzdGVkIGNvbW1lbnQ6IHNpZ25hdHVyZQpSV1M", pubkey);
        assert!(err.is_err());
    }

    #[test]
    fn a_key_that_does_not_decode_is_refused() {
        assert!(verify(b"x", "not base64!", "also not base64!").is_err());
    }
}
