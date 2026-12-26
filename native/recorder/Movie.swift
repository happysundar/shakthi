import AVFoundation
import ScreenCaptureKit

// All sample handling and writer state belong to one serial queue. Use the
// original host clock for every track, even when display updates are sparse.
final class Movie: NSObject, SCStreamOutput, @unchecked Sendable {
    let queue = DispatchQueue(label: "shakthi.movie")
    private let writer: AVAssetWriter
    private var inputs: [SCStreamOutputType: AVAssetWriterInput] = [:]
    private var origin: CMTime?
    private var lastFrame: CMSampleBuffer?
    private var previous = CMTime.invalid
    private var closed = false
    private let onError: (Error) -> Void
    private let onStart: () -> Void

    init(url: URL, config: SCStreamConfiguration, onStart: @escaping () -> Void, onError: @escaping (Error) -> Void) throws {
        self.onStart = onStart
        self.onError = onError
        writer = try AVAssetWriter(outputURL: url, fileType: .mp4)
        super.init()
        writer.movieFragmentInterval = CMTime(value: 3, timescale: 1)
        writer.initialMovieFragmentInterval = CMTime(value: 1, timescale: 1)
        try add(.screen, .video, [
            AVVideoCodecKey: AVVideoCodecType.h264,
            AVVideoWidthKey: config.width, AVVideoHeightKey: config.height,
            AVVideoCompressionPropertiesKey: [
                AVVideoExpectedSourceFrameRateKey: 30,
                AVVideoMaxKeyFrameIntervalDurationKey: 1,
                AVVideoAllowFrameReorderingKey: false,
                AVVideoAverageBitRateKey: min(30_000_000, max(800_000, config.width * config.height * 5))
            ]
        ])
        let audio: [String: Any] = [AVFormatIDKey: kAudioFormatMPEG4AAC, AVSampleRateKey: 48000,
                                    AVNumberOfChannelsKey: 2, AVEncoderBitRateKey: 160000]
        if config.capturesAudio { try add(.audio, .audio, audio) }
        if config.captureMicrophone { try add(.microphone, .audio, audio) }
    }

    private func add(_ type: SCStreamOutputType, _ media: AVMediaType, _ settings: [String: Any]) throws {
        let input = AVAssetWriterInput(mediaType: media, outputSettings: settings)
        input.expectsMediaDataInRealTime = true
        guard writer.canAdd(input) else { throw Problem("Unsupported recording format") }
        writer.add(input)
        inputs[type] = input
    }

    func attach(_ stream: SCStream) throws {
        for type in inputs.keys {
            try stream.addStreamOutput(self, type: type, sampleHandlerQueue: queue)
        }
        guard writer.startWriting() else { throw writer.error ?? Problem("Cannot start writing") }
    }

    func stream(_ stream: SCStream, didOutputSampleBuffer sample: CMSampleBuffer, of type: SCStreamOutputType) {
        guard !closed, sample.isValid, sample.dataReadiness == .ready, let input = inputs[type] else { return }
        let time = sample.presentationTimeStamp
        guard time.isNumeric else { return }
        if type == .screen {
            guard let info = (CMSampleBufferGetSampleAttachmentsArray(sample, createIfNecessary: false)
                as? [[SCStreamFrameInfo: Any]])?.first, let status = info[.status] as? Int,
                status == SCFrameStatus.complete.rawValue, sample.imageBuffer != nil else { return }
            if origin == nil {
                writer.startSession(atSourceTime: time)
                origin = time
                onStart()
            }
            if previous.isValid && time <= previous { return }
        }
        guard let origin, time >= origin else { return }
        if writer.status == .failed { fail(); return }
        guard input.isReadyForMoreMediaData else { return }
        if !input.append(sample) { fail(); return }
        if type == .screen { lastFrame = sample; previous = time }
    }

    private func fail() {
        closed = true
        onError(writer.error ?? Problem("Cannot encode recording"))
    }

    // A static screen can otherwise leave a fragment open indefinitely.
    func heartbeat(elapsed: Double) {
        queue.async { [self] in
            guard !closed else { return }
            let now = CMClockGetTime(CMClockGetHostTimeClock())
            if elapsed > 10 && (!previous.isValid || (now - previous).seconds > 10) {
                closed = true
                onError(Problem("Video stopped responding."))
                return
            }
            if previous.isValid && (now - previous).seconds > 0.5 { repeatFrame(now) }
        }
    }

