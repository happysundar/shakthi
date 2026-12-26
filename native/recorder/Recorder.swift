import ScreenCaptureKit
import AVFoundation

struct Problem: LocalizedError {
    let errorDescription: String?
    init(_ message: String) { errorDescription = message }
}

final class Recorder: NSObject, SCStreamDelegate {
    enum Event { case started, stop, cancel, failure(Error) }
    let events = AsyncStream<Event>.makeStream()
    func stream(_ stream: SCStream, didStopWithError error: Error) {
        events.continuation.yield(.failure(error))
    }

    func run(_ args: [String], audio: AudioChoice? = nil, interactive: Bool = false) async throws {
        let list = args == ["list"]
        guard list || (args.count == 8 && args[7].lowercased().hasSuffix(".mp4")) else {
            throw Problem("Use list or DISPLAY BUNDLE_ID X Y WIDTH HEIGHT SECONDS FILE.mp4")
        }
        guard CGPreflightScreenCaptureAccess() || CGRequestScreenCaptureAccess() else {
            throw Problem("Allow Screen & System Audio Recording in System Settings and restart the calling app.")
        }
        let content = try await SCShareableContent.excludingDesktopWindows(true, onScreenWindowsOnly: true)
        if list {
            for d in content.displays { print(d.displayID, d.frame) }
            for app in content.applications where !app.bundleIdentifier.isEmpty {
                print(app.bundleIdentifier, app.applicationName)
            }
            return
        }
        guard let d = content.displays.first(where: { String($0.displayID) == args[0] }),
              let seconds = Int(args[6]), (0...86400).contains(seconds) else {
            throw Problem("Invalid display or duration. Use 0 for manual stop.")
        }
        let apps = content.applications.filter { $0.bundleIdentifier == args[1] }
        guard !apps.isEmpty, !args[1].isEmpty else { throw Problem("Application unavailable") }
        let v = args[2...5].compactMap { Int($0) }
        guard v.count == 4, v[2] >= 2, v[3] >= 2 else { throw Problem("Invalid region") }
        let rect = CGRect(x: v[0], y: v[1], width: v[2], height: v[3])
        guard CGRect(origin: .zero, size: d.frame.size).contains(rect) else {
            throw Problem("Region extends outside display")
        }
        let target = URL(fileURLWithPath: args[7])
        let files = FileManager.default
        guard !files.fileExists(atPath: target.path) else { throw Problem("File already exists") }
        let temp = target.appendingPathExtension("partial.mp4")
        try requireSpace(target.deletingLastPathComponent())
        guard !files.fileExists(atPath: temp.path) else { throw Problem("A partial recording already exists") }
        defer {
            if files.fileExists(atPath: temp.path) {
                fputs("Partial recording retained at \(temp.path)\n", stderr)
            }
        }
        let filter = SCContentFilter(display: d, including: apps, exceptingWindows: [])
        let config = SCStreamConfiguration()
        config.sourceRect = rect
        let pixels = outputPixels(rect, scale: CGFloat(filter.pointPixelScale))
        config.width = pixels.width
        config.height = pixels.height
        config.minimumFrameInterval = CMTime(value: 1, timescale: 30)
        config.showsCursor = false
        let choice = audio ?? AudioChoice(bundle: args[1])
        choice.configure(config)
        let stream = SCStream(filter: filter, configuration: config, delegate: self)
        let movie = try Movie(url: temp, config: config,
            onStart: { self.events.continuation.yield(.started) },
            onError: { self.events.continuation.yield(.failure($0)) })
        try movie.attach(stream)
        let signals = [SIGINT, SIGTERM].map { code in
            signal(code, SIG_IGN)
            let source = DispatchSource.makeSignalSource(signal: code)
            source.setEventHandler { self.events.continuation.yield(code == SIGINT || interactive ? .stop : .cancel) }
            source.resume()
            return source
        }
        defer { signals.forEach { $0.cancel() } }
        let parent = getppid()
        let center = NSWorkspace.shared.notificationCenter
        let observers = [NSWorkspace.willSleepNotification, NSWorkspace.screensDidSleepNotification].map { name in
            center.addObserver(forName: name, object: nil, queue: nil) { [continuation = events.continuation] _ in
                fputs("Display or Mac sleeping. Saving recording.\n", stderr)
                continuation.yield(.stop)
            }
        }
        defer { observers.forEach { center.removeObserver($0) } }
        try await stream.startCapture()
        let begin = Date()
        let watcher = Task {
            var warned = false
            while !Task.isCancelled {
                do { try await Task.sleep(for: .milliseconds(500)) } catch { return }
                movie.heartbeat(elapsed: Date().timeIntervalSince(begin))
                if parent != getppid() || !choice.running {
                    fputs("Source or host closed. Saving recording.\n", stderr)
                    events.continuation.yield(.stop)
                    return
                }
                let elapsed = Date().timeIntervalSince(begin)
                do {
                    let free = try availableBytes(target.deletingLastPathComponent())
                    let bytes = (try? temp.resourceValues(forKeys: [.fileSizeKey]).fileSize) ?? 0
                    let rate = Double(bytes) / max(elapsed, 1)
                    let left = Double(free - reserve) / max(1, rate)
                    if free < reserve || left < 5 {
                        fputs("Low disk space. Saving recording.\n", stderr)
                        events.continuation.yield(.stop)
                        return
                    }
                    if !warned && rate > 0 && elapsed > 5 && left < 120 {
                        print("Remaining", Int(left)); fflush(stdout); warned = true
                    }
                } catch { events.continuation.yield(.failure(error)); return }
            }
        }
        defer { watcher.cancel() }
        var failure: Error?
        var cancelled = false
        var timer: DispatchSourceTimer?
        defer { timer?.cancel(); events.continuation.finish() }
        capture: for await event in events.stream {
            switch event {
            case .started:
                print("Recording", config.width, config.height)
                fflush(stdout)
                if seconds > 0 {
                    let deadline = DispatchSource.makeTimerSource(flags: .strict, queue: .global(qos: .userInitiated))
                    deadline.schedule(deadline: .now() + .seconds(seconds), leeway: .milliseconds(10))
                    deadline.setEventHandler { self.events.continuation.yield(.stop) }
                    timer = deadline
                    deadline.resume()
                }
            case .stop: break capture
            case .cancel: cancelled = true; break capture
            case .failure(let error): failure = error; break capture
            }
        }
        watcher.cancel()
        timer?.cancel()
        // A disconnected display service may never acknowledge stopCapture.
        // Bound shutdown and leave committed fragments for the next launch.
        let timeout = DispatchWorkItem {
            fputs("Recorder shutdown timed out. Reopen Shakthi to recover the clip.\n", stderr)
            exit(1)
        }
        DispatchQueue.global().asyncAfter(deadline: .now() + 15, execute: timeout)
        defer { timeout.cancel() }
        try? await stream.stopCapture()
        if cancelled {
            try? await movie.finish()
            try files.removeItem(at: temp)
            print("Cancelled")
            return
        }
        try await movie.finish()
        timeout.cancel()
        try await publish(temp, to: target, recover: false, audio: !choice.silent)
        if let failure { fputs("Capture interrupted. " + failure.localizedDescription + "\n", stderr) }
        print(target.path)
    }
}

