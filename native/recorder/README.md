# Shakthi screen recorder

This standalone Swift helper requires macOS 15 or later and the Xcode command line tools.
It runs outside Obsidian. It does not edit the vault or install anything.

## Record a region

Run these commands from the repository root. macOS may request Screen & System Audio Recording permission for the calling application.

```sh
recorder=$(sh native/recorder/build.sh)
"$recorder" list
```

### Quick draw

With Obsidian open and the intended content visible, run the following command after building the helper.

```sh
"$recorder" select 15 "$HOME/Movies/QuickDraw.mp4"
```

Obsidian is the default. To start with another running app, specify its bundle ID after `select`, for example `select com.google.Chrome 15`. The toolbar menu changes both the visible application and its audio. The frame stays put, so place it over the selected app. The meter reads incoming levels before capture and stores no preview audio. It shows the louder input when the microphone is on.

The microphone starts off. Click the bordered mic button to enable it. macOS may ask for access. Choose **No app audio** to keep the current video source and record only your voice, or leave the mic off for a silent MP4. For fixed coordinates, insert `--silent` before the display ID. If the selected app exits during capture, the helper attempts to finalize the MP4.

Drag on one display to frame the recording. Drag inside to move, drag a handle to resize or draw outside to replace it. The badge shows encoded pixels. The minimum selection is 32 points per side. The overlay shows the desktop, but only the specified application's windows and audio will be recorded. Moving the selection over another app does not switch sources.

Click the timer to toggle the three-second countdown. Click Record or press Return to start. During the countdown, you can click or rewind the video without moving the selected rectangle. Escape cancels selection or countdown. The overlay disappears before capture. For manual recording, pass 0 instead of 15 and use Control+C in the launching terminal to finish. Leave the repository in place for the theme fonts and icons.

### Fixed coordinates

Use the display ID and application bundle identifier from the list. The example assumes display 2. Replace the coordinates with those of the content you intend to record.

```sh
"$recorder" 2 md.obsidian 100 100 640 360 15 "$HOME/Movies/Example.mp4"
```

The four measurements are left, top, width and height in points relative to the display's upper left. The helper scales to display pixels, caps the image at 4096 by 2304 and rounds down to even dimensions. The rectangle stays fixed when the window moves.

The last number is the duration in seconds. Use 0 to record until stopped. After the helper prints `Recording`, press Control+C to finish or send SIGTERM to discard. Wait for the output path before opening the MP4. The destination directory must exist. Existing files are never replaced.

ScreenCaptureKit filters both picture and sound to the selected application. Other windows of that application can appear in the region, and its other tabs can contribute sound. Keep the intended window visible and the other tabs quiet. The pointer is hidden. The helper checks for audio and video tracks. A track can still contain silence or black frames.

The recorder writes a first fragment after roughly one second, then requests three-second fragments. A crash can lose the current fragment. Recordings stopped before the first fragment may have no usable frames. The helper reserves 256 MiB and estimates remaining time from the writing rate. Export and embedding require additional space.

Shakthi checks its captures folder on startup. The helper locks the folder while recording or recovering. It exports completed fragments and verifies the result before removing a partial. Failed attempts keep the partial for another try. For manual recovery, run `"$recorder" recover /path/to/file.mp4` with `file.mp4.partial.mp4` alongside it.

Use **Shakthi → Choose a saved screen capture** to review clips. A private JSON file records the intended note and media filename. Retry with the same note and name to reuse a verified copy. If a copied file differs, inspect it before choosing another filename. Shakthi leaves pending recordings in place until the saved note contains the embed.

## Packaging and verification

Run `npm run package:recorder` to build a universal Intel and Apple Silicon binary. Local builds use ad hoc signing. Set SHAKTHI_SIGNING_ID to sign with an installed identity. Distribution still requires notarization. Deploy builds from source by default. Set SHAKTHI_RECORDER_PACKAGE to a trusted prebuilt binary to skip compilation. Installation checks both architectures, the signature and helper version before replacing the executable. The helper and its assets live in ~/Library/Application Support/Shakthi.

Run `npm run test:recorder` with the Python environment below active. Pass the printed test directory’s fixture.partial path to `bash native/recorder/check-package.sh` after packaging to check a corrupt update and low-space recovery. Run `bash native/recorder/smoke.sh --long` for sequential 30-second, 10-minute, 30-minute and 60-minute recordings. Keep the display configuration stable. The .stats files contain elapsed time, CPU percentage and resident memory in KiB every five seconds.

## Check recordings

Use a disposable Python environment with NumPy and PyAV. The tests open temporary native windows, flash a small rectangle once per second and play test tones. Use an unlocked Mac with one display. Run one test at a time.

```sh
python3 -m venv /tmp/shakthi-av
source /tmp/shakthi-av/bin/activate
python3 -m pip install av numpy
bash native/recorder/smoke.sh
bash native/recorder/smoke.sh --drift
python3 native/recorder/check.py "$HOME/Movies/Example.mp4"
```

The short test launches two applications through Launch Services. One pulses at 880 Hz with each flash. The other emits a continuous 440 Hz tone. The checker measures the competing tone between pulses, looks for the red margin outside the crop and compares audio onset with each flash. It also checks manual stop, cancellation, invalid bounds existing files, silent output and app closure. Running both executables as children of one shell gave mixed audio in local testing.

The drift test uses quiet pulses for ten minutes. Timing includes display refresh and audio buffering. The acceptance threshold is 100 ms. The scripts print the temporary output directory so you can inspect the files.
