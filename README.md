# Kodare

A desktop IDE for Linux, Windows and macOS built around [Claude Code](https://docs.anthropic.com/en/docs/claude-code): your
project's files on the left, Claude Code and a terminal of your own in the middle, and the document you read or write on the
right. Each project is a tab, and each comes back as you left it. Website: <https://kodare.app>

![Kodare with a project open: the Explorer, Claude Code in the upper terminal, a shell below and a document beside them](docs/images/overview.webp)

You and Claude Code share the work around the code, in plain files in the project:

- **Tasks** say what is to be done, in your order. Claude Code takes the top one when you ask it to, and hands it back for
  your review.
- **Decisions** are what it needs you to choose. They wait for you in a list, with its recommendation, while it goes on with
  other work.
- **The worklog** is its own notes, so that the next session knows where the last one stopped.

Beside them there are an editor, Git, GitHub pull requests, Jira issues and your Claude usage. Kodare has no telemetry and no
account of its own; [what it sends](SECURITY.md#what-kodare-sends) and [what it stores](SECURITY.md#what-kodare-stores) are short lists.

Kodare is an independent project. It is **not affiliated with, endorsed by or sponsored by Anthropic**; "Claude" and
"Claude Code" are Anthropic's names for their products.

## What you need

- **Linux** with a graphical desktop (Fedora, Ubuntu 22.04+, Debian 12+, openSUSE Tumbleweed, Arch and others; not RHEL 9),
  **Windows 10 22H2 or 11** (x64), or **macOS 13 or newer**.
- **Claude Code 2.1.335 or newer** and an Anthropic account. Kodare offers to install Claude Code when it is missing.
- If you want them: `git` 2.25 or newer, and the GitHub CLI `gh` for pull requests.

A screen reader can read Kodare's own views, but not what the terminals show.

The [manual](docs/manual.md#requirements) has the details.

## Install

| System                                                | Download                                                                                                                   | Install                                      |
| ----------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------- |
| Fedora, openSUSE, RHEL 10-like                        | [`kodare-x86_64.rpm`](https://github.com/skoglind/kodare/releases/latest/download/kodare-x86_64.rpm)                       | `sudo dnf install ./kodare-x86_64.rpm`       |
| Ubuntu, Debian, Mint, Pop!\_OS                        | [`kodare-amd64.deb`](https://github.com/skoglind/kodare/releases/latest/download/kodare-amd64.deb)                         | `sudo apt install ./kodare-amd64.deb`        |
| Other Linux, Silverblue, Bazzite                      | [`kodare-x86_64.AppImage`](https://github.com/skoglind/kodare/releases/latest/download/kodare-x86_64.AppImage)             | `chmod +x kodare-x86_64.AppImage` and run it |
| [Windows](docs/manual.md#windows-unsigned)            | [`kodare-windows-x64-setup.exe`](https://github.com/skoglind/kodare/releases/latest/download/kodare-windows-x64-setup.exe) | run it; not signed, so Windows warns         |
| [macOS](docs/manual.md#macos-unsigned), Apple silicon | [`kodare-macos-arm64.dmg`](https://github.com/skoglind/kodare/releases/latest/download/kodare-macos-arm64.dmg)             | drag it to Applications; not signed          |
| [macOS](docs/manual.md#macos-unsigned), Intel         | [`kodare-macos-x86_64.dmg`](https://github.com/skoglind/kodare/releases/latest/download/kodare-macos-x86_64.dmg)           | drag it to Applications; not signed          |

For Linux on ARM64 there are `kodare-aarch64.rpm`, `kodare-arm64.deb` and `kodare-aarch64.AppImage` on the
[release page](https://github.com/skoglind/kodare/releases). The manual shows how to get updates with your system's own from
the [dnf](docs/manual.md#fedora-and-rhel-10-like-the-dnf-repository) or
[apt repository](docs/manual.md#ubuntu-and-debian-the-apt-repository), and how to
[verify a download](docs/manual.md#verify-a-download).

## The first five steps

1. **Open a folder** with _Open folder_: a project you know. Kodare asks whether you trust it; **Trust** starts its two
   terminals.
2. **Set it up** when Kodare asks. That makes a folder `.kodare/` for the tasks, the decisions and the worklog, points Claude
   Code to it, and changes none of your own files.
3. **Log in** to Claude Code in the upper terminal if it asks you to, and talk to it there as you do in any terminal.
4. **Write a task** in the Tasks tab on the left, a line is enough, and ask Claude Code to take the top one.
5. **Look at what it did:** the Git widget in the Widgets tab lists the changed files, and a click shows what changed. Then
   open the task and **Approve** it, or **Send back…** with what is missing. What Claude Code needs you to choose meanwhile
   is in the Decisions tab.

**?** at the end of the project tabs has the keyboard shortcuts, and Ctrl+P finds files, tasks, decisions and, after `>`,
commands.

## Read more

- [The manual](docs/manual.md): every part of Kodare, its settings and its keyboard shortcuts. It describes the code on this
  branch, which can be ahead of the latest release; the [changelog](CHANGELOG.md) says what is not released yet, and
  [kodare.app/manual](https://kodare.app/manual) describes the release.
- [Building and contributing](CONTRIBUTING.md)
- [Security](SECURITY.md) and how releases are signed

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
