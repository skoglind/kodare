#!/usr/bin/env bash
# Install tests of the release packages (T-INV-23, PLAT-06, STAB-02, AC-M4-14): installs each package kind of one
# architecture in clean containers of the distributions Kodare names, and runs what it installed without a display:
#
#   build/install-test.sh [--only <target>[,<target>...]] [--list] <package dir>
#
#   build/install-test.sh release-assets                # the build job's output (build/release.sh --out)
#   build/install-test.sh --only fedora-45-rpm,arch-appimage release-assets
#   build/install-test.sh --only arch-aur release-assets  # the AUR package kodare-bin, from the .deb
#
# <package dir> holds the packages under build/release.sh's stable names for the machine's architecture
# (kodare-x86_64.rpm, kodare-amd64.deb, kodare-x86_64.AppImage; aarch64 / arm64), or under the versioned names. The
# release workflow runs it on the x86_64 and aarch64 packages after the build job, for a test-* tag too.
#
# Each target (the matrix below) starts a pinned image (by digest: the same image on every run) and:
#   - installs the package as a user would: `dnf install ./kodare.rpm`, `zypper install`, `apt install ./kodare.deb`
#     (the dependencies come from the distribution); the AUR package kodare-bin (kind `aur`, T-INV-83) as an AUR
#     user builds it: its PKGBUILD from build/aur-pkgbuild.sh for the .deb, `makepkg` as a plain user (its .SRCINFO
#     must equal `makepkg --printsrcinfo`), namcap (an error fails), then `pacman -U`; an AppImage is not installed: it runs with
#     `--appimage-extract-and-run` (no FUSE in a container) after the libraries every graphical desktop has (the
#     AppImage leaves them to the host: libGL, X11, fontconfig, ...) are installed;
#   - checks an RPM's and a .deb's declared dependencies (T-INV-25: the D-Bus library and the glibc 2.34 floor);
#   - checks the files: /usr/bin/{kodare,kodare-statusline,kodare-decision,kodare-task}, the desktop file, the icons,
#     the AppStream MetaInfo with this version's <release> (the AppImage: the same in its usr/bin, its desktop file,
#     icon and MetaInfo), and that the package manager lists them;
#   - runs the binaries without a display: `kodare-decision --version` must name the package's version; `kodare
#     statusline` — the app binary's headless mode (piped stdin; it loads GTK, WebKitGTK and every other library the
#     app links, with LD_BIND_NOW=1 every symbol is resolved at start) — and `kodare-statusline` must write the usage
#     snapshot of a statusline input to $XDG_RUNTIME_DIR; `ldd` must find every library of the four binaries.
#     The app has no --version of its own yet (STAB-09); its window is not opened (no display in the container);
#   - an RPM: `rpm -ql kodare` lists the four programs, the desktop file and the icon (AC-M4-14);
#   - removes the package (dnf / zypper / apt / pacman) and checks that the programs, the desktop file, the icons and
#     the MetaInfo went with it (AC-M4-14).
#
# A target is expected to pass or to fail (with the reason: a known gap, kept as a test so the README is changed
# when it starts to pass). The run fails when a result differs from the expectation, also an unexpected pass.
# Prints a summary table at the end. Needs podman or docker (CONTAINER_ENGINE=docker|podman chooses) and network
# access in the containers (the distributions' repositories). To move an image pin:
# `skopeo inspect --raw docker://docker.io/<image>:<tag> | sha256sum` (the multi-architecture index's digest).
set -euo pipefail

