#!/usr/bin/env bash
# Gives a new Git worktree what the main checkout has built, so that only Kodare's own crates are compiled there:
#
#   build/worktree.sh        in the worktree, after merging main
#
# Copies src-tauri/target/debug and node_modules without using disk for what stays the same (reflinks: btrfs, XFS, APFS);
# on another file system it copies nothing and says so. Run it again after a merge that changed Cargo.lock,
# package-lock.json or a build profile. Removing the worktree removes the copies.
set -euo pipefail

here="$(git rev-parse --show-toplevel)"
main="$(dirname "$(git rev-parse --path-format=absolute --git-common-dir)")"
if [ "$here" = "$main" ]; then
  echo "worktree: this is the main checkout, nothing to do" >&2
  exit 1
fi

for dir in src-tauri/target/debug node_modules; do
  [ -d "$main/$dir" ] || continue
  # A link, as made by hand, is replaced; what it points to is left alone.
  if [ -L "$here/$dir" ]; then rm "$here/$dir"; else rm -rf "${here:?}/$dir"; fi
  mkdir -p "$(dirname "$here/$dir")"
  if ! cp -a --reflink=always "$main/$dir" "$here/$dir" 2>/dev/null; then
    rm -rf "${here:?}/$dir"
    echo "worktree: $dir cannot be copied without using disk; build it here" >&2
    continue
  fi
  echo "worktree: $dir copied"
done
