#!/usr/bin/env bash
# Commits the paths in the website repository's checkout (the working directory) and pushes them:
#
#   site-push.sh <message> <path>...
#
# Somebody may push at the same time: a refused push is rebased and tried again. The identity goes into the
# checkout's config because the rebase needs a committer too.
set -euo pipefail

message=$1
shift
git add "$@"
if git diff --cached --quiet; then
  echo "The metadata is unchanged"
  exit 0
fi
git config user.name "github-actions[bot]"
git config user.email "41898282+github-actions[bot]@users.noreply.github.com"
git commit --quiet -m "$message"
branch=$(git rev-parse --abbrev-ref HEAD)
for _ in 1 2 3; do
  git push origin "HEAD:$branch" && exit 0
  git pull --rebase origin "$branch"
done
exit 1
