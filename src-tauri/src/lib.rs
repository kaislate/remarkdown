//! The parts of remarkdown that don't need a window: reading and writing
//! documents and their annotations, the path checks that keep that to
//! Markdown files, and the headless CLI and MCP server built on them.
//!
//! The desktop app (the `remarkdown` binary, src/main.rs) and the console one
//! (`remarkdown-cli`, crates/cli/src/main.rs) both use this. Nothing here may
//! depend on Tauri, so the console binary never links the webview stack.

pub mod bundle;
pub mod cli;
pub mod doc_paths;
pub mod document;
pub mod error;
pub mod history;
pub mod mcp;
pub mod path_safety;
pub mod sidecar;
