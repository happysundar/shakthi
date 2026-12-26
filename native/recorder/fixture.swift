import AppKit
import AVFoundation

// The red margin must never appear inside the requested 320 x 180 crop.
let rival = Bundle.main.bundleIdentifier?.hasSuffix(".Rival") == true
let quiet = CommandLine.arguments.contains("--quiet")
let frequency: Float = rival ? 440 : 880
let volume: Float = quiet ? 0.0001 : 0.04
let app = NSApplication.shared
let window = NSWindow(contentRect: NSRect(x: rival ? 476 : 76, y: NSScreen.main!.frame.height-304, width: 368, height: 228), styleMask: .borderless, backing: .buffered, defer: false)
window.backgroundColor = .red
let panel = NSView(frame: NSRect(x:24,y:24,width:320,height:180))
panel.wantsLayer = true
window.contentView!.addSubview(panel)
let label = NSTextField(labelWithString:"")
label.frame = NSRect(x:40,y:60,width:240,height:50)
label.font = .monospacedDigitSystemFont(ofSize:26, weight:.bold)
label.textColor = .systemBlue
panel.addSubview(label)
if quiet { window.orderBack(nil) } else { window.orderFrontRegardless() }
window.setFrameOrigin(NSPoint(x: rival ? 476 : 76, y: NSScreen.main!.frame.maxY - 304))
print("Fixture window", window.frame, "on", NSScreen.main!.frame)
let player = AVAudioPlayerNode()
let engine = AVAudioEngine()
engine.attach(player)
let format = AVAudioFormat(standardFormatWithSampleRate:48000,channels:1)!
engine.connect(player,to:engine.mainMixerNode,format:format)
let buffer = AVAudioPCMBuffer(pcmFormat:format,frameCapacity:48000)!
buffer.frameLength = 48000
for i in 0..<48000 {
    buffer.floatChannelData![0][i] = rival || i < 9600 ? volume * sin(2 * Float.pi * frequency * Float(i)/48000) : 0
}
try engine.start()
player.scheduleBuffer(buffer,at:nil,options:.loops)
player.play()
let start = ProcessInfo.processInfo.systemUptime
let timer = Timer.scheduledTimer(withTimeInterval:1/60,repeats:true) { _ in
    let elapsed = ProcessInfo.processInfo.systemUptime - start
    panel.layer?.backgroundColor = (elapsed.truncatingRemainder(dividingBy:1)<0.2 ? NSColor.white : .black).cgColor
    label.stringValue = String(format:"%.3f s",elapsed)
}
app.run()
