#!/usr/bin/env bash
# Everything that is checked before a push, once and side by side, on Linux:
#
#   build/checks.sh          about 5 minutes after an ordinary change, with the builds
#
# Says how long each part took. The output of each is in .kodare/build/checks/<part>.log; of one that fails its last lines
# are shown. For a change on the way run only its own tests (CONTRIBUTING.md).
set -uo pipefail
cd "$(dirname "$0")/.."
logs=$PWD/.kodare/build/checks
mkdir -p "$logs"
rm -f "$logs"/*.log "$logs"/*.exit
# Inside one of Kodare's terminals these name the user's own Kodare.
for name in $(compgen -e KODARE_ | grep -v '^KODARE_TEST_MAY_SKIP$'); do unset "$name"; done

part() {
  local name=$1 start=$SECONDS status=0
  shift
  "$@" >"$logs/$name.log" 2>&1 || status=$?
  echo "$status" >"$logs/$name.exit"
  printf '%-10s %4d s  %s\n' "$name" $((SECONDS - start)) "$([ $status = 0 ] && echo ok || echo "FAILED ($status)")"
}
rust() (cd src-tauri && "$@")

part types npm run -s typecheck &
part lint npm run -s lint &
part format npm run -s format:check &
part page npx vitest run --maxWorkers=6 &
part rustfmt rust cargo fmt --all --check &
part rust rust cargo test --workspace --no-fail-fast &
# Waits for the tests' build, then runs beside the tests.
part clippy rust cargo clippy --workspace --all-targets -- -D warnings &
part app npm run -s e2e &
part npm-audit npm audit --omit=dev --audit-level=moderate &
part rust-audit rust cargo audit &
wait

failed=$(grep -Lx 0 "$logs"/*.exit)
for exit in $failed; do
  log=${exit%.exit}.log
  echo "--- ${log#"$PWD/"}"
  # What a test runner names as failed, then the end.
  grep -aE '^error|FAILED|panicked at|✖|^ FAIL ' "$log" | sort -u | head -20
  tail -n 15 "$log"
done
echo "all: $SECONDS s"
[ -z "$failed" ]
