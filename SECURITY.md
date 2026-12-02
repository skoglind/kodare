# Security policy

## Reporting a vulnerability

Please report security problems privately — **not** in a public issue, pull request or discussion — in one of two
ways:

- **GitHub's private vulnerability reporting** (preferred): [Report a vulnerability](https://github.com/skoglind/kodare/security/advisories/new),
  also under the repository's **Security** tab. The report and the conversation about it stay private between you and
  the maintainer until an advisory is published.
- **E-mail** to <info@kodare.app>, if you have no GitHub account or prefer e-mail.

Include the Kodare version (About Kodare, or the far right of the statusbar), your distribution and how you installed
Kodare (RPM, .deb, AppImage, dnf or apt repository, from source), and the steps that show the problem. A proof of
concept helps; please do not test against other people's systems or data.

**What happens next.**

- You get an acknowledgement within **7 days**: that the report arrived, and whether the problem can be reproduced
  or what more is needed.
- You are kept informed while a fix is made, and the date of disclosure is agreed with you. Please give a fix a
  reasonable time before you disclose the problem yourself; if a report goes unanswered past the 7 days, a reminder
  by the other channel is welcome.
- A fix ships in a new release. It is announced in a [GitHub security advisory](https://github.com/skoglind/kodare/security/advisories)
  of this repository (with a CVE identifier when the problem qualifies) and in the release notes, and named in the
  CHANGELOG. You are credited in the advisory unless you ask not to be.

## Scope

Kodare runs terminals, starts Claude Code and reads and writes files in the projects you open, so the important
issues are those where something reaches further than it should: a file read or written outside the project, a
command run that you did not ask for, a web page or document that can call Kodare's backend, a token that leaks into
a log, the clipboard or a network request, or data sent anywhere without your action. The packages, the dnf and apt
repositories and the release signing are in scope too.

Opening a folder is like `cd` into it once its terminals start: your login shell runs there (with any prompt or
directory hook of yours), and Claude Code reads the folder's own settings. For a folder Kodare has not opened before,
the terminals wait until you choose **Trust and start** or start them yourself; Kodare never installs Claude Code
without your click.

**What Kodare does not protect against.** These are limits of the design, not vulnerabilities:

- **Other programs running as you.** Kodare keeps its settings, state and log in your home directory (its config
  folder readable by you only) and the Jira token in your desktop's keyring; any program running under your user
  account — Claude Code and the commands it runs included — can read and change them, as it can every other file
  of yours.
- **What a trusted folder runs.** Once a folder's terminals start, your shell's start-up files, a Git-aware prompt
  or a directory hook (direnv, mise) and Claude Code's project settings (hooks, MCP servers) may run code from the
  folder. Trust and start only folders whose content you would run in a terminal yourself.
- **Claude Code and the programs in the terminals.** They run with your permissions; Kodare does not sandbox them.
  What Claude Code may do is set by Claude Code's own permission settings.
- **A system that is already compromised**: another user with root, malware in your session, physical access to an
  unlocked machine, or a malicious distribution package.
- **Content you open outside Kodare**, such as a link opened in your web browser.

Problems in Claude Code itself should be reported to Anthropic, and problems in a dependency (Tauri, WebKitGTK, …)
to that project — but please tell us too if Kodare is affected.

## Dependencies

Dependabot watches the npm and Cargo dependencies, the GitHub Actions and the Rust toolchain
(`.github/dependabot.yml`), and every push, pull request and a daily run check the locked versions against the
known advisories (`npm audit` for the production dependencies, `cargo audit` for `src-tauri/Cargo.lock`;
`.github/workflows/audit.yml`). No advisory is ignored; if one ever must be, it is listed in
`src-tauri/.cargo/audit.toml` with the reason.

**Rendering libraries.** Kodare shows the contents of your projects through DOMPurify, markdown-it (with
markdown-it-footnote), Mermaid and pdf.js (and xterm.js in the terminal), inside the same window that can start
terminals; a bug in one of them is the most
likely way for a document to reach further than it should. A security release of any of these libraries, or of Tauri
and its webview layer wry, is taken as follows:

- the update is merged within **2 days** of its publication (a security update from Dependabot, or by hand when the
  advisory is not in its database yet);
- a Kodare release that contains it follows within **7 days**, and its release notes name the advisory;
- when the fix exists only in a new major version, the upgrade is made in the same time if it can be; otherwise the
  release notes say which views are affected until it is done.

**The AppImage's WebKitGTK.** WebKitGTK draws Kodare's whole window. The RPM and the .deb use your distribution's
WebKitGTK, which the system's updates keep current. The AppImage brings its own, from the Ubuntu 22.04 it was built
on, and keeps it until the next Kodare release rebuilds it. So:

- when Ubuntu 22.04 ships a WebKitGTK security update, a Kodare release with a rebuilt AppImage follows within
  **7 days**, and its release notes name the WebKitGTK version and the advisory;
- while the AppImage is offered, it is rebuilt at least **monthly** (a release even if little else changed), so its
  other bundled libraries do not age either;
- every release's notes name the WebKitGTK version its AppImage bundles, and a daily check compares the latest
  release's AppImage with Ubuntu 22.04's newest WebKitGTK (`build/webkitgtk-check.sh`, `.github/workflows/audit.yml`).

If you want WebKitGTK's security fixes the day your distribution ships them, use the RPM, the .deb or one of the
repositories instead of the AppImage.

## Release signing

The RPM packages, the metadata of the dnf and apt repositories on kodare.app and each release's `SHA256SUMS`
(`SHA256SUMS.asc`) are signed with the OpenPGP key `Kodare packages <info@kodare.app>`, fingerprint
`8010 D0CF 2709 A167 5EA9  19C2 36BB FF01 57D8 4EA6`, published at https://kodare.app/rpm/kodare.gpg and
https://kodare.app/apt/kodare.asc. The key has no expiry date. Its primary key is kept offline: the release workflow
holds only a signing subkey, so a subkey can be replaced while the fingerprint you checked stays the same. The release
jobs that use it run only for release tags, in a protected GitHub environment. Every file in `SHA256SUMS` also has a
GitHub build provenance attestation, and each release carries CycloneDX bills of materials of its Rust and npm
dependencies; the README shows how to check them ([Verify a download](README.md#verify-a-download)).

**When the signing key changes.** A subkey that is exposed or lost is revoked and replaced by a new subkey of the same
key; if the primary key itself were ever exposed, a new key with a new fingerprint would replace it. Either change is
announced in a GitHub security advisory, in the release notes and on kodare.app, and the key files above are updated
first. A new subkey (also the first one, when the release workflow moves from the primary key to a subkey) has to be
fetched once, as the announcement says:

- apt: `sudo wget -qO /etc/apt/keyrings/kodare.asc https://kodare.app/apt/kodare.asc`
- dnf / rpm: `sudo rpm --import https://kodare.app/rpm/kodare.gpg`; if dnf then still reports that the installed key
  is not correct for the package, remove the old copy first (`sudo rpm -e gpg-pubkey-57d84ea6`) and import again.

Never accept a key whose fingerprint differs from the one above unless a security advisory of this repository
announces it.

## Supported versions

Kodare is in beta and only the **latest release** is supported: security fixes go into a new release, not into older
ones. The dnf and apt repositories bring it with the system's updates (`sudo dnf upgrade kodare`,
`sudo apt upgrade`); with a .deb installed by hand or the AppImage, download the new release, and turn on
Settings › General › Updates (off by default; one anonymous request a day, see the README's "Updates") or use About ›
Check for updates to hear of it. Building from source: build from the latest release tag.

| Version                                | Supported                     |
| -------------------------------------- | ----------------------------- |
| The latest release (`releases/latest`) | yes                           |
| Older releases                         | no                            |
| Unreleased code on `main`              | fixed before the next release |
