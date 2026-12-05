#!/usr/bin/env bash
# Builds Kodare for Windows on a Windows machine and collects the NSIS installer and a zip of the four programs with
# SHA256SUMS (TASK-000132, the Windows study and launch). Runs in Git for Windows' bash (the Windows workflow's shell);
# MSVC target only.
#
#   build/release-windows.sh [--sign] [--skip-build] [--out <dir>]
#
# The version <v> comes from build/version.sh, as for Linux and macOS. Output (default
# <target-dir>/release-assets-windows):
#
#   kodare-<v>-windows-x64-setup.exe   kodare-windows-x64-setup.exe   (NSIS, per user: no administrator)
#   kodare-<v>-windows-x64.zip         kodare-windows-x64.zip         (kodare.exe, kodare-statusline.exe,
#                                                                       kodare-decision.exe, kodare-task.exe)
#
# The C runtime is linked statically (`+crt-static`), so the programs need no Visual C++ Redistributable on a fresh
# Windows; the script fails when one imports vcruntime*/msvcp* (dumpbin /dependents). The Universal CRT
# (ucrtbase, api-ms-win-crt-*) is part of Windows 10 and 11 and may be imported (run 47515357705: C code built by
# dependencies does).
# WebView2: the installer downloads Microsoft's bootstrapper when the runtime is missing (Windows 10; Windows 11 ships
# it). kodare-decision and kodare-task are their own workspace members: built first and bundled as Tauri's
# externalBin, as on macOS.
#
# --sign signs with Authenticode through build/windows-sign.ps1 (KODARE_SIGN chooses the certificate: artifact-signing,
# certificate or rehearse; its header): Tauri runs it for the four programs, the NSIS plug-ins, the uninstaller and the
# installer (bundle.windows.signCommand), and this script for the zip's programs Tauri left unsigned; then every
# program and the installer must pass `signtool verify /pa`. Without --sign the build is unsigned and SmartScreen
# warns about the installer.
set -euo pipefail
repo="$(cd "$(dirname "$0")/.." && pwd)"
cd "$repo"
case "$(uname -s)" in
  MINGW* | MSYS* | CYGWIN*) ;;
  *)
    echo "build/release-windows.sh runs on Windows only (Git for Windows' bash)" >&2
    exit 1
    ;;
esac
target=x86_64-pc-windows-msvc
build=1
sign=0
cargo_target="${CARGO_TARGET_DIR:-$repo/src-tauri/target}"
out=""
while [ $# -gt 0 ]; do
  case "$1" in
    --skip-build) build=0 ;;
    --sign) sign=1 ;;
    --out)
      out=${2:?--out needs a directory}
      shift
      ;;
    *)
      echo "usage: build/release-windows.sh [--sign] [--skip-build] [--out <dir>]" >&2
      exit 2
      ;;
  esac
  shift
done
out="${out:-$cargo_target/release-assets-windows}"
version=$(build/version.sh)
helpers="kodare-decision kodare-task"
release="$cargo_target/$target/release"
# The static C runtime for every crate of the build (Tauri, the helpers).
export RUSTFLAGS="${RUSTFLAGS:-} -C target-feature=+crt-static"
signer="$(cygpath -w "$repo/build/windows-sign.ps1")"
sign_one() { # <file>
  powershell.exe -NoProfile -ExecutionPolicy Bypass -File "$signer" "$(cygpath -w "$1")"
}
# Whether Windows accepts the file's signature (signtool verify /pa, as Tauri checks its sidecars).
signed() { # <file>
  powershell.exe -NoProfile -Command "if ((Get-AuthenticodeSignature -LiteralPath '$(cygpath -w "$1")').Status -eq 'Valid') { exit 0 } else { exit 1 }"
}
if [ "$sign" = 1 ] && [ -z "${KODARE_SIGN:-}" ]; then
  echo "--sign needs KODARE_SIGN (build/windows-sign.ps1: artifact-signing, certificate or rehearse)" >&2
  exit 2
fi

