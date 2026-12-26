#!/bin/bash
# Run on an unlocked Mac with one main display, using a Python with av and numpy.
set -euo pipefail
cd "$(dirname "$0")"
work=$(cd "$(mktemp -d)" && pwd -P)
bundle="test.shakthi.run$$"
echo "Test outputs: $work"
cleanup() {
    for app in Signal Rival; do
        pkill -f "^$work/$app.app/Contents/MacOS/$app( --quiet)?$" || true
    done
}
trap cleanup EXIT
sh build.sh "$work/record"
display=$("$work/record" list | awk '/\(0.0, 0.0,/ {print $1; exit}')
test -n "$display"
swiftc fixture.swift -o "$work/fixture"
launch() {
    local app=$1
    shift
    local dir="$work/$app.app/Contents"
    mkdir -p "$dir/MacOS"
    cp "$work/fixture" "$dir/MacOS/$app"
    cat > "$dir/Info.plist" <<PLIST
<plist version="1.0"><dict>
<key>CFBundleIdentifier</key><string>$bundle.$app</string>
<key>CFBundleExecutable</key><string>$app</string>
<key>LSUIElement</key><true/>
</dict></plist>
PLIST
    if [[ $# -eq 0 ]]; then
        open -n "$work/$app.app"
    else
        open -n "$work/$app.app" --args "$@"
    fi
}
record=("$work/record" "$display" "$bundle.Signal" 100 100 320 180)
if [[ ${1:-} == --drift || ${1:-} == --long ]]; then
    launch Signal --quiet
    sleep 2
    durations=(600)
    if [[ $1 == --long ]]; then
        case ${2:-} in
            --hour) durations=(3600) ;;
            --resume) durations=(1800 3600) ;;
            *) durations=(30 600 1800 3600) ;;
        esac
    fi
    for duration in "${durations[@]}"; do
        "${record[@]}" "$duration" "$work/$duration.mp4" &
        pid=$!
        (while ps -p "$pid" -o etime=,%cpu=,rss= >>"$work/$duration.stats"; do sleep 5; done) &
        wait "$pid"
        python3 check.py "$work/$duration.mp4" --fixture --seconds "$duration"
    done
    exit
fi
launch Signal
launch Rival
sleep 2
if "$work/record" "$display" "$bundle.Signal" -1 100 320 180 1 "$work/invalid.mp4"; then
    exit 1
fi
test ! -e "$work/invalid.mp4"
touch "$work/existing.mp4"
if "${record[@]}" 1 "$work/existing.mp4"; then
    exit 1
fi
test ! -s "$work/existing.mp4"
"${record[@]}" 0 "$work/crash.mp4" &
pid=$!
sleep 12
if "$work/record" recover "$work/crash.mp4"; then exit 1; fi
kill -KILL "$pid"
wait "$pid" || true
cp "$work/crash.mp4.partial.mp4" "$work/fixture.partial"
"$work/record" recover "$work/crash.mp4"
python3 check.py "$work/crash.mp4" --fixture
python3 -c 'import av,sys; assert av.open(sys.argv[1]).duration > 2*av.time_base' "$work/crash.mp4"
"${record[@]}" 6 "$work/crop.mp4"
"${record[@]}" 0 "$work/stop.mp4" &
pid=$!
sleep 2
kill -INT "$pid"
wait "$pid"
"${record[@]}" 0 "$work/cancel.mp4" &
pid=$!
sleep 2
kill -TERM "$pid"
wait "$pid"
"$work/record" --silent "$display" "$bundle.Signal" 100 100 320 180 2 "$work/silent.mp4"
"${record[@]}" 15 "$work/closed.mp4" &
pid=$!
sleep 3
cleanup
wait "$pid"
python3 - "$work" <<'PYTHON'
import av, sys
with av.open(sys.argv[1] + "/silent.mp4") as file:
    assert file.streams.video and not file.streams.audio
with av.open(sys.argv[1] + "/closed.mp4") as file:
    assert file.streams.video and file.streams.audio and 0 < file.duration / av.time_base < 10
PYTHON
test ! -e "$work/cancel.mp4"
python3 check.py "$work/crop.mp4" --fixture --isolation --seconds 6
python3 check.py "$work/stop.mp4"
