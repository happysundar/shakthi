#!/bin/bash
# Test only a disposable installation and a small disk image.
set -euo pipefail
cd "$(dirname "$0")/../.."
work=$(mktemp -d)
mounted=false
cleanup() {
    if $mounted; then hdiutil detach "$work/disk" || return; fi
    rm -rf "$work"
}
trap cleanup EXIT
export HOME="$work"
export SHAKTHI_RECORDER_PACKAGE="$PWD/dist/recorder"
node scripts/install-recorder.js
installed="$HOME/Library/Application Support/Shakthi/recorder"
test "$("$installed" version)" = 2
echo broken > "$work/bad"
if SHAKTHI_RECORDER_PACKAGE="$work/bad" node scripts/install-recorder.js 2>"$work/error"; then exit 1; fi
cmp "$installed" dist/recorder
mkdir "$work/disk"
hdiutil create -size 128m -fs HFS+ -volname ShakthiTest "$work/test.dmg" >/dev/null
hdiutil attach -nobrowse -mountpoint "$work/disk" "$work/test.dmg" >/dev/null
mounted=true
cp "$1" "$work/disk/a.mp4.partial.mp4"
if "$installed" recover "$work/disk/a.mp4" 2>"$work/error"; then exit 1; fi
grep 'Free space' "$work/error"
cmp "$1" "$work/disk/a.mp4.partial.mp4"