    private func repeatFrame(_ time: CMTime) {
        guard let frame = lastFrame, time > previous, let input = inputs[.screen], input.isReadyForMoreMediaData else { return }
        var timing = CMSampleTimingInfo(duration: CMTime(value: 1, timescale: 30),
                                        presentationTimeStamp: time, decodeTimeStamp: .invalid)
        var copy: CMSampleBuffer?
        if CMSampleBufferCreateCopyWithNewTiming(allocator: nil, sampleBuffer: frame, sampleTimingEntryCount: 1,
                                                sampleTimingArray: &timing, sampleBufferOut: &copy) == noErr,
           let copy, input.append(copy) { previous = time }
    }

    func finish() async throws {
        try await withCheckedThrowingContinuation { (result: CheckedContinuation<Void, Error>) in
            queue.async { [self] in
                closed = true
                guard origin != nil, writer.status == .writing else {
                    result.resume(throwing: writer.error ?? Problem("No video frames received"))
                    return
                }
                repeatFrame(CMClockGetTime(CMClockGetHostTimeClock()))
                inputs.values.forEach { $0.markAsFinished() }
                writer.finishWriting { [self] in
                    if writer.status == .completed { result.resume() }
                    else { result.resume(throwing: writer.error ?? Problem("Cannot finalize recording")) }
                }
            }
        }
    }
}

let reserve: Int64 = 256 * 1024 * 1024
func availableBytes(_ dir: URL) throws -> Int64 {
    let stats = try FileManager.default.attributesOfFileSystem(forPath: dir.path)
    guard let free = stats[.systemFreeSize] as? NSNumber else { throw Problem("Cannot check available space") }
    return free.int64Value
}
func requireSpace(_ dir: URL) throws {
    guard try availableBytes(dir) > reserve else { throw Problem("Free at least 256 MB before recording.") }
}

func validateMovie(_ url: URL, audio: Bool) async throws {
    let asset = AVURLAsset(url: url)
    guard try await asset.load(.isPlayable), try await asset.load(.duration).seconds > 0,
          try await !asset.loadTracks(withMediaType: .video).isEmpty else { throw Problem("No playable video") }
    if audio, (try await asset.loadTracks(withMediaType: .audio)).isEmpty { throw Problem("Missing audio track") }
}

func publish(_ source: URL, to target: URL, recover: Bool, audio: Bool) async throws {
    let files = FileManager.default
    guard !files.fileExists(atPath: target.path) else { throw Problem("Recording already exists") }
    let asset = AVURLAsset(url: source)
    let tracks = try await asset.loadTracks(withMediaType: .audio)
    if recover || tracks.count > 1 {
        let size = try source.resourceValues(forKeys: [.fileSizeKey]).fileSize ?? 0
        guard try availableBytes(target.deletingLastPathComponent()) > Int64(size) + reserve else {
            throw Problem("Free space to finish exporting. The original recording was kept.")
        }
        let output = target.deletingLastPathComponent().appendingPathComponent("Shakthi-export-\(UUID()).mp4")
        defer { try? files.removeItem(at: output) }
        let preset = tracks.count > 1 ? AVAssetExportPresetHighestQuality : AVAssetExportPresetPassthrough
        guard let export = AVAssetExportSession(asset: asset, presetName: preset) else { throw Problem("Cannot export recording") }
        if tracks.count > 1 {
            let mix = AVMutableAudioMix()
            mix.inputParameters = tracks.map { track in
                let item = AVMutableAudioMixInputParameters(track: track)
                item.setVolume(0.7, at: .zero)
                return item
            }
            export.audioMix = mix
        }
        try await export.export(to: output, as: .mp4)
        try await validateMovie(output, audio: audio || !tracks.isEmpty)
        try files.moveItem(at: output, to: target)
        try? files.removeItem(at: source)
    } else {
        try await validateMovie(source, audio: audio)
        try files.moveItem(at: source, to: target)
    }
}
