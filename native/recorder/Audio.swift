import AppKit
import AVFoundation
import ScreenCaptureKit
import Accelerate

struct AudioChoice: Equatable {
    var bundle: String
    var appAudio = true
    var microphone = false
    var silent: Bool { !appAudio && !microphone }
    var running: Bool {
        !NSRunningApplication.runningApplications(withBundleIdentifier: bundle).isEmpty
    }

    func configure(_ config: SCStreamConfiguration) {
        config.capturesAudio = appAudio
        config.captureMicrophone = microphone
        config.sampleRate = 48000
        config.channelCount = 2
    }
}

// Preview buffers are measured in memory and never written to the recording.
private final class PeakReader: NSObject, SCStreamOutput, SCStreamDelegate {
    let receive: (Float, Bool) -> Void
    let failed: () -> Void
    init(receive: @escaping (Float, Bool) -> Void, failed: @escaping () -> Void) {
        self.receive = receive
        self.failed = failed
    }

    func stream(_ stream: SCStream, didStopWithError error: Error) { failed() }

    func stream(_ stream: SCStream, didOutputSampleBuffer sample: CMSampleBuffer,
                of type: SCStreamOutputType) {
        guard type == .audio || type == .microphone,
              let format = sample.formatDescription?.audioStreamBasicDescription,
              format.mFormatFlags & kAudioFormatFlagIsFloat != 0,
              format.mBitsPerChannel == 32 else { return }
        var peak: Float = 0
        try? sample.withAudioBufferList { buffers, _ in
            for buffer in buffers {
                guard let data = buffer.mData, buffer.mDataByteSize >= 4 else { continue }
                var value: Float = 0
                vDSP_maxmgv(data.assumingMemoryBound(to: Float.self), 1, &value,
                            vDSP_Length(buffer.mDataByteSize / 4))
                peak = max(peak, value)
            }
        }
        receive(peak, type == .microphone)
    }
}

@MainActor final class AudioPreview {
    private var current: SCStream?
    private var reader: PeakReader?
    private var pending: Task<Void, Never>?
    private var revision = 0
    private var peaks: [Bool: (Float, TimeInterval)] = [:]
    private var lastSignal: TimeInterval = 0
    private(set) var error: String?
    private(set) var starting = false

    func level(mic: Bool) -> Float {
        guard let (peak, time) = peaks[mic] else { return 0 }
        return max(0, peak - Float(max(0, ProcessInfo.processInfo.systemUptime - time - 0.12)) * 2)
    }
    var recent: Bool { ProcessInfo.processInfo.systemUptime - lastSignal < 1.25 }

    func change(_ choice: AudioChoice?, display: CGDirectDisplayID) {
        revision += 1
        let token = revision
        error = nil
        starting = choice.map { !$0.silent } ?? false
        peaks.removeAll()
        lastSignal = 0
        let previous = pending
        pending = Task {
            await previous?.value
            guard token == revision else { return }
            if let current { try? await current.stopCapture() }
            current = nil
            reader = nil
            guard token == revision, let choice, !choice.silent else { return }
            defer { if revision == token { starting = false } }
            do {
                let content = try await SCShareableContent.excludingDesktopWindows(true, onScreenWindowsOnly: true)
                guard token == revision else { return }
                let apps = content.applications.filter { $0.bundleIdentifier == choice.bundle }
                guard !apps.isEmpty, let screen = content.displays.first(where: { $0.displayID == display }) else {
                    throw Problem("Source unavailable")
                }
                let config = SCStreamConfiguration()
                choice.configure(config)
                config.width = 4
                config.height = 4
                let monitor = PeakReader(receive: { [weak self] peak, mic in
                    DispatchQueue.main.async {
                        guard let self, self.revision == token else { return }
                        let now = ProcessInfo.processInfo.systemUptime
                        if peak > 0.001 { self.lastSignal = now }
                        if peak >= self.level(mic: mic) { self.peaks[mic] = (peak, now) }
                    }
                }, failed: { [weak self] in
                    DispatchQueue.main.async {
                        if self?.revision == token { self?.error = "Audio unavailable · Select another source" }
                    }
                })
                let filter = SCContentFilter(display: screen, including: apps, exceptingWindows: [])
                let stream = SCStream(filter: filter, configuration: config, delegate: monitor)
                let queue = DispatchQueue(label: "shakthi.audio.preview")
                if choice.appAudio { try stream.addStreamOutput(monitor, type: .audio, sampleHandlerQueue: queue) }
                if choice.microphone { try stream.addStreamOutput(monitor, type: .microphone, sampleHandlerQueue: queue) }
                try await stream.startCapture()
                reader = monitor
                current = stream
            } catch {
                if token == revision { self.error = "Cannot check audio · Try another source" }
            }
        }
    }

    func stop() async {
        change(nil, display: 0)
        await pending?.value
    }
}

final class AudioMeter: NSView {
    var peak: Float = 0 { didSet { needsDisplay = true } }
    override func draw(_ dirtyRect: NSRect) {
        let bars = max(0, min(10, Int(10 + 20 * log10(max(peak, 0.00001)) / 6)))
        let width = bounds.width / 10
        for i in 0..<10 {
            let color: NSColor = i == 9 ? .systemRed : i >= 7 ? .systemOrange : .systemMint
            (i < bars ? color : .quaternaryLabelColor).setFill()
            NSBezierPath(roundedRect: CGRect(x: CGFloat(i)*width, y: 0, width: width-2, height: bounds.height),
                         xRadius: 1, yRadius: 1).fill()
        }
    }
}
