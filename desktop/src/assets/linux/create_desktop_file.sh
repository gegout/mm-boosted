#!/bin/sh
set -e

WORKING_DIR=$(pwd)
THIS_PATH=$(readlink -f "$0")
cd "$(dirname "$THIS_PATH")"
FULL_PATH=$(pwd)
cd "$WORKING_DIR"

cat <<EOS > mm-boosted.desktop
[Desktop Entry]
Name=mm-boosted
Comment=mm-boosted, a lighter Mattermost desktop client
Exec="${FULL_PATH}/mm-boosted" %U
Terminal=false
Type=Application
MimeType=x-scheme-handler/mm-boosted
Icon="${FULL_PATH}/app_icon.png"
Categories=Network;InstantMessaging;
StartupWMClass=mm-boosted
EOS

chmod +x mm-boosted.desktop
