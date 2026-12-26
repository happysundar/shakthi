#!/bin/sh
set -eu
output=${1:-"$(mktemp -d)/shakthi-recorder"}
base=$(cd "$(dirname "$0")" && pwd)
swiftc -target "${ARCH:-$(uname -m)}-apple-macosx15.0" -parse-as-library \
    "$base/Recorder.swift" "$base/Movie.swift" "$base/QuickDraw.swift" "$base/Audio.swift" -Xlinker -sectcreate -Xlinker __TEXT -Xlinker __info_plist -Xlinker "$base/Info.plist" -o "$output"
printf '%s\n' "$output"