@main struct Main {
    static func main() async {
        umask(0o077)
        var lock: Int32 = -1
        defer { if lock >= 0 { close(lock) } }
        do {
            var args = Array(CommandLine.arguments.dropFirst())
            if args == ["version"] { print("2"); return }
            if let file = args.last, file.hasSuffix(".mp4") {
                let dir = URL(fileURLWithPath: file).deletingLastPathComponent()
                lock = open(dir.path, O_RDONLY)
                guard lock >= 0, flock(lock, LOCK_EX | LOCK_NB) == 0 else {
                    throw Problem("Recorder busy or capture directory unavailable.")
                }
            }
            if args.count == 2 && args[0] == "recover" {
                let target = URL(fileURLWithPath: args[1])
                try await publish(target.appendingPathExtension("partial.mp4"), to: target, recover: true, audio: false)
                print(target.path)
                return
            }
            var audio: AudioChoice?
            if args.first == "--silent", args.count == 9 {
                args.removeFirst()
                audio = AudioChoice(bundle: args[1], appAudio: false)
            } else if args.first == "select" {
                if args.count == 3 { args.insert("md.obsidian", at: 1) }
                guard args.count == 4, let seconds = Int(args[2]), (0...86400).contains(seconds),
                      args[3].lowercased().hasSuffix(".mp4") else {
                    throw Problem("Use select [BUNDLE_ID] SECONDS FILE.mp4")
                }
                guard !FileManager.default.fileExists(atPath: args[3]) else { throw Problem("File already exists") }
                guard CGPreflightScreenCaptureAccess() || CGRequestScreenCaptureAccess() else {
                    throw Problem("Allow Screen & System Audio Recording and restart the calling app.")
                }
                let draw = QuickDraw()
                let selected = try draw.choose(bundle: args[1])
                await draw.preview.stop()
                guard let region = selected else {
                    print("Cancelled")
                    return
                }
                print("Source", draw.audio.bundle)
                audio = draw.audio
                args = [String(region.display), draw.audio.bundle] + region.coordinates + Array(args.suffix(2))
            }
            try await Recorder().run(args, audio: audio, interactive: CommandLine.arguments.dropFirst().first == "select")
        }
        catch { fputs(error.localizedDescription + "\n", stderr); exit(1) }
    }
}
