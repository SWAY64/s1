#!/bin/bash
# Tests how deploy/install.sh works out "the release that is live now", in
# every state the server's shortcut can be in, including the broken ones.
# It runs only the opening part of install.sh (up to its first status line),
# against temporary folders. Run by the release builder.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
T="$(mktemp -d)"; trap 'rm -rf "$T"' EXIT

# The opening part of install.sh, plus a line that reports what it decided.
mkdir -p "$T/new/deploy" "$T/old/deploy"
echo "new-release" > "$T/new/VERSION"; echo "old-release" > "$T/old/VERSION"
awk '{print} /^echo "== Installing/{exit}' "$ROOT/deploy/install.sh" > "$T/new/deploy/install.sh"
grep -q '^echo "== Installing' "$T/new/deploy/install.sh" || { echo "test setup: could not find the first status line in install.sh"; exit 1; }
echo 'echo "PREV=[$PREV]"' >> "$T/new/deploy/install.sh"

fail=0
check() { # name, expected PREV
  local out; out="$(S1_CURRENT_LINK="$T/current" bash "$T/new/deploy/install.sh" 2>&1)" || { echo "✗ $1: script stopped: $out"; fail=1; return; }
  if echo "$out" | grep -qx "PREV=\[$2\]"; then echo "✓ $1"; else echo "✗ $1: expected PREV=[$2], got: $out"; fail=1; fi
}

rm -rf "$T/current";                                   check "no shortcut yet (first install)" ""
ln -s "$T/old" "$T/current";                           check "shortcut to an earlier release" "$(cd "$T/old" && pwd -P)"
rm "$T/current"; ln -s "$T/new" "$T/current";          check "shortcut already at this release" ""
rm "$T/current"; ln -s "$T/missing" "$T/current";      check "shortcut to a folder that is gone" ""
rm "$T/current"; ln -s "$T/current" "$T/current";      check "shortcut pointing at itself (loop)" ""

# Replacing a looping shortcut must work too.
ln -sfn "$T/new" "$T/current"
[ "$(cd "$T/current" && pwd -P)" = "$(cd "$T/new" && pwd -P)" ] && echo "✓ a looping shortcut can be replaced" || { echo "✗ could not replace a looping shortcut"; fail=1; }
exit $fail