# target | package kind | image (pinned by the digest of its multi-architecture index) | expect | reason | setup
# (setup `epel`: EPEL and CRB are enabled before the install, as RHEL-like users add them).
# Arch Linux publishes amd64 only: its targets are skipped on aarch64.
matrix=(
  "fedora-45-rpm|rpm|docker.io/library/fedora:45@sha256:a7d72ba2745b100a3351087472e5ee7b2450af7cf331e7673007e3817612839c|pass|"
  "tumbleweed-rpm|rpm|docker.io/opensuse/tumbleweed:latest@sha256:d498aaf485f4ab9734c6325ce896351aac3eb76f44bad43f4b08999c28a22f77|pass|"
  "tumbleweed-appimage|appimage|docker.io/opensuse/tumbleweed:latest@sha256:d498aaf485f4ab9734c6325ce896351aac3eb76f44bad43f4b08999c28a22f77|pass|"
  "alma-9-rpm|rpm|docker.io/library/almalinux:9@sha256:02df05719ef287ebd0df0a1eedb9172a00bd70703aed7b25660e426b8e0d6047|fail|RHEL 9 has no WebKitGTK 4.1"
  "alma-9-appimage|appimage|docker.io/library/almalinux:9@sha256:02df05719ef287ebd0df0a1eedb9172a00bd70703aed7b25660e426b8e0d6047|fail|glibc 2.34, the AppImage needs 2.35"
  "alma-10-rpm|rpm|docker.io/library/almalinux:10@sha256:ccf217024b3d5e268cc208d1edb384a1edee6359370cf6ea1ecbc42254e57375|fail|RHEL 10 ships no WebKitGTK (EPEL 10 has it)"
  "alma-10-epel-rpm|rpm|docker.io/library/almalinux:10@sha256:ccf217024b3d5e268cc208d1edb384a1edee6359370cf6ea1ecbc42254e57375|pass||epel"
  "alma-10-appimage|appimage|docker.io/library/almalinux:10@sha256:ccf217024b3d5e268cc208d1edb384a1edee6359370cf6ea1ecbc42254e57375|pass|"
  "ubuntu-22.04-deb|deb|docker.io/library/ubuntu:22.04@sha256:b000e69a50ff940390233025e7a337fb8469b509e2334fa4d018ac30f3e18cdb|pass|"
  "ubuntu-24.04-deb|deb|docker.io/library/ubuntu:24.04@sha256:562111b88caa79c71391c0c4d3c2114a7d5c35915c20561fd893cb1e07929e6b|pass|"
  "debian-12-deb|deb|docker.io/library/debian:12@sha256:1d04200c2ece1d4d75a2a6f8e11ebce7d86a2ae28b34bb2c9cbb3ee9f4953e75|pass|"
  "ubuntu-22.04-appimage|appimage|docker.io/library/ubuntu:22.04@sha256:b000e69a50ff940390233025e7a337fb8469b509e2334fa4d018ac30f3e18cdb|pass|"
  "arch-appimage|appimage|docker.io/library/archlinux:latest@sha256:375a401bb3c6376b37f40b6dfa25067db37ec78d0b7af67ae6315f43a0184a9d|pass|"
  "arch-aur|aur|docker.io/library/archlinux:latest@sha256:375a401bb3c6376b37f40b6dfa25067db37ec78d0b7af67ae6315f43a0184a9d|pass|"
)

usage() {
  echo "usage: build/install-test.sh [--only <target>[,<target>...]] [--list] <package dir>" >&2
  exit 2
}

only=""
dir=""
while [ $# -gt 0 ]; do
  case "$1" in
    --only) only=${2:?--only needs a list of targets}; shift ;;
    --list) for m in "${matrix[@]}"; do IFS='|' read -r t k _ e r _ <<<"$m"; printf '%-22s %-9s %s%s\n' "$t" "$k" "$e" "${r:+ ($r)}"; done; exit 0 ;;
    -h | --help) usage ;;
    -*) usage ;;
    *) [ -z "$dir" ] || usage; dir=$1 ;;
  esac
  shift
done
[ -n "$dir" ] && [ -d "$dir" ] || usage
dir=$(realpath "$dir")
repo="$(cd "$(dirname "$0")/.." && pwd)"

engine=${CONTAINER_ENGINE:-}
if [ -z "$engine" ]; then
  if command -v podman >/dev/null; then engine=podman; elif command -v docker >/dev/null; then engine=docker; fi
fi
if [ -z "$engine" ] || ! command -v "$engine" >/dev/null; then
  echo "install-test: neither podman nor docker found" >&2
  exit 1
fi

arch=$(uname -m)
case "$arch" in
  x86_64) debarch=amd64 ;;
  aarch64) debarch=arm64 ;;
  *) echo "install-test: unsupported architecture $arch" >&2; exit 1 ;;
