import AppKit
import SwiftUI
import CoreText

private func panelSize(_ compact: Bool) -> NSSize {
    compact ? NSSize(width: 302, height: 156) : NSSize(width: 398, height: 350)
}

private func noto(_ size: CGFloat, _ weight: Font.Weight = .regular) -> Font {
    .custom("NotoSansThai-Regular", size: size).weight(weight)
}

private func registerNoto() {
    let font = URL(fileURLWithPath: CommandLine.arguments[0]).deletingLastPathComponent().appendingPathComponent("NotoSansThai.ttf")
    CTFontManagerRegisterFontsForURL(font as CFURL, .process, nil)
}

private func send(_ action: String) {
    guard let data = try? JSONEncoder().encode(["action": action]) else { return }
    var size = UInt32(data.count).littleEndian
    var message = withUnsafeBytes(of: &size) { Data($0) }
    message.append(data)
    try? FileHandle.standardOutput.write(contentsOf: message)
}

private func readBytes(_ count: Int) throws -> Data? {
    var data = Data()
    while data.count < count {
        guard let chunk = try FileHandle.standardInput.read(upToCount: count - data.count), !chunk.isEmpty else { return nil }
        data.append(chunk)
    }
    return data
}

private struct Update: Decodable {
    let type: String
    var folder: String?
    var status: String?
    var message: String?
    var shot: String?
    var scene: String?
    var index: Int?
    var ready: Int?
    var waiting: Int?
    var shots: [String]?
    var minimized: Bool?
    var controlling: Bool?
    var canControl: Bool?
    var canPause: Bool?
    var canResume: Bool?
    var hasWorkWindow: Bool?
}

private final class Monitor: ObservableObject {
    @Published var state = Update(type: "status", message: "กำลังเชื่อมต่อ Meta Flow")
    @Published var error: String?
    @Published var toggling = false
    var toggleDeadline: Date?

    func perform(_ action: String) {
        guard !toggling else { return }
        toggling = true
        error = nil
        toggleDeadline = Date().addingTimeInterval(8)
        send(action)
    }

    func update(_ message: Update) {
        switch message.type {
        case "status", "chromeChanged", "controlChanged":
            state = message
            if message.type != "status" { toggling = false }
        case "error":
            error = message.message
            toggling = false
        default: break
        }
    }

    func poll() {
        if toggling, let deadline = toggleDeadline, Date() > deadline {
            toggling = false
            error = "Chrome ยังไม่ตอบกลับ ลองอีกครั้ง"
        }
        send("status")
    }
}

private final class ChromeWindowButton: NSButton {
    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
    override var mouseDownCanMoveWindow: Bool { false }
}

private struct ChromeWindowControl: NSViewRepresentable {
    let title: String
    let enabled: Bool
    let action: () -> Void

    final class Coordinator: NSObject {
        var action: () -> Void

        init(action: @escaping () -> Void) { self.action = action }
        @objc func toggle() { action() }
    }

    func makeCoordinator() -> Coordinator { Coordinator(action: action) }

    func makeNSView(context: Context) -> NSButton {
        let button = ChromeWindowButton()
        button.bezelStyle = .rounded
        button.font = NSFont(name: "NotoSansThai-Regular", size: 12) ?? .systemFont(ofSize: 12)
        button.target = context.coordinator
        button.action = #selector(Coordinator.toggle)
        return button
    }

    func updateNSView(_ button: NSButton, context: Context) {
        context.coordinator.action = action
        button.title = title
        button.isEnabled = enabled
    }
}

private final class OpacitySlider: NSSlider {
    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
    override var mouseDownCanMoveWindow: Bool { false }
}

private struct OverlayOpacityControl: NSViewRepresentable {
    @Binding var value: Double

    final class Coordinator: NSObject {
        var value: Binding<Double>
        init(value: Binding<Double>) { self.value = value }
        @objc func change(_ sender: NSSlider) { value.wrappedValue = sender.doubleValue.rounded() }
    }

    func makeCoordinator() -> Coordinator { Coordinator(value: $value) }
    func makeNSView(context: Context) -> NSSlider {
        let slider = OpacitySlider()
        slider.minValue = 30
        slider.maxValue = 100
        slider.isContinuous = true
        slider.target = context.coordinator
        slider.action = #selector(Coordinator.change(_:))
        slider.setAccessibilityLabel("ความทึบของหน้าต่างลอย")
        return slider
    }

    func updateNSView(_ slider: NSSlider, context: Context) {
        context.coordinator.value = $value
        if slider.doubleValue != value { slider.doubleValue = value }
    }
}

private struct MonitorView: View {
    @ObservedObject var monitor: Monitor
    @State var opacity: Double
    @State var compact: Bool
    let setOpacity: (Double) -> Void
    let setCompact: (Bool) -> Void
    let close: () -> Void

    private let navy = Color(red: 0.037, green: 0.086, blue: 0.168)
    private let blue = Color(red: 0.35, green: 0.66, blue: 1)
    private let mint = Color(red: 0.49, green: 0.88, blue: 0.74)
    private let muted = Color(red: 0.71, green: 0.80, blue: 0.92)

