import AppKit
import Carbon.HIToolbox
import AVFoundation

private let resources = Bundle.main.executableURL!.deletingLastPathComponent()
private let installed = FileManager.default.fileExists(atPath: resources.appendingPathComponent("icons/mic.svg").path)
private let resourceRoot = installed ? resources : URL(fileURLWithPath: #filePath).deletingLastPathComponent()

private func font(_ family: String, size: CGFloat) -> NSFont {
    let url = resourceRoot.appendingPathComponent((installed ? "theme/" : "../../theme/") + family + "-Latin.woff2")
    if let descriptor = (CTFontManagerCreateFontDescriptorsFromURL(url as CFURL) as? [NSFontDescriptor])?.first {
        CTFontManagerRegisterFontsForURL(url as CFURL, .process, nil)
        let weighted = descriptor.addingAttributes([.variation: [NSNumber(value: 0x77676874): 600]])
        if let font = NSFont(descriptor: weighted, size: size) { return font }
    }
    return .systemFont(ofSize: size, weight: .semibold)
}

private func icon(_ name: String) -> NSImage? {
    let image = NSImage(contentsOf: resourceRoot.appendingPathComponent("icons/" + name + ".svg"))
    image?.size = NSSize(width: 18, height: 18)
    guard name != "x", let image else {
        image?.isTemplate = true
        return image
    }
    let padded = NSImage(size: NSSize(width: 26, height: 18), flipped: false) { _ in
        image.draw(at: NSPoint(x: 6, y: 0), from: .zero, operation: .sourceOver, fraction: 1)
        return true
    }
    padded.isTemplate = true
    return padded
}

func outputPixels(_ rect: CGRect, scale: CGFloat) -> (width: Int, height: Int) {
    let factor = min(scale, 4096 / rect.width, 2304 / rect.height)
    return (max(2, Int(rect.width * factor) / 2 * 2), max(2, Int(rect.height * factor) / 2 * 2))
}

struct Region {
    let display: CGDirectDisplayID
    let rect: CGRect
    var coordinates: [String] { [rect.minX, rect.minY, rect.width, rect.height].map { String(Int($0)) } }
}

private class Shade: NSWindow {
    override var canBecomeKey: Bool { true }
    override var canBecomeMain: Bool { true }
}

@MainActor final class QuickDraw: NSObject {
    private var windows = [Shade]()
    private var selection: Region?
    private var active: Canvas?
    private var previous: NSRunningApplication?
    private var escapeKey: EventHotKeyRef?
    private var escapeHandler: EventHandlerRef?
    private var clock: Timer?
    private var polling: Timer?
    let preview = AudioPreview()
    private(set) var audio = AudioChoice(bundle: "md.obsidian")
    private var micNotice: String?
    private var asking = false
    private var available = true

    private var ready: Bool {
        available && audio.running && !asking && !preview.starting && preview.error == nil
    }

    private func restartPreview() {
        guard let active else { return }
        preview.change(audio, display: active.id)
        active.syncAudio(audio)
        updateMeter()
    }

    @objc private func updateMeter() {
        guard let active else { return }
        let running = audio.running
        if running != available {
            available = running
            if available { restartPreview(); return }
            active.syncAudio(audio)
            preview.change(nil, display: active.id)
            if remaining > 0 { resumeSelection() }
        }
        let peak = max(preview.level(mic: true), preview.level(mic: false))
        let status: String
        if !available { status = "App closed · Choose another source" }
        else if asking { status = "Waiting for microphone permission" }
        else if let micNotice { status = micNotice }
        else if let error = preview.error { status = error }
        else if preview.starting { status = "Checking audio…" }
        else if audio.silent { status = "Silent video" }
        else if peak >= 0.98 { status = "Audio may distort" }
        else if !preview.recent { status = audio.appAudio ? "No signal · Start playback" : "No microphone signal" }
        else { status = audio.appAudio ? "Audio detected" : "Microphone only" }
        active.showAudio(peak, status, ready)
    }

    @objc func changeSource(_ sender: NSPopUpButton) {
        guard let key = sender.selectedItem?.representedObject as? String else { return }
        audio.appAudio = !key.isEmpty
        if !key.isEmpty { audio.bundle = key }
        micNotice = nil
        restartPreview()
        active?.window?.makeFirstResponder(active)
    }

    @objc func toggleMic() {
        guard !asking else { return }
        micNotice = nil
        if audio.microphone {
            audio.microphone = false
            restartPreview()
            return
        }
        guard AVCaptureDevice.default(for: .audio) != nil else {
            micNotice = "No microphone available"
            return
        }
        asking = true
        windows.forEach { $0.level = .normal }
        Task {
            let granted = await AVCaptureDevice.requestAccess(for: .audio)
            windows.forEach { $0.level = .statusBar }
            asking = false
            audio.microphone = granted
            if !granted { micNotice = "Microphone blocked · Check System Settings" }
            restartPreview()
        }
    }
    private(set) var delay = 3
    private(set) var remaining = 0

    func choose(bundle: String) throws -> Region? {
        guard let app = NSRunningApplication.runningApplications(withBundleIdentifier: bundle).first else {
            throw Problem("Open the application before selecting a region.")
        }
        audio.bundle = bundle
        previous = NSWorkspace.shared.frontmostApplication
        let application = NSApplication.shared
        application.setActivationPolicy(.accessory)
        for screen in NSScreen.screens {
            guard let id = screen.deviceDescription[NSDeviceDescriptionKey("NSScreenNumber")] as? NSNumber else { continue }
            let window = Shade(contentRect: screen.frame, styleMask: .borderless, backing: .buffered, defer: false)
            window.setFrame(screen.frame, display: false)
            window.level = .statusBar
            window.isOpaque = false
            window.backgroundColor = .clear
            window.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .stationary]
            window.acceptsMouseMovedEvents = true
            let canvas = Canvas(owner: self, id: id.uint32Value, name: app.localizedName ?? bundle)
            window.contentView = canvas
            window.makeFirstResponder(canvas)
            windows.append(window)
            window.orderFrontRegardless()
        }
        guard !windows.isEmpty else { throw Problem("No displays available") }
        NotificationCenter.default.addObserver(self, selector: #selector(cancel),
            name: NSApplication.didChangeScreenParametersNotification, object: nil)
        application.activate(ignoringOtherApps: true)
        windows.first?.makeKeyAndOrderFront(nil)
        polling = Timer.scheduledTimer(timeInterval: 0.1, target: self, selector: #selector(updateMeter),
                                       userInfo: nil, repeats: true)
        application.run()
        polling?.invalidate()
        NotificationCenter.default.removeObserver(self)
        clock?.invalidate()
        windows.forEach { $0.orderOut(nil) }
        releaseEscape()
        if application.isActive { restoreFocus() }
        return selection
    }

    func focus(_ canvas: Canvas) {
        if active !== canvas {
            active?.area = .zero
            active = canvas
            restartPreview()
        }
        canvas.window?.makeKey()
        canvas.window?.makeFirstResponder(canvas)
    }

    @objc func cancel() { finish(nil) }
    private func finish(_ region: Region?) {
        clock?.invalidate()
        selection = region
        NSApp.stop(nil)
        if let wake = NSEvent.otherEvent(with: .applicationDefined, location: .zero,
            modifierFlags: [], timestamp: 0, windowNumber: 0, context: nil, subtype: 0, data1: 0, data2: 0) {
            NSApp.postEvent(wake, atStart: true)
        }
    }

    @objc func toggleDelay() {
        delay = delay == 3 ? 0 : 3
        active?.refresh()
    }

    private func restoreFocus() {
        guard let previous, !previous.isTerminated else { return }
        NSApp.yieldActivation(to: previous)
        previous.activate(options: [])
    }

    // Reserve only Escape while another app owns keyboard focus.
    private func reserveEscape() {
        var event = EventTypeSpec(eventClass: OSType(kEventClassKeyboard), eventKind: UInt32(kEventHotKeyPressed))
        let target = GetApplicationEventTarget()
        let status = InstallEventHandler(target, { _, _, context in
            guard let context else { return OSStatus(eventNotHandledErr) }
            MainActor.assumeIsolated {
                Unmanaged<QuickDraw>.fromOpaque(context).takeUnretainedValue().cancel()
            }
            return noErr
        }, 1, &event, Unmanaged.passUnretained(self).toOpaque(), &escapeHandler)
        guard status == noErr else { return }
        let id = EventHotKeyID(signature: 0x53484B54, id: 1)
        if RegisterEventHotKey(UInt32(kVK_Escape), 0, id, target, 0, &escapeKey) != noErr {
            releaseEscape()
        }
    }

    private func releaseEscape() {
        if let escapeKey { UnregisterEventHotKey(escapeKey) }
        if let escapeHandler { RemoveEventHandler(escapeHandler) }
        escapeKey = nil
        escapeHandler = nil
    }

    private func resumeSelection() {
        clock?.invalidate()
        remaining = 0
        releaseEscape()
        windows.forEach { $0.ignoresMouseEvents = false }
        NSApp.activate(ignoringOtherApps: true)
        active?.window?.makeKeyAndOrderFront(nil)
        active?.refresh()
    }

    @objc func record() {
        guard let active, active.valid, ready, remaining == 0 else { return }
        remaining = delay
        if remaining == 0 { finish(Region(display: active.id, rect: active.area)); return }
        reserveEscape()
        windows.forEach { $0.ignoresMouseEvents = true }
        restoreFocus()
        active.refresh()
        clock = Timer.scheduledTimer(timeInterval: 1, target: self, selector: #selector(tick), userInfo: nil, repeats: true)
    }

    @objc private func tick() {
        guard let active else { cancel(); return }
        guard ready else {
            if remaining > 0 { resumeSelection() }
            return
        }
        remaining -= 1
        if remaining == 0 { finish(Region(display: active.id, rect: active.area)) }
        else { active.refresh() }
    }
}

@MainActor final class Canvas: NSView {
    unowned let owner: QuickDraw
    let id: CGDirectDisplayID
    let name: String
    var area = CGRect.zero { didSet { refresh() } }
    var valid: Bool { area.width >= 32 && area.height >= 32 }
    private let labelFont = font("PlusJakartaSans", size: 14)
    private let pixelFont = font("JetBrainsMono", size: 14)
    private let countdownFont = font("SpaceGrotesk", size: 48)
    private let bar = NSView()
    private let delay = NSButton()
    private let source = NSPopUpButton(frame: .zero, pullsDown: false)
    private let meter = AudioMeter()
    private let mic = NSButton()
    private let record = NSButton()
    private let status = NSTextField(labelWithString: "Checking audio…")

    func syncAudio(_ choice: AudioChoice) {
        source.removeAllItems()
        var seen = Set<String>()
        let apps = NSWorkspace.shared.runningApplications.sorted {
            ($0.localizedName ?? "") < ($1.localizedName ?? "")
        }
        for app in apps {
            guard let key = app.bundleIdentifier, !key.isEmpty,
                  app.activationPolicy == .regular || key == choice.bundle || key == "md.obsidian",
                  seen.insert(key).inserted else { continue }
            source.menu?.addItem(withTitle: app.localizedName ?? key, action: nil, keyEquivalent: "").representedObject = key
        }
        if !seen.contains(choice.bundle) {
            source.menu?.addItem(withTitle: "App closed", action: nil, keyEquivalent: "").representedObject = choice.bundle
        }
        source.menu?.addItem(.separator())
        source.menu?.addItem(withTitle: "No app audio", action: nil, keyEquivalent: "").representedObject = ""
        source.selectItem(at: source.indexOfItem(withRepresentedObject: choice.appAudio ? choice.bundle : ""))
        mic.title = choice.microphone ? " On" : " Off"
        mic.image = icon(choice.microphone ? "mic" : "mic-off")
        mic.setAccessibilityLabel(choice.microphone ? "Turn microphone off" : "Turn microphone on")
        mic.state = choice.microphone ? .on : .off
        mic.contentTintColor = choice.microphone ? .systemGreen : .labelColor
        updateColors()
    }

    func showAudio(_ peak: Float, _ text: String, _ ready: Bool) {
        meter.peak = peak
        record.isEnabled = ready
        if status.stringValue != text {
            status.stringValue = text
            status.textColor = !ready || peak >= 0.98 ? .systemOrange : .labelColor
        }
    }
    private var start = CGPoint.zero
    private var original = CGRect.zero
    private var mode = ""
    private let jade = NSColor(srgbRed: 0.05, green: 0.84, blue: 0.64, alpha: 1)
    override var isFlipped: Bool { true }
    override var acceptsFirstResponder: Bool { true }
    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }

    init(owner: QuickDraw, id: CGDirectDisplayID, name: String) {
        self.owner = owner
        self.id = id
        self.name = name
        super.init(frame: .zero)
        bar.wantsLayer = true
        bar.layer?.cornerRadius = 12
        bar.frame.size = CGSize(width: 530, height: 72)
        addSubview(bar)
        bar.isHidden = true
        let close = NSButton()
        source.frame = CGRect(x: 7, y: 29, width: 142, height: 36)
        source.font = labelFont
        source.target = owner
        source.action = #selector(QuickDraw.changeSource)
        source.toolTip = "Choose the application for video and audio"
        source.setAccessibilityLabel("Application source")
        source.cell?.lineBreakMode = .byTruncatingTail
        source.isBordered = false
        source.wantsLayer = true
        source.layer?.cornerRadius = 8
        source.layer?.borderWidth = 1
        bar.addSubview(source)
        meter.frame = CGRect(x: 155, y: 39, width: 52, height: 16)
        bar.addSubview(meter)
        status.frame = CGRect(x: 6, y: 5, width: 518, height: 19)
        status.alignment = .center
        status.font = font("PlusJakartaSans", size: 12)
        bar.addSubview(status)
        mic.imagePosition = .imageLeading
        for (button,x,width,title,tip,action) in [
            (mic,211,65," Off","Toggle microphone",#selector(QuickDraw.toggleMic)),
            (delay,282,78,"3 s","Toggle three-second countdown",#selector(QuickDraw.toggleDelay)),
            (record,366,109,"●  Record","Record selection (Return)",#selector(QuickDraw.record)),
            (close,481,42,"×","Cancel (Escape)",#selector(QuickDraw.cancel))] {
            button.frame = CGRect(x:x,y:29,width:width,height:36)
            button.isBordered = false
            button.wantsLayer = true
            button.layer?.cornerRadius = 8
            button.layer?.borderWidth = 1
            button.title = title
            button.font = labelFont
            button.toolTip = tip
            button.setAccessibilityLabel(tip)
            button.target = owner
            button.action = action
            bar.addSubview(button)
        }
        close.image = icon("x")
        if close.image != nil { close.imagePosition = .imageOnly }
        delay.image = icon("timer")
        delay.imagePosition = .imageLeading
        delay.imageScaling = .scaleProportionallyDown
        record.layer?.backgroundColor = NSColor(srgbRed:0.73, green:0.18, blue:0.25, alpha:1).cgColor
        record.contentTintColor = .white
        updateColors()
    }
    required init?(coder: NSCoder) { fatalError() }

    override func viewDidChangeEffectiveAppearance() { super.viewDidChangeEffectiveAppearance(); updateColors() }
    private func updateColors() {
        effectiveAppearance.performAsCurrentDrawingAppearance {
            bar.layer?.backgroundColor = NSColor.windowBackgroundColor.cgColor
            let dark = effectiveAppearance.bestMatch(from: [.darkAqua, .aqua]) == .darkAqua
            let edge = NSColor(srgbRed: 0.48, green: 0.56, blue: 0.64, alpha: 1)
            for button in bar.subviews { button.layer?.borderColor = edge.withAlphaComponent(0.65).cgColor }
            let jadeEdge = dark ? NSColor.systemMint : NSColor(srgbRed: 0, green: 0.46, blue: 0.36, alpha: 1)
            mic.layer?.borderWidth = 1
            mic.layer?.borderColor = (mic.state == .on ? jadeEdge : edge).cgColor
            mic.layer?.backgroundColor = jadeEdge.withAlphaComponent(mic.state == .on ? 0.12 : 0).cgColor
        }
    }

    func refresh() {
        needsDisplay = true
        window?.invalidateCursorRects(for: self)
        bar.isHidden = !valid || owner.remaining > 0 || !mode.isEmpty
        delay.title = owner.delay == 0 ? " Off" : " 3 s"
        let width = min(530, max(280, bounds.width-16))
        bar.setFrameSize(NSSize(width: width, height: 72 * width / 530))
        bar.setBoundsSize(NSSize(width: 530, height: 72))
        let x = min(max(8,area.midX-bar.frame.width/2),bounds.width-bar.frame.width-8)
        let y = area.maxY+84 <= bounds.height ? area.maxY+10 : max(8,area.minY-82)
        bar.setFrameOrigin(CGPoint(x:x.rounded(), y:y.rounded()))
    }

    private var handles: [(String,CGPoint)] {
        [("nw",CGPoint(x:area.minX,y:area.minY)),("n",CGPoint(x:area.midX,y:area.minY)),
         ("ne",CGPoint(x:area.maxX,y:area.minY)),("e",CGPoint(x:area.maxX,y:area.midY)),
         ("se",CGPoint(x:area.maxX,y:area.maxY)),("s",CGPoint(x:area.midX,y:area.maxY)),
         ("sw",CGPoint(x:area.minX,y:area.maxY)),("w",CGPoint(x:area.minX,y:area.midY))]
    }
    private func hit(_ p: CGPoint) -> CGRect { CGRect(x:p.x-9,y:p.y-9,width:18,height:18) }
    override func resetCursorRects() {
        guard owner.remaining == 0 else { return }
        addCursorRect(bounds, cursor: .crosshair)
        guard valid else { return }
        addCursorRect(area, cursor: .openHand)
        for (edge,p) in handles {
            let cursor: NSCursor = edge.count == 2 ? .crosshair : (edge == "w" || edge == "e" ? .resizeLeftRight : .resizeUpDown)
            addCursorRect(hit(p), cursor: cursor)
        }
        if !bar.isHidden { addCursorRect(bar.frame, cursor: .arrow) }
    }
    private func badge(_ text: String, at point: CGPoint, size: CGFloat = 14) {
        let attrs: [NSAttributedString.Key:Any] = [.font:size > 14 ? countdownFont : pixelFont,.foregroundColor:NSColor.white]
        let s = text.size(withAttributes:attrs)
        let x = max(8,min(bounds.width-s.width-28,point.x-s.width/2-10))
        let frame = CGRect(x:x,y:point.y,width:s.width+20,height:s.height+12)
        NSColor(srgbRed:0.06,green:0.15,blue:0.24,alpha:0.97).setFill()
        NSBezierPath(roundedRect:frame,xRadius:7,yRadius:7).fill()
        text.draw(at:CGPoint(x:x+10,y:frame.minY+6),withAttributes:attrs)
    }
    override func draw(_ dirtyRect: NSRect) {
        let mask = NSBezierPath(rect:bounds)
        mask.windingRule = .evenOdd
        mask.appendRect(area)
        NSColor(srgbRed:0.04,green:0.11,blue:0.19,alpha:0.56).setFill()
        mask.fill()
        // AppKit passes clicks through fully transparent window pixels.
        NSColor.black.withAlphaComponent(0.01).setFill()
        area.fill()
        guard !area.isEmpty else {
            badge("Drag to select · " + name + " · Esc to cancel",at:CGPoint(x:bounds.midX,y:bounds.midY))
            return
        }
        jade.setStroke()
        let outline = NSBezierPath(rect:area)
        outline.lineWidth = 2
        outline.stroke()
        if owner.remaining > 0 {
            badge(String(owner.remaining),at:CGPoint(x:area.midX,y:area.midY-35),size:48)
            return
        }
        for (_,p) in handles {
            let path = NSBezierPath(roundedRect:hit(p).insetBy(dx:3,dy:3),xRadius:3,yRadius:3)
            NSColor.white.setFill()
            path.fill()
            path.lineWidth = 2
            path.stroke()
        }
        let px = outputPixels(area,scale:window?.backingScaleFactor ?? 1)
        let y = area.minY > 44 ? area.minY-41 : area.minY+10
        badge(valid ? "\(px.width) × \(px.height)" : "Minimum 32 × 32 pt",at:CGPoint(x:area.midX,y:y))
    }

    private func point(_ event: NSEvent) -> CGPoint {
        let p = convert(event.locationInWindow,from:nil)
        return CGPoint(x:min(bounds.width,max(0,p.x.rounded())),y:min(bounds.height,max(0,p.y.rounded())))
    }
    override func mouseDown(with event: NSEvent) {
        guard owner.remaining == 0 else { return }
        owner.focus(self)
        start = point(event)
        original = area
        mode = valid ? handles.first(where:{hit($0.1).contains(start)})?.0 ?? (area.contains(start) ? "move" : "draw") : "draw"
        if mode == "draw" { area = .zero }
    }
    override func mouseDragged(with event: NSEvent) {
        guard !mode.isEmpty, owner.remaining == 0 else { return }
        let p = point(event)
        let dx = p.x-start.x, dy = p.y-start.y
        if mode == "draw" {
            area = CGRect(x:min(start.x,p.x),y:min(start.y,p.y),width:abs(dx),height:abs(dy))
        } else if mode == "move" {
            area = original.offsetBy(dx:max(-original.minX,min(dx,bounds.width-original.maxX)),
                                     dy:max(-original.minY,min(dy,bounds.height-original.maxY)))
        } else {
            let l = mode.contains("w") ? min(original.maxX-32,original.minX+dx) : original.minX
            let t = mode.contains("n") ? min(original.maxY-32,original.minY+dy) : original.minY
            let r = mode.contains("e") ? max(original.minX+32,original.maxX+dx) : original.maxX
            let b = mode.contains("s") ? max(original.minY+32,original.maxY+dy) : original.maxY
            area = CGRect(x:l,y:t,width:r-l,height:b-t)
        }
    }
    override func mouseUp(with event: NSEvent) {
        mouseDragged(with:event)
        mode = ""
        refresh()
    }
    override func keyDown(with event: NSEvent) {
        switch event.keyCode {
        case 53: owner.cancel()
        case 36,76: owner.record()
        default: super.keyDown(with:event)
        }
    }
}