esac

# The package of a kind in $dir: the stable name, else the one versioned name.
package() { # <kind>
  local stable glob found
  case "$1" in
    rpm) stable="kodare-$arch.rpm" glob="kodare-*-1.$arch.rpm" ;;
    deb | aur) stable="kodare-$debarch.deb" glob="kodare_*_$debarch.deb" ;;
    appimage) stable="kodare-$arch.AppImage" glob="kodare_*_$arch.AppImage" ;;
  esac
  if [ -f "$dir/$stable" ]; then echo "$stable"; return; fi
  found=$(cd "$dir" && compgen -G "$glob" || true)
  [ "$(wc -l <<<"$found")" = 1 ] && [ -n "$found" ] || { echo "install-test: no single $glob or $stable in $dir" >&2; return 1; }
  echo "$found"
}

# Runs inside the container, as root: installs, checks and runs. Exits non-zero on the first failure. It is sent to
# the container's bash as text (declare -f below).
# shellcheck disable=SC2329
in_container() { # <kind> <package file, under /pkgs> <version from the file names, or empty> <setup, or empty>
  set -euo pipefail
  local kind=$1 pkg=/pkgs/$2 root="" version=$3 setup=$4 webkit=""
  local bins=(kodare kodare-statusline kodare-decision kodare-task)
  step() { echo "--- $*"; }
  fail() { echo "FAIL: $*" >&2; exit 1; }
  export DEBIAN_FRONTEND=noninteractive
  pm() { # <install|desktop-base> [packages...]
    local what=$1
    shift
    if command -v apt-get >/dev/null; then
      apt-get update -qq
      # The package as `apt install ./kodare.deb` installs it (with its recommends), the desktop base without.
      if [ "$what" = install ]; then apt-get install -y -q "$@"; else apt-get install -y -q --no-install-recommends "$@"; fi
    elif command -v dnf >/dev/null; then
      dnf -y -q install "$@"
    elif command -v zypper >/dev/null; then
      zypper --non-interactive --quiet --no-gpg-checks install --allow-unsigned-rpm "$@"
    elif command -v pacman >/dev/null; then
      # -Syu, not -Sy: Arch does not support partial upgrades (the pinned image is older than the repositories).
      pacman -Syu --noconfirm --needed "$@"
    else
      fail "no package manager for $what"
    fi
  }

  # shellcheck source=/dev/null
  . /etc/os-release
  echo "=== $PRETTY_NAME ($(uname -m)), glibc $(ldd --version 2>/dev/null | sed -nE '1s/.* ([0-9]+\.[0-9]+)$/\1/p'), $kind $(basename "$pkg")"
  if [ "$setup" = epel ]; then
    step "EPEL and CRB"
    dnf -y -q install epel-release
    dnf config-manager --set-enabled crb
  fi

  case "$kind" in
    rpm | deb)
      # The declared dependencies (T-INV-25, PLAT-15): the D-Bus library by its soname (each distribution names the
      # package differently) and the glibc floor of the binaries, so a too-old system refuses the package instead of
      # installing one that does not start.
      step "dependencies of $(basename "$pkg")"
      local deps need
      if [ "$kind" = rpm ]; then
        deps=$(rpm -qpR "$pkg")
        for need in 'libdbus-1.so.3()(64bit)' 'libc.so.6(GLIBC_2.34)(64bit)'; do
          grep -qxF "$need" <<<"$deps" || fail "the RPM does not require $need: $(paste -sd ' ' <<<"$deps")"
        done
      else
        deps=$(dpkg-deb -f "$pkg" Depends)
        for need in 'libdbus-1-3' 'libc6 (>= 2.34)'; do
          grep -qF "$need" < <(tr ',' '\n' <<<"$deps" | sed -E 's/^ +//') ||
            fail "the .deb does not depend on $need: $deps"
        done
      fi
      echo "$deps" | paste -sd ' '
      step "install $(basename "$pkg") with its dependencies"
      # A local file: rpm-based tools do not check its signature by default; zypper does (--no-gpg-checks above).
      pm install "$pkg"
      if [ "$kind" = rpm ]; then
        version=$(rpm -q --qf '%{VERSION}' kodare)
        webkit=$(rpm -q --whatprovides 'libwebkit2gtk-4.1.so.0()(64bit)' 'libwebkit2gtk-4.1.so.0()' 2>/dev/null | grep -v 'no package' | head -1 || true)
        rpm -V kodare || fail "rpm -V kodare"
      else
        version=$(dpkg-query -W -f '${Version}' kodare)
        webkit=$(dpkg-query -W -f '${Package} ${Version}' libwebkit2gtk-4.1-0 2>/dev/null || true)
      fi
      echo "installed: kodare $version; WebKitGTK: ${webkit:-?}"
      ;;
    aur)
      # The AUR package kodare-bin (T-INV-83, PLAT-10): build/aur-pkgbuild.sh (mounted at /aur-pkgbuild.sh) writes
      # its PKGBUILD for this .deb, makepkg builds it as a plain user (it refuses root) from the .deb under the
      # source's local name (no download), and pacman installs it with its depends from Arch's repositories.
      step "PKGBUILD and .SRCINFO for $(basename "$pkg")"
      pm install fakeroot namcap diffutils
      [ -n "$version" ] || version=$(bsdtar -xOf "$pkg" 'control.tar.*' | bsdtar -xOf - ./control | sed -n 's/^Version: //p')
      useradd -m builder
      install -d -o builder /build
      # SHA256SUMS as the release has it; the arm64 line repeats this file's sum (only x86_64 is built here).
      local sum
      sum=$(sha256sum "$pkg" | cut -d' ' -f1)
      printf '%s  kodare_%s_amd64.deb\n%s  kodare_%s_arm64.deb\n' "$sum" "$version" "$sum" "$version" >/build/SHA256SUMS
      bash /aur-pkgbuild.sh "$version" /build/SHA256SUMS /build || fail "build/aur-pkgbuild.sh"
      install -m 644 "$pkg" "/build/kodare-bin-$version-amd64.deb"
      chown -R builder /build
      (cd /build && runuser -u builder -- makepkg --printsrcinfo) | diff -u /build/.SRCINFO - ||
        fail ".SRCINFO differs from makepkg --printsrcinfo"
      step "makepkg"
      (cd /build && runuser -u builder -- makepkg --nodeps --noconfirm) || fail "makepkg"
      local built lint
      built=$(compgen -G "/build/kodare-bin-$version-1-*.pkg.tar.zst" | head -1) || fail "makepkg wrote no package"
      step "pacman -U $(basename "$built")"
      pacman -U --noconfirm "$built" || fail "pacman -U"
      # After the install, so namcap sees the depends' libraries. Its warnings are printed (curl, which only
      # Anthropic's installer runs, is one it cannot see); an error fails.
      step "namcap"
      lint=$(namcap /build/PKGBUILD "$built" 2>&1) || fail "namcap: $lint"
      echo "$lint"
      ! grep -q ' E: ' <<<"$lint" || fail "namcap: $(grep -m1 ' E: ' <<<"$lint")"
      version=$(pacman -Q kodare-bin | sed -E 's/^kodare-bin (.*)-[0-9]+$/\1/')
      webkit=$(pacman -Q webkit2gtk-4.1)
      # The WebKit sandbox (D-248) needs bwrap and xdg-dbus-proxy: Arch's webkit2gtk-4.1 brings both, which is why
      # the PKGBUILD names neither.
      [ -x /usr/bin/bwrap ] && [ -x /usr/bin/xdg-dbus-proxy ] || fail "webkit2gtk-4.1 brought no bwrap / xdg-dbus-proxy"
      echo "installed: kodare-bin $version; WebKitGTK: $webkit"
      ;;
    appimage)
      step "the libraries a graphical desktop has (the AppImage bundles the rest), bash for AppRun"
      if command -v apt-get >/dev/null; then
        pm desktop-base bash libgl1 libegl1 libx11-6 libx11-xcb1 libxcb1 libfontconfig1 libfreetype6 libharfbuzz0b \
          libexpat1 libdrm2 libgbm1 libwayland-client0 libwayland-egl1 libxkbcommon0 libfribidi0 libgpg-error0 libcom-err2 \
          fonts-dejavu-core
      elif command -v dnf >/dev/null; then
        pm desktop-base bash findutils libglvnd-egl libglvnd-glx mesa-libgbm libX11 libX11-xcb libxcb fontconfig freetype \
          harfbuzz expat libdrm libwayland-client libwayland-egl libxkbcommon fribidi libgpg-error libcom_err \
          dejavu-sans-fonts
      elif command -v zypper >/dev/null; then
        pm desktop-base bash findutils libglvnd libgbm1 libX11-6 libX11-xcb1 libxcb1 fontconfig libfreetype6 \
          libharfbuzz0 libexpat1 libdrm2 libwayland-client0 libwayland-egl1 libxkbcommon0 libfribidi0 libgpg-error0 libcom_err2 \
          dejavu-fonts
      elif command -v pacman >/dev/null; then
        pm desktop-base bash libglvnd mesa libx11 libxcb fontconfig freetype2 harfbuzz expat libdrm wayland \
          libxkbcommon fribidi libgpg-error e2fsprogs \
          ttf-dejavu
      fi
      install -m 755 "$pkg" /opt/kodare.AppImage
      step "extract (the AppImage's own runtime, no FUSE)"
      (cd /opt && ./kodare.AppImage --appimage-extract >/dev/null) || fail "--appimage-extract"
      root=/opt/squashfs-root
      ;;
  esac

  step "files"
  local b
  for b in "${bins[@]}"; do [ -x "$root/usr/bin/$b" ] || fail "no executable $root/usr/bin/$b"; done
  if [ "$kind" = appimage ]; then
    local desktop
    desktop=$(find "$root" -maxdepth 1 -name '*.desktop' | head -1)
    [ -n "$desktop" ] || fail "no desktop file at the AppImage's root"
    grep -qx 'Exec=kodare %F' "$desktop" || fail "$desktop: Exec is not 'kodare %F'"
    grep -qx 'Icon=kodare' "$desktop" || fail "$desktop: Icon is not kodare"
    grep -qx 'StartupWMClass=app.kodare.Kodare' "$desktop" || fail "$desktop: StartupWMClass is not the app id"
    [ -s "$root/kodare.png" ] && [ -e "$root/.DirIcon" ] || fail "no kodare.png / .DirIcon at the AppImage's root"
    [ -s "$root/usr/share/icons/hicolor/128x128/apps/kodare.png" ] || fail "no hicolor 128x128 icon in the AppImage"
  else
    # Named after the app id (TASK-000125: build/release.sh renames the bundler's Kodare.desktop), and only that one.
    local desktop=/usr/share/applications/app.kodare.Kodare.desktop size
    [ ! -e /usr/share/applications/Kodare.desktop ] || fail "the bundler's Kodare.desktop is installed too"
    [ -f "$desktop" ] || fail "no $desktop"
    grep -qx 'Exec=kodare %F' "$desktop" || fail "$desktop: Exec is not 'kodare %F'"
    grep -qx 'Icon=kodare' "$desktop" || fail "$desktop: Icon is not kodare"
    grep -qx 'StartupWMClass=app.kodare.Kodare' "$desktop" || fail "$desktop: StartupWMClass is not the app id"
    grep -qx 'Exec=kodare --decisions' "$desktop" || fail "$desktop: no Decision Inbox action"
    grep -qx 'Exec=kodare --tasks' "$desktop" || fail "$desktop: no Tasks action"
    for size in 32x32 64x64 128x128 256x256@2 512x512; do
      [ -s "/usr/share/icons/hicolor/$size/apps/kodare.png" ] || fail "no $size icon"
    done
    # The man pages of the four commands (TASK-000095). The AUR package: makepkg gzips them, and the Arch image's
    # pacman.conf has `NoExtract = usr/share/man/*` (pacman leaves them out of a slim container), so its file list is
    # checked instead of the disk.
    for f in "${bins[@]}"; do
      if [ "$kind" = aur ]; then
        pacman -Qlq kodare-bin | grep -qE "^/usr/share/man/man1/$f\.1(\.gz)?\$" ||
          fail "kodare-bin lists no man page /usr/share/man/man1/$f.1[.gz]"
      else
        [ -s "/usr/share/man/man1/$f.1" ] || fail "no man page /usr/share/man/man1/$f.1"
      fi
    done
    if [ "$kind" = rpm ]; then
      rpm -qf /usr/bin/kodare-decision | grep -q '^kodare-' || fail "rpm does not own /usr/bin/kodare-decision"
      [ -s /usr/share/licenses/kodare/LICENSE ] || fail "no /usr/share/licenses/kodare/LICENSE"
      # `rpm -ql kodare` lists the four programs, the desktop file and the icon (AC-M4-14, the packaged CLIs).
      local listed f
      listed=$(rpm -ql kodare)
      for f in "${bins[@]/#//usr/bin/}" "$desktop" /usr/share/icons/hicolor/128x128/apps/kodare.png; do
        grep -qxF "$f" <<<"$listed" || fail "rpm -ql kodare does not list $f"
      done
    elif [ "$kind" = aur ]; then
      pacman -Qo /usr/bin/kodare-decision | grep -q ' kodare-bin ' || fail "pacman does not own /usr/bin/kodare-decision"
      [ -s /usr/share/licenses/kodare-bin/LICENSE ] || fail "no /usr/share/licenses/kodare-bin/LICENSE"
    else
      dpkg -S /usr/bin/kodare-decision | grep -q '^kodare:' || fail "dpkg does not own /usr/bin/kodare-decision"
    fi
  fi
  # The AppStream MetaInfo (T-PUB-07g, PLAT-07), the same file in every kind (the AUR package unpacks the .deb's).
  local metainfo="$root/usr/share/metainfo/app.kodare.Kodare.metainfo.xml"
  [ -s "$metainfo" ] || fail "no $metainfo"
  grep -q "<release version=\"$version\"" "$metainfo" 2>/dev/null || [ -z "$version" ] ||
    fail "$metainfo has no <release> for $version"
  echo "ok: ${bins[*]}, the desktop file, the icons, the MetaInfo"

  step "libraries (ldd)"
  local libpath="" missing
  [ "$kind" = appimage ] && libpath="$root/usr/lib"
  for b in "${bins[@]}"; do
    missing=$(LD_LIBRARY_PATH=$libpath ldd "$root/usr/bin/$b" 2>&1 | grep -E 'not found|not a dynamic' || true)
    [ -z "$missing" ] || fail "$b: $missing"
  done
  echo "ok: every library found"

  step "run without a display"
  local out
  out=$("$root/usr/bin/kodare-decision" --version) || fail "kodare-decision --version"
  echo "$out"
  [ -n "$version" ] || version=$(sed -nE 's/^kodare-decision ([0-9]+\.[0-9]+\.[0-9]+)$/\1/p' <<<"$out")
  [ "$out" = "kodare-decision $version" ] || fail "kodare-decision --version says '$out', the package is $version"
  "$root/usr/bin/kodare-decision" --help >/dev/null || fail "kodare-decision --help"

  # The statusline input Claude Code pipes; its rate limits become a snapshot in $XDG_RUNTIME_DIR/kodare.
  local input='{"session_id":"install-test","rate_limits":{"five_hour":{"used_percentage":12,"resets_at":1999999999}}}'
  local run name
  for name in kodare-statusline "kodare statusline"; do
    export XDG_RUNTIME_DIR
    XDG_RUNTIME_DIR=$(mktemp -d)
    if [ "$kind" = appimage ] && [ "$name" = "kodare statusline" ]; then
      # Through the AppImage's runtime and AppRun (its GTK environment), as a user starts it, without FUSE.
      run=(/opt/kodare.AppImage --appimage-extract-and-run statusline)
    elif [ "$name" = kodare-statusline ]; then
      run=("$root/usr/bin/kodare-statusline")
    else
      run=("$root/usr/bin/kodare" statusline)
    fi
    printf '%s' "$input" | LD_BIND_NOW=1 "${run[@]}" || fail "$name exited with $?"
    grep -q '"install-test"' "$XDG_RUNTIME_DIR/kodare/claude-usage.json" 2>/dev/null ||
      fail "$name wrote no usage snapshot"
    echo "ok: $name (${run[*]})"
  done

  # Removing the package takes its files with it (AC-M4-14: `dnf remove kodare`): the programs, the desktop file, the
  # icons and the MetaInfo. An AppImage was never installed.
  if [ "$kind" != appimage ]; then
    step "remove"
    if [ "$kind" = aur ]; then
      pacman -R --noconfirm kodare-bin
    elif command -v apt-get >/dev/null; then
      apt-get remove -y -q kodare
    elif command -v dnf >/dev/null; then
      dnf -y -q remove kodare
    else
      zypper --non-interactive --quiet remove kodare
    fi
    for f in "${bins[@]/#//usr/bin/}" /usr/share/applications/app.kodare.Kodare.desktop \
      /usr/share/icons/hicolor/128x128/apps/kodare.png /usr/share/metainfo/app.kodare.Kodare.metainfo.xml; do
      [ ! -e "$f" ] || fail "$f is still there after the package was removed"
    done
    echo "ok: removed with its programs, desktop file, icons and MetaInfo"
  fi
  echo "PASS"
}