    private var status: String {
        if monitor.error != nil { return "ต้องตรวจสอบ" }
        switch monitor.state.status {
        case "running": return monitor.state.controlling == true ? "กำลังคุมแท็บ" : "กำลังรัน"
        case "pausing": return "กำลังพัก"
        case "paused": return "พักคิว"
        case "error": return "ต้องตรวจสอบ"
        case "completed": return "คิวเสร็จแล้ว"
        default: return "พร้อมดูคิว"
        }
    }

    private var statusColor: Color {
        if monitor.error != nil || monitor.state.status == "error" { return Color(red: 1, green: 0.68, blue: 0.73) }
        if monitor.state.status == "running" || monitor.state.status == "completed" { return mint }
        return blue
    }

    var body: some View {
        let state = monitor.state
        let shots = state.shots ?? []
        let completed = state.ready ?? 0
        let current = state.shot ?? "รอข้อมูลคิว"
        let size = panelSize(compact)
        VStack(alignment: .leading, spacing: compact ? 7 : 10) {
            HStack(spacing: 8) {
                Image(systemName: "film").foregroundStyle(blue).accessibilityHidden(true)
                Text("Meta Flow").font(noto(15, .bold))
                Spacer(minLength: 4)
                Text(status).font(noto(11, .semibold)).foregroundStyle(statusColor).lineLimit(1)
                windowControls
            }
            if !compact {
                Text(state.folder ?? "กำลังเชื่อมต่อ").font(noto(11)).foregroundStyle(muted).lineLimit(1)
            }
            HStack(alignment: .firstTextBaseline, spacing: 7) {
                Text("\(completed) / \(shots.count)").font(noto(compact ? 23 : 34, .bold)).monospacedDigit()
                Text("คลิปพร้อม").font(noto(11)).foregroundStyle(muted)
                Spacer()
                if !compact {
                    Text("รอ \(state.waiting ?? 0)").font(noto(12, .semibold)).foregroundStyle(muted)
                }
            }
            ProgressView(value: Double(completed), total: Double(max(1, shots.count)))
                .tint(blue).accessibilityLabel("ความคืบหน้าคิว")
            Text(current).font(noto(compact ? 11 : 14, .semibold)).lineLimit(1).help(state.scene ?? current)
            if !compact {
                Text(monitor.error ?? state.message ?? "")
                    .font(noto(11)).foregroundStyle(monitor.error == nil ? muted : statusColor)
                    .lineLimit(2).frame(height: 34, alignment: .topLeading)
                    .help(monitor.error ?? state.message ?? "")
                shotStrip(shots, currentIndex: state.index ?? 0)
            }
            workControls
            if !compact { opacityControls }
        }
        .padding(compact ? 12 : 16)
        .frame(width: size.width, height: size.height)
        .foregroundStyle(.white)
        .background {
            RoundedRectangle(cornerRadius: 17).fill(LinearGradient(colors: [
                Color(red: 0.08, green: 0.22, blue: 0.40), navy,
            ], startPoint: .topLeading, endPoint: .bottomTrailing))
        }
        .overlay(RoundedRectangle(cornerRadius: 17).strokeBorder(blue.opacity(0.28)).allowsHitTesting(false))
    }

    private var windowControls: some View {
        HStack(spacing: 2) {
            ChromeWindowControl(title: compact ? "+" : "−", enabled: true) {
                compact.toggle()
                setCompact(compact)
            }.frame(width: 25, height: 23)
                .accessibilityLabel(compact ? "ขยายหน้าต่างลอย" : "ย่อขนาดหน้าต่างลอย")
            ChromeWindowControl(title: "×", enabled: true, action: close)
                .frame(width: 25, height: 23).accessibilityLabel("ปิดหน้าต่างลอย")
        }
    }

    private var workControls: some View {
        let state = monitor.state
        let canPause = state.canPause ?? (state.status == "running")
        let canResume = state.canResume == true
        return HStack(spacing: 6) {
            if canPause || canResume {
                ChromeWindowControl(title: canPause ? "พักคิว" : "ทำต่ออัตโนมัติ", enabled: !monitor.toggling) {
                    monitor.perform(canPause ? "pauseQueue" : "resumeQueue")
                }.frame(width: 104, height: 25)
            }
            if !compact && state.canControl == true && state.controlling != true {
                ChromeWindowControl(title: "คุมแท็บงาน", enabled: !monitor.toggling) {
                    monitor.perform("enableControl")
                }.frame(width: 94, height: 25)
            }
            Spacer(minLength: 0)
            ChromeWindowControl(title: state.minimized == true ? "แสดง Chrome" : "ย่อ Chrome",
                                enabled: !monitor.toggling && state.hasWorkWindow != false) {
                monitor.perform("toggleChrome")
            }.frame(width: 112, height: 25)
        }
    }

