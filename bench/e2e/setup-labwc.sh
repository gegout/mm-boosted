#!/bin/sh
# Unpacks labwc (a wlroots compositor), wlrctl and wtype under $BENCH_HOME/labwc without
# installing anything system-wide. The campaign uses them (BENCH_COMPOSITOR=labwc) because its
# windows must really be minimised, restored and focused: Weston's shell cannot restore a
# minimised window and its headless backend has no keyboard seat.
set -eu
L="${BENCH_HOME:-$HOME/.local/share/mm-boosted-bench}/labwc"
mkdir -p "$L/debs" "$L/root" "$L/cfg"
cd "$L/debs"
apt-get download labwc wlrctl wtype libwlroots-0.19 libsfdo0 libxcb-ewmh2 libseat1 libliftoff0 \
    libdisplay-info3 libxcb-render-util0 libxcb-xinput0 libxcb-composite0 libxcb-icccm4 libxcb-errors0
for d in *.deb; do dpkg-deb -x "$d" "$L/root"; done
cat > "$L/cfg/rc.xml" <<'XML'
<?xml version="1.0"?>
<labwc_config>
  <core><decoration>server</decoration></core>
  <focus><followMouse>no</followMouse></focus>
</labwc_config>
XML
LD_LIBRARY_PATH="$L/root/usr/lib/x86_64-linux-gnu" ldd "$L/root/usr/bin/labwc" | grep "not found" && exit 1
echo "labwc ready in $L"
