// The error a file command hands back to the page (and to the CLI), as JSON:
// `{ "Io": "…" }`, `"NotUtf8"`, `{ "Conflict": "<sha on disk>" }`…
//
// Here, in the shared core, because both the app's commands and the headless
// CLI use it; commands.rs re-exports it so the app's modules keep their path.

use serde::Serialize;

#[derive(Debug, thiserror::Error, Serialize)]
pub enum CommandError {
    #[allow(dead_code)]
    #[error("dialog cancelled")]
    Cancelled,
    #[error("io error: {0}")]
    Io(String),
    #[error("file not utf-8")]
    NotUtf8,
    #[allow(dead_code)]
    #[error("sidecar malformed: {0}")]
    SidecarMalformed(String),
    /// The file on disk is no longer the version the editor started from
    /// (another program changed it). Carries the sha of what's on disk.
    #[error("file changed on disk")]
    Conflict(String),
}

impl From<std::io::Error> for CommandError {
    fn from(e: std::io::Error) -> Self {
        CommandError::Io(e.to_string())
    }
}
