//! The console remarkdown: the headless modes of the same app, in a binary
//! Windows starts with a console of its own. The desktop `remarkdown` is a
//! GUI-subsystem exe, which PowerShell and cmd don't wait for; this one they
//! do, so output, exit codes and Ctrl+C behave as any command's.
//!
//!   remarkdown-cli --annotations <file> [--json]
//!   remarkdown-cli --mcp
//!   remarkdown-cli --help / --version

use remarkdown::cli;

fn main() {
    let argv: Vec<String> = std::env::args_os().map(|a| a.to_string_lossy().into_owned()).collect();
    match cli::parse(argv.get(1..).unwrap_or(&[])) {
        // This binary has no window to open a document in.
        Ok(cli::Mode::Gui) => {
            eprintln!("remarkdown-cli: nothing to do without a window (use --annotations <file> or --mcp)");
            eprintln!();
            eprintln!("{}", cli::USAGE);
            std::process::exit(2);
        }
        Ok(mode) => std::process::exit(cli::run(mode)),
        Err(message) => {
            eprintln!("remarkdown: {message}");
            eprintln!();
            eprintln!("{}", cli::USAGE);
            std::process::exit(2);
        }
    }
}