    private var opacityControls: some View {
        HStack(spacing: 9) {
            Text("ความทึบ").font(noto(11)).foregroundStyle(muted)
            OverlayOpacityControl(value: Binding(get: { opacity }, set: { value in
                opacity = value
                setOpacity(value)
            })).frame(height: 18)
            Text("\(Int(opacity))%").font(noto(11)).monospacedDigit().foregroundStyle(muted)
                .frame(width: 36, alignment: .trailing)
        }
    }

    private func shotStrip(_ shots: [String], currentIndex: Int) -> some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 5) {
                ForEach(shots.indices, id: \.self) { position in
                    let finished = ["ready", "done"].contains(shots[position])
                    let color = finished ? mint : blue
                    let active = position + 1 == currentIndex
                    Text("\(position + 1)").font(noto(10, .bold)).monospacedDigit()
                        .frame(width: 24, height: 22)
                        .foregroundStyle(finished || active ? color : muted)
                        .background(color.opacity(active || finished ? 0.23 : 0.09))
                        .clipShape(RoundedRectangle(cornerRadius: 6))
                        .accessibilityLabel("ช็อต \(position + 1) \(finished ? "คลิปพร้อม" : active ? "ช็อตปัจจุบัน" : "อยู่ในคิว")")
                }
            }
        }.frame(height: 22)
    }
}

private final class FloatingPanel: NSPanel {
    override var canBecomeKey: Bool { true }
    override var canBecomeMain: Bool { false }
}

private final class AppDelegate: NSObject, NSApplicationDelegate {
    private let monitor = Monitor()
    private var panel: FloatingPanel?
    private var timer: Timer?
    private let preferences = UserDefaults(suiteName: "com.meta_flow.status") ?? .standard
    private let opacityKey = "overlayOpacity"
    private let compactKey = "overlayCompact"

    func applicationDidFinishLaunching(_ notification: Notification) {
        let compact = preferences.bool(forKey: compactKey)
        let rect = NSRect(origin: .zero, size: panelSize(compact))
        let window = FloatingPanel(contentRect: rect, styleMask: [.borderless, .nonactivatingPanel],
                                   backing: .buffered, defer: false)
        window.title = "Meta Flow — หน้าต่างลอย"
        window.isFloatingPanel = true
        window.level = .floating
        window.hidesOnDeactivate = false
        window.isMovableByWindowBackground = true
        window.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary]
        window.backgroundColor = .clear
        window.isOpaque = false
        window.hasShadow = true
        let opacity = min(100, max(30, preferences.object(forKey: opacityKey) as? Double ?? 100))
        window.alphaValue = opacity / 100
        let content = NSHostingView(rootView: MonitorView(
            monitor: monitor, opacity: opacity, compact: compact,
            setOpacity: { [weak self, weak window] value in
                window?.alphaValue = value / 100
                if let self { self.preferences.set(value, forKey: self.opacityKey) }
            },
            setCompact: { [weak self, weak window] compact in
                guard let self, let window else { return }
                self.preferences.set(compact, forKey: self.compactKey)
                let oldFrame = window.frame
                let size = panelSize(compact)
                let visible = window.screen?.visibleFrame
                let x = max(visible?.minX ?? oldFrame.minX, oldFrame.maxX - size.width)
                let y = max(visible?.minY ?? oldFrame.minY, oldFrame.maxY - size.height)
                window.setFrame(NSRect(origin: NSPoint(x: x, y: y), size: size), display: true)
            },
            close: { NSApp.terminate(nil) }
        ))
        if #available(macOS 13.0, *) { content.sizingOptions = [] }
        window.contentView = content
        if let screen = NSScreen.main?.visibleFrame {
            window.setFrameOrigin(NSPoint(x: screen.maxX - rect.width - 20, y: screen.maxY - rect.height - 20))
        } else {
            window.center()
        }
        window.orderFrontRegardless()
        panel = window
        timer = Timer.scheduledTimer(withTimeInterval: 2, repeats: true) { [weak self] _ in self?.monitor.poll() }
        DispatchQueue.global(qos: .utility).async { [weak self] in
            defer { DispatchQueue.main.async { NSApp.terminate(nil) } }
            do {
                while let header = try readBytes(4) {
                    let size = header.enumerated().reduce(0) { $0 | (Int($1.element) << ($1.offset * 8)) }
                    guard (1...65_536).contains(size), let data = try readBytes(size) else { return }
                    guard let message = try? JSONDecoder().decode(Update.self, from: data) else { continue }
                    DispatchQueue.main.async { [weak self] in
                        if message.type == "show" { self?.panel?.orderFrontRegardless() }
                        else { self?.monitor.update(message) }
                    }
                }
            } catch { return }
        }
        send("ready")
    }
}

@main private enum MetaFlowStatus {
    static func main() {
        registerNoto()
        let app = NSApplication.shared
        let delegate = AppDelegate()
        app.setActivationPolicy(.accessory)
        app.delegate = delegate
        withExtendedLifetime(delegate) { app.run() }
    }
}
