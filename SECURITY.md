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

**No promises.** Kodare comes as it is: there is no promise of an answer, of a fix or of a time for either. A report is read
in private. When a fault is mended, the release notes and the CHANGELOG say so, and a
[GitHub security advisory](https://github.com/skoglind/kodare/security/advisories) names whoever reported it, unless they
ask not to be named.

## Scope

Kodare runs terminals, starts Claude Code and reads and writes files in the projects you open, so the important
issues are those where something reaches further than it should: a file read or written outside the project, a
command run that you did not ask for, a web page or document that can call Kodare's backend, a token that leaks into
a log, the clipboard or a network request, or data sent anywhere without your action. The packages, the dnf and apt
repositories and the release signing are in scope too.

Opening a folder is like `cd` into it once its terminals start: your login shell runs there (with any prompt or
directory hook of yours), and Claude Code reads the folder's own settings. For a folder Kodare has not opened before,
the terminals wait until you choose **Trust** or, after **Not now**, **Start terminals**; Kodare never installs Claude
Code without your click.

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

## What Kodare sends

Kodare has no telemetry, no account of its own, no crash reports and no check for new versions. These are all the requests it
makes; the window itself may not use the network.

| To                                                 | When                                                                                                    | What                                                                            | Off                                            |
| -------------------------------------------------- | ------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- | ---------------------------------------------- |
| `github.com`, through your own `gh`                | by itself, every 5 or 15 minutes, while the GitHub widget is shown; a comment or a reply when you click | the names of the project's repositories and what you publish, with `gh`'s login | remove the widget                              |
| your Jira site                                     | once you have set it up: by itself, every 5 or 15 minutes; a comment or a status when you click         | your e-mail and API token, the search and what you publish                      | remove the Jira tab, or never set it up        |
| `code.claude.com`, `claude.com`                    | only when you have turned on news: at most every 6 hours                                                | the word "Kodare"                                                               | off from the start (`claude.news`)             |
| `claude.ai`                                        | when you click to install Claude Code                                                                   | nothing; its installer is fetched and run                                       | do not click, or `claude.autoInstall`: `false` |
| Anthropic, through **Claude Code** in its terminal | as you use it, and by the prompts below                                                                 | the prompts and what Claude Code then reads: between you and Anthropic          | see below                                      |

**What Kodare writes to Claude Code by itself.** Each is a prompt or a line beside one, which Claude Code sends to Anthropic on
your account and which uses your quota. None is sent in a folder you do not trust.

- When a conversation starts: read the project's worklog and report. Off: `claude.resumeFromWorklog`.
- After 10 minutes without work, and before Kodare closes: save the worklog. After idle minutes, off:
  `claude.pauseAfterMinutes`.
- That a decision is answered, a task sent back or a picture judged, and what your usage rules put in force.
- **Keep going**, when you have turned it on (`claude.keepGoingAfterMinutes`): go on with the next task.

The settings are in Settings › Global › Agent, and in `~/.config/kodare/settings.json` under the names above.

**In a company.** Kodare uses the system's certificates and the proxy that `HTTPS_PROXY` names. The GitHub widget reads github.com only, not GitHub
Enterprise Server. Settings can be handed out as the ordinary file `settings.json`; nothing in it can be locked. To hear of new
versions, choose Watch › Custom › Releases on [the repository](https://github.com/skoglind/kodare).

## What Kodare stores

In a project Kodare writes in `.kodare/` and, for `CLAUDE.md`, only after it has shown you the change. Outside it:

| Where                                                        | What                                                                                                                                                                                                 | Gone                                                                                             |
| ------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| `~/.config/kodare`                                           | settings, with the Jira site and your e-mail; paths of projects and whether you trust them; a key that marks your answers as yours; copies of Claude Code's settings from before Kodare changed them | when you remove it                                                                               |
| `~/.local/state/kodare`                                      | the log, without tokens and home folder paths; unsaved text; ids of Claude Code's sessions, to go on in them                                                                                         | unsaved text when you save or discard it, a session when you end it; the rest when you remove it |
| `$XDG_RUNTIME_DIR/kodare`, `$XDG_RUNTIME_DIR/kodare-backups` | what the terminals need while they run; the last 10 versions of each file you saved                                                                                                                  | when you log out (Windows: the versions after 14 days)                                           |
| `~/.local/share/kodare`                                      | the AppImage only: the program that keeps the terminals                                                                                                                                              | when you remove it                                                                               |
| `~/.local/share/app.kodare.Kodare`                           | the web view's own data and cache                                                                                                                                                                    | when you remove it                                                                               |
| the system's keyring, `kodare`                               | the Jira token                                                                                                                                                                                       | Settings › Project › Widgets › Jira                                                              |
| `~/.claude/settings.json`, Claude Code's own                 | its `theme`, when it is plain dark or light and you change Kodare's; its `statusLine`, when you click to install the usage hook                                                                      | Settings › Global › Agent › Claude usage › _Remove_                                              |

The first two follow `$XDG_CONFIG_HOME` and `$XDG_STATE_HOME`. On macOS and Windows they are the same folders in your home
folder; the runtime folder is macOS's temporary folder of your own, and `%LOCALAPPDATA%\app.kodare.Kodare\runtime`.

### Remove everything

Uninstalling the program leaves the above. First remove the Jira token and the usage hook in Settings, close Kodare and run
`kodare --service stop`. A project's `.kodare/` is yours and stays. Then:

```sh
# Linux
rm -rf ~/.config/kodare ~/.local/state/kodare ~/.local/share/kodare ~/.local/share/app.kodare.Kodare
# macOS
rm -rf ~/.config/kodare ~/.local/state/kodare ~/Library/WebKit/app.kodare.Kodare ~/Library/Caches/app.kodare.Kodare
```

```powershell
# Windows
Remove-Item -Recurse -Force "$HOME\.config\kodare", "$HOME\.local\state\kodare", "$env:LOCALAPPDATA\app.kodare.Kodare"
```

## Dependencies

Kodare shows the contents of your projects through DOMPurify, markdown-it (with markdown-it-footnote) and pdf.js (and
xterm.js in the terminal), inside the same window that can start terminals; a bug in one of them is the most likely way for a
document to reach further than it should. Two of the largest parsers are kept apart from it:

- **Mermaid** runs in a sealed frame, which has no access to Kodare's page, its commands or the network. A diagram's text goes
  in, and the drawing comes back as text, which DOMPurify cleans before it is shown. `e2e/specs/page-limits.e2e.ts` tries to get out.
- **pdf.js** reads the file in a thread of its own (a web worker), without the page and Kodare's commands. In the window it draws
  what the thread found on a canvas and lays the text over it, as text. No code is ever made from a file's contents: the
  window's policy forbids it.

The locked versions are checked against the known advisories (`npm audit` for the production dependencies, `cargo audit` for
`src-tauri/Cargo.lock`; `.github/workflows/audit.yml`).

**WebKitGTK draws Kodare's whole window.** The RPM and the .deb use your distribution's, which the system's updates keep
current. The AppImage brings its own, from the Ubuntu 22.04 it was built on, as old as the release; a daily check says when a
newer one is out (`build/webkitgtk-check.sh`), and each release's notes name the version. In the AppImage the pages also run
without WebKit's sandbox, which cannot start from inside it; the packages have it. So take the RPM, the .deb or one of the
repositories rather than the AppImage where you can.

## Release signing

The RPM packages, the metadata of the dnf and apt repositories on kodare.app and each release's `SHA256SUMS`
(`SHA256SUMS.asc`) are signed with the OpenPGP key `Kodare packages <info@kodare.app>`, fingerprint
`8010 D0CF 2709 A167 5EA9  19C2 36BB FF01 57D8 4EA6`, published at https://kodare.app/rpm/kodare.gpg and
https://kodare.app/apt/kodare.asc. The key has no expiry date. Releases up to 26.4.1101 were signed with
the primary key itself, which the release workflow held as a secret. Later releases are signed with a subkey: the
workflow refuses a secret that holds the primary key, which is kept offline from then on, so a subkey can be replaced
while the fingerprint you checked stays the same. Every file in `SHA256SUMS`
also has a GitHub build provenance attestation (Windows and macOS: from the release after 26.4.1101), and each release carries CycloneDX bills of materials of its Rust and npm dependencies; the
manual shows how to check them ([Verify a download](docs/manual.md#verify-a-download)).

**When the signing key changes.** A subkey that is exposed or lost is revoked and replaced by a new subkey of the same
key; if the primary key itself were ever exposed, a new key with a new fingerprint would replace it. Look for
such a change in this repository's security advisories, in the release notes and on kodare.app. A new subkey (also the first one,
in the release after 26.4.1101) has to be fetched once. **Until then no update is offered,** and dnf and apt only say that the
signature could not be checked:

- **Fedora:** `sudo rm -rf /var/cache/libdnf5/kodare-*`, which holds dnf's own copy of the old key; then `sudo dnf upgrade kodare`,
  and accept the key if its fingerprint is the one above.
- **AlmaLinux, Rocky Linux and RHEL 10:** `sudo rpm -e gpg-pubkey-57d84ea6; sudo rm -rf /var/cache/dnf/kodare-*`; then the same.
- **Debian and Ubuntu:** `sudo wget -qO /etc/apt/keyrings/kodare.asc https://kodare.app/apt/kodare.asc`, then
  `sudo apt update && sudo apt upgrade`.

Never accept a key whose fingerprint differs from the one above unless a security advisory of this repository
announces it.

## Which version to use

Changes go into new releases only, not into older ones, so use the **latest release**. The dnf and apt repositories bring it
with the system's updates (`sudo dnf upgrade kodare`, `sudo apt upgrade`); with a .deb installed by hand or the AppImage, watch
the [releases page](https://github.com/skoglind/kodare/releases) (Kodare does not look for new versions itself). Building from
source: build from the latest release tag.