# The packages' version, from a versioned file name (the stable names have none).
version=$(cd "$dir" && for g in "kodare-*-1.$arch.rpm" "kodare_*_$debarch.deb" "kodare_*_$arch.AppImage"; do compgen -G "$g"; done |
  sed -nE 's/^kodare[-_]([0-9]+\.[0-9]+\.[0-9]+)[-_].*/\1/p' | sort -u || true)
[ "$(wc -l <<<"$version")" -le 1 ] || { echo "install-test: more than one version in $dir: $version" >&2; exit 1; }

results=()
status=0
any=0
for m in "${matrix[@]}"; do
  IFS='|' read -r target kind image expect reason setup <<<"$m"
  if [ -n "$only" ] && ! grep -qx "$target" < <(tr ',' '\n' <<<"$only"); then continue; fi
  any=1
  if [[ "$target" == arch-* ]] && [ "$arch" != x86_64 ]; then
    results+=("$target|$kind|$expect|skipped|no $arch image")
    continue
  fi
  file=$(package "$kind") || { status=1; results+=("$target|$kind|$expect|error|no package"); continue; }
  [ -n "${GITHUB_ACTIONS:-}" ] && echo "::group::$target ($file)"
  echo "##### $target: $file in ${image%@*}"
  log=$(mktemp)
  mounts=(-v "$dir:/pkgs:ro")
  [ "$kind" = aur ] && mounts+=(-v "$repo/build/aur-pkgbuild.sh:/aur-pkgbuild.sh:ro")
  set +e
  {
    declare -f in_container
    printf 'in_container %q %q %q %q\n' "$kind" "$file" "$version" "$setup"
  } | "$engine" run --rm -i --security-opt label=disable "${mounts[@]}" "$image" bash -s 2>&1 | tee "$log"
  rc=${PIPESTATUS[1]}
  set -e
  [ -n "${GITHUB_ACTIONS:-}" ] && echo "::endgroup::"
  if [ "$rc" = 0 ]; then result=pass note=""; else result=fail note=$({ grep -m1 -E '^FAIL: |nothing provides|not installable|[Nn]o such|E: ' "$log" || grep -m1 -iE 'problem|error' "$log" || true; } | sed -E 's/^ *(- )?//' | cut -c1-120); fi
  rm -f "$log"
  [ "$result" = "$expect" ] || status=1
  results+=("$target|$kind|$expect|$result|${note:-$reason}")
done
[ "$any" = 1 ] || { echo "install-test: no target matches --only $only" >&2; exit 2; }

echo
printf '%-22s %-9s %-7s %-8s %s\n' TARGET KIND EXPECT RESULT NOTE
for r in "${results[@]}"; do
  IFS='|' read -r target kind expect result note <<<"$r"
  mark=""
  [ "$result" = "$expect" ] || [ "$result" = skipped ] || mark=" <-- differs from the expectation"
  printf '%-22s %-9s %-7s %-8s %s%s\n' "$target" "$kind" "$expect" "$result" "$note" "$mark"
done
exit "$status"
