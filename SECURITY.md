# Security

remarkdown opens documents and annotation files that may come from anywhere
(a cloned repo, a tarball, a colleague), so a file that can take over the
window, reach other files or freeze the app counts as a vulnerability.

## Reporting

Please report privately, through GitHub's **Security → Report a
vulnerability** on this repository (a private advisory), rather than in a
public issue. Include what you opened, what happened, and the version
(Menu → About) and OS.

There is no bounty. Reports are read and answered as time allows, and a fix
is credited in the release notes unless you ask otherwise.

## Supported versions

Only the latest published release is supported: fixes ship in the next one,
and installed copies update from the in-app updater.

## What is in scope

- Documents, sidecars, diagrams, pictures and links that can run code, read
  or write files the user didn't choose, reach the network or the user's
  accounts, or hang the app.
- The updater and its signature checks.
- Installer-level issues.

Out of scope: a Markdown feature not doing what you hoped, rendering
differences between WebView2 (Windows) and WebKit (macOS, Linux), and issues
that need the user to run code they were given themselves (a script is not
part of a document: HTML in documents is never rendered as HTML).
