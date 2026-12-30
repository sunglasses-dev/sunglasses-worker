#!/bin/bash
# Runs kit_step.sh on a runner for the two commits named in run.txt and leaves the receipt in kit-out/.
set -euo pipefail
cd "$(dirname "$0")/../.."
OLD=$(sed -n 's/^OLD=//p' tools/kit_step/run.txt); NEW=$(sed -n 's/^NEW=//p' tools/kit_step/run.txt)
for s in "$OLD" "$NEW"; do
  [[ "$s" =~ ^[0-9a-f]{40}$ ]] || { echo "run.txt must name two full commit ids"; exit 2; }
  git cat-file -e "$s^{commit}" || { echo "not fetched: $s"; exit 2; }
done
mkdir -p kit-out
W=$(mktemp -d)
cp tools/kit_step/*.py tools/kit_step/*.mjs tools/kit_step/kit_step.sh "$W/"
mkdir "$W/worker_memory_bar_files" "$W/receipts"
for f in tools/kit_step/worker_memory_bar_files/*.sample; do b=$(basename "$f" .sample); cp "$f" "$W/worker_memory_bar_files/$b"; done
git show "$NEW:README.md" > kit-out/worker_README.md
curl -fsS -m 60 https://raw.githubusercontent.com/sunglasses-dev/sunglasses/main/README.md -o kit-out/scanner_README.md
rc=3
for try in 1 2 3; do
  set +e
  KIT_README="$PWD/kit-out/worker_README.md" KIT_README95="$PWD/kit-out/scanner_README.md" WORKER_NODE_MODULES="$PWD/node_modules" \
    bash "$W/kit_step.sh" "$PWD" "$OLD" "$NEW" 2>&1 | tee "kit-out/kit_step_try$try.log"
  rc=${PIPESTATUS[0]}
  set -e
  [ "$rc" = 3 ] || break
  sleep 60
done
cp "$W"/receipts/* kit-out/ 2>/dev/null || true
cp /tmp/time_row_*.log kit-out/ 2>/dev/null || true     # the local server's own log: a request that fails is explained only there
echo "kit step exit $rc (0 pass, 1 red, 2 could not run, 3 the machine was never quiet)"
exit "$rc"
