# Sourced by the release scripts; macOS runs it with its bash 3.2.

helpers="kodare-decision kodare-task"

# $out/<versioned name> and $out/<stable name>
copy() { # <source> <versioned name> <stable name>
  [ -f "$1" ] || { echo "missing $1 (was it built?)" >&2; exit 1; }
  install -m 644 "$1" "$out/$2"
  install -m 644 "$1" "$out/$3"
  echo "  $2, $3"
}

# The E2E build's switches send Jira's requests, with the user's token, to an address in the environment. The name is
# read from the code, so that a new one there does not leave the check looking for the old.
no_test_switches() { # <the built kodare>
  local name
  name=$(sed -n 's/^pub const ENV_JIRA_BASE: &str = "\(.*\)";$/\1/p' src-tauri/src/test_support.rs)
  [ -n "$name" ] && [ -f "$1" ] || { echo "cannot check $1 for the test switches" >&2; exit 1; }
  if LC_ALL=C grep -aqF "$name" "$1"; then
    echo "$1 is built with the feature test-support: never release it" >&2
    exit 1
  fi
}

# Over every other file in $out.
sums() {
  local sum=sha256sum
  [ "$(uname -s)" != Darwin ] || sum="shasum -a 256"
  (cd "$out" && find . -maxdepth 1 -type f ! -name SHA256SUMS | sed 's|^\./||' | sort | xargs $sum >SHA256SUMS)
  echo "  SHA256SUMS"
}
