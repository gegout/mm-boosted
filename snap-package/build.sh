#!/bin/bash
# Builds the mm-boosted snap from desktop/release/linux-unpacked (made by
# `npx electron-builder --linux dir` in desktop/ after `npm run build-prod`).
# The snap is built by snapcraft in an LXD container and lands in this folder.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
desktop="$here/../desktop"
version="$(node -p "require('$desktop/package.json').version")"
work="$here/work"
rm -rf "$work"
mkdir -p "$work/snap/gui"
cp -a "$desktop/release/linux-unpacked" "$work/app"
sed "s/@VERSION@/$version/" "$here/snap/snapcraft.yaml" > "$work/snap/snapcraft.yaml"
cp "$here/snap/gui/mm-boosted.desktop" "$work/snap/gui/"
cp "$desktop/src/assets/linux/app_icon.png" "$work/snap/gui/mm-boosted.png"
cd "$work"
# With SNAPCRAFT_IN=<container>, the build runs in that Ubuntu 24.04 LXD container (which
# needs snapcraft); otherwise snapcraft makes its own.
if [ -n "${SNAPCRAFT_IN:-}" ]; then
    lxc exec "$SNAPCRAFT_IN" -- rm -rf /root/work
    tar -C "$here" -cf - work | lxc exec "$SNAPCRAFT_IN" -- tar -C /root -xf -
    lxc exec "$SNAPCRAFT_IN" --cwd /root/work -- snapcraft pack --destructive-mode --output /root/work/out.snap
    lxc file pull "$SNAPCRAFT_IN/root/work/out.snap" "$here/mm-boosted_${version}_amd64.snap"
else
    # snapcraft refuses an output outside the folder it builds in
    snapcraft pack --use-lxd --output out.snap
    mv out.snap "$here/mm-boosted_${version}_amd64.snap"
fi
