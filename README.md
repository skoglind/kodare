# Kodare

A desktop IDE for Linux, Windows and macOS built around
[Claude Code](https://docs.anthropic.com/en/docs/claude-code): a project Explorer, two real terminals — the upper one runs Claude Code, the lower one is yours — and a docked Documents panel for code, Markdown,
diffs, images and PDFs, all in project tabs. Website: <https://kodare.app>

![Kodare with a project open: the Explorer, Claude Code in the upper terminal, a shell below and a document beside them](docs/images/overview.webp)

- **Terminals first.** Real PTY terminals (xterm.js); every key except a short list of Kodare's own goes to the
  program in the terminal. Claude Code starts in the upper terminal and resumes from the project's worklog.
- **Projects in tabs.** Each folder is a project tab with its own terminals, open documents and layout, restored at
  the next start.
- **Documents beside the terminals.** An editor with syntax highlighting (JavaScript / TypeScript, Rust, Python,
  Go, C / C++, Java, C#, Kotlin, HTML, CSS, XML, shell, Markdown, JSON, YAML, TOML, SQL and more), Markdown preview,
  Git diff and blame, images, PDFs, CSV and JSON views; files changed on disk (by Claude Code or anyone else) are reloaded or flagged.
- **A workspace for the work around the code.** Widgets for Git, Claude Code sessions and usage, GitHub pull
  requests and Jira issues, and an optional AI workspace folder for plans, decisions, tasks and a worklog.
- **Local.** No telemetry and no account of its own; diagnostics stay on your machine until you copy them. The only
  request Kodare makes by itself is the check for a new version, and only if you turn it on ([Updates](#updates)).

Kodare is an independent project. It is **not affiliated with, endorsed by or sponsored by Anthropic**; "Claude" and
"Claude Code" are Anthropic's names for their products.

## Install

Every [release](https://github.com/skoglind/kodare/releases) has Linux packages for x86_64 and aarch64 (ARM64) with
a `SHA256SUMS` file, an installer for [Windows](#windows-unsigned) and a .dmg for [macOS](#macos-unsigned), each with
its own signed sums. On Linux these names always download the latest release:

| Distribution                                    | Package (x86_64 / aarch64)                           | Install                                      |
| ----------------------------------------------- | ---------------------------------------------------- | -------------------------------------------- |
| Fedora, openSUSE, RHEL 10-like (RPM)            | `kodare-x86_64.rpm` / `kodare-aarch64.rpm`           | `sudo dnf install ./kodare-x86_64.rpm`       |
| Ubuntu 22.04+, Debian 12+, Mint, Pop!\_OS (deb) | `kodare-amd64.deb` / `kodare-arm64.deb`              | `sudo apt install ./kodare-amd64.deb`        |
| Others (AppImage, no install)                   | `kodare-x86_64.AppImage` / `kodare-aarch64.AppImage` | `chmod +x kodare-x86_64.AppImage` and run it |

Download link: `https://github.com/skoglind/kodare/releases/latest/download/<package>`. The versioned names
(`kodare-<version>-1.x86_64.rpm`, `kodare_<version>_amd64.deb`, `kodare_<version>_x86_64.AppImage`) are on the same
release page. Check a download with `sha256sum -c --ignore-missing SHA256SUMS` (and its signature, see
[Verify a download](#verify-a-download)). Fedora Silverblue, Kinoite and Bazzite: see
[Silverblue, Kinoite and Bazzite](#silverblue-kinoite-and-bazzite).

The RPM and the .deb install `/usr/bin/kodare`, the statusline helper `/usr/bin/kodare-statusline`, the decision CLI
`/usr/bin/kodare-decision`, the task CLI `/usr/bin/kodare-task`, a menu entry and the icons.

Before you remove Kodare, or move or rename its AppImage, remove the usage hook if you installed it (Settings ›
Global › Claude Code › Claude usage › Remove): Claude Code's statusline otherwise keeps naming a Kodare that is gone. Kodare warns at start
when the hook names one that is no longer there; Install repairs it.

### Fedora and RHEL 10-like: the dnf repository

From the first public release, Kodare's signed dnf repository on kodare.app gives `dnf install kodare` and updates
with the rest of the system (x86_64 and aarch64, the newest five versions, so `dnf downgrade kodare` works):

```bash
# Fedora 41 and newer (dnf5)
sudo dnf config-manager addrepo --from-repofile=https://kodare.app/rpm/kodare.repo
# AlmaLinux 10, Rocky Linux 10 (dnf4; WebKitGTK comes from EPEL, which needs CRB; on RHEL 10 enable EPEL as the
# EPEL guide says)
sudo dnf install epel-release dnf-plugins-core && sudo dnf config-manager --set-enabled crb
sudo dnf config-manager --add-repo https://kodare.app/rpm/kodare.repo

sudo dnf install kodare
```

RHEL 9 and its rebuilds are not supported (no WebKitGTK 4.1; see [Requirements](#requirements)). On openSUSE
Tumbleweed, import the key and install the RPM file: `sudo rpm --import https://kodare.app/rpm/kodare.gpg`, then
`sudo zypper install ./kodare-x86_64.rpm`.

dnf asks once to import the signing key (`Kodare packages <info@kodare.app>`, from https://kodare.app/rpm/kodare.gpg);
the packages and the repository metadata are signed with it. The packages themselves are downloaded from the GitHub
release of each version.
The key's fingerprint is `8010 D0CF 2709 A167 5EA9  19C2 36BB FF01 57D8 4EA6`; check that dnf shows the same before
you accept it.

### Ubuntu and Debian: the apt repository

From the release after 26.4.373, Kodare's signed apt repository on kodare.app gives `apt install kodare` and updates
with the rest of the system (amd64 and arm64, the newest five versions, so `sudo apt install kodare=<version>` installs
an older one):

```bash
sudo install -d -m 0755 /etc/apt/keyrings
sudo wget -qO /etc/apt/keyrings/kodare.asc https://kodare.app/apt/kodare.asc
sudo wget -qO /etc/apt/sources.list.d/kodare.sources https://kodare.app/apt/kodare.sources
sudo apt update && sudo apt install kodare
```

The repository is signed with the same key as the dnf repository: `gpg --show-keys /etc/apt/keyrings/kodare.asc`
must show the fingerprint above. apt checks every package against the signed index; the packages themselves are
downloaded from the GitHub release of each version. To remove the repository, delete the two files.

### Arch Linux

The AppImage (above) runs on Arch Linux and Manjaro. An AUR package, `kodare-bin`, is prepared — the release workflow
writes its PKGBUILD from each release's packages — but not published on the AUR yet.

### Silverblue, Kinoite and Bazzite

On Fedora's image-based desktops the system is read-only, so `dnf install` is not available. Both routes below were
checked with Fedora Silverblue 45's image; Kinoite and Bazzite are built on the same base.

**The AppImage** (recommended) runs as it is: these systems have FUSE (`fusermount3`) and a new enough glibc.
Download `kodare-x86_64.AppImage` (or `kodare-aarch64.AppImage`), `chmod +x` it and run it. For a menu entry and an
icon, let [Gear Lever](https://flathub.org/apps/it.mijorus.gearlever) (a Flatpak from Flathub) integrate it; on other
distributions [AppImageLauncher](https://github.com/TheAssassin/AppImageLauncher) does the same. The AppImage
carries update information (from the release after 26.4.0373): a tool that reads it, such as
[AppImageUpdate](https://github.com/AppImageCommunity/AppImageUpdate), updates it to the newest release and
downloads only the parts that changed. **Settings › Global › Updates** tells you when a new release is out. If you
move or rename the AppImage after setting up Claude usage (Settings › Global › Claude Code › Claude usage), set it up again there, because
the hook names the AppImage file.

**The RPM, layered with rpm-ostree**, updates with the system (`rpm-ostree upgrade` and the automatic updates):

```bash
wget -qO- https://kodare.app/rpm/kodare.gpg | gpg --show-keys   # must show the fingerprint above
sudo wget -qO /etc/yum.repos.d/kodare.repo https://kodare.app/rpm/kodare.repo
rpm-ostree install kodare      # then restart, or add --apply-live to use it at once
```

rpm-ostree takes the key from the repository file without asking, which is why the first line shows its fingerprint
first. To remove Kodare: `rpm-ostree uninstall kodare` and delete `/etc/yum.repos.d/kodare.repo`. Bazzite's
documentation treats layered packages as a last resort; prefer the AppImage there.

### Flatpak

A Flatpak of Kodare (`app.kodare.Kodare`, on the GNOME runtime) is being prepared for Kodare's own Flatpak repository
on kodare.app (x86_64 and aarch64; not Flathub). It is **not published yet**: the commands below work once it is.

```bash
flatpak install --user https://kodare.app/flatpak/kodare.flatpakref
```

The `.flatpakref` adds the repository as the remote `kodare` and takes the GNOME runtime from Flathub. Or add the
remote yourself (Flathub must be a remote too, for the runtime):

```bash
flatpak remote-add --user --if-not-exists kodare https://kodare.app/flatpak/kodare.flatpakrepo
flatpak install --user kodare app.kodare.Kodare
```

The repository is signed with the release key above; both files carry its public part, and
`wget -qO- https://kodare.app/flatpak/kodare.flatpakrepo | sed -n 's/^GPGKey=//p' | base64 -d | gpg --show-keys` must
show the fingerprint above. The repository holds the newest release only. To remove Kodare:
`flatpak uninstall app.kodare.Kodare` (and `flatpak remote-delete kodare`). What differs from the other packages:

- **No sandbox for your work.** The terminals run your shell, Claude Code, `git` and `gh` on the host (through
  `flatpak-spawn --host`), with your rights, as the RPM does. Claude Code must be installed on the host.
- **Terminals on the host's terminal device.** Kodare opens each terminal's PTY on the host with the host's
  `/usr/bin/python3`, so `tty`, `GPG_TTY` and `ps` see a named terminal (`/dev/pts/N`). Without Python 3 on the host
  the terminal's PTY is the sandbox's, which the host cannot name: `tty` says "not a tty" or "ttyname error",
  `GPG_TTY` stays empty (gpg's pinentry in the terminal cannot find it), and `ps` shows `?`. Everything else works.
- **Projects inside your home folder only.** Folders elsewhere (`/mnt`, `/srv`, `/media`) are not visible unless you
  grant them, for example `flatpak override --user --filesystem=/mnt/data app.kodare.Kodare`.
- **The same settings as a native install.** The Flatpak uses `~/.config/kodare` and `~/.local/state/kodare` (not
  `~/.var/app`), so the paths in this README hold, and switching between the Flatpak and the RPM, the .deb or the
  AppImage keeps your settings, projects and decisions. Run one of them at a time. Only the window's web storage is
  the Flatpak's own (`~/.var/app/app.kodare.Kodare`).
- **Updates** come from `flatpak update` or your software centre, never from Kodare; About › Check for updates says
  so.
- **Logout:** Kodare saves its state when the desktop portal reports that the session ends (the Inhibit portal's
  session monitor, which GNOME's and KDE's portals provide); a shutdown outside the session reaches it as SIGTERM,
  as natively.
- **Diagnostics** (About › Copy diagnostics) say `Installed as: Flatpak` with the runtime, and name the host's
  distribution.

### macOS (unsigned)

A native macOS build for macOS 13 and newer, Apple silicon and Intel: `kodare-macos-arm64.dmg` /
`kodare-macos-x86_64.dmg` (or the zipped app, `kodare-macos-arm64.zip` / `kodare-macos-x86_64.zip`). Open the .dmg
and drag Kodare to Applications. It is **not signed** with an Apple Developer ID nor notarized yet, so macOS refuses
the first start ("Apple could not verify …"): open System Settings › Privacy & Security, find Kodare under Security
and choose **Open Anyway** (once). Check the download first instead: the release lists the macOS files in
`SHA256SUMS-macos`, signed by the release key above in `SHA256SUMS-macos.asc` (checked as `SHA256SUMS` below; on the
Mac `shasum -a 256 -c --ignore-missing SHA256SUMS-macos`). Releases from before the macOS build have no macOS files.

```sh
curl -LO https://github.com/skoglind/kodare/releases/latest/download/kodare-macos-arm64.dmg
```

The terminals run your login shell (zsh by default) with its `PATH`; saved tokens (Jira, GitHub) go to the login
Keychain. Updates are not installed for you: install the new release's .dmg over the old app. A Homebrew cask follows
with the signed build.

### Windows (unsigned)

A native Windows build for Windows 10 22H2 and 11, x64: a per-user installer (no administrator)
that installs into `%LOCALAPPDATA%\Kodare` and fetches Microsoft's WebView2 runtime if it is missing. It is **not
signed** with a code-signing certificate yet, so Windows SmartScreen warns when you start the installer ("Windows
protected your PC" › **More info** › **Run anyway**). Check the download first instead of trusting the warning away:
the release lists the Windows files in `SHA256SUMS-windows`, signed by the release key above in
`SHA256SUMS-windows.asc` (checked as `SHA256SUMS` below; in PowerShell `Get-FileHash kodare-windows-x64-setup.exe`
shows the SHA-256). Releases from before the Windows build have no Windows files.

```powershell
Invoke-WebRequest -OutFile kodare-windows-x64-setup.exe https://github.com/skoglind/kodare/releases/latest/download/kodare-windows-x64-setup.exe
.\kodare-windows-x64-setup.exe
```

The terminals run PowerShell (PowerShell 7 if installed); Git for Windows is recommended, as Claude Code's hooks and
Kodare's statusline run in its Git Bash. Known limits on Windows: files cannot be dropped onto the Explorer from
outside, Kodare does not create links (copying a folder that holds one stops part-way) and does not follow junctions,
and updates are not installed for you (install the new release's installer over the old one).

#### Windows through WSL2 (unofficial)

The Linux Kodare can also run in WSL2 with WSLg, which shows Linux windows on the Windows desktop (Windows 11, or
Windows 10 with the Store version of WSL). This route is **unofficial and not tested** by the project:

```sh
# In PowerShell: install WSL2 with Ubuntu, then start Ubuntu
wsl --install -d Ubuntu
# In Ubuntu: the .deb from the latest release
curl -LO https://github.com/skoglind/kodare/releases/latest/download/kodare-amd64.deb
sudo apt install ./kodare-amd64.deb
kodare
```

Keep projects in the Linux file system (`~/…`), not under `/mnt/c`: files there are slow to reach and changes made
from Windows are not noticed. Claude Code is installed inside Ubuntu too. Saved tokens (Jira, GitHub) need a keyring
in the distribution (for example `gnome-keyring`); notifications and "Reveal in file manager" stay inside WSL.

### Updates

On Windows and macOS nothing updates Kodare yet: install the new release over the old one. On Linux, the dnf and apt
repositories update Kodare with the rest of the system; a .deb
installed by hand is not updated by anything, and the AppImage only by a tool that reads its update information
(AppImageUpdate, above).
**About › Check for updates** asks once. **Settings › Global › Updates** (`"updates": { "check": true }` in
`~/.config/kodare/settings.json`; **off by default**) lets Kodare ask by itself, at most once a day, and show a notice
with the release page when a newer release exists. Each check is one `GET https://kodare.app/latest.json` with only
the headers `Host`, `User-Agent: Kodare` (no version) and `Accept: */*`: no query, no cookies, nothing about you, your
projects or your computer. Like any web request it shows the website your IP address and the time. The time of the
last check is kept in `~/.local/state/kodare/update-check.json`.

### Verify a download

From the release after 26.4.373, every release also has `SHA256SUMS.asc` (a signature of `SHA256SUMS` with the
signing key above), a GitHub build provenance attestation for every file in `SHA256SUMS` (it proves that the file was
built by this repository's release workflow from the tagged commit) and software bills of materials of the Rust and
npm dependencies (`kodare-<version>-sbom-*.cdx.json`, CycloneDX). In the folder with your download (for an older
version, use `releases/download/v<version>/` instead of `releases/latest/download/`):

```bash
wget https://github.com/skoglind/kodare/releases/latest/download/SHA256SUMS
wget https://github.com/skoglind/kodare/releases/latest/download/SHA256SUMS.asc
wget -qO- https://kodare.app/rpm/kodare.gpg | gpg --dearmor > kodare-keyring.gpg
gpg --show-keys kodare-keyring.gpg      # must show the fingerprint above
gpgv --keyring ./kodare-keyring.gpg SHA256SUMS.asc SHA256SUMS
sha256sum -c --ignore-missing SHA256SUMS
gh attestation verify kodare-x86_64.rpm --repo skoglind/kodare
```

`gpgv` must say `Good signature from "Kodare packages <info@kodare.app>"`, `sha256sum` `OK` for your file, and
`gh attestation verify` (the [GitHub CLI](https://cli.github.com)) `Verification succeeded!`. If the signing key ever
changes, [SECURITY.md](SECURITY.md#release-signing) says how it is announced and what to do.

### Requirements

- **Windows 10 22H2 or 11, x64**, or **macOS 13 or newer** (Apple silicon or Intel): see [Windows](#windows-unsigned)
  and [macOS](#macos-unsigned) above. The rest of this list is about Linux, except Claude Code and the optional tools.
- **Linux** with a graphical desktop. Developed and tested on Fedora (KDE Plasma on Wayland, x86_64 and aarch64).
  **Desktops:** KDE Plasma and GNOME on Wayland are tested (GNOME by the end-to-end tests on GNOME Shell; a full
  GNOME session is on the manual checklist). X11 should work: the end-to-end tests also run
  Kodare as an X11 client, but no X11 session has been tested as a whole (window placement, drag and drop from the
  file manager, notifications). Other desktops (Xfce, Cinnamon, Sway, …) are not tested.
  Before a release is published, its packages are installed and run in clean containers (`build/install-test.sh`):
  the RPM on Fedora 45, openSUSE Tumbleweed and AlmaLinux 10 with EPEL; the .deb on Ubuntu 22.04 and 24.04 and
  Debian 12; the AUR package (built with `makepkg` and checked with namcap) and the AppImage on Arch Linux; the
  AppImage on Ubuntu 22.04, openSUSE Tumbleweed and AlmaLinux 10. **RHEL 9** and its
  rebuilds (AlmaLinux 9, Rocky Linux 9) cannot run Kodare: they have no WebKitGTK 4.1, and their glibc 2.34 is older
  than the AppImage's 2.35.
- **glibc 2.34 or newer** for the RPM and the .deb (the packages declare it, so an older system refuses them instead
  of installing a Kodare that does not start), **glibc 2.35 or newer** for the AppImage (it brings libraries from
  Ubuntu 22.04).
- **WebKitGTK 4.1 and GTK 3** — installed automatically as dependencies of the RPM and the .deb (on RHEL 10 and its
  rebuilds they come from [EPEL](https://docs.fedoraproject.org/en-US/epel/)). The AppImage brings its own.
- **FUSE, for the AppImage**: it mounts itself through `/dev/fuse` with `fusermount3` (package `fuse3`) or
  `fusermount` (package `fuse`), which desktop distributions install. It does not need `libfuse2`. Where FUSE is not
  available (a container, a minimal system), `./kodare-x86_64.AppImage --appimage-extract-and-run` runs it without
  mounting.
- **Claude Code**, installed and logged in (`claude` in a terminal, then `/login`). When it is missing, the upper
  pane shows **Choose AI tool**: choosing Claude Code there runs Anthropic's installer in that terminal (this needs
  `curl`); Kodare never installs it without that click. `"claude": { "autoInstall": false }` in
  `~/.config/kodare/settings.json` turns the installer off (the pane then shows the command to run yourself).
- **Optional:** `git` 2.25 or newer for the Git widget, diffs and blame (with a Git older than 2.45 — Ubuntu
  22.04/24.04, Debian 12 — a partial clone shows no Git information); the GitHub CLI `gh` (logged in) for pull
  requests.

Opening a folder starts a shell in it, and your shell's start-up files (a Git-aware prompt, direnv) and Claude Code's
project settings may run code from the folder. So the first time you open a folder Kodare has not opened before, the
terminals ask first: **Trust and start** trusts the project, **Not now** leaves them stopped until you start them.

Claude Code starts with a line asking it to read the project's worklog, report and wait for you, only in a project
you trust (Settings › Project): a cloned repository's worklog is its authors' text. In other projects the Claude
Code terminal offers **Resume anyway**, which types that line once Claude Code is ready, naming the AI workspace in
effect when you click it.

## Projects and the window

- With no folder open, Kodare shows **Open folder**, the folders you opened recently (a folder that is gone says
  **Not found**; × removes one from the list) and links to the [manual](https://kodare.app/manual) and the
  [issue tracker](https://github.com/skoglind/kodare/issues). The `+` at the end of the project tabs lists the same
  recent folders under **Open folder…**.
- A project tab's menu (right click, the context menu key or Shift+F10) closes it or the other projects, moves it
  left or right, or copies its path; a middle click closes it. Two projects with the same folder name show their
  parent folders on the tab. With many projects the tab bar scrolls (the mouse wheel scrolls it sideways).
- The window title names the active project (`my-project — Kodare`), so the task switcher shows it. The window opens
  at its last size, shrunk to fit the screen it opens on.
- Terminal headers show your home folder (`HOME`, also through a link such as Fedora Atomic's `/var/home`) as `~`.

## Appearance

Settings › Global › Appearance › **Theme**: _Same as the system_ (the default), _Dark_ or _Light_. Same as
the system follows the desktop's light or dark preference through the XDG desktop portal, live; when the desktop
states no preference (GNOME's _Default_ style) Kodare is light, as GNOME's own apps are; without a portal it is dark.
KDE Plasma states light or dark from its colour scheme.
Both windows (the main window and the Decision Inbox), the terminals (all 16 colours), the editors, the Markdown
preview and Mermaid diagrams switch at once, without a restart. In the file: `"appearance": { "theme": "system" }`
(or `"dark"`, `"light"`) in `~/.config/kodare/settings.json`.

**Claude Code's theme** follows Kodare's: on a switch Kodare sets `theme` in Claude Code's `~/.claude/settings.json`
to `dark` or `light`, only while it is plain dark or light (a colour-blind, ANSI, auto or custom theme is kept), with
a backup in `~/.config/kodare/backups/claude-theme/`. Turn it off with _Claude Code follows the theme_ in the same
place; Claude Code's own `/theme` then decides. In the light theme the terminals keep text readable (a minimum
contrast) for programs that assume a dark background.

**Zoom and fonts.** Every setting below applies at once, in every Kodare window, without a restart:

| Setting (Settings › Global)                | In `~/.config/kodare/settings.json`                   | Default | Values                                    |
| ------------------------------------------ | ----------------------------------------------------- | ------- | ----------------------------------------- |
| Appearance › Zoom                          | `"appearance": { "zoom": 125 }`                       | 100     | 50–300 (percent); Ctrl+Alt+= / - / 0      |
| Appearance › Fonts › Terminal font         | `"terminal": { "fontFamily": "\"Fira Code\"" }`       | empty   | CSS font names; empty: the monospace font |
| Appearance › Fonts › Terminal font size    | `"terminal": { "fontSize": 14 }`                      | 13      | 6–72; Ctrl+= / Ctrl+- / Ctrl+0            |
| Appearance › Fonts › Editor font           | `"documents": { "fontFamily": "\"JetBrains Mono\"" }` | empty   | CSS font names; empty: the monospace font |
| Appearance › Fonts › Editor font size      | `"documents": { "fontSize": 14 }`                     | 13      | 6–72 (pixels)                             |
| Terminal › Cursor                          | `"terminal": { "cursorStyle": "bar" }`                | block   | `block`, `bar`, `underline`               |
| Terminal › Blinking cursor                 | `"terminal": { "cursorBlink": false }`                | true    | true or false                             |
| Editor and documents › Open text files in  | `"documents": { "defaultMode": "edit" }`              | view    | `view` (read-only), `edit`                |
| Editor and documents › Open documents in   | `"documents": { "openIn": "window" }`                 | panel   | panel or window (the Documents window)    |
| Editor and documents › Indent with         | `"documents": { "indentWith": "spaces" }`             | auto    | `auto`, `tabs`, `spaces` (see below)      |
| Editor and documents › Tab width           | `"documents": { "tabWidth": 8 }`                      | 4       | 1–16 (columns per tab; spaces per level)  |
| Editor and documents › Git blame           | `"documents": { "inlineBlame": false }`               | true    | true or false                             |
| Editor and documents › Scroll past the end | `"documents": { "scrollPastEnd": false }`             | true    | true or false (View and Edit)             |
| Editor and documents › Minimap             | `"documents": { "minimap": false }`                   | true    | true or false (the Documents window)      |

The zoom scales everything in the window (the terminals refit, so the programs in them see the new size); the
terminal font keys change the terminals only. _Open text files in_ applies to new tabs of plain text and code;
Markdown, HTML, CSV, settings files (`.env`, `.ini`, `.conf`, `.properties`, `.editorconfig`), images and the tree
formats open in their own view.

**Settings files.** Settings saves a change as you make it (a text field when you leave it or press Enter; the Jira
connection with its own Save button): a short "Saved." notice confirms it, and a change that could not be saved is
said next to the setting. What one seldom needs is in each tab's **Advanced** group at the bottom, closed until you
open it (Kodare remembers it per project). Settings › Global › Advanced › _Settings file_ shows where the global file
is (Copy, Show in file manager); Settings › Project › Advanced shows where each shareable value comes from and the
project's `.kodare/settings.json` (this machine) and `.kodare/config.json` (shared with the project), which Open shows
in Documents. Settings › Project › _Files and search_ shows the global exclude patterns and adds the project's own; they are kept in `.kodare/config.json`, shared with the
project, unless this machine's `.kodare/settings.json` sets them. With no folder open, Ctrl+, or **Settings** on the
start screen shows the global settings. A key Kodare does not know inside one of its sections (a typing mistake such
as `"terminal": { "fontSzie": 14 }`) is reported with the key it probably meant; other unknown keys are ignored.

These keys have no control in Settings; change them in the file:

| Key in `~/.config/kodare/settings.json` | Default | What it does                                                                                                        |
| --------------------------------------- | ------- | ------------------------------------------------------------------------------------------------------------------- |
| `terminal.shell`, `claude.path`         | unset   | The shell and the `claude` program; keys that run programs are never written by Kodare                              |
| `claude.autoInstall`                    | true    | Offer to install Claude Code when it is missing (the installer runs only on a click)                                |
| `claude.args`                           | `[]`    | Claude Code's start arguments other than the few Settings writes (see _Start arguments_ below)                      |
| `terminal.prompt`                       | unset   | A prompt for new shells; one your shell's own configuration sets wins                                               |
| `terminal.focusReturn`                  | true    | A click on a widget, a button, a tab or the statusbar gives the typing focus back to the terminal                   |
| `claude.pollSeconds`                    | 15      | How often the Agents widget refreshes while Kodare is focused (5–3600 s)                                            |
| `claude.pollUnfocusedSeconds`           | 60      | The same while Kodare is not focused                                                                                |
| `workspace.agents.max`                  | 10      | Agents shown at most (1–100); a project's `.kodare/settings.json` may set its own                                   |
| `jira.refreshMinutes`                   | 5       | How often the Jira widget refreshes (1–1440 min); per project too                                                   |
| `aiWorkspace.defaultDirectory`          | unset   | Unset: a folder opened for the first time gets Kodare's layout (`.kodare/`); set (even to `workspace`): that folder |
| `integration.autoInstall`               | false   | Create `KODARE.md` and Kodare's block in `CLAUDE.md` when a project opens, only where they do not exist             |

The auto-mode countdown of decisions (10 s, 3–120) is `countdownSeconds` in the project's entry of
`~/.config/kodare/decisions-auto.json` (the entry is written when you choose a level in Settings › Project ›
Decisions); Kodare reads it again when that setting is shown and when the level changes.

**The AppImage** brings its own GTK, and its start script fixes the GTK look (Adwaita, light or dark) from the
desktop's style at the moment Kodare starts (`GTK_THEME`; light when the desktop states no preference). Kodare's own
window still follows the setting and the desktop live, but what GTK draws — file dialogs, the title bar where GTK
draws it, tooltips — keeps that start-time look until Kodare is started again. `APPIMAGE_GTK_THEME=Adwaita:dark`
before the AppImage chooses it yourself. The RPM and .deb use the system's GTK, which Kodare switches with the theme.

## Keyboard shortcuts

Kodare takes only these keys for itself, also while a terminal has the focus (except Ctrl+N, which a focused terminal
keeps: it is the shell's next history line); every other key — Ctrl+C (without a selection), Ctrl+Z/D/R/L/N, Alt+key
(except Alt+1…9), arrows, Home/End, PgUp/PgDn, F1–F12 except F6 and F11 — goes to the program in the terminal. The
shortcuts in the first table can be changed or turned off in Settings › Global › Keyboard shortcuts
(`keyboard.shortcuts`). A shortcut needs Ctrl, Alt or Meta; only F1–F24 may be used alone, so a shortcut never takes a
plain key from the terminals.

| Keys                                    | Action                                                        |
| --------------------------------------- | ------------------------------------------------------------- |
| Ctrl+Shift+N                            | Open a folder as a project                                    |
| Ctrl+Shift+PageUp / Ctrl+Shift+PageDown | Previous / next project tab                                   |
| Alt+1 … Alt+9                           | The project tab with that number (shown on the tab)           |
| Ctrl+Shift+B                            | Show or hide the Explorer                                     |
| Ctrl+Shift+D                            | Show or hide the Documents panel                              |
| Ctrl+Shift+Enter                        | Zoom the focused terminal (again: restore the split)          |
| Ctrl+Shift+T                            | Focus the Claude Code terminal                                |
| F6 / Shift+F6                           | Next / previous panel: Explorer, Claude, Personal, Documents  |
| F11                                     | Fullscreen                                                    |
| Ctrl+N                                  | New document (not while a terminal has the focus)             |
| Ctrl+P                                  | Quick open a file of the project; `>` first: the commands     |
| Ctrl+Shift+H                            | Search in files (shows the Explorer's Files tab)              |
| Ctrl+,                                  | Settings                                                      |
| Ctrl+= / Ctrl+- / Ctrl+0                | Terminal font size bigger / smaller / default (all terminals) |
| Ctrl+Alt+= / Ctrl+Alt+- / Ctrl+Alt+0    | Zoom in / out / 100 % (every window)                          |

"Focus the Explorer", "Focus the Personal terminal" and "Focus Documents" have no keys until you give them some; F6
moves on from where the focus is, and a panel gets back the place that last had the focus in it. Typing `>` in quick
open (Ctrl+P) turns it into the command palette: every action above with the keys in force, run with Enter (also those
without keys), followed by the keys of the terminals, the document editor and the Explorer (listed only). The menu
items show the keys in force, so a changed or turned-off shortcut shows there too.

Everything else is reached with Tab and the arrow keys; the control with the focus has an accent-coloured ring, in
both themes. A list (a widget's rows, the decision history, the Explorer), a row of tabs and a set of choices is one
Tab stop: the arrow keys, Home and End move inside it, Enter opens, the context menu key or Shift+F10 opens a row's
menu, and → / ← reach a row's own buttons (a Jira issue's status, GitHub's **Mark as read**). The splitters between
the panels are Tab stops too: the arrow keys across them move them (Shift: further), Enter or a double click puts
them back at their default size, and moving a side panel's splitter past its narrowest collapses the panel as a drag
does. A dialog keeps Tab inside it until it is answered or closed with Escape.

In a terminal:

| Keys                        | Action                                                                        |
| --------------------------- | ----------------------------------------------------------------------------- |
| Ctrl+Shift+C / Ctrl+Shift+V | Copy / paste (also Shift+Insert; middle-click pastes the selection)           |
| Ctrl+C with text selected   | Copy (without a selection, Ctrl+C reaches the program as the interrupt)       |
| Ctrl+V                      | Paste (Claude Code attaches a clipboard image; vim, less and the like get ^V) |
| Ctrl+Shift+F                | Find in the scrollback (Ctrl+F stays the shell's)                             |
| Ctrl+click                  | Open a web address, or a project file (at `file:line:column`) in Documents    |

Find in a terminal (Ctrl+Shift+F, or Find… in the terminal's context menu) highlights and counts every match; Enter
or F3 goes to the match above (the newest output is at the bottom), Shift+Enter or Shift+F3 to the one below, and
Escape closes the bar and returns to the terminal. Links in terminal output open only on Ctrl+click, the same way as
links in documents: http, https and mailto addresses open in your desktop's browser or mail program, and a path of a
file inside the project (absolute, or relative to the shell's folder, e.g. `src/main.ts:12:3`) opens in Documents at
that line. Other kinds of links and paths outside the project are not followed; hovering a link shows where it goes.

In Documents (only while the focus is in the Documents panel — a tab, a document, its find panel — so a terminal keeps
these keys; they can be changed in Settings › Keyboard shortcuts too):

| Keys                            | Action                                                                          |
| ------------------------------- | ------------------------------------------------------------------------------- |
| Ctrl+S                          | Save                                                                            |
| Ctrl+Alt+S                      | Save as… (a copy in another file; the tab follows it)                           |
| Ctrl+Shift+S                    | Save all (an untitled document then asks where)                                 |
| Ctrl+W                          | Close the tab (unsaved changes are asked about)                                 |
| Ctrl+Shift+W                    | Reopen the last closed tab (with its mode and place; per project, this session) |
| Ctrl+PageDown / Ctrl+PageUp     | Next / previous document tab                                                    |
| Ctrl+Shift+E                    | Switch between Edit and the document's view (Preview, View, Table, Tree …)      |
| Ctrl+Shift+Left / Right (a tab) | Move the focused tab left / right                                               |

The Documents window has a terminal below its editor: its **Terminal** button or Ctrl+J (changeable as above; it acts
in that window only, also from its terminal or editor) shows or hides it. It runs a shell per project that starts in
the folder of the active document and follows the next document's folder with a `cd` while its prompt is idle. While a
command runs, or the command line holds something you typed and have not sent, it stays where it is and offers the
folder instead (**Go there** types the `cd`). Its height (drag its top edge) and whether it is shown are kept; closing
the window ends its shells — while a command runs in one, closing the window, its project or Kodare asks first, as
for the main terminals. Ctrl+click opens web addresses and project files in its output, as in the main terminals. In
a folder Kodare has not opened before, the shell waits like the main terminals: **Show in Kodare** brings the main
window forward, where you start the terminals or trust the project, then **Try again**.

Tabs can also be dragged to another place; a middle click closes one; **▾** at the end of the tab row lists the open
tabs and reopens the last closed one. Tabs of files with the same name show the folder that tells them apart
(`mod.rs — fs`, `mod.rs — search`). Pull-request tabs come back after a restart, like Jira issues, and wait for
**Load pull request** before GitHub is asked.

In a document editor (Documents: Edit, View and the Markdown Edit view; only while the editor or its find panel has
the focus):

| Keys                               | Action                                                                   |
| ---------------------------------- | ------------------------------------------------------------------------ |
| Ctrl+F                             | Find (match case, whole word, regular expression)                        |
| Ctrl+H                             | Find and replace (not in read-only views or read-only files)             |
| F3 / Shift+F3                      | Next / previous match (in the Find field also Enter / Shift+Enter)       |
| Ctrl+G                             | Go to line (`42`, `42:7` for a column, `+5` / `-5` relative, `50%`)      |
| Escape                             | Close the find panel, back to the text                                   |
| Ctrl+Alt+B                         | Open the commit of the caret's line (its Git blame; Edit)                |
| Tab / Shift+Tab                    | Indent / outdent the line or the selected lines (Edit only)              |
| Escape, then Tab                   | Leave the editor (Tab alone indents in Edit; in View it moves the focus) |
| Ctrl+click, Ctrl+Alt+Up / Down     | Add a cursor (at the click / on the line above or below)                 |
| Ctrl+D / Ctrl+Shift+L              | Add the next occurrence of the selection as a cursor / all of them       |
| Alt+drag                           | Select a column (a rectangle)                                            |
| Ctrl+Shift+[ / Ctrl+Shift+]        | Fold / unfold the block at the caret (Ctrl+Alt+[ / ]: all)               |
| Ctrl+/                             | Comment or uncomment the lines                                           |
| Alt+Up / Down, Shift+Alt+Up / Down | Move / copy the lines up or down                                         |
| Ctrl+Shift+K                       | Delete the lines                                                         |
| Ctrl+Shift+\                       | Go to the matching bracket                                               |

Tab indents with what the file already uses — tabs, or the number of spaces its first indented lines step by — and
in a new or flat file with the indentation setting, or with the language's usual indentation while it is _Automatic_;
the editor shows it beside the mode buttons in Edit ("Spaces: 2", "Tabs: 4"), and Enter and a typed closing bracket
indent the same way. The order is: the project's `.editorconfig`, then the file itself, then the setting — the
project's own (Settings › Project › _Editor_: _Indent with_ and _Tab width_, each with "Default: …" and _Use the
default_), else the global one (Settings › Global › _Editor and documents_) — then the language (Makefiles always get
tabs). A project's choice is kept in `.kodare/config.json`, shared with the project, unless this machine's
`.kodare/settings.json` sets it; the label says where it came from ("Tabs: 4 (project)", "Spaces: 4 (global)"). Because Tab indents, keyboard
users leave the editor with Escape and then Tab (or Shift+Tab). **Wrap** beside the mode buttons wraps long lines at
the panel's edge; it is on for Markdown, plain text and logs and off for code, and each tab remembers its choice. Edit
and View show line numbers (not rendered views such as the Markdown preview, images, trees or tables, nor the
formatted View of JavaScript, whose lines are not the file's). The bracket that matches the one at the caret is
highlighted, and the markers beside the line numbers fold a block. Invisible and direction-changing characters (zero-width spaces, right-to-left overrides and the like, used to
make code read differently than it runs) show as a red dot in the editor, with their name as tooltip, and as a red
`U+202E`-style badge in rendered Markdown, pull requests, Jira issues and decisions.

**`.editorconfig`.** Kodare never changes text you did not type unless the project's `.editorconfig` asks for it, and
then only when you save. It reads the `.editorconfig` files from the document's folder up to the project folder
(stopping at `root = true`; one above the project is not read) and follows `indent_style`, `indent_size` and
`tab_width` for Tab and Enter (shown as "Spaces: 2 (.editorconfig)"; existing indentation is not rewritten), and on
save `trim_trailing_whitespace`, `insert_final_newline` (true adds a final line break, false removes it) and
`end_of_line` (every line break). **Format** beside the mode buttons in Edit applies the same rules at once, as one
undo step, without saving. `charset` is only checked: Kodare saves UTF-8 and says so when the file asks for something
else. Without an `.editorconfig`, a save writes exactly what is in the editor. Markdown uses two trailing spaces for a
hard line break: with `trim_trailing_whitespace = true` they are removed like any other trailing space, so projects
that use them add `[*.md]` with `trim_trailing_whitespace = false`.

When a file changes on disk while its tab has unsaved changes, the tab says so and Save waits for your choice:
**Compare** shows the file on disk against your version (removed lines are the disk's, added lines yours; a line opens
your text there), and you can overwrite the disk, discard yours, or **Save mine as…** to keep both. "Compare with
disk" in the tab menu does the same for any tab with unsaved changes. A save that fails (a folder deleted, no write
access) stays on the tab with **Save as…**. If changes on disk are not noticed (the system's watch limit), F5 in the
Explorer or "Reload from disk" in the tab menu checks the open documents again. Search in files looks in the unsaved
text of open documents instead of the file on disk, and marks those hits "unsaved".

**Markdown.** The preview shows GitHub-flavoured Markdown: tables (with their column alignment), task lists,
footnotes (`[^1]`, with links back), alerts (`> [!NOTE]`, `[!TIP]`, `[!IMPORTANT]`, `[!WARNING]`, `[!CAUTION]`) and
Mermaid diagrams; front matter at the top of a file (`---` YAML or `+++` TOML, as in Claude Code's skills and agents)
shows as a labelled block, not as a heading. A link to `other.md#usage` opens that file at its heading. HTML inside
Markdown is limited to a small fixed set — `<br>`, `<details>` / `<summary>`, `<kbd>`, `<sub>`, `<sup>`, `<img>` with a
path inside the project, and `align` on paragraphs, divisions, headings and images; any other tag or attribute shows as
text or is dropped, HTML comments are hidden, and remote images are never loaded (pull requests, Jira issues and
decisions show no HTML at all). Markdown files open in the
editable preview, which writes back only the blocks you change: type `# ` … `###### `, `- `, `1. `, `> `,
` ``` ` (with a language), `[ ] ` in a list item, `[text](url)` or `[^1]` and they become the heading, list,
quote, code block, task, link or footnote reference; Ctrl+Alt+1 … 6 make a heading of that level. A line such as
`| Name | Value |` and Enter starts a table: Tab and Shift+Tab move between cells (Tab in the last cell adds a row),
Enter moves down, and Enter in an empty last row leaves the table. Front matter, HTML blocks, footnote texts and
Mermaid diagrams are shown rendered but changed in Edit.

In the Explorer's file tree (while it has the focus):

| Keys                                     | Action                                                                 |
| ---------------------------------------- | ---------------------------------------------------------------------- |
| Up / Down, Home / End, PageUp / PageDown | Move (and select)                                                      |
| Right / Left                             | Expand a folder or go into it / collapse it or go to its parent        |
| Enter                                    | Open a file (keeps its tab), or expand / collapse a folder             |
| Letters                                  | Go to the next name starting with what you type                        |
| Shift+click, Shift+arrows                | Select the range from the last row chosen                              |
| Ctrl+click, Ctrl+arrows then Ctrl+Space  | Add or remove one row                                                  |
| Ctrl+A / Escape                          | Select every shown row / back to one row                               |
| Ctrl+X / Ctrl+C / Ctrl+V                 | Cut / copy / paste the selected files (Kodare's own clipboard)         |
| Delete                                   | Move the selected files to the trash (asks first, with the count)      |
| F2                                       | Rename                                                                 |
| F5                                       | List the tree again                                                    |
| Shift+F10, Menu key                      | The context menu (with several selected: trash, cut, copy, copy paths) |
| Ctrl+F                                   | Go to Search in files                                                  |

Dragging one of several selected rows onto a folder moves all of them.

Search in files searches the whole project. The line below the search field shows the folder searched: click it to
pick another (type to filter the list, Enter chooses), or use **Search in folder…** in a folder's context menu; ✕ goes
back to the whole project. Hits and their count are then that folder's, with the same exclude patterns and
`.gitignore` rules. Each project keeps its folder until Kodare closes.

The upper terminal starts Claude Code (`claude`); turn this off with `"claude": { "autoStart": false }` in
`~/.config/kodare/settings.json`.

**Start arguments.** Settings › Global › Claude Code › Start › _Start arguments_ gives Claude Code arguments each time
Kodare starts it in the upper terminal (also when you restart it), for example `--model opus --permission-mode plan`.
Spaces separate arguments; put one that holds spaces in `'…'` or `"…"` (nothing else is special: no `$`, no
backslash escapes); a quote that is not closed is said next to the field and nothing is saved. Kodare gives each
argument to Claude Code on its own — never through a shell — after its own `--settings` file and before the worklog
line, and only in the upper terminal, never in yours. They apply the next time Claude Code starts. Settings writes
only `--model <name>`, `--effort <level>`, `--permission-mode default` or `plan`, and `--verbose`; any other argument
(such as `--mcp-config`, `--settings` or `--permission-mode acceptEdits`, which can make Claude Code run programs or
skip its questions) goes into the file by hand, as `"claude": { "args": ["--mcp-config", "/path/mcp.json"] }`, and
the field then shows the arguments read-only. The key is global only: a project's settings file cannot set it. At most
32 arguments of up to 1024 characters each, none empty and none with a backslash or a control character.

## Statusbar

The bar along the bottom shows the active project's Git branch (clean ✓ or changed ●, ahead / behind its upstream,
a rebase or merge in progress), its Claude Code sessions, "Claude: asking in …" for another project that needs you,
your Claude usage (5-hour and 7-day windows, account-wide), the time and Kodare's version. The fields are buttons
(Tab to them, Enter or Space): Git opens the Git widget in the Workspace tab, Claude the Agents widget (or the Claude
widget), usage Settings › Claude usage, and "asking in" switches to that project; hover or a screen reader gives the
details. Usage turns amber from 80 % and red from 95 % of a window, and a number from before the window reset is
marked "(old)". In a narrow window the fields are hidden in this order: the version, the clock, usage, Claude; Git
and "asking in" stay and shorten.

## Agents widget

The Agents widget (Workspace tab) lists the project's Claude Code sessions as `claude agents` reports them (polled
every 15 s, less often while nothing runs). The session in the project's Claude terminal is marked "this project's
Claude terminal" and shows the state Kodare's hooks report at once (busy, asking you, waiting for you), also before
`claude agents` lists it; the header count and the statusbar's Claude field count it the same way. Each row has a
state chip beside its name (amber asking, blue waiting); sessions that need you come first, then busy ones, then the
rest and finished ones. A row's ⋯ button, a right click, the Menu key or Shift+F10 copies its session ID, the
`claude --resume <id>` command or a background job's ID to the clipboard (nothing is typed anywhere). Settings ›
Project › Widgets › Agents sets whether finished sessions are listed; how many are shown (`workspace.agents.max`) and
how often it refreshes (`claude.pollSeconds`) are changed in the settings file (see Settings files above).

## Activity widget

The Activity tab is one stream of what happened in the project, newest first, under day headings (Today, Yesterday,
then the date; today's rows say "5 min ago", the tooltip has the exact time): the last 100 Git commits, Kodare's own
actions and what Kodare observed of Claude Code sessions. Kodare records, in the project's `.kodare/activity.jsonl`:
documents saved; decisions created, answered, withdrawn or superseded (as Kodare sees them change while it runs);
replies, conversation comments and resolved threads sent to GitHub from a pull request's document; Jira comments
and status changes; and
renames, moves and trashes in the Explorer. Each row holds facts only (a path, an ID, an issue key, `owner/name#12`),
never text a person or an AI wrote.

**Show** picks all sources or one (Git, Kodare, Claude Code), with counts; the choice is kept per project. A run of
one session's state changes is one row ("busy ⇄ idle ×12, now idle") that opens to list them. At most 300 rows are
shown, and the rest is counted. The list is one Tab stop (arrow keys, Home, End): Enter or a click opens what a row
names — a file, a commit, a decision, a pull request or a Jira issue — or opens a session's changes (→ / ← too); a
right click, the Menu key or Shift+F10 also copies the path, hash, ID or key, or the line.

## Changelog widget

The Changelog tab lists commits from Git — Kodare writes no changelog text: by default the unreleased ones (since the
most recent tag reachable from HEAD; the last 200 without a tag), and with **Show** any of the latest 50 tags: that
release's commits since the tag before it ("Release on GitHub" opens it when the project has a github.com remote).
Right after a release the empty list offers "Show what went into <tag>". One line per commit (subject, author, age;
the hash and date in the tooltip). The list is one Tab stop (arrow keys, Home, End); Enter or a click opens the
commit document (below); a right click, the Menu key or Shift+F10 opens the commit, copies the hash or the subject
or opens the commit on GitHub. When Git fails, the list read before stays, marked stale with Git's message.

## Jira widget and issues

The Jira widget (set up in Settings › Project › Jira in four steps: the site and your e-mail, an API token made at
id.atlassian.com, a connection test, and what to show) lists the Jira Cloud issues
assigned to you — or, per project, what its own search (JQL, e.g. the current sprint or a saved filter) finds:
summary, key, type, priority, how long ago each changed, and the status as a pill that changes it.
A right click, the Menu key or Shift+F10 on a row offers **Open in browser**, **Copy key**, **Copy link**, **Copy
branch name** (`ABC-123-summary-in-kebab-case`) and the status changes. A click opens the issue as a document: its
details (type, priority, people, labels, dates; the parent, subtasks and linked issues open their own document;
attachments by name, opened in the browser only), the description, the newest 100 comments with **Load older
comments**, a comment box (preview, then **Publish**, sent once) and **Copy ▾** (key, link, branch name, or the issue
as Markdown for Claude Code). Jira's text is shown as sanitized Markdown — checklists, decisions, expand sections,
tables, dates — with no images or attachments loaded; a link to another issue on the same site opens it in Kodare,
other links open in the browser.

## Git: commits, history, unpushed commits and stashes

Kodare only reads Git — staging, committing and switching branches happen in the terminal.

**The Git widget** (Workspace tab) shows the branch and, in words, where it stands against its upstream ("in sync
with origin/main", "2 to push · 1 to pull", "not pushed (no upstream)"), the last commit, then the uncommitted files
grouped Conflicted / Staged / Changes / Untracked, each heading with its count. A row has a coloured letter (M
modified, A added, D deleted, R renamed, ? untracked), the file name and, dimmed, its folder. The first 15 rows show;
"Show all" lists the rest. A click shows the file's change in a preview tab; a double click or Enter keeps the tab.
The row's menu (right click, the Menu key or Shift+F10) has Show changes, Open file, Show history, Show in Explorer,
Copy path and Copy relative path. The rows are one tab stop: the arrow keys, Home and End move between them.

**Inline blame**: in Edit and Raw the caret's line ends with who last changed it, when and why; a click on it (or
Ctrl+Alt+B) opens that commit. Settings › Global › Editor and documents › _Show Git blame on the caret's line_ turns it off.

Besides the widget's status:

- **A commit** opens as a document of its own: its subject and message, the full hash (Copy hash, Open on GitHub),
  the author and date (and the committer when someone else), its parents (each opens) and its changed files against
  the first parent. Each file opens its change in that commit below it — line numbers, N / P for the next / previous
  change, Enter or a double click opens the file at that line as it is now; "Open file" and "History" beside it.
  Commits of five files or fewer show every change at once; "Show all changes" opens up to 50.
- **History**: "Show Git history" in the Explorer's context menu (a file, a folder, or empty space for the project
  folder) opens the commits that changed it, newest first (at most 500; a file's past its renames). A commit opens its
  document; the menu copies its hash or subject.
- **Not pushed / stashes**: under the branch line the Git widget offers "N commits not pushed" (while the branch is
  ahead of its upstream) and "N stashes" (`stash@{0}` first); each lists its commits on request, and each commit
  opens its document. The last commit's hash opens it too, as does a commit in the Activity tab.

## Pull requests

The GitHub widget lists the review requests, mentions, your own pull requests and the unread notifications of the
project's own GitHub repository: the github.com remotes of the project folder's Git repository. A folder that holds
several repositories can show them all: Settings › Project › GitHub lists the github.com repositories of the Git
repositories under it (up to four folders deep, without `node_modules`, `target`, hidden or excluded folders), and the
widget shows the ticked ones (at most 5), each row naming its repository.

A pull request in the GitHub widget opens as a document (through your own `gh` login). Its head says whether it is
ready: the head commit's checks (failed, running, passed), the review decision and, while it is open, whether it
merges without conflicts. Below the description are the checks (failed first, each with its details on GitHub), the
changed files (+/− per file; each shows GitHub's diff on request and opens as it is now in the project), the commits
(each opens its commit document from the project's Git, once fetched), the reviews, the review threads and the
conversation. Kodare never merges, approves or checks out: **Copy checkout command** copies `gh pr checkout N` for a
terminal, and the clone commands are offered only when the project has no remote on the repository.

What Kodare sends to GitHub, always as you and only on a click: a reply in a review thread and a comment under the
conversation (written, then **Preview** — exactly the text that will be posted — then **Publish to github.com**, one
request), and Resolve / Unresolve after a confirmation. A request that ends without a clear answer is never sent
again: Kodare looks on GitHub whether it was done, else it says "result unknown" and keeps your text.

## AI workspace

The AI workspace is where Claude Code keeps the work around the code: plans and requirements, decisions, tasks,
memory, condensed documentation, the worklog and the changelog.

- **The Kodare layout** (a folder opened in Kodare for the first time): the AI workspace is the project's own
  `.kodare/` folder — `workspace/`, `decisions/`, `tasks/`, `memory/`, `documentation/`, `worklog/`, `changelog/`, and
  `worktrees/` and `build/` for parallel agents — each folder with a short `INDEX.md`. Kodare asks whether to set the
  project up (**Set up** / **Later**) and changes nothing else in it. Nothing of `.kodare/` goes to Git until you
  share it: the step **Share in Git** of Settings › Project › Kodare in this project says per item
  whether it goes to Git or stays here and writes `.kodare/.gitignore` (the project's own `.gitignore` is never
  touched); memory, worktrees, builds and this machine's settings are never shared. The Explorer hides `.kodare/` unless Settings › Global ›
  Files › _Show the .kodare folder_ is on.
- **`KODARE.md`** holds the instructions for agents working in the project: Kodare's section describes the IDE, the
  AI workspace, decisions, tasks, the worklog and a working method; the rest is yours. A few lines in `CLAUDE.md`
  point Claude Code to it (in the Kodare layout `.kodare/KODARE.md`, imported from `.claude/CLAUDE.md`, so the
  project's own `CLAUDE.md` is left alone). A change to an existing file is shown as a diff first.
- **Kodare in this project** (Settings › Project, first) takes these parts in order, each with its state and
  only its next action, a done one folded to one line: 1 the AI workspace (_Create folder_, _Create folders_ for the
  standard folders, _Change folder…_), 2 `KODARE.md`, 3 Kodare's block in `CLAUDE.md`, 4 the initialization, 5 Share
  in Git; _Check again_ reads them all again.
- **Initialization:** _Initialize…_ shows the prompt that lets Claude Code fill the AI workspace from the project, and
  sends it only when you say so; the project's setup questions come as a decision.
- **Change folder…** says what switching does — decisions, tasks and the worklog are read from the new folder, and
  nothing is moved (the old folder is shown as the previous location until you dismiss it) — and then switches.
- **The older layout:** projects opened before keep their AI workspace (`workspace/` in the project, or another
  folder inside or outside it). _Rebuild into Kodare's layout…_ (in the initialization step, and in _Change folder…_
  when you switch to `.kodare`) asks Claude Code to move it into `.kodare/`; it proposes the moves as a decision, and
  nothing moves before you approve.

## Decisions

When Claude Code needs you to decide something, it writes a decision into the project's AI workspace
(`.kodare/decisions/`, or `workspace/decisions/` with the older layout — see [AI workspace](#ai-workspace); with the
`kodare-decision` command, and the folder's instructions tell it how) and Kodare shows it:

- **The Decisions widget** (Workspace tab) lists what waits for you — blocking decisions first, marked "Blocking" —
  with a count on the Workspace tab and the project tab. A new decision also shows a notice in the window, and a
  desktop notification while Kodare is not focused (your desktop's do-not-disturb applies; when more than three
  arrive within a minute you get one "Several decisions need your decision" instead, which opens the Decision Inbox).
  Nothing waiting: no badge, only "No open decisions in <project>" and the History entry. Each row shows the
  decision's ID; a counting one has Pause; its context menu (right click, the Menu key, Shift+F10) opens it, opens it
  in the Inbox window or copies the ID. The widget's footer shows auto mode's level ("Auto: Off", "Auto: Normal ·
  10 s"), which opens its setting.
- **A decision** opens as a Documents tab: why Claude needs the answer, the questions with their options,
  descriptions and previews, Claude's recommendation (marked, never pre-selected) and the project files it refers to
  (a click opens them at the line). Decision text is shown as plain text and inert Markdown: no HTML, scripts or
  remote images, and links ask before they open.
- **Answering:** choose the options (Other… for your own words, + Add a comment for a note) — or take Claude's
  recommendation with **Use this** (one question) or **Use Claude's recommendations for the unanswered questions**
  (every question you have not answered yet; nothing is chosen until you click) — then Review answer… (with
  questions missing it shows them) — a confirmation lists every answer; nothing is written before Save answer. Then
  **Next waiting decision** takes you on (the Inbox window moves on by itself). Answers are kept: to change one, use
  Correct answer… on the answered decision (with an optional reason); the new version becomes the answer Claude
  reads, the earlier ones stay in History.
- **History** lists every decision with its answer versions and who answered: "Answered in Kodare", "Answered
  automatically by Claude Code" (auto mode), or "External" — an answer file Kodare has no record of on this machine
  (written by hand, on another machine, or restored from a backup). A decision Claude withdrew or replaced says so.
  Claude Code sees the same marks: `kodare-decision list` and `show` say "answered in Kodare" or "external — no Kodare
  record on this machine", and Claude asks you before it acts on an external answer.
- **The archive:** a decision that is settled leaves the list Kodare re-reads. When Claude Code has acted on the
  answer it marks it used (`kodare-decision used`), and Kodare moves the decision — every file, unchanged — into
  `decisions/archive/<year>/DEC-NNNNNN/`; a decision Claude never marks (and a withdrawn or superseded one) moves
  after the number of days in Settings › Global › Decisions and tasks › Archive decisions after (30 by default, 0 never). History
  lists the archived decisions under **Archived**; they open read-only, keep their answer versions and "Answered in
  Kodare" marks, and their IDs are never reused.
- **Telling Claude Code:** after you answer or correct a decision (or Claude's proposal is accepted), Kodare types one
  line into the project's Claude Code terminal — "Kodare: DEC-000012 answered — read it with
  `kodare-decision show DEC-000012`." — once Claude Code is idle with nothing typed in its prompt; never while it
  works, over one of its questions or over your own unsent text, and several answers share one line. Turn it off in
  Settings › Global › Claude Code › _Tell Claude Code when you answer a decision_. Claude Code can also wait on purpose:
  `kodare-decision wait DEC-000012` returns as soon as you have answered.
- **Two machines:** decisions and answers travel with Git, the "answered in Kodare" record does not. Pull before you
  answer and push after: the same decision answered on both machines makes the merge conflict. Kodare then shows the
  decision as invalid and `kodare-decision validate` names the file (`merge_conflict`); keep one version (for example
  `git checkout --ours` on that file) and, if the other answer should count, give it again with Correct answer….
- **The Decision Inbox window** (the widget's "Open Inbox window", `kodare --decisions`, or the desktop action
  "Decision Inbox") shows the same list and decisions in a window of its own, on the active project tab (it follows
  the tab unless you choose another project in its header). Below 760 px wide it shows the list, then one decision.
  An answer you have started and not saved is named when you close the window or Kodare.
- **Auto mode** (Settings › Project › Decisions, off by default): Claude Code may propose an answer; Kodare saves it
  after a countdown (10 s; `countdownSeconds` in `~/.config/kodare/decisions-auto.json`, 3–120) unless you step
  in — Pause, or click, type or focus anything in that decision. A paused proposal is never saved by itself; it stays
  a suggestion in the form. Blocking decisions need the level "All except locked"; decisions marked `requires_human`
  are never answered automatically.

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

Two shortcuts reach decisions from anywhere, the terminals included: **Open the next waiting decision** and **Open the
Decision Inbox window**. They are off by default (Kodare takes few keys from the terminals); Settings › Keyboard
shortcuts offers Ctrl+Alt+N and Ctrl+Alt+I with one click.

## Tasks

A project can keep its own task list next to the code, which Claude Code works through and Kodare shows live — a
view of Claude's work with a backlog you order. The tasks are plain files in the project's AI workspace (`tasks/` in
it: `.kodare/tasks/`, or `workspace/tasks/` with the older layout — see [AI workspace](#ai-workspace)), meant to be
committed with the project:

- `tasks/TASK-000001.md` — one file per task: YAML front matter (`id`, `title`, `status`, `assignee`,
  `labels`, `refs`, `blocked_reason`, …) and Markdown sections `## Description`, `## Done when` and `## Log` (every
  change adds a dated line saying who made it).
- `tasks/backlog.yaml` — only the backlog's order, top first. The top Todo task is the next one; reordering
  never rewrites a task file. Done tasks leave the order.
- `tasks/README.md` — the rules for Claude Code, written by Kodare (Create folders, and wherever
  `tasks/` exists without it): keep the work as tasks, take the top one, one task in progress at a time, the task ID
  in commits and the worklog, a summary on review and done, a reason on block, never reorder the backlog, never
  delete a task.
- `tasks/archive/<year>/TASK-000001.md` — archived done tasks, unchanged and read-only.
- `tasks/deleted.yaml` — the IDs of deleted tasks: no new task takes one of them again (nor an archived
  task's).

Five statuses: **Todo**, **In Progress**, **In Review**, **Blocked** (with a reason; unblocking returns it to where
it was) and **Done**.

**`kodare-task`** is Claude Code's command (installed beside `kodare`, and on the private `PATH` of Kodare's
terminals); it finds the project's `tasks/` folder the way `kodare-decision` finds `decisions/`, and never starts
Kodare. `kodare-task --help` lists everything:

```text
kodare-task list [--status <s>] [--json]   the backlog in order, grouped by status
kodare-task next [--json]                  the top Todo task (changes nothing)
kodare-task show <id> [--json]             one task in full
kodare-task new <draft>|- [--top]          create a task (at the bottom of the backlog; --top: at the top)
kodare-task start <id>                     Todo → In Progress (refused while you have another in progress)
kodare-task review <id> --summary <text>   In Progress → In Review
kodare-task giveback <id> --reason <text>  In Progress → Todo
kodare-task block <id> --reason <text>     → Blocked;  kodare-task unblock <id>  → back
kodare-task done <id> [--summary <text>]   → Done
kodare-task note <id> <text>               add a line to the log
kodare-task archive <id>                   a Done task → tasks/archive/<year>/
kodare-task list --archived [--json]       the archived tasks (show <id> reads one too)
kodare-task delete <id> --as user          yours only: remove a task for good
kodare-task validate [<file>…]             check the files
```

In Kodare:

- **The Tasks tab** (beside Workspace, once the project has a `tasks/` folder; its badge is the number in progress)
  lists the tasks in five groups — In Progress, Blocked, In Review, Todo (the backlog) and Done (folded, the latest
  20). Reorder Todo by dragging a row or with Alt+↑ / Alt+↓ / Alt+Home / Alt+End; add a task with the field at the
  top of Todo (it joins the bottom of the backlog, assigned to Claude Code); the context menu (right click, the Menu
  key or Shift+F10) moves a task and changes its status — Blocked asks for the reason. **Archived** (folded, at the
  bottom) lists the archived tasks; they open read-only.
- **Archive and delete:** a Done task moves to `tasks/archive/<year>/` by itself once it has been done for the days
  in Settings › Global › Decisions and tasks › Archive done tasks after (days) (30 by default, 0 never), or at once with **Archive** in its
  menu or its document. **Delete…** (the Tasks tab's and the widget's row menu, and the task's document) asks first,
  then removes the task's file and takes it out of the backlog; its ID is never used again. Claude Code archives
  with `kodare-task archive` but does not delete tasks.
- **The Tasks widget** in the Workspace tab shows what is in progress, blocked or in review, and the next three of
  the backlog.
- **A task** opens as a Documents tab: title, status, assignee, labels, references and the blocked reason as fields,
  the description and "Done when" as Markdown (Edit to change them; Save or Ctrl+S), and the log with a comment box
  (Ctrl+Enter adds your line). A status changes at once and is logged as yours; other edits wait for Save, and only
  the fields you changed are saved. Closing the tab, its project or Kodare with unsaved edits asks first. Task text is
  shown inert, like decision text: no HTML, and links ask before they open.
- **The Tasks window** (the widget's or tab's "Open Tasks window", `kodare --tasks [dir]`, or the desktop action
  "Tasks") shows the tasks as a kanban board — Todo in backlog order, In Progress, Blocked, In Review and the latest
  20 Done — for a second screen. Drag a card to reorder Todo or to change its status; a card opens the task in the
  main window. Like the Decision Inbox window it follows the active project tab unless you choose a project in its
  header, can stay on top and open again at start.
- **Live:** what Claude Code changes with `kodare-task` shows in the tab, the widget, an open task and the window
  within two seconds.
- **Resuming:** when Kodare starts Claude Code in a project, its first prompt also names Claude's task in progress, if
  any, and asks you whether to continue with it.

Settings › Project › Widgets › _Tasks_ turns the widget and the tab off for a project.

Task keys (in the tab and the board; every action works without a mouse):

| Keys                         | Action                                                              |
| ---------------------------- | ------------------------------------------------------------------- |
| Up / Down, Home / End        | Move between tasks (on the board also Left / Right between columns) |
| Enter                        | Open the task                                                       |
| Alt+Up / Alt+Down            | Move a Todo task one place up / down in the backlog                 |
| Alt+Home / Alt+End           | Move a Todo task to the top / bottom of the backlog                 |
| Alt+Left / Alt+Right (board) | Move the task to the previous / next column's status                |
| Menu, Shift+F10              | The task's context menu                                             |
| Ctrl+S / Ctrl+Enter (task)   | Save the edits / add the comment                                    |
| Esc (task)                   | Back to the task's row                                              |
| Ctrl+W (Tasks window)        | Close the window                                                    |

## Command line

Kodare installs four commands; each has `--help` and a man page with the same text (`man kodare-task`):

- `kodare [<folder>…]` opens folders as projects (a running Kodare takes them over); `--decisions`, `--tasks` and
  `--documents` open the Decision Inbox, the Tasks window and the Documents window; `--safe-rendering` starts without
  WebKit's GPU buffer sharing; `--version`.
- `kodare-decision` and `kodare-task` are Claude Code's side of the decisions and the task list (above); you can run
  them too, for example `kodare-decision list --pending` or `kodare-task list`.
- `kodare-statusline` is run by Claude Code (its statusline and the hooks of the sessions Kodare starts), not by you.

## Build

Kodare is a [Tauri 2](https://tauri.app) application: a Rust backend and a React + TypeScript frontend.

### Prerequisites (Fedora)

```bash
sudo dnf install nodejs npm rust cargo clippy rustfmt webkit2gtk4.1-devel openssl-devel librsvg2-devel \
  webkitgtk6.0 dbus-daemon curl wget file gcc gcc-c++ rpm-build
cargo install tauri-driver --locked   # only needed for end-to-end tests
```

Node.js ≥ 22 is required. With rustup, the Rust version in `rust-toolchain.toml` (the one CI and the release build
use) is installed by itself; a distribution's Rust works too, though clippy's warnings can differ between versions.
`webkitgtk6.0` provides `WebKitWebDriver`, used only by the end-to-end tests. On Ubuntu / Debian, install the
equivalent packages (`libwebkit2gtk-4.1-dev`, `libssl-dev`, `librsvg2-dev`, `build-essential`, …) as described in
Tauri's [prerequisites](https://tauri.app/start/prerequisites/#linux).

### Build and run

```bash
npm ci                   # install the frontend dependencies
npm run tauri dev        # run with hot reload (Vite dev server on 127.0.0.1:1420)
npm run tauri build      # release binary + RPM, .deb and AppImage in src-tauri/target/release/bundle/
build/release.sh         # the same packages under their release names + SHA256SUMS (src-tauri/target/release-assets/)
```

`build/release.sh` fetches the AppImage tools (linuxdeploy, its AppImage plugin and the AppImage runtime) at pinned
versions and checks their SHA-256 (`build/appimage-tools.sh`); a plain `npm run tauri build` lets Tauri's bundler
download them itself. Without sudo, `build/install-local.sh`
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
`TAURI_DRIVER=/path`); ports 4444 and 4445 must be free (`E2E_PORT=4544` uses 4544 and 4545 instead, for a second
run beside another). `E2E_SKIP_BUILD=1` reuses the existing e2e build.

The app under test is shown on a private, invisible display: each run starts a headless KWin
(`kwin_wayland --virtual`, 1600×1000, its own D-Bus session; Fedora package `kwin`, part of KDE Plasma) and stops it
afterwards, also on Ctrl+C. The window never appears on your desktop, never takes or loses your focus, and the run
works while your screen is locked. `E2E_DISPLAY=host` runs the app on your own desktop instead (to watch or debug a
test); there a locked screen is refused (`E2E_ALLOW_LOCKED=1` runs anyway and skips the pointer and screenshot checks).
KWin's output goes to `e2e/.kwin.log`. Two more hidden displays cover the other desktops: `E2E_DISPLAY=gnome` runs the
app on a headless GNOME Shell (Wayland; package `gnome-shell`, with its own `HOME` under `e2e/.gnome-home/`, output
in `e2e/.gnome-shell.log`), and `E2E_DISPLAY=x11` runs it as an X11 client of the headless KWin's own Xwayland
(`GDK_BACKEND=x11`, no Wayland socket; package `xorg-x11-server-Xwayland`).

Releases are built by `.github/workflows/release.yml` for a tag `v*` (x86_64 and aarch64, in an Ubuntu 22.04
container on Ubuntu 24.04 runners, so the packages still start on Ubuntu 22.04 and Debian 12; `build/glibc-floor.sh`
checks it); every push and pull request runs the quality gate in `.github/workflows/ci.yml`.

## Troubleshooting

- **Blank, black or garbled window on some GPUs/drivers** (older NVIDIA drivers, some virtual machines): quit Kodare
  and start it with `kodare --safe-rendering`. If that helps, turn on Settings › Global › Advanced ›
  **Safe rendering** (`"rendering": { "safe": true }` in `~/.config/kodare/settings.json`), so every start uses it;
  a change applies at the next start. Both start Kodare with `WEBKIT_DISABLE_DMABUF_RENDERER=1`: WebKit hands the
  pages to the window in shared memory instead of GPU buffers, a little slower. Only Kodare's own window gets it, not
  the programs started from its terminals, and a value you set in the environment yourself wins. Kodare never turns
  it on by itself. If the window is still blank, `WEBKIT_DISABLE_COMPOSITING_MODE=1 kodare` turns WebKit's GPU
  compositing off altogether (much slower); please report it with About › _Copy diagnostics…_, whose "Rendering"
  line names what was in force.
- **Reporting a bug:** About Kodare › _Copy diagnostics…_ shows Kodare's version, your system and the newest entries
  of Kodare's local error log (`~/.local/state/kodare/kodare.log`), with tokens and home folder paths removed, and
  copies that text when you click _Copy_. Kodare sends nothing by itself. See [CONTRIBUTING.md](CONTRIBUTING.md).
  The log also keeps problems Kodare handled but a bug report needs (a state file it could not write, a watcher that
  did not start), at most 60 an hour. `kodare --version` prints the version; `kodare --help` the command line.
- **Kodare does not respond and starting it again does nothing:** a second start now waits up to 8 seconds for the
  running Kodare, then asks: **Wait**, or **End it** (it is stopped, unsaved work is lost) and this start goes on.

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