# Fails when a program needs the Visual C++ Redistributable (a fresh Windows has none; the UCRT it has).
check_imports() { # <program.exe>
  local deps
  deps=$(dumpbin.exe //nologo //dependents "$(cygpath -w "$1")" | tr -d '\r' | awk '/\.dll$/ {print tolower($1)}')
  echo "  $(basename "$1"): $(echo "$deps" | tr '\n' ' ')"
  if echo "$deps" | grep -E '^(vcruntime|msvcp)'; then
    echo "$1 needs the Visual C++ Redistributable (above)" >&2
    exit 1
  fi
}

if [ "$build" = 1 ]; then
  echo "Building Kodare $version ($(build/version.sh display)) for $target"
  mkdir -p src-tauri/binaries
  KODARE_VERSION="$version" CARGO_TARGET_DIR="$cargo_target" \
    cargo build --release --locked --manifest-path src-tauri/Cargo.toml --target "$target" -p kodare-decision -p kodare-task
  for h in $helpers; do
    cp "$release/$h.exe" "src-tauri/binaries/$h-$target.exe"
  done
  config="{\"version\":\"$version\",\"bundle\":{\"externalBin\":[\"binaries/kodare-decision\",\"binaries/kodare-task\"]"
  if [ "$sign" = 1 ]; then
    # The script's path with forward slashes (cygpath -m): no backslashes to escape in JSON.
    config="$config,\"windows\":{\"signCommand\":{\"cmd\":\"powershell.exe\",\"args\":[\"-NoProfile\",\"-ExecutionPolicy\",\"Bypass\",\"-File\",\"$(cygpath -m "$signer")\",\"%1\"]}}"
  fi
  config="$config}}"
  KODARE_VERSION="$version" CARGO_TARGET_DIR="$cargo_target" npm run tauri build -- --target "$target" \
    --bundles nsis --config "$config"
fi

# dumpbin comes with the MSVC tools; on a runner it is on the PATH only in a developer shell.
if ! command -v dumpbin.exe >/dev/null 2>&1; then
  vswhere="/c/Program Files (x86)/Microsoft Visual Studio/Installer/vswhere.exe"
  vs=$("$vswhere" -latest -products '*' -property installationPath | tr -d '\r')
  msvc=$(ls -d "$(cygpath -u "$vs")"/VC/Tools/MSVC/*/bin/Hostx64/x64 | tail -1)
  PATH="$msvc:$PATH"
fi
echo "Imports:"
for b in kodare kodare-statusline $helpers; do
  [ -f "$release/$b.exe" ] || {
    echo "missing $release/$b.exe (was it built?)" >&2
    exit 1
  }
  check_imports "$release/$b.exe"
done

setup=$(ls "$release/bundle/nsis/"Kodare_"$version"_*-setup.exe 2>/dev/null | head -1 || true)
[ -n "$setup" ] || {
  echo "missing the installer in $release/bundle/nsis (was it built?)" >&2
  exit 1
}
mkdir -p "$out"
copy() { # <source> <versioned name> <stable name>
  cp "$1" "$out/$2"
  cp "$1" "$out/$3"
  echo "  $2, $3"
}
echo "Release assets of Kodare $version (Windows x64) in $out:"
copy "$setup" "kodare-$version-windows-x64-setup.exe" "kodare-windows-x64-setup.exe"
zipdir="$cargo_target/kodare-windows-x64"
rm -rf "$zipdir" "$cargo_target/kodare-windows-x64.zip"
mkdir -p "$zipdir"
# The helpers as bundled (Tauri signs src-tauri/binaries in place); kodare.exe from the release folder is the unsigned
# one Tauri restores after bundling, so --sign signs what is not signed yet.
cp "$release/kodare.exe" "$release/kodare-statusline.exe" "$zipdir/"
for h in $helpers; do cp "src-tauri/binaries/$h-$target.exe" "$zipdir/$h.exe"; done
if [ "$sign" = 1 ]; then
  echo "Signatures:"
  for b in kodare kodare-statusline $helpers; do
    signed "$zipdir/$b.exe" || sign_one "$zipdir/$b.exe"
  done
  for f in "$setup" "$zipdir"/*.exe; do
    signed "$f" || {
      echo "$f: Windows does not accept its signature" >&2
      exit 1
    }
    echo "  $(basename "$f"): signed"
  done
fi
cp LICENSE "$zipdir/LICENSE.txt"
powershell.exe -NoProfile -Command "Compress-Archive -Path '$(cygpath -w "$zipdir")\\*' -DestinationPath '$(cygpath -w "$cargo_target/kodare-windows-x64.zip")'"
copy "$cargo_target/kodare-windows-x64.zip" "kodare-$version-windows-x64.zip" "kodare-windows-x64.zip"
(cd "$out" && ls | grep -v '^SHA256SUMS$' | sort | xargs sha256sum >SHA256SUMS)
echo "  SHA256SUMS"
