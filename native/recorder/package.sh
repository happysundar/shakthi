#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")"
out=${1:-../../dist/recorder}
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
for arch in arm64 x86_64; do
    ARCH=$arch sh build.sh "$tmp/$arch"
done
mkdir -p "$(dirname "$out")"
xcrun lipo -create "$tmp/arm64" "$tmp/x86_64" -output "$tmp/recorder"
codesign --force --sign "${SHAKTHI_SIGNING_ID:--}" --options runtime "$tmp/recorder"
codesign --verify --strict --all-architectures "$tmp/recorder"
xcrun lipo "$tmp/recorder" -verify_arch arm64 x86_64
test "$("$tmp/recorder" version)" = 2
mv "$tmp/recorder" "$out"
