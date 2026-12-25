# Kodare's manual

How to install Kodare and what everything in it does. New to Kodare? The [first page](../README.md) says what it is and has the
first five steps.

## Install

Every [release](https://github.com/skoglind/kodare/releases) has Linux packages for x86_64 and aarch64 (ARM64), an
installer for [Windows](#windows-unsigned), a .dmg for [macOS](#macos-unsigned) and one signed `SHA256SUMS` over them all.
On Linux these names always download the latest release:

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

The RPM and the .deb install `/usr/bin/kodare`, the statusline helper `/usr/bin/kodare-statusline`, the terminals'
service `/usr/bin/kodare-service`, the decision CLI `/usr/bin/kodare-decision`, the task CLI `/usr/bin/kodare-task`, a
menu entry and the icons.

Before you remove Kodare, or move or rename its AppImage, remove the usage hook if you installed it (Settings ›
Global › Agent › Claude usage › Remove): Claude Code's statusline otherwise keeps naming a Kodare that is gone. Kodare warns at start
when the hook names one that is no longer there; Install repairs it. If you ran the AppImage's terminals in a service of their
own, also delete `~/.local/share/kodare/service`.

### Fedora and RHEL 10-like: the dnf repository

Kodare's signed dnf repository on kodare.app gives `dnf install kodare` and updates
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

Kodare's signed apt repository on kodare.app gives `apt install kodare` and updates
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
carries update information: a tool that reads it, such as
[AppImageUpdate](https://github.com/AppImageCommunity/AppImageUpdate), updates it to the newest release and
downloads only the parts that changed. If you
move or rename the AppImage after setting up Claude usage (Settings › Global › Agent › Claude usage), set it up again there, because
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

### macOS (unsigned)

A native macOS build for macOS 13 and newer, Intel: `kodare-macos-x86_64.dmg` (or the zipped app,
`kodare-macos-x86_64.zip`). The Apple silicon build is held back until it starts
([#26](https://github.com/skoglind/kodare/issues/26)); the Intel build runs on Apple silicon through Rosetta 2. Open
the .dmg and drag Kodare to Applications. It is **not signed** with an Apple Developer ID and not notarized, so macOS
refuses the first start ("Apple could not verify …"): open System Settings › Privacy & Security, find Kodare under
Security and choose **Open Anyway** (once). [Check the download](#verify-a-download) first instead (on the Mac
`shasum -a 256 -c --ignore-missing SHA256SUMS` in the place of `sha256sum`).

```sh
curl -LO https://github.com/skoglind/kodare/releases/latest/download/kodare-macos-x86_64.dmg
```

The terminals run your login shell (zsh by default) with its `PATH`; the Jira token goes to the login
Keychain. Updates are not installed for you: install the new release's .dmg over the old app. To remove Kodare, move it to the
trash; [SECURITY.md](../SECURITY.md#remove-everything) says what else there is.

### Windows (unsigned)

A native Windows build for Windows 10 22H2 and 11, x64: a per-user installer (no administrator)
that installs into `%LOCALAPPDATA%\Kodare` and fetches Microsoft's WebView2 runtime if it is missing. It is **not
signed** with a code-signing certificate yet, so Windows SmartScreen warns when you start the installer ("Windows
protected your PC" › **More info** › **Run anyway**). [Check the download](#verify-a-download) first instead of trusting
the warning away (in PowerShell `Get-FileHash kodare-windows-x64-setup.exe` shows the SHA-256 to look for in
`SHA256SUMS`).

```powershell
Invoke-WebRequest -OutFile kodare-windows-x64-setup.exe https://github.com/skoglind/kodare/releases/latest/download/kodare-windows-x64-setup.exe
.\kodare-windows-x64-setup.exe
```

The terminals run PowerShell (PowerShell 7 if installed); Git for Windows is recommended, as Claude Code's hooks and
Kodare's statusline run in its Git Bash. Known limits on Windows: files cannot be dropped onto the Explorer from
outside, Kodare does not create links (a folder is copied without the links in it, and a notice names them) and does not follow
junctions, and updates are not installed for you (install the new release's installer over the old one).

To remove Kodare, first remove the usage hook if you installed it (Settings › Global › Agent › Claude usage › Remove), then
uninstall it under Installed apps in Windows. Your settings stay, also with _Delete the application data_ ticked:
[SECURITY.md](../SECURITY.md#remove-everything) says how to remove them.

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
from Windows are not noticed. Claude Code is installed inside Ubuntu too. The Jira token needs a keyring
in the distribution (for example `gnome-keyring`); notifications and "Show in file manager" stay inside WSL.

### Updates

Kodare never asks a server whether a new version exists. How you find one depends on how you installed it:

- **dnf and apt repositories:** `sudo dnf upgrade kodare` or `sudo apt upgrade`, with the rest of the system's updates.
- **AppImage:** a tool that reads its update information (AppImageUpdate, above), or download the new one from the
  [releases page](https://github.com/skoglind/kodare/releases).
- **A .deb or RPM installed by hand, Windows, macOS:** download the new release from the releases page and install it
  over the old one.

### Verify a download

Every release also has `SHA256SUMS.asc` (a signature of `SHA256SUMS` with the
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
changes, [SECURITY.md](../SECURITY.md#release-signing) says how it is announced and what to do.

The same goes for the Windows and macOS files (in 26.4.1101 and before, they have sums of their own,
`SHA256SUMS-windows` and `SHA256SUMS-macos`, and no attestations):

```bash
gh attestation verify kodare-windows-x64-setup.exe --repo skoglind/kodare
gh attestation verify kodare-macos-x86_64.dmg --repo skoglind/kodare
```

## Requirements

- **Windows 10 22H2 or 11, x64**, or **macOS 13 or newer** (Intel; Apple silicon through Rosetta 2): see
  [Windows](#windows-unsigned) and [macOS](#macos-unsigned) above. The rest of this list is about Linux, except Claude
  Code and the optional tools.
- **Linux** with a graphical desktop. Developed and tested on Fedora (KDE Plasma on Wayland, x86_64 and aarch64).
  **Desktops:** KDE Plasma and GNOME on Wayland are tested (GNOME by the end-to-end tests on GNOME Shell; a full
  GNOME session is checked by hand). X11 should work: the end-to-end tests also run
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
- **Claude Code 2.1.335 or newer**, installed and logged in (`claude` in a terminal, then `/login`). An older one still
  starts, but Kodare cannot see whether it works, waits or asks; the terminal says so, and `claude update` updates it.
  When it is missing, the upper pane shows **Choose AI tool**: choosing Claude Code there runs Anthropic's installer in
  that terminal (this needs `curl`); Kodare never installs it without that click. `"claude": { "autoInstall": false }`
  in `~/.config/kodare/settings.json` turns the installer off (the pane then shows the command to run yourself).
  Claude Code needs an Anthropic account and asks you to log in the first time.
- **Optional:** `git` 2.25 or newer for the Git widget, diffs and blame (with a Git older than 2.45 — Ubuntu
  22.04/24.04, Debian 12 — a partial clone shows no Git information); the GitHub CLI `gh` (logged in) for pull
  requests.

## What Kodare asks the network for

No telemetry, no account of its own, and no question whether a new version exists ([Updates](#updates)); diagnostics stay on
your machine until you copy them. [SECURITY.md](../SECURITY.md#what-kodare-sends) lists every request, what Kodare writes to
Claude Code by itself, [what it stores](../SECURITY.md#what-kodare-stores) and how to remove it.

## Starting and going on

Opening a folder starts a shell in it, and your shell's start-up files (a Git-aware prompt, direnv) and Claude Code's
project settings may run code from the folder. So the first time you open a folder Kodare has not opened before, no
terminal starts until you have answered. Kodare asks one thing at a time, at the top of the window: whether you trust
the folder, then, if you do, whether to set the project up ([AI workspace](#ai-workspace)). **Trust** starts the
terminals, now and every time; Claude Code starts when you have answered the second question, so that it reads what the
set-up makes. **Later** is remembered for that project; **Set up** stays in Settings › Project. **Not now** leaves the
terminals stopped until you press **Start terminals**, which holds until you close Kodare. Until you trust the folder
Kodare writes nothing of its own in it, so its tabs and layout are not kept.

When you open a project again, Claude Code goes on in the conversation you left. Nothing is sent before you write; your
first message then reads the whole conversation, which uses more of your quota when it is long. `/clear` in Claude Code,
or **Restart shell** in the terminal's menu (right click), starts a new one; Kodare asks first when something runs there.

A new conversation starts with a line asking Claude Code to read the project's worklog, report and wait for you, only in a
project you trust (Settings › Project): a cloned repository's worklog is its authors' text. In other projects, once
something is written in the worklog, the Claude Code terminal offers **Read the worklog**, which gives it that line, naming
the AI workspace in effect when you click it.

If Claude Code is killed, or Kodare or the computer goes down while it runs, the Claude Code terminal asks at the next
start (at once when only Claude Code was killed): **Continue** goes on in the same session, which in a project you trust
is told which agents ran, the branch and the task, and goes on with what was interrupted. **Start fresh** starts a new
session, as above. To go on in a session Kodare keeps its id, its agents' names and the branch in
`~/.local/state/kodare/sessions`, never what you or Claude Code wrote, and removes it when you end the session (`/exit`).
Until you choose, the project is in the status bar's list of what waits for you.

When Claude Code asks something in the shown project's terminal, a permission above all, while you work elsewhere in
the window, a small box says so. **Show in the terminal** takes you to the question; you answer it there. × closes the
box until the next question. In another project the question is a mark on its tab, and it is in the status bar's list until it is answered. While you are
not at Kodare a desktop notification tells of the question (_Desktop notification_ in Settings › Global › Agent: also when it has finished, or never): it
comes at once when no Kodare window has the focus, else when you have touched no key or button in Kodare for two minutes.

### Another agent

The upper terminal can start another agent instead of Claude Code: Codex, Copilot CLI, opencode, Qwen Code or Antigravity
CLI. With another than Claude Code installed you choose one for all projects (Settings ›
Global › **Agent**), and another for a project if you like (Settings › Project › **Agent**); a project's own choice counts
only when you trust the project. The choice holds from the next start: a terminal that runs keeps its agent until you
restart it, which Settings offers. Kodare sees whether it works, asks, waits for you or was stopped, and marks and
notifies as for Claude Code (one that is too old to say so reads "Unknown"). It tells it of your answers, tasks and comments, has
it save the worklog at a close, and goes on in the session it had; not on Windows yet. Of Qwen Code it only sees
the state: a close always asks first while it runs, as Kodare cannot save its status. Install the agent and log in to it yourself.

**Codex** (0.180.0 or newer) also shows its usage, which your usage rules hold for (but not those that choose a model); of Copilot CLI
(1.0.129 or newer) and Antigravity CLI (1.6.4 or newer) Kodare shows none. The first time Codex asks whether you trust the hooks: these are Kodare's, and without
a yes Kodare cannot tell it anything or go on in its session. The Codex box then says so; restart it to be asked again. A close asks first when something may be written
in its prompt.

Before you choose one:

- **Copilot CLI** syncs its history to your GitHub account by default when you are signed in (`--sync-session=off` stops it).
  VS Code's own `copilot`, which offers to install it, does not count as installed.
- **opencode** uses a free model of its own at opencode.ai when you have configured none, so what you write goes there.
- **Antigravity CLI** by default edits files and runs commands it finds safe without asking when you use a personal account; `/config` changes that. With such an account Google may use what you write and the code it reads, unless you turn that off in `/config`.
- **Qwen Code** before 1.0 asks nothing about a new folder: it uses the project's own settings and lets a model decide what may run, and no option that
  Kodare could start it with surely stops that. To be asked, set `security.folderTrust.enabled` to `true` in your own `~/.qwen/settings.json`.
  It says that it waits for you also while something it started in the background still runs, and `/clear` reads "Interrupted".

**opencode** (2.0 or newer) runs with a server of its own in each terminal, which Kodare talks to: count on some 430 MB of memory for each. The server ends
with the terminal, and when you leave opencode. An older one, or one whose server does not answer, starts alone: Kodare then does
not see what it does, and you ask it yourself to read `worklog.md`. A close always asks first, as Kodare does not see whether something is written in its prompt.
Its questions before it does something are no protection: a command it runs can answer them itself.

opencode runs a project's plugins and MCP servers without asking. In a project you do not trust, Kodare therefore starts it
without the project's settings, plugins, skills and `AGENTS.md`. Version 1 may not know how, so it is not started there. One you start by hand can use a server that already runs, with all of these.

### News from Anthropic

_News from Anthropic_ in Settings › Global › Agent (off from the start) adds a folded **News** to the Claude widget:
the last five entries of Claude Code's changelog and of the articles on claude.com, those about a new model first. A dot
says that something is new since you last opened it; a click on an entry opens it in the browser.

While it is on and the Claude widget is open, Kodare asks `code.claude.com` and `claude.com`, each at most every six
hours. The requests say "Kodare" and nothing about you, your computer or your projects; as with any request, the servers
see your IP address. Without a network the widget shows what it read last and how old that is. Off, nothing is asked.

## Projects and the window

- With no folder open, Kodare shows **Open folder**, the folders you opened recently (a folder that is gone says
  **Not found**; × removes one from the list) and links to Settings, the guide, the
  [manual](https://kodare.app/manual) and the [issue tracker](https://github.com/skoglind/kodare/issues). The `+` at the end of the project tabs lists the same
  recent folders under **Open folder…**.
- A project tab's menu (right click, the context menu key or Shift+F10) closes it or the other projects, moves it
  left or right, or copies its path; a middle click closes it. Two projects with the same folder name show their
  parent folders on the tab. With many projects the tab bar scrolls (the mouse wheel scrolls it sideways).
- A project's tab carries a mark while its Claude Code asks you something (a diamond) or waits for you (a ring): filled
  or blue until you have looked, quieter after that, and gone when Claude Code goes on. Its tooltip says since when.
  A grey square says that Claude Code has ended there while you were in another project; it goes when you look, or
  when Claude Code runs again.
- The window title names the active project (`my-project — Kodare`), so the task switcher shows it. The window opens
  at its last size, shrunk to fit the screen it opens on.
- Terminal headers show your home folder (`HOME`, also through a link such as Fedora Atomic's `/var/home`) as `~`.

## Appearance

Settings › Global › Appearance › **Theme**: _System_ (the default), _Dark_ or _Light_. System
follows the desktop's light or dark preference through the XDG desktop portal, live; when the desktop
states no preference (GNOME's _Default_ style) Kodare is light, as GNOME's own apps are; without a portal it is dark.
KDE Plasma states light or dark from its colour scheme.
All of Kodare's windows, the terminals (all 16 colours), the editors, the Markdown
preview and Mermaid diagrams switch at once, without a restart. In the file: `"appearance": { "theme": "system" }`
(or `"dark"`, `"light"`) in `~/.config/kodare/settings.json`.

Below it are the colours, which switch in the same way:

| Setting       | In `~/.config/kodare/settings.json`        | Default   | Values                                                            |
| ------------- | ------------------------------------------ | --------- | ----------------------------------------------------------------- |
| Dark colours  | `"appearance": { "darkPalette": "soft" }`  | `"dark"`  | `"dark"` (_Standard_), `"soft"` (_Softer_), `"black"`             |
| Light colours | `"appearance": { "lightPalette": "warm" }` | `"light"` | `"light"` (_Standard_), `"warm"`                                  |
| Accent colour | `"appearance": { "accent": "green" }`      | `"blue"`  | `"blue"`, `"green"`, `"violet"`, `"orange"`, `"pink"` or `"grey"` |

**Claude Code's theme** follows Kodare's: on a switch Kodare sets `theme` in Claude Code's `~/.claude/settings.json`
to `dark` or `light`, only while it is plain dark or light (a colour-blind, ANSI, auto or custom theme is kept), with
a backup in `~/.config/kodare/backups/claude-theme/`. In the light theme the terminals keep text readable (a minimum
contrast) for programs that assume a dark background.

**Zoom and sizes.** The zoom (50–300 percent) and the terminal font size (6–72) are changed with the keys below, apply
at once in every Kodare window and are remembered. The others are under Settings › Global, or in the usage rules (the
Usage widget › ⋯ › _Usage rules_):

| Setting                        | In `~/.config/kodare/settings.json`        | Default       | Values                                      |
| ------------------------------ | ------------------------------------------ | ------------- | ------------------------------------------- |
| Agent › Save when idle         | `"claude": { "pauseAfterMinutes": 30 }`    | 10            | 1–240 minutes or `"off"` (_Save when idle_) |
| Agent › Keep going             | `"claude": { "keepGoingAfterMinutes": 5 }` | `"off"`       | 1–240 minutes or `"off"` (_Keep going_)     |
| Agent › Desktop notification   | `"claude": { "notifyWaiting": "all" }`     | `"questions"` | `"questions"`, `"all"` or `"off"`           |
| Agent › Remove old pictures    | `"pictures": { "keepDays": 90 }`           | 30            | 1–3650 days or `"off"` (_Pictures_)         |
| Terminals › When Kodare closes | `"terminal": { "onClose": "keep" }`        | `"ask"`       | `"ask"`, `"keep"` or `"end"`                |
| Agent › For all projects       | `"terminal": { "agent": "codex" }`         | `"claude"`    | an agent's name (_Another agent_)           |
| Usage rules › Max agents       | `"claude": { "maxAgents": 3 }`             | none          | 0–50 or `"none"` (_Agents_ below)           |
| Usage rules › the tables       | `"claude": { "usageRules": { … } }`        | see below     | levels per quota (_Usage rules_ below)      |

The file also keeps the two remembered sizes, `appearance.zoom` and `terminal.fontSize`.

While the Documents window is open (the button in the Documents panel's tab row), files, diffs and histories open
there; else in the panel.

The zoom scales everything in the window (the terminals refit, so the programs in them see the new size); the
terminal font keys change the terminals only.

**Settings files.** Settings saves a change as you make it (a text field when you leave it or press Enter; the Jira
connection with its own Save button): a short "Saved." notice confirms it, and a change that could not be saved is
said next to the setting. What one seldom needs is in each tab's **Advanced** group at the bottom, closed until you
open it (Kodare remembers it per project). The global file is `~/.config/kodare/settings.json`; a project has `.kodare/settings.json` (this machine) and
`.kodare/config.json` (shared with the project). Settings › Project › _Files and search_ takes the project's own exclude patterns; they are kept in `.kodare/config.json`, shared with the
project, unless this machine's `.kodare/settings.json` sets them. With no folder open, Ctrl+, or **Settings** on the
start screen shows the global settings. A key Kodare does not know inside one of its sections (a typing mistake such
as `"terminal": { "fontSzie": 14 }`) is reported with the key it probably meant; other unknown keys are ignored.

These keys have no control in Settings; change them in the file:

| Key in `~/.config/kodare/settings.json` | Default | What it does                                                                         |
| --------------------------------------- | ------- | ------------------------------------------------------------------------------------ |
| `claude.autoInstall`                    | true    | Offer to install Claude Code when it is missing (the installer runs only on a click) |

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
| F6 / Shift+F6                           | Next / previous part of the window (below)                    |
| F11                                     | Fullscreen                                                    |
| Ctrl+N                                  | New document (not while a terminal has the focus)             |
| Ctrl+P                                  | Go to a file, task or decision; `>` first: the commands       |
| Ctrl+Shift+H                            | Search in files (shows the Explorer's Files tab)              |
| Ctrl+,                                  | Settings                                                      |
| Ctrl+= / Ctrl+- / Ctrl+0                | Terminal font size bigger / smaller / default (all terminals) |
| Ctrl+Alt+= / Ctrl+Alt+- / Ctrl+Alt+0    | Zoom in / out / 100 % (every window)                          |
| Ctrl+Alt+N                              | Go to the next open decision, in every open project           |

"Show Files", "Show Widgets", "Show Tasks", "Show Decisions", "Focus the Explorer", "Focus the Personal terminal",
"Focus Documents", "Keyboard shortcuts and commands", and "Restart shell" and "Clear" for the terminal you used last
have no keys until you give them some. F6 moves on from where
the focus is, in the order of the window: a message at the top, the left panel, Claude Code, the bar over it, the
Personal terminal, the bar over it, Documents, the notices and the bars at the bottom.
What is not there is passed over, and each gets back the place that last had the focus in it. When a notice or a bar
goes away while the focus is in it, the focus goes to the next notice or back to where it came from.

**Go to file** (Ctrl+P) finds the project's files, and its tasks and decisions by number or by
words of the title, the archived ones too; Enter opens them. With `>` first it is the command palette: every action above
with the keys in force, run with Enter (also those without keys), followed by the keys of the terminals, the document
editor and the Explorer (listed only). **?** at the end of the project tabs › **Keyboard shortcuts** opens the same list.
The menu items show the keys in force, so a changed or turned-off shortcut shows there too.

Everything else is reached with Tab and the arrow keys; the control with the focus has an accent-coloured ring, in
both themes. A list (a widget's rows, the decision history, the Explorer), a row of tabs and a set of choices is one
Tab stop: the arrow keys, Home and End move inside it, Enter opens, the context menu key or Shift+F10 opens a row's
menu (there too, and the first letters of an item go to it), and → / ← reach a row's own buttons (a Jira issue's status, GitHub's **Mark as read**). Enter on a task or a
decision moves the focus into it, and Esc goes back to its row, showing the list again if it was hidden; Enter on a
file or a change keeps the focus in the list. What a shortcut or a command opens takes the focus, so the next key goes
there and not to the terminal. The splitters between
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
these keys; they can be changed in Settings › Global › Keyboard shortcuts too):

| Keys                            | Action                                                                     |
| ------------------------------- | -------------------------------------------------------------------------- |
| Ctrl+S                          | Save                                                                       |
| Ctrl+Alt+S                      | Save as… (a copy in another file; the tab follows it)                      |
| Ctrl+Shift+S                    | Save all (an untitled document then asks where)                            |
| Ctrl+W                          | Close the tab (unsaved changes are asked about)                            |
| Ctrl+PageDown / Ctrl+PageUp     | Next / previous document tab                                               |
| Ctrl+Shift+E                    | Switch between Edit and the document's view (Preview, View, Table, Tree …) |
| Ctrl+Shift+Left / Right (a tab) | Move the focused tab left / right                                          |

Tabs can also be dragged to another place (Escape cancels); a middle click closes one. Tabs of files with the same name show the folder that tells them apart
(`mod.rs — fs`, `mod.rs — search`). Pull-request tabs come back after a restart, like Jira issues; in a project you
have not trusted they wait for **Load pull request** before GitHub is asked.

### In a document

In a document editor (Documents: Edit, View and the Markdown Edit view; only while the editor or its find panel has
the focus):

| Keys                               | Action                                                                   |
| ---------------------------------- | ------------------------------------------------------------------------ |
| Ctrl+F                             | Find and replace (CodeMirror's panel)                                    |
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

Tab indents as the project's `.editorconfig` says, else with what the file already uses — tabs, or the number of
spaces its first indented lines step by — and in a new or flat file with the language's usual indentation (Makefiles
get tabs); the editor shows it beside the mode buttons in Edit ("Spaces: 2", "Tabs: 4"), and Enter and a typed
closing bracket indent the same way. Because Tab indents, keyboard
users leave the editor with Escape and then Tab (or Shift+Tab). **Wrap** beside the mode buttons wraps long lines at
the panel's edge; it is on for Markdown, plain text and logs and off for code, and each tab remembers its choice. Edit
and View show line numbers (not rendered views such as the Markdown preview, images, trees or tables). The bracket that matches the one at the caret is
highlighted, and the markers beside the line numbers fold a block. Invisible and direction-changing characters (zero-width spaces, right-to-left overrides, tag characters and the like, used to
make code read differently than it runs) show as a red dot in the editor, with their name as tooltip, and as a red
`U+202E`-style badge in rendered Markdown, pull requests, Jira issues and decisions. File names and titles have � in their
place, and `kodare-decision` and `kodare-task` print them as `\u{202e}`, so Claude Code reads what you see.

A link in rendered text shows where it leads when the pointer is on it. It opens at once, unless its text is itself the
address of another site: then Kodare asks, with the real address. Links in the terminals do the same.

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

Text you have not saved is kept on this computer and is back at the next start, also after a crash. **Keep drafts** in
Settings turns that off and deletes what is kept; `documents.keepDrafts` set to `false` by hand only stops new drafts.

**Markdown.** The preview shows GitHub-flavoured Markdown: tables (with their column alignment), task lists,
footnotes (`[^1]`, with links back), alerts (`> [!NOTE]`, `[!TIP]`, `[!IMPORTANT]`, `[!WARNING]`, `[!CAUTION]`) and
Mermaid diagrams; front matter at the top of a file (`---` YAML or `+++` TOML, as in Claude Code's skills and agents)
shows as a labelled block, not as a heading. A link to `other.md#usage` opens that file at its heading. HTML inside
Markdown is limited to a small fixed set — `<br>`, `<details>` / `<summary>`, `<kbd>`, `<sub>`, `<sup>`, `<img>` with a
path inside the project, and `align` on paragraphs, divisions, headings and images; any other tag or attribute shows as
text or is dropped, HTML comments are hidden, and remote images are never loaded (pull requests, Jira issues and
decisions show no HTML at all). The preview is read-only: text is changed in Edit; a click on a task's box
ticks it.

### In the Explorer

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
`.gitignore` rules. The search finds exactly what you type, in any case. **Aa** beside the folder minds the case, **ab** finds
whole words only, and `.*` reads the text as a regular expression, within the first 64 kB of a
line (without look-around and back references; one that takes too long is stopped). Each
project keeps its folder and these choices. Text files over 5 MB are not searched; the line with the count says how many.

## What Claude Code does by itself

The upper terminal starts Claude Code: the `claude` found on your `PATH`, else the one its own installer put in
`~/.local/bin`.

**Save when idle.** When Claude Code has been idle in a project for ten minutes, Kodare asks it once to save on disk —
the worklog and the task in progress, with no commit and no push. The project's tab then shows a pause sign and the
Claude widget says that it is saved and safe to close; closing it asks for nothing more. The sign goes away when
you type in that terminal or Claude Code works again; Kodare asks again only after new work. It does not ask while an agent or a command runs in the background, a wake-up is scheduled, Claude Code asks
something or the usage rules hold the work, nor without Kodare's hooks or a worklog,
nor after a turn that you interrupted or that ended in an error.
Settings › Global › Agent › _Save when idle_ sets the time or turns it off, for every project. In the file:
`claude.pauseAfterMinutes`.

**Keep going.** Off until you turn it on. When Claude Code has been quiet for the time you choose and you have not touched
Kodare for as long, Kodare asks it to go on with its tasks, and names them. It asks only when there is one that Claude
Code can take, nothing of its work runs in the background, it asks you nothing, you have no unsent text in its prompt,
and the usage rules let work start. It asks again only after you have been there or Claude Code has done more than answer
or read, and at most ten times without you. When no task is left, or it was asked ten times, Kodare says so and asks no
more. It answers and approves nothing for you: what waits for you still waits. Choose the time for all projects in
Settings › Global › Agent › _Keep going_, and for one project in its Claude widget, which also shows when it was
asked and why not; a project must be trusted. In the file: `claude.keepGoingAfterMinutes`.

**Agents.** _Max agents_ in the Usage widget sets the most agents Claude Code may run at the same time in the
project, beside its main session, on this machine; until then the project follows the number of all projects, which is
set in the usage rules (_Max agents_). Claude Code is
told the number, and more agents are refused whatever the usage rules say; agents that run are never ended. 0 means no
agents at all. A workflow starts many agents at once and cannot be held to a number, so workflows are not started while
there is a maximum. In the file: `claude.maxAgents`. A project's own number
that allows more than the one of all projects counts only once you trust the project.

### Usage rules

They say what Claude Code may do as your 5-hour and 7-day quotas fill up, in every project. Open them
with _Usage rules_ in the Usage widget's menu (⋯), or, also with that widget removed, with `>usage rules` in quick open (Ctrl+P).
A sentence for each quota says what its levels do, and _Change the levels_ shows them. Each quota has a table: a row is a level
(from which percent used, at most how many agents at once), and each action has a column in which you choose the one
row where it begins — it holds from there up (tinted):

- **No new agents:** Claude Code starts no more agents or workflows.
- **Agents finish:** running agents are asked to stop at a safe point with their work saved.
- **No new task:** no new task is started (`kodare-task start`); the one in progress goes on.
- **Main stops:** the main session is asked to save its work, bring the worklog up to date and end its turn.

_Model and effort_ under a table lets each level also choose a model and an effort for the main session and for the
agents, from there up. Empty (the default) changes nothing. When both quotas choose, the level at the higher percent
decides. The main session changes when it is idle, and after the reset it goes back to what you had; what you change by
hand stands until the next level. While a model or an effort is chosen for agents, _Tell and refuse_ starts no
workflows, whose agents cannot be given one. An agent that Claude starts on a cheaper model keeps it.

When both quotas limit something the stricter counts. _Tell and refuse_ (the default) also refuses new agents and
tasks; _Tell Claude Code_ only tells it; _Off_ limits nothing. Kodare never ends an agent or a turn, and what you type
always gets through. When the quota that stopped the work is reset, Kodare tells Claude Code to go on
from the worklog, asks you first, or does nothing, as you choose per quota. When it asks, the work stands still until you
answer: the usage field in the status bar shows "Continue in …?" for as long, and its box has the buttons, for every open
project. The Usage widget shows both quotas, what is in force and for
which quota, with **Ignore rules** (until the next reset) and, for stopped work, **Stay stopped** and **Continue**.
The figures come from Claude Code's statusline: without the usage hook (Settings › Global › Agent › Claude
usage), or without a subscription's figures, only a limit that Claude Code itself reports stops anything. Figures from
earlier count until their window is reset, because usage only rises until then. In the file: `claude.usageRules`
(`~/.config/kodare/settings.json`).

_When the computer runs short_ holds Claude Code back in every open project while the computer is short of memory or
processor, whatever the quotas' rules say. It is on by default:

- **Short** (the status bar's field is amber): no new agents or workflows start. The agents that run finish and are not
  replaced. Each Claude Code is told once why, with the memory left and how many agents run in how many projects.
- **Heavy commands wait their turn** (Linux), also when nothing is short yet: Kodare learns what each kind of command,
  such as `cargo test` or `npm run build`, uses of the memory in its terminals. One that would not fit beside the others
  that run waits until there is room, the first one first. After five minutes Claude Code is told why and can do something
  else. A command Kodare does not know to be heavy never waits, nor does one when no other heavy command runs. Only the
  kinds and their memory are remembered, until Kodare ends.
- **Almost no memory left** (red): Claude Code is also asked to let its agents finish safely, start no task, save its
  work and wait. The projects in the background come first; the one you look at is asked when nothing runs in the others.
- **Over:** Claude Code is told that it may go on, and work that waited goes on by itself.

Kodare ends no program, and what you type always gets through. **Ignore rules** in the Usage widget lets one project go
on as usual until the shortage is over. A click on the status bar's field shows how many agents run in each project and what was held back.
This needs Kodare's hooks, so it does not reach a Claude Code you started by hand.

### The terminals' service

Linux, on trial. Off until you turn on _Keep terminals running without the window_ in
Settings › Global › Advanced › Terminals and start Kodare again. Claude Code and the shells then go on when Kodare's
window crashes, and the next start shows them as they were. In the file: `terminal.service`.

When you close Kodare while something runs there, it asks: **Keep running**, or **Save and end** (**End them** when no Claude Code runs), as without the service.
_Remember for this project_ keeps the answer, in a project you trust. _When Kodare closes_ in Settings › Global › Advanced ›
Terminals holds the choice for all projects, and Settings › Project › _Terminals_ one project's own (**Ask**, **Keep running**,
**Save and end**). Claude Code that keeps running uses your quota, within your usage rules. Terminals do not survive a restart of
the computer, a logout, or a restart or crash of the service; Claude Code is then started again from the worklog.

While the service runs, an icon beside the clock shows whether Claude Code works, waits for you or asks you something. A
click opens its menu: what goes on in each project, Kodare and its other windows, **Take a screenshot** (while Kodare is
open), and last an entry that ends the terminals. GNOME needs an extension for such icons. With no window open you still
get the notice that Claude Code asks or waits, if you have turned it on. The rest goes on as with a window too: your usage rules stay in force
and what they stopped goes on after the reset if you chose that, Claude Code hears of what you answered, sent back or moved just
before you closed, and an idle one saves its status. If the
computer ran out of memory meanwhile, Kodare says what was ended when you open the project again. Settings
lists the terminals of projects that are not open, and can end them.

## Statusbar

The bar along the bottom shows the active project's Git branch (● with uncommitted changes, ahead / behind its upstream,
a rebase or merge in progress), what waits for you in all open projects ("1 question · 3 decisions · 2 to review"),
your Claude usage (5-hour and 7-day quotas, account-wide), what Kodare uses of the computer, the time and Kodare's version. The fields are buttons
(Tab to them, Enter or Space). What waits is amber when work stands still until you have seen to it; its box has a row for each, the most
urgent first, which takes you there, and **Back to …** in the bar takes you back to the project you came from. Git and usage open a small box with the details and a button to the Git widget or the
usage rules (to Settings while there are no usage figures); hover or a screen reader gives the
details too. Usage turns amber from 80 % and red from 95 % of a window, and a number from before the window reset is
marked "(old)". The usage box and the Usage widget also say how many limit resets you have left and until when. Kodare
reads that from what Claude Code saved when you last opened `/usage` in it, and never uses a reset:
you do that in Claude Code. In a narrow window the fields are hidden in this order: the version, the clock, the computer, usage; Git
and what waits stay and shorten.

When the usage rules hold work back, the usage box names each project with **Continue** and **Stay stopped**. While a
project waits for your answer the field itself asks, and it stays in a narrow window too.

"Kodare 35% mem, 12% CPU · 17 GB free" is the share of the computer's memory and processor that Kodare and everything its
terminals have started use, and the memory that is free (the system's file cache counts as free). A click opens the same
per project and terminal, the largest first, with the agents that run; a click on a project goes to it. On Windows and macOS there is no CPU figure.

When the memory runs short the field turns amber, and red when it is almost full, and a notice says how much is left,
what uses the most and what happens next, as the box does for as long as it lasts; another says when it is over. Red is less than 1 GB free: what the
system, Kodare and Claude Code need to go on working. Amber is less than 2.5 GB. Both come earlier when programs
already stand still for want of memory. A processor with far more to do than it can manage turns the field amber too (Linux). Kodare ends nothing by
itself, but holds Claude Code back (_Usage rules_ above). Before a new agent starts it also asks
whether the agent fits: an agent is counted with what each has used at most in the last half hour, and what those that
run may still take is kept for them. One that does not fit is refused with the figures, and nothing else is stopped or
said; while it is red, the Git, GitHub and Jira widgets refresh at a slower pace.

## Jira tab and issues

The Jira tab beside Widgets (set up in Settings › Project › Widgets › Jira in four steps: the site and your e-mail, an API token made at
id.atlassian.com, a connection test, and what to show) lists the Jira Cloud issues
assigned to you — or, per project, what its own search (JQL, e.g. the current sprint or a saved filter) finds:
summary, key, type, priority, how long ago each changed, and the status as a pill that changes it.
A filter above the list shows the issues of one status.
A right click, the Menu key or Shift+F10 on a row offers **Open in browser**, **Copy key**, **Copy link**, **Copy
branch name** (`ABC-123-summary-in-kebab-case`) and the status changes. A click opens the issue as a document: its
details (type, priority, people, labels, dates; the parent, subtasks and linked issues open their own document;
attachments by name, opened in the browser only), the description, the newest 100 comments with **Load older
comments**, a comment box (preview, then **Publish**, sent once) and **Copy ▾** (key, link, branch name, or the issue
as Markdown for Claude Code). Jira's text is shown as sanitized Markdown — checklists, decisions, expand sections,
tables, dates — with no images or attachments loaded; a link to another issue on the same site opens it in Kodare,
other links open in the browser.

## Git: commits, history, unpushed commits and stashes

Kodare only reads Git — staging, committing and switching branches happen in the terminal. It runs no filter that a repository
names, as a filter is a program: a file that Git LFS or another filter handles can show as changed when only its time is new.

**The Git widget** (Widgets tab) shows the branch and where it stands against its upstream ("↑2 ↓1": 2 to push,
1 to pull; "no upstream"; nothing when in sync), the last commit, then the uncommitted files
grouped Conflicted / Staged / Changes / Untracked, each heading with its count. A row has a coloured letter (M
modified, A added, D deleted, R renamed, ? untracked), the file name and, dimmed, its folder. The first 15 rows show;
"Show all" lists the rest. A click shows the file's change in a preview tab; a double click or Enter keeps the tab.
The row's menu (right click, the Menu key or Shift+F10) has Show changes, Open file, Show history, Show in the Files tab,
Copy path and Copy relative path. The rows are one tab stop: the arrow keys, Home and End move between them.

**Show all changes** in the widget opens every uncommitted file on one page: staged, unstaged and new ones, those in new
folders too. Each file's change unfolds below its name, with the same menu and **Comment…** as in the file's own diff. Five files or
fewer are unfolded from the start. The page follows what changes on disk; at most 200 files are listed.

**Inline blame**: in Edit the caret's line ends with who last changed it, when and why; a click on it (or
Ctrl+Alt+B) opens that commit.

A long diff shows its first 2,000 lines; **Show more** below them adds the next, as **Next change** and the keys do when
they reach the end. At most 20,000 lines are shown.

**From a diff to Claude Code**: the menu of a line in a file's or a commit's diff (right click, the Menu key or
Shift+F10) has **Copy path:line**, which copies for example `src/app.ts:12` for your next prompt. Select several lines
first to get `src/app.ts:12-15`. The numbers are those of the file as it is now. **Comment…** in the bar, or **Comment for Claude Code…** in the same
menu lets you write what you think of the line, or of all the lines you selected: you see the exact text, with the file, the lines, the version they belong to
and what they say, and **Send** gives it to Claude Code when it is idle. If it is busy or not running, Kodare says so and
keeps your comment on those lines until it is sent, also over a restart. Closing the project asks about it first.

Besides the widget's status:

- **A commit** opens as a document of its own: its subject and message, the full hash (Copy hash, Open on GitHub),
  the author and date (and the committer when someone else), its parents (each opens) and its changed files against
  the first parent. Each file opens its change in that commit below it — line numbers, N / P for the next / previous
  change, Enter or a double click opens the file at that line as it is now; "Open file" and "History" beside it.
  Commits of five files or fewer show every change at once; "Show all changes" opens up to 50.
- **History**: "Show history" in the Explorer's context menu (a file, a folder, or empty space for the project
  folder) opens the commits that changed it, newest first (at most 500; a file's past its renames). A commit opens its
  document; the menu copies its hash or subject.
- **Not pushed / stashes**: under the branch line the Git widget offers "Not pushed" (while the branch is
  ahead of its upstream) and "N stashes" (`stash@{0}` first); each lists its commits on request, and each commit
  opens its document. The last commit's hash opens it too.

## Pull requests

The GitHub widget lists the review requests, mentions, your own pull requests and the unread notifications of the
project's own GitHub repository: the github.com remotes of the project folder's Git repository. For a folder that holds
several repositories it asks about the github.com repositories of all of them (up to four folders deep, without
`node_modules`, `target`, hidden or excluded folders): at most 10, the most recently active first (judged by the local
Git history), each row naming its repository, with its owner when they differ. One that GitHub does not let you read is named under the
lists, and the others are shown. What you open here is marked as read on GitHub too. Without a github.com remote the widget is
not shown; it comes when the project gets one, and **+ Add widget** shows it anyway.

Kodare asks GitHub by itself while this widget is shown: every 5 minutes, every 15 minutes while the
window is not focused, and every 15 minutes while the widget is collapsed (to keep its count true). The Jira tab does
the same, every 5 minutes while shown, once you have set it up. Both use only your own login, and only for
the project's own repositories and Jira site. ⋯ › _Remove from Widgets_ on a widget stops its requests; with both
removed, and [news from Anthropic](#news-from-anthropic) off, Kodare asks no server by itself.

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
memory, condensed documentation, the worklog and the changelog. Three of them you share with it: **tasks** say what is
to be done, in your order; **decisions** are what it needs you to choose, while it goes on with other work; the
**worklog** is its own notes, so that the next session knows where the last one stopped. Claude Code does not begin on a
task by itself: write one and ask it in the terminal to take the top one.

- **The Kodare layout** (a folder opened in Kodare for the first time): the AI workspace is the project's own
  `.kodare/` folder — `workspace/`, `decisions/`, `tasks/`, `memory/`, `documentation/`, `worklog/`, `changelog/`, and
  `worktrees/` and `build/` for parallel agents — each folder with a short `INDEX.md`. Once you trust
  the folder, Kodare asks whether to set the project up (**Set up** / **Later**, which is remembered for that project) and changes
  nothing else in it. The notice that it is done stays, with **Fill it in…**, which shows the line for Claude Code at once. Nothing of `.kodare/` goes to Git until you
  share it: the step **Share in Git** of Settings › Project › Kodare in this project has a
  box per item and writes `.kodare/.gitignore` (the project's own `.gitignore` is never
  touched); memory, worktrees, builds and this machine's settings are never shared. Whoever clones a project where
  something is shared gets the same AI workspace, without a setting. The Explorer shows
  `.kodare/` dimmed, below the project's files; search and quick open leave it out.
- **`KODARE.md`** holds the instructions for agents working in the project: Kodare's section describes the IDE, the
  AI workspace, decisions, tasks, the worklog and a working method; the rest is yours. A few lines in `CLAUDE.md`
  point Claude Code to it (in the Kodare layout `.kodare/KODARE.md`, imported from `.claude/CLAUDE.md`, so the
  project's own `CLAUDE.md` is left alone). With another agent than Copilot CLI, which reads the same file, they go into `AGENTS.md` in the project's folder, below
  what you have there; choosing another agent leaves the file of the first as it is. opencode reads your `CLAUDE.md` only while there is no `AGENTS.md`. A change to an existing file is shown as a diff first. When a new Kodare has
  a new text for its section in `KODARE.md`, _Update…_ gives Claude Code an instruction with what to add, change and
  remove: Kodare does not replace the section, and what you wrote in the file stays, inside the section too. The same
  goes for its lines in `CLAUDE.md` and the rules in `tasks/`, `decisions/` and `worklog/` when you have changed them;
  unchanged ones Kodare replaces itself, on your click after the diff.
- **Kodare in this project** (Settings › Project, first) has one button, **Set up**, that creates what is missing and
  changes none of your files. Below it are the parts in order, each with its state and
  only its next action, a done one folded to one line: 1 the AI workspace (_Create folder_, _Create folders_ for the
  standard folders, _Change folder…_), 2 `KODARE.md`, 3 Kodare's block in `CLAUDE.md`, 4 _Let Claude Code fill it in_,
  5 Share in Git; _Check again_ reads them all again.
- **Let Claude Code fill it in:** _Fill it in…_ shows the prompt that lets Claude Code fill the AI workspace from the
  project, and sends it only when you say so; the project's setup questions come as a decision.
- **Change folder…** says which folder is used then — decisions, tasks and the worklog are read from it, and
  nothing is moved (the old folder is shown as the previous location until you dismiss it) — and then switches.
- **Pictures** that Claude Code saves for you, such as screenshots, are in `.kodare/pictures/` and in the Pictures widget
  (Widgets tab), the newest first. Enter or a click opens one, the arrow keys move between them, and Shift+F10 or a
  right-click has _Copy path_, _Keep_ and _Move to trash_ (also Delete, or the bin at the picture's top right). Above an
  open picture, also in the Documents window, you can approve or reject it with a comment, which Claude Code is told of;
  **Approved · Undo** takes it back. To show Claude Code something, take a screenshot and choose _Paste picture_ in the widget's menu (⋯), or press Ctrl+V on a picture there: it opens, and what
  you write is sent with it. With the terminals' service on (above), **Take a screenshot** in the menu of the icon beside the clock
  takes one of the whole screen and opens it the same way; so does `kodare --screenshot`, which you can give a shortcut in
  your desktop's settings. With several screens they are all in the one picture. The desktop may ask you first, and may keep a copy of its own (KDE: in your Pictures folder). Git ignores the folder. Pictures go to the trash after 30 days,
  except those you chose to keep; Settings › Global › Agent › _Remove old pictures_ sets another time or _Never_.
  Only what is saved there is shown: a screenshot Claude Code only looks at is not.
- **The older layout:** projects opened before keep their AI workspace (`workspace/` in the project, or another
  folder inside or outside it). Kodare no longer offers to move it into `.kodare/`: move the files yourself or ask
  Claude Code, then switch with _Change folder…_.

## Decisions

When Claude Code needs you to decide something, it writes a decision into the project's AI workspace
(`.kodare/decisions/`, or `workspace/decisions/` with the older layout — see [AI workspace](#ai-workspace); with the
`kodare-decision` command, and the folder's instructions tell it how) and Kodare shows it:

- **The Decisions tab** (beside Widgets, once the project has a `decisions/` folder) lists what waits for you —
  blocking decisions first, marked "Blocking" — with a count on the tab and the project tab, then what was answered or
  closed last. A new decision also shows a notice in the window, which goes when you open the decision (from four on, one
  notice counts those after the first two), and a
  desktop notification while Kodare is not focused, or once you have been away from it for two minutes with the decision
  still open (your desktop's do-not-disturb applies; when more than three
  arrive within a minute you get one "Several decisions wait for you" instead, which opens the Decision Inbox).
  A row's context menu (right click, the Menu key, Shift+F10) opens the decision, opens it in the Decision Inbox window or
  copies its ID, here and in All decisions. **All decisions** and **Decision Inbox** are at the bottom. An open decision
  is blue, one that blocks amber.
- **A decision** opens as a Documents tab: which tasks it blocks, why Claude asks, the background and the project files
  it refers to (folded when long; a click opens a file at the line), then the questions with their options and previews.
  Claude's recommendation is a line in the option it is about, never chosen for you. Tasks and decisions it names are
  links. Decision text is shown as plain text and inert Markdown: no HTML, scripts or
  remote images, and links ask before they open.
- **Answering:** choose the options (Other… for your own words, + Add a comment for a note), or take what Claude
  recommends for every question you have not answered yet with **Use all recommendations**. The bar at the bottom says
  how many questions are left and that nothing is sent yet. **Review answer…** leads to a missing question, or lists
  every answer; nothing is written before Save answer. Then **Next open decision** takes you on. When this project has none left, the
  button leads to the next one in another open project and names it. When a notice, this button or the shortcut has
  brought you from another project, **Back to …** in the decision takes you back there. Answers are kept: to change one,
  use Correct answer… on the answered decision (with an optional reason); the new version becomes the answer Claude
  reads, the earlier ones stay below it under Answers.
- **Answering in the chat:** ask Claude Code to go through the open decisions there. It reads them out one at a time
  and records what you say, with your own words (`kodare-decision answer`). Such an answer counts at once, is marked
  "Answered in the chat", and is corrected as any other. Nothing technical stops an agent from recording an answer you
  did not give, also to a decision marked as yours alone (`requires_human`).
- **All decisions** lists every decision; an opened decision shows its answer versions and who answered: "Answered in
  Kodare", "Answered in the chat", "Answered automatically by Claude Code" (an answer from an earlier version of
  Kodare), or "External" — an answer file Kodare has no record of on this machine (written by hand, on another
  machine, or restored from a backup). A decision Claude withdrew or replaced says so. Claude Code sees the same
  marks: `kodare-decision list` and `show` say "answered in Kodare", "answered in the chat" or "external — no Kodare
  record on this machine", and Claude asks you before it acts on an external answer.
- **The archive:** a decision that is settled leaves the list Kodare re-reads. When Claude Code has acted on the
  answer it marks it used (`kodare-decision used`), and Kodare moves the decision — every file, unchanged — into
  `decisions/archive/<year>/DEC-NNNNNN/`; a decision Claude never marks (and a withdrawn or superseded one) moves
  after 30 days. All decisions
  lists the archived decisions under **Archived** (a search that finds nothing offers to search them too); they open read-only, keep their answer versions and "Answered in
  Kodare" marks, and their IDs are never reused.
- **Telling Claude Code:** after you answer or correct a decision, Kodare tells the project's Claude Code —
  "Kodare: DEC-000012 answered — read it with `kodare-decision show DEC-000012`." It goes through Claude Code's own
  hooks: at its next step while it works, and at once when it is idle, which starts a turn. You see the line in the
  terminal, and your own unsent text there stays as it is. While Claude Code asks you something or does not run, the
  answer waits, also over a restart of Kodare, and the Claude widget lists it (**Do not tell** drops it, with Undo). Several answers
  share one line. A Claude Code you started by hand has none of Kodare's hooks: there the line is typed, never over a
  question or your unsent text.
  The decision itself says whether Claude Code has been told, and when it used the answer. (The Decision Inbox window
  says only that Kodare tells it.)
  Claude Code can also wait on purpose:
  `kodare-decision wait DEC-000012` returns as soon as you have answered.
- **Two machines:** decisions and answers travel with Git, the "answered in Kodare" record does not. Pull before you
  answer and push after: the same decision answered on both machines makes the merge conflict. Kodare then shows the
  decision as invalid and `kodare-decision validate` names the file (`merge_conflict`); keep one version (for example
  `git checkout --ours` on that file) and, if the other answer should count, give it again with Correct answer….
- **The Decision Inbox window** (the tab's **Decision Inbox**, `kodare --decisions`, or the desktop action
  "Decision Inbox") shows the same list and decisions in a window of its own, on the active project tab (it follows
  the tab unless you choose another project in its header). Below 760 px wide it shows the list, then one decision.
  An answer you have started there and not saved is kept: close the window and it moves to the decision's tab in the
  main window; close Kodare and it is there at the next start. With **Keep drafts** off both ask first. Have you
  started another answer to the same decision in the main window, that one stays and the window's text opens as a new
  untitled document.

Decision keys (in the tab, a decision and the Decision Inbox window; every action works without a mouse):

| Keys                           | Action                                                                 |
| ------------------------------ | ---------------------------------------------------------------------- |
| Up / Down, Home / End          | Move between decisions in a list, or between the options of a question |
| Enter                          | Open the decision; on an option: choose it and go to the next question |
| 1 … 9                          | Choose the n-th option (a checkbox toggles)                            |
| Space                          | Choose an option / toggle a checkbox                                   |
| Tab / Shift+Tab                | Next / previous question (and its Other and comment fields)            |
| Ctrl+Enter                     | Review the answer (the confirmation); Enter there saves                |
| Esc                            | Leave a field, close the confirmation, then back to its row            |
| Ctrl+W (Decision Inbox window) | Close the window                                                       |

Two shortcuts reach decisions from anywhere, the terminals included: **Go to the next open decision** and **Open the
Decision Inbox window**. The first, pressed again, goes to the one after it, and from the last to the first: Ctrl+Alt+N (Cmd+Option+N on macOS), unless you had given those keys to something else. The second is off by default (Kodare takes few keys from the terminals); Settings › Global › Keyboard shortcuts
offers Ctrl+Alt+I with one click.

## Tasks

A project can keep its own task list next to the code, which Claude Code works through and Kodare shows live — a
view of Claude's work with a backlog you order. The tasks are plain files in the project's AI workspace (`tasks/` in
it: `.kodare/tasks/`, or `workspace/tasks/` with the older layout — see [AI workspace](#ai-workspace)), meant to be
committed with the project:

- `tasks/TASK-000001.md` — one file per task: YAML front matter (`id`, `title`, `status`, `assignee`,
  `labels`, `refs`, `blocked_reason`, …) and Markdown sections `## Description`, `## Done when` and `## Log` (every
  change adds a dated line saying who made it). The names in a log say who a line claims to be from: the file is
  plain text that anybody with the project can write.
- `tasks/backlog.yaml` — only the backlog's order, top first. The top Todo task is the next one; reordering
  in Kodare never rewrites a task file. Done tasks leave the order.
- `tasks/README.md` — the rules for Claude Code, written by Kodare (Create folders, and wherever
  `tasks/` exists without it): keep the work as tasks, take the top one, no more in progress than you allow for each agent, the task
  ID in commits and the worklog, a summary on review and done, a reason on block, never reorder the backlog unless you
  let it, never delete a task.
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
kodare-task move <id> --top                change the order: --top, --before <id> or --after <id>
kodare-task start <id>                     Todo → In Progress (refused beyond the limit in progress)
kodare-task start <id> --agent <worktree>  the same, for the parallel agent that works in that Git worktree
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

**What Claude Code may do by itself** is set for all projects (Settings › Global › Tasks), and a project can have its
own values (Settings › Project › Tasks):

| Setting                        | In `settings.json`                     | Default          | Values                 |
| ------------------------------ | -------------------------------------- | ---------------- | ---------------------- |
| Tasks in progress per agent    | `"tasks": { "inProgressPerAgent": 2 }` | 1                | 1–20                   |
| Who may change tasks in review | `"tasks": { "inReviewBy": "user" }`    | `"claude"`: both | `"claude"` or `"user"` |
| Who may reorder the backlog    | `"tasks": { "reorderBy": "claude" }`   | `"user"`: you    | `"claude"` or `"user"` |

**Tasks in progress per agent** holds for the main session and for each parallel agent, each for itself: with 3 per agent and 5
at work, up to 15 tasks are in progress at the same time. An agent is called by the folder name of the Git worktree it works
in; `start --agent <name>` takes a task for it, and the board, the opened task and the log say which agent has it. A name that
is no worktree of the project is refused; without `--agent` a task counts as the
main session's, and so does the task of an agent whose worktree is gone, or one that you move yourself. How many agents may run
at the same time is another setting, _Max agents_ in the Usage widget. A worktree has a copy of the tasks of its own when they are in Git:
`kodare-task` and `kodare-decision` change nothing there and say where the ones you see are.

`kodare-task` reads them from the files, also when Kodare is not running, and refuses what they do not allow with the
reason. Claude can always put a new task at the top (`new --top`). A move is logged in the task with who made it. A
project's own value that lets Claude do more than the global one counts only once you trust the project, since its file
may have come with the repository; a value that cannot be read counts as the default. The settings guide Claude and are
no lock: the command runs as you, and `--as user` acts as you. What you do in Kodare is never limited by them.

In Kodare:

- **The Tasks tab** (beside Widgets, once the project has a `tasks/` folder; its badge is the number in review, which wait for you)
  lists the tasks in five groups — In Progress, Blocked, In Review, Todo (the backlog) and Done (folded, the latest
  20; **Show all** below them). A row shows the title on up to two lines; the labels are in the opened task and on the board. Reorder Todo by dragging a row or with Alt+↑ / Alt+↓ / Alt+Home / Alt+End; add a task with the field at the
  top of Todo (it joins the bottom of the backlog, assigned to Claude Code; **Add and describe…** or Shift+Enter also
  opens it with the description ready to write); the context menu (right click, the Menu
  key or Shift+F10) opens a task, copies its ID, moves it and changes its status — Blocked asks for the reason.
  **Archived** (folded, at the bottom) lists the archived tasks; they open read-only.
- **A click looks, a double click keeps:** a click on a task, a decision, a commit, a Jira issue, a pull request or a
  picture opens it in the preview tab (its title in italics), as in Files and Git: the next click replaces it. A double
  click, Enter or something half-written in it keeps the tab. The row of the task or decision you have open is marked.
- **Archive and delete:** a Done task moves to `tasks/archive/<year>/` by itself once it has been done for 30
  days, or at once with **Archive** in its menu or its document; the notice that says so has **Undo**. **Delete…**
  asks first, then removes the task's file and takes it out of the backlog; its ID is never used again. Claude Code archives
  with `kodare-task archive` but does not delete tasks.
- **Waiting for your review:** the number of tasks in review is on the Tasks tab and on the project's tab.
- **Sending a task back:** your comment goes into its log, it is In Progress again, and Kodare tells the project's
  Claude Code — "Kodare: TASK-000123 sent back — read it with `kodare-task show TASK-000123`." — once it is idle. Until
  then the Claude widget lists it, also over a restart of Kodare (**Do not tell** drops it, with Undo).
- **Moving a task:** each status you set, by dragging, in a menu or in the task, is told the same way, ten seconds after your last
  move: "Kodare: TASK-000123 moved to done". Several are one line, and one you moved back before that is not told. Claude Code
  works on what you move to In Progress. A new order in Todo, comments and other changes are not told.
- **A task** opens as a Documents tab: its title, one button for each status and assignee with the present one marked,
  then what it waits for, the description, "Done when" and the log, newest first, with a comment box (Ctrl+Enter adds
  your line). A blocked task says why. A task in Todo that is not yours has **Ask Claude Code to do this**, which starts
  Claude Code first if it does not run. A task in review shows what was done, with **Approve** (Done) and **Send back…**
  (your comment, and In Progress again; the button **In Progress** asks for it too). What you began to write there, or as
  the reason why a task is blocked, is still there after Cancel.
  After Approve or Send back, **Next to review** opens the next one. A status, an assignee and a ticked box are saved at once. **Edit** opens the
  texts; they wait for Save (Ctrl+S), and only what you changed is saved. The tasks, decisions and commits a task
  names are links. Closing the tab or its project with unsaved edits asks first; when you close
  Kodare they are kept and are there again at the next start (with Settings › Global › Editor and documents ›
  **Keep drafts** off it asks). Task text is shown inert, like decision text: no HTML, and links ask before they open.
- **Several people, or two computers:** tasks travel with Git. When two branches made a task with the same number, the
  file is shown as invalid with the next free number, and the README of the tasks folder has the commands that keep both.
  Tasks, decisions and the limit of tasks in progress are made for one person: a colleague's Claude Code sees yours as its
  own.
- **The Tasks window** (the tab's **Tasks window**, `kodare --tasks [dir]`, or the desktop action "Tasks") shows the tasks as a kanban board — Todo in backlog order, In Progress, Blocked, In Review and Done (the latest
  20; **Show all** below them) — for a second screen. Drag a card to reorder Todo or to change its status, or use its menu, the same as in the
  Tasks tab; a card opens the task beside the board, with **Open in main window**.
  Like the Decision Inbox window it follows the active project tab
  unless you choose a project in its header, can stay on top, and opens at the next start if it was open when you closed
  Kodare. Unsaved edits and comments there are kept like those in the Decision Inbox window.
- **Live:** what Claude Code changes with `kodare-task` shows in the tab, an open task and the window
  within two seconds.
- **Resuming:** when Kodare starts Claude Code in a project, its first prompt also names Claude's task in progress, if
  any, and asks you whether to continue with it.

The ⌄ at the end of the tab row turns the Tasks and Decisions tabs on and off for a project.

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

Kodare installs five commands; each has `--help` and a man page with the same text (`man kodare-task`):

- `kodare [<folder>…]` opens folders as projects (a running Kodare takes them over); `--decisions`, `--tasks` and
  `--documents` open the Decision Inbox, the Tasks window and the Documents window; `--screenshot` lets a running Kodare take a picture
  of the whole screen for the active project (Linux); `--safe-rendering` starts without
  WebKit's GPU buffer sharing; `--service status` and `--service stop` say what runs in the terminals' service and end
  it, also when Kodare's window is gone: Claude Code then saves the worklog first, for at most two minutes; `--version`.
- `kodare-decision` and `kodare-task` are Claude Code's side of the decisions and the task list (above); you can run
  them too, for example `kodare-decision list --pending` or `kodare-task list`.
- `kodare-statusline` is run by Claude Code (its statusline and the hooks of the sessions Kodare starts), not by you.
- `kodare-service` is started by Kodare on Linux when Settings › Global › Advanced › Terminals says so, not by you. It
  holds the terminals, so that they go on when Kodare's window crashes (_The terminals' service_ above). The AppImage copies it, with the three small programs
  its terminals need, to `~/.local/share/kodare/service/` (about 18 MB for each version) and removes a copy that nothing runs from
  at the next start. You can move or replace the AppImage while the terminals run.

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
- **"Kodare has stopped several times":** what a window shows is a page of its own, which Kodare loads again when it crashes.
  After the fourth crash within a minute it asks: **Try again**, or **Close Kodare**. The terminals go on meanwhile. Please
  report it, with the diagnostics below.
- **Reporting a bug:** About Kodare › _Copy diagnostics…_ shows Kodare's version, your system and the newest entries
  of Kodare's local error log (`~/.local/state/kodare/kodare.log`), with tokens and home folder paths removed, and
  copies that text when you click _Copy_. Kodare sends nothing by itself (its only own requests are the widget refreshes above). See [CONTRIBUTING.md](../CONTRIBUTING.md).
  The log also keeps problems Kodare handled but a bug report needs (a state file it could not write, a watcher that
  did not start), at most 60 an hour. `kodare --version` prints the version; `kodare --help` the command line.
- **Kodare does not respond and starting it again does nothing:** a second start now waits up to 8 seconds for the
  running Kodare, then asks: **Wait**, or **End it** (it is stopped, unsaved work is lost) and this start goes on.
