#!/usr/bin/env bash
#
# commit-task.sh — atomic per-task (or per-wave) commit for spec execution.
#
# Invoked by the "Commit on task completion" hook (see commit-task.hook.json)
# at a wave boundary: after a batch of parallel tasks has all reached
# `completed`. It stages only source, test, migration and spec files — never a
# blind `git add -A` — so unrelated untracked trees (.agents/, docs/) and any
# other in-flight work are left out of the commit.
#
# Usage: commit-task.sh "<conventional-commit message>"
# Exits 0 and prints "nothing to commit" when the tree has no staged changes,
# so a no-op wave never creates an empty commit or fails the hook.

set -euo pipefail

msg="${1:-}"
if [[ -z "$msg" ]]; then
  echo "commit-task.sh: a commit message is required" >&2
  exit 2
fi

repo_root="$(git rev-parse --show-toplevel)"
cd "$repo_root"

# Stage only the trees a spec task is allowed to touch. Extend this list if the
# feature legitimately adds files elsewhere.
paths=(
  src
  migrations
  e2e
  tailwind.config.ts
  server.ts
  src/worker.ts
  wrangler.jsonc
  .kiro/specs
)

for p in "${paths[@]}"; do
  [[ -e "$p" ]] && git add -- "$p"
done

if git diff --cached --quiet; then
  echo "commit-task.sh: nothing to commit"
  exit 0
fi

git commit -m "$msg" >/dev/null
echo "commit-task.sh: committed — $(git rev-parse --short HEAD) $msg"
