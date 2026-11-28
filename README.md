# Kodare

A Linux IDE built around [Claude Code](https://docs.anthropic.com/en/docs/claude-code): a project Explorer, two real
terminals — the upper one runs Claude Code, the lower one is yours — and a docked Documents panel for code, Markdown,
diffs, images and PDFs, all in project tabs. Website: <https://kodare.app>

> **Beta.** Kodare is in beta: the first public releases are for trying it out and reporting what does not work
> ([issues](https://github.com/skoglind/kodare/issues)). Keep your work in Git, as with any tool that edits files.

![Kodare with a project open: the Explorer, Claude Code in the upper terminal, a shell below and a document beside them](docs/images/overview.webp)

- **Terminals first.** Real PTY terminals (xterm.js); every key except a short list of Kodare's own goes to the
  program in the terminal. Claude Code starts in the upper terminal and resumes from the project's worklog.
- **Projects in tabs.** Each folder is a project tab with its own terminals, open documents and layout, restored at
  the next start.
- **Documents beside the terminals.** An editor with syntax highlighting, Markdown preview, Git diff and blame,
  images, PDFs, CSV and JSON views; files changed on disk (by Claude Code or anyone else) are reloaded or flagged.
- **A workspace for the work around the code.** Widgets for Git, Claude Code sessions and usage, GitHub pull
  requests and Jira issues, and an optional AI workspace folder for plans, decisions and a worklog.
- **Local.** No telemetry and no account of its own; diagnostics stay on your machine until you copy them.

Kodare is an independent project. It is **not affiliated with, endorsed by or sponsored by Anthropic**; "Claude" and
"Claude Code" are Anthropic's names for their products.

## Install

Every [release](https://github.com/skoglind/kodare/releases) has packages for x86_64 and aarch64 (ARM64) and a
`SHA256SUMS` file. These names always download the latest release:

| Distribution                                    | Package (x86_64 / aarch64)                           | Install                                      |
| ----------------------------------------------- | ---------------------------------------------------- | -------------------------------------------- |
| Fedora, RHEL-like (RPM)                         | `kodare-x86_64.rpm` / `kodare-aarch64.rpm`           | `sudo dnf install ./kodare-x86_64.rpm`       |
| Ubuntu 22.04+, Debian 12+, Mint, Pop!\_OS (deb) | `kodare-amd64.deb` / `kodare-arm64.deb`              | `sudo apt install ./kodare-amd64.deb`        |
| Others (AppImage, no install)                   | `kodare-x86_64.AppImage` / `kodare-aarch64.AppImage` | `chmod +x kodare-x86_64.AppImage` and run it |

Download link: `https://github.com/skoglind/kodare/releases/latest/download/<package>`. The versioned names
(`kodare-<version>-1.x86_64.rpm`, `kodare_<version>_amd64.deb`, `kodare_<version>_x86_64.AppImage`) are on the same
release page. Check a download with `sha256sum -c --ignore-missing SHA256SUMS`.

The RPM and the .deb install `/usr/bin/kodare`, the statusline helper `/usr/bin/kodare-statusline`, a menu entry and
the icons.

### Fedora and RHEL-like: the dnf repository

From the first public release, Kodare's signed dnf repository on kodare.app gives `dnf install kodare` and updates
with the rest of the system (x86_64 and aarch64, the newest five versions, so `dnf downgrade kodare` works):

```bash
# Fedora 41 and newer (dnf5)
sudo dnf config-manager addrepo --from-repofile=https://kodare.app/rpm/kodare.repo
# RHEL 9, AlmaLinux, Rocky Linux, older Fedora (dnf4; needs dnf-plugins-core)
sudo dnf config-manager --add-repo https://kodare.app/rpm/kodare.repo

sudo dnf install kodare
```

dnf asks once to import the signing key (`Kodare packages <info@kodare.app>`, from https://kodare.app/rpm/kodare.gpg);
the packages and the repository metadata are signed with it. The packages themselves are downloaded from the GitHub
release of each version.
The key's fingerprint is `8010 D0CF 2709 A167 5EA9  19C2 36BB FF01 57D8 4EA6`; check that dnf shows the same before
you accept it.

### Requirements

- **Linux** with a graphical desktop. Developed and tested on Fedora (KDE Plasma on Wayland, x86_64 and aarch64);
  the .deb targets Ubuntu 22.04+ and Debian 12+.
- **WebKitGTK 4.1 and GTK 3** — installed automatically as dependencies of the RPM and the .deb. The AppImage needs
  FUSE 2 (`libfuse2`) to run.
- **Claude Code**, installed and logged in (`claude` in a terminal, then `/login`). When it is missing, Kodare offers
  Anthropic's installer in the upper terminal (this needs `curl`); turn that off with
  `"claude": { "autoInstall": false }` in `~/.config/kodare/settings.json`.
- **Optional:** `git` for the Git widget, diffs and blame; the GitHub CLI `gh` (logged in) for pull requests.

## Keyboard shortcuts

Kodare takes only these keys for itself, also while a terminal has the focus; every other key — Ctrl+C (without a
selection), Ctrl+Z/D/R/L, Alt+key (except Alt+1…9), arrows, Home/End, PgUp/PgDn, F1–F12 except F11 — goes to the
program in the terminal. The shortcuts in the first table can be changed or turned off in Settings › General ›
Keyboard shortcuts (`keyboard.shortcuts`).

| Keys                                    | Action                                                        |
| --------------------------------------- | ------------------------------------------------------------- |
| Ctrl+Shift+N                            | Open a folder as a project                                    |
| Ctrl+Shift+PageUp / Ctrl+Shift+PageDown | Previous / next project tab                                   |
| Alt+1 … Alt+9                           | The project tab with that number (shown on the tab)           |
| Ctrl+Shift+B                            | Show or hide the Explorer                                     |
| Ctrl+Shift+D                            | Show or hide the Documents panel                              |
| Ctrl+Shift+Enter                        | Zoom the focused terminal (again: restore the split)          |
| F11                                     | Fullscreen                                                    |
| Ctrl+N                                  | New document                                                  |
| Ctrl+P                                  | Quick open a file of the project                              |
| Ctrl+,                                  | Settings                                                      |
| Ctrl+= / Ctrl+- / Ctrl+0                | Terminal font size bigger / smaller / default (all terminals) |

In a terminal:

| Keys                        | Action                                                                        |
| --------------------------- | ----------------------------------------------------------------------------- |
| Ctrl+Shift+C / Ctrl+Shift+V | Copy / paste (also Shift+Insert; middle-click pastes the selection)           |
| Ctrl+C with text selected   | Copy (without a selection, Ctrl+C reaches the program as the interrupt)       |
| Ctrl+V                      | Paste (Claude Code attaches a clipboard image; vim, less and the like get ^V) |

The upper terminal starts Claude Code (`claude`); turn this off with `"claude": { "autoStart": false }` in
`~/.config/kodare/settings.json`.

## Decisions

When Claude Code needs you to decide something, it writes a decision into the project's AI workspace
(`workspace/decisions/`, with the `kodare-decision` command; the folder's `README.md` tells it how) and Kodare shows
it:

- **The Decisions widget** (Workspace tab) lists what waits for you — blocking decisions first, marked "Blocking" —
  with a count on the Workspace tab and the project tab. A new decision also shows a notice in the window, and a
  desktop notification while Kodare is not focused (your desktop's do-not-disturb applies). Nothing waiting: no
  badge, only "No open decisions in <project>" and the History entry.
- **A decision** opens as a Documents tab: why Claude needs the answer, the questions with their options,
  descriptions and previews, Claude's recommendation (marked, never pre-selected) and the project files it refers to
  (a click opens them at the line). Decision text is shown as plain text and inert Markdown: no HTML, scripts or
  remote images, and links ask before they open.
- **Answering:** choose the options (Other… for your own words, + Add a comment for a note), then Review answer… —
  a confirmation lists every answer; nothing is written before Save answer. Answers are kept: to change one, use
  Correct answer… on the answered decision (with an optional reason); the new version becomes the answer Claude
  reads, the earlier ones stay in History.
- **History** lists every decision with its answer versions and who answered: "Answered in Kodare", "Answered
  automatically by Claude Code" (auto mode), or "External" — an answer file Kodare has no record of on this machine
  (written by hand, on another machine, or restored from a backup). A decision Claude withdrew or replaced says so.
- **The Decision Inbox window** (the widget's "Open Inbox window", `kodare --decisions`, or the desktop action
  "Decision Inbox") shows the same list and decisions in a window of its own, on the active project tab (it follows
  the tab unless you choose another project in its header). Below 760 px wide it shows the list, then one decision.
  An answer you have started and not saved is named when you close the window or Kodare.
- **Auto mode** (Settings › Project › Decisions, off by default): Claude Code may propose an answer; Kodare saves it
  after a countdown (3–120 s) unless you step in — Pause, or click, type or focus anything in that decision. A
  paused proposal is never saved by itself; it stays a suggestion in the form. Blocking decisions need the level
  "All except locked"; decisions marked `requires_human` are never answered automatically.

Decision keys (in the widget, a decision and the Inbox window; every action works without a mouse):

| Keys                  | Action                                                                 |
| --------------------- | ---------------------------------------------------------------------- |
| Up / Down, Home / End | Move between decisions in a list, or between the options of a question |
| Enter                 | Open the decision; on an option: choose it and go to the next question |
| 1 … 9                 | Choose the n-th option (a checkbox toggles)                            |
| Space                 | Choose an option / toggle a checkbox                                   |
| Tab / Shift+Tab       | Next / previous question (and its Other and comment fields)            |
| Ctrl+Enter            | Review the answer (the confirmation); Enter there saves                |
| Esc                   | Leave a field, close the confirmation, then back to the list           |
| Ctrl+W (Inbox window) | Close the window                                                       |

## Build

Kodare is a [Tauri 2](https://tauri.app) application: a Rust backend and a React + TypeScript frontend.

### Prerequisites (Fedora)

```bash
sudo dnf install nodejs npm rust cargo clippy rustfmt webkit2gtk4.1-devel openssl-devel librsvg2-devel \
  webkitgtk6.0 dbus-daemon curl wget file gcc gcc-c++ rpm-build
cargo install tauri-driver --locked   # only needed for end-to-end tests
```

Node.js ≥ 22 is required. `webkitgtk6.0` provides `WebKitWebDriver`, used only by the end-to-end tests. On
Ubuntu / Debian, install the equivalent packages (`libwebkit2gtk-4.1-dev`, `libssl-dev`, `librsvg2-dev`,
`build-essential`, …) as described in Tauri's
[prerequisites](https://tauri.app/start/prerequisites/#linux).

### Build and run

```bash
npm ci                   # install the frontend dependencies
npm run tauri dev        # run with hot reload (Vite dev server on 127.0.0.1:1420)
npm run tauri build      # release binary + RPM, .deb and AppImage in src-tauri/target/release/bundle/
build/release.sh         # the same packages under their release names + SHA256SUMS (src-tauri/target/release-assets/)
```

The AppImage step downloads `linuxdeploy` from GitHub on its first run. Without sudo, `build/install-local.sh`
installs a build for the current user only (a copy in `~/.local/opt/kodare`, a desktop launcher and a menu entry; run
it again to update, `--skip-build` reinstalls the last build).

Kodare's version is `YY.Q.BBBB`, e.g. `26.4.0307`: the year and quarter of the commit (UTC) and the build number,
shown with four digits. `build/version.sh` prints it (`build/version.sh display` → `26.4.0307`; without an argument
the package form `26.4.307`, which is also the release tag `v26.4.307`); a `build/version-pin` file, when
present, fixes it. `build/install-local.sh` and `build/release.sh` pass it to the build; the statusbar shows it at
the far right ("v26.4.0307", "-dirty" with uncommitted changes). Other builds (`npm run tauri dev`,
`npm run tauri build`, end-to-end tests) show "-dev" and keep the placeholder version 0.1.0 of `tauri.conf.json`.

### Test

```bash
npm run lint             # oxlint
npm test                 # frontend unit/DOM tests + config tests (Vitest)
npm run typecheck        # TypeScript (app + e2e)
npm run format:check     # Prettier
npm run e2e              # end-to-end tests: builds a debug app, drives it via tauri-driver

cd src-tauri
cargo test               # backend unit + integration tests
cargo clippy --all-targets -- -D warnings
cargo fmt --check
```

End-to-end tests run the app with a temporary `HOME` and `XDG_*` directories under `e2e/.tmp/` and on a private D-Bus
session bus (`dbus-run-session`), so they never touch your real configuration, shell history or a running Kodare. The
app under test is built into `src-tauri/target/e2e/`. `tauri-driver` is looked up in `~/.cargo/bin` (override with
`TAURI_DRIVER=/path`); port 4444 must be free. `E2E_SKIP_BUILD=1` reuses the existing e2e build.

The app under test is shown on a private, invisible display: each run starts a headless KWin
(`kwin_wayland --virtual`, 1600×1000, its own D-Bus session; Fedora package `kwin`, part of KDE Plasma) and stops it
afterwards, also on Ctrl+C. The window never appears on your desktop, never takes or loses your focus, and the run
works while your screen is locked. `E2E_DISPLAY=host` runs the app on your own desktop instead (to watch or debug a
test); there a locked screen is refused (`E2E_ALLOW_LOCKED=1` runs anyway and skips the pointer and screenshot checks).
KWin's output goes to `e2e/.kwin.log`.

Releases are built by `.github/workflows/release.yml` for a tag `v*` (x86_64 and aarch64 on Ubuntu 22.04 runners);
every push and pull request runs the quality gate in `.github/workflows/ci.yml`.

## Troubleshooting

- **Blank window on some GPUs/drivers:** start Kodare with `WEBKIT_DISABLE_DMABUF_RENDERER=1`.
- **Reporting a bug:** About Kodare › _Copy diagnostics…_ shows Kodare's version, your system and the newest entries
  of Kodare's local error log (`~/.local/state/kodare/kodare.log`), with tokens and home folder paths removed, and
  copies that text when you click _Copy_. Kodare sends nothing by itself. See [CONTRIBUTING.md](CONTRIBUTING.md).

## Licence

Kodare is free to use, also at work, and its source may be copied, changed, forked and shared — but not sold: it is
licensed under MIT with the [Commons Clause](https://commonsclause.com/) ([`LICENSE`](LICENSE)). "Selling" includes
charging for a product or service (hosting, support, consulting) whose value comes mainly from Kodare.

This makes Kodare **source-available, not open source** by the [OSI definition](https://opensource.org/osd): the
source is public, but the licence restricts commercial resale. Copies and forks must keep the copyright notice, which
names the original project (<https://github.com/skoglind/kodare>), and the licence text. Third-party components keep
their own licences (listed in About Kodare and in [`THIRD-PARTY-NOTICES.md`](THIRD-PARTY-NOTICES.md)).

## Contact

- Bugs and feature requests: [GitHub issues](https://github.com/skoglind/kodare/issues) — see
  [CONTRIBUTING.md](CONTRIBUTING.md).
- Security problems: see [SECURITY.md](SECURITY.md) (please do not open a public issue).
- Everything else: <info@kodare.app>
