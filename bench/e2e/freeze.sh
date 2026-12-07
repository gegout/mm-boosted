#!/bin/sh
# Freezes the working tree's built bundle under a variant name, so that a long run keeps the
# build it started with while the working tree goes on changing.
#   sh bench/e2e/freeze.sh <name> [note]
set -e
NAME="$1"
HOME_DIR="${BENCH_HOME:-$HOME/.local/share/mm-boosted-bench}"
REPO="$(cd "$(dirname "$0")/../.." && pwd)"
DEST="$HOME_DIR/wt/$NAME/desktop"
rm -rf "$DEST"
mkdir -p "$DEST"
cp -a "$REPO/desktop/dist" "$DEST/dist"
cp "$REPO/desktop/package.json" "$DEST/"
ln -s "$REPO/desktop/node_modules" "$DEST/node_modules"
SHA="$(git -C "$REPO" rev-parse --short HEAD)$(git -C "$REPO" diff --quiet -- desktop/src || echo '+changes')"
python3 - "$HOME_DIR/variants.json" "$NAME" "$DEST" "$SHA" "${2:-frozen copy of the working tree build}" <<'PY'
import json, sys
path, name, dest, sha, note = sys.argv[1:]
v = json.load(open(path))
v[name] = {"root": dest, "sha": sha, "exeName": "mm-boosted", "note": note}
json.dump(v, open(path, 'w'), indent=1)
print(name, sha)
PY
