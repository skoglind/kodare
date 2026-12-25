#!/usr/bin/env bash
# Type-checks and lints the Rust workspace, tests included, for Windows and macOS on an x86_64 Linux machine:
#
#   build/cross-check.sh [<folder>]
#
# The code behind `#[cfg(windows)]` and `#[cfg(target_os = "macos")]` is otherwise compiled only by their workflows. A
# distribution's Rust has no standard library for them, so the official toolchain of rust-toolchain.toml is downloaded
# into <folder> (about 3 GB with the crates and the build; default: a new one in .kodare/build/, removed at the end; one
# you name is kept and used again). Nothing is installed and ~/.cargo is not used.
#
# Nothing is linked or run. C code is not compiled either: a stand-in writes empty files where build scripts expect the
# C compiler's, the archiver's and the resource compiler's. So this says nothing about linking, the crates' C parts or
# whether the tests pass there.
set -euo pipefail
[ "$(uname -sm)" = "Linux x86_64" ] || { echo "cross-check: for x86_64 Linux" >&2; exit 2; }

root=$(cd "$(dirname "$0")/.." && pwd)
targets="x86_64-pc-windows-msvc x86_64-apple-darwin"
host=x86_64-unknown-linux-gnu
version=$(sed -n 's/^channel = "\(.*\)"$/\1/p' "$root/rust-toolchain.toml")
if [ $# -gt 0 ]; then
  mkdir -p "$1"
  dir=$(cd "$1" && pwd)
else
  mkdir -p "$root/.kodare/build"
  dir=$(mktemp -d "$root/.kodare/build/cross-check.XXXXXX")
  trap 'rm -rf "$dir"' EXIT
fi

rust=$dir/rust-$version
if [ ! -d "$rust" ]; then
  rm -rf "$dir/unpack" "$rust.part"
  mkdir -p "$dir/unpack" "$rust.part"
  for name in rustc cargo clippy rust-std $(printf 'rust-std:%s ' $targets); do
    target=${name#*:}
    [ "$target" != "$name" ] || target=$host
    package=${name%%:*}-$version-$target
    echo "$package"
    (
      cd "$dir/unpack"
      curl -fsSO "https://static.rust-lang.org/dist/$package.tar.xz"
      curl -fsSO "https://static.rust-lang.org/dist/$package.tar.xz.sha256"
      sha256sum --quiet -c "$package.tar.xz.sha256"
      tar -xJf "$package.tar.xz"
      for component in "$package"/*/; do
        [ ! -f "$component/manifest.in" ] || cp -a "$component." "$rust.part/"
      done
    )
  done
  rm -rf "$dir/unpack"
  mv "$rust.part" "$rust"
fi

mkdir -p "$dir/bin"
cat >"$dir/bin/stand-in" <<'STANDIN'
#!/usr/bin/env bash
# Creates the file a C compiler, an archiver or llvm-rc is asked for; asked to preprocess, says it
# is clang.
out=
while [ $# -gt 0 ]; do
  case $1 in
    -E) echo clang; exit 0 ;;
    -[oO][uU][tT]:* | /[oO][uU][tT]:*) out=${1:5} ;;
    -Fo* | /Fo*) out=${1:3} ;;
    -o | /fo) shift; out=$1 ;;
    *.a | *.lib) out=${out:-$1} ;;
  esac
  shift
done
[ -z "$out" ] || : >"$out"
STANDIN
chmod +x "$dir/bin/stand-in"
ln -sf stand-in "$dir/bin/llvm-rc"

export PATH="$rust/bin:$dir/bin:$PATH" RUSTC="$rust/bin/rustc" CARGO_HOME="$dir/cargo" CARGO_TARGET_DIR="$dir/target"
export CARGO_INCREMENTAL=0 CARGO_PROFILE_DEV_DEBUG=0
cd "$root/src-tauri"
failed=
for target in $targets; do
  for tool in CC CXX AR; do export "${tool}_${target//-/_}=$dir/bin/stand-in"; done
  cargo clippy --locked --workspace --all-targets --keep-going -j 4 --target "$target" -- -D warnings ||
    failed="$failed $target"
done
[ -z "$failed" ] || { echo "cross-check: failed for$failed" >&2; exit 1; }
echo "cross-check: passed for $targets"
