// The console binary end to end: a real process, speaking MCP over its
// stdin/stdout as an IDE would. (The protocol's pieces are unit-tested in
// src/mcp.rs; this checks the binary, its arguments and the pipe.)

use std::io::{BufRead, BufReader, Write};
use std::process::{Command, Stdio};

fn send(stdin: &mut impl Write, line: &str) {
    stdin.write_all(line.as_bytes()).unwrap();
    stdin.write_all(b"\n").unwrap();
    stdin.flush().unwrap();
}

#[test]
fn the_console_binary_answers_mcp_over_stdio() {
    let dir = std::env::temp_dir().join(format!("remarkdown-mcp-e2e-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    let doc = dir.join("notes.md");
    std::fs::write(&doc, "# Title\n\nSome words.\n").unwrap();

    let mut child = Command::new(env!("CARGO_BIN_EXE_remarkdown-cli"))
        .arg("--mcp")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .expect("the console binary runs");
    let mut stdin = child.stdin.take().unwrap();
    let mut out = BufReader::new(child.stdout.take().unwrap());

    let mut ask = |line: &str, stdin: &mut std::process::ChildStdin| {
        send(stdin, line);
        let mut answer = String::new();
        out.read_line(&mut answer).unwrap();
        answer
    };

    let init = ask(r#"{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18"}}"#, &mut stdin);
    assert!(init.contains("\"serverInfo\""), "{init}");
    assert!(init.contains("remarkdown"), "{init}");

    let path = doc.to_string_lossy().replace('\\', "\\\\");
    let call = ask(
        &format!(r#"{{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{{"name":"read_annotations","arguments":{{"path":"{path}"}}}}}}"#),
        &mut stdin,
    );
    assert!(call.contains("\"isError\":true") || call.contains("annotations"), "{call}");

    // Closing stdin ends the server, as an IDE closing the pipe does.
    drop(stdin);
    let status = child.wait().unwrap();
    assert!(status.success(), "{status}");
    let _ = std::fs::remove_dir_all(&dir);
}
