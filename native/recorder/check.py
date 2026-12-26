"""Inspect an MP4, optionally matching it against fixture.swift."""
import argparse
import av
import numpy as np

parser = argparse.ArgumentParser()
parser.add_argument("path")
parser.add_argument("--fixture", action="store_true")
parser.add_argument("--seconds", type=int)
parser.add_argument("--isolation", action="store_true")
args = parser.parse_args()

frames, flashes, times, levels, tones = [], [], [], [], []
white = False
red = black = 0

with av.open(args.path) as file:
    v, a = file.streams.video[0], file.streams.audio[0]
    print(v.name, v.codec_context.width, v.codec_context.height, a.name, a.codec_context.sample_rate)
    assert v.name == "h264" and a.name == "aac"
    for f in file.decode(video=0, audio=0):
        if isinstance(f, av.VideoFrame):
            frames.append(f.time)
            img = f.to_ndarray(format="rgb24")[::8, ::8]
            red = max(red, np.mean((img[:, :, 0] > 180) & (img[:, :, 1] < 60)))
            black += int(img.max() < 10)
            bright = img.mean() > 150
            if bright and not white:
                flashes.append(f.time)
            white = bright
        else:
            samples = f.to_ndarray()[0]
            times.append(f.time)
            levels.append(np.sqrt(np.mean(samples**2)))
            if args.isolation:
                # Compare a continuous 440 Hz rival with a pulsed 880 Hz signal.
                phase = 2j * np.pi * np.arange(len(samples)) / f.sample_rate
                tones.append(abs(np.exp(np.outer([440, 880], phase)) @ (samples * np.hanning(len(samples)))))

duration = frames[-1] - frames[0]
fps = (len(frames) - 1) / duration
print(len(frames), "frames, fps", round(fps, 2), "seconds", round(duration, 2),
      "peak RMS", max(levels), "black frames", black)
assert max(levels) > 0, "Silent recording"
if args.seconds:
    assert abs(duration - args.seconds) < 1, "Unexpected duration"
if args.isolation:
    rival, signal = np.array(tones).T
    # Pulse edges are broadband. A continuous rival is present between pulses too.
    print("440 Hz median / 880 Hz peak", np.median(rival) / max(signal))
    assert max(signal) > 1 and np.median(rival) < .001 * max(signal), "Audio isolation failed"
if args.fixture:
    loud = np.array(levels) > max(levels) * .25
    pulses = np.array(times)[np.diff(loud.astype(int), prepend=0) == 1]
    offsets = [pulses[np.argmin(abs(pulses-t))]-t for t in flashes
               if frames[0]+.25 < t < frames[-1]-.25]
    assert len(offsets) >= duration-2 and offsets, "Missing flashes"
    print(len(offsets), "flashes, audio delay range in ms", np.round(np.array([min(offsets), max(offsets)])*1000))
    assert red == 0, "Outside border visible"
    assert max(map(abs, offsets)) < .1, "Audio offset exceeds 100 ms"
