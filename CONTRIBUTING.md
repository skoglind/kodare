# Contributing to Kodare

Thank you for your interest in Kodare.

## Issues

Bug reports and feature requests are welcome in the [issue tracker](https://github.com/skoglind/kodare/issues). For a
bug, please include:

- the Kodare version — shown at the far right of the statusbar and in About Kodare;
- your distribution and desktop (for example Fedora 44, KDE Plasma on Wayland) and how you installed Kodare (RPM,
  .deb, AppImage, built from source);
- the steps that show the problem, what you expected and what happened;
- if it helps, the text from About Kodare › _Copy diagnostics…_ (you see exactly what it contains before you copy
  it).

Security problems: please do not open an issue — see [SECURITY.md](SECURITY.md).

## Pull requests

Pull requests are welcome, but please open an issue first for anything larger than a small fix, so that we can agree
on the approach before you spend time on it.

Build and test as described [below](#build). Before you open a pull request, run
these checks, which CI runs too:

```bash
npm run typecheck && npm run lint && npm run format:check && npm test
cd src-tauri && cargo fmt --all --check && cargo clippy --workspace --all-targets -- -D warnings && cargo test --workspace
```

On Linux `build/checks.sh` runs them side by side, with the end-to-end tests and the libraries' known faults (`cargo audit`), and
says how long each part took.

The backend tests need zsh or fish; set `KODARE_TEST_MAY_SKIP=1` to skip what your machine lacks.

Add or update tests for what you change, and keep each pull request focused on one thing. Leave `CHANGELOG.md` to us.

**What happens to it.** This repository gets one commit for each release, made from a private one where the daily work is. So a
pull request that is accepted is carried over there with your name on it, comes out in the next release, and is then **closed**
here: that is a yes, not a no. We tell you when it is carried over.

## Where things are

| Folder                                        | What                                                                                                      |
| --------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| `src/ui/`, `src/widgets/`                     | what is seen: the window, the documents, Settings; the widgets                                            |
| `src/features/`                               | tasks, decisions, Git, GitHub, Jira, Claude, pictures: one folder each, which use no other's files        |
| `src/state/`, `src/text/`                     | the stores and rules behind it, without a view; words and formats used in several places                  |
| `src/ipc/`                                    | the only place that talks to Rust: `src/ipc/commands.ts` and the types of what comes back                 |
| `src/styles/`                                 | colours and sizes are tokens in `src/styles/theme.css`; a sheet for each part                             |
| `src-tauri/src/`                              | the app in Rust: its commands (listed in `src-tauri/src/lib.rs`), Git, files, windows                     |
| `src-tauri/crates/kodare-core/`               | settings, decisions, tasks and safe file access, shared with the command-line programs                    |
| `src-tauri/crates/kodare-terminals/`          | the terminals, Claude Code's hooks and what Kodare writes to it; also the service that keeps them running |
| beside the code, `src-tauri/tests/`, `tests/` | tests of the frontend; of Rust; of rules that hold for all files                                          |
| `e2e/specs/`                                  | tests that drive the built app                                                                            |

A rule that a test in `tests/` holds says in its failure what to do instead: which folder may import which, no program
started past `src-tauri/crates/kodare-core/src/process.rs`.

**Adding a setting,** in this order:

1. `src-tauri/crates/kodare-core/src/settings.rs`: its key and scope in `KEYS`, the field, its default and how it is read;
   tests in `src-tauri/tests/app/settings.rs`.
2. `src/ipc/types/settings.ts`, `src/test/settingsFixtures.ts`, and the generated `src/ipc/contract.sample.ts`:
   `KODARE_UPDATE_CONTRACT=1 cargo test --workspace --test app ipc_contract::` in `src-tauri/`.
3. The control in `src/ui/settings/GeneralSettings.tsx` or `src/ui/settings/ProjectSettings.tsx`, and the table in `docs/manual.md`.

**Adding a line to Claude Code.** Kodare gives it through Claude Code's hooks, and types it only where they cannot:

1. When it is said: `src-tauri/crates/kodare-terminals/src/pty/followers/tell.rs`, driven by `drive.rs` beside it. Its
   tests are beside it.
2. What it says: one line of facts that begins with `Kodare: `. What does not is refused
   (`src-tauri/crates/kodare-terminals/src/session_tell.rs`), and names from the project go in only when they are plain.
3. That it is said: "What Kodare writes to Claude Code by itself" in `SECURITY.md`.

## Build

Kodare is a [Tauri 2](https://tauri.app) application: a Rust backend and a React + TypeScript frontend.

### Prerequisites (Fedora)

```bash
sudo dnf install nodejs npm rust cargo clippy rustfmt webkit2gtk4.1-devel librsvg2-devel \
  webkitgtk6.0 dbus-daemon curl wget file gcc gcc-c++ rpm-build
cargo install tauri-driver --locked   # only needed for end-to-end tests
```

Node.js ≥ 22.23.4 and the Rust version in `rust-toolchain.toml` are required. rustup installs that Rust by itself; a
distribution's is often older, and Cargo then says so.
`webkitgtk6.0` provides `WebKitWebDriver`, used only by the end-to-end tests. On Ubuntu / Debian, install the
equivalent packages (`libwebkit2gtk-4.1-dev`, `librsvg2-dev`, `build-essential`, …) as described in
Tauri's [prerequisites](https://tauri.app/start/prerequisites/#linux).

### Build and run

```bash
npm ci                   # install the frontend dependencies
(cd src-tauri && cargo build --workspace)  # once: the commands `kodare-task` and `kodare-decision` for the terminals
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
cargo test --workspace   # backend unit + integration tests, of every crate
cargo test --workspace --test app settings::   # one file of the integration tests (tests/app/settings.rs)
cargo test --workspace --test timed git::      # one of those that wait by the clock (tests/timed/git.rs)
cargo clippy --workspace --all-targets -- -D warnings
cargo fmt --all --check
```

The backend tests need zsh or fish (`KODARE_TEST_MAY_SKIP=1` skips what the machine lacks).

End-to-end tests run the app with a temporary `HOME` and `XDG_*` directories in the system's temporary
folder (`/tmp/kodare-e2e-tmp-*`) and on a private D-Bus session bus (`dbus-run-session`), so they never touch your
real configuration, shell history or a running Kodare. The app under test is built into `src-tauri/target/e2e/`.
`tauri-driver` is looked up in `~/.cargo/bin` (override with `TAURI_DRIVER=/path`); ports 4444 to 4449 must be free (`E2E_PORT=4544` starts from 4544 instead). `E2E_SKIP_BUILD=1`
reuses the existing e2e build. A full run takes a minute or two: four groups of specs run beside each other, each
with its own ports, display and folders (kept only after a failure). `E2E_SHARDS=1` runs one spec at a time, as
`npm run e2e -- --spec e2e/specs/<name>.e2e.ts` does with the one named.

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

## Licence of contributions

Kodare is licensed under MIT with the Commons Clause ([`LICENSE`](LICENSE)). By submitting a contribution you agree
that it is licensed under the same terms, and that you have the right to submit it.
