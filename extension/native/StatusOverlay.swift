import AppKit
import SwiftUI

private let panelSize = NSSize(width: 390, height: 288)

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
}

private final class Monitor: ObservableObject {
    @Published var state = Update(type: "status", message: "กำลังเชื่อมต่อ Meta Flow")
    @Published var error: String?
    @Published var toggling = false
    var toggleDeadline: Date?

    func toggleChrome() {
        toggling = true
        error = nil
        toggleDeadline = Date().addingTimeInterval(8)
        send("toggleChrome")
    }

    func update(_ message: Update) {
        switch message.type {
        case "status", "chromeChanged":
            state = message
            if message.type == "chromeChanged" { toggling = false }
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
    let minimized: Bool
    let busy: Bool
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
        button.target = context.coordinator
        button.action = #selector(Coordinator.toggle)
        return button
    }

    func updateNSView(_ button: NSButton, context: Context) {
        context.coordinator.action = action
        button.title = busy ? "กำลังสลับ…" : minimized ? "แสดง Chrome" : "ย่อ Chrome"
        button.isEnabled = !busy
    }
}

private struct MonitorView: View {
    @ObservedObject var monitor: Monitor
    let close: () -> Void

    private let canvas = Color(red: 0.10, green: 0.075, blue: 0.17)
    private let purple = Color(red: 0.73, green: 0.61, blue: 0.98)
    private let mint = Color(red: 0.49, green: 0.88, blue: 0.74)
    private let muted = Color(red: 0.77, green: 0.72, blue: 0.85)

    private var running: Bool { monitor.state.status == "running" }
    private var status: String {
        switch monitor.state.status {
        case "running": return "กำลังทำงาน"
        case "pausing": return "กำลังพัก"
        case "paused": return "พักคิว"
        case "error": return "ต้องตรวจสอบ"
        case "completed": return "จบคิว"
        default: return "พร้อมรัน"
        }
    }

    var body: some View {
        let state = monitor.state
        let shots = state.shots ?? []
        let index = state.index ?? 0
        VStack(alignment: .leading, spacing: 11) {
            HStack(spacing: 10) {
                Image(systemName: "film").font(.system(size: 17, weight: .semibold))
                    .frame(width: 35, height: 35).background(purple.opacity(0.18))
                    .clipShape(RoundedRectangle(cornerRadius: 9)).foregroundStyle(purple)
                    .accessibilityHidden(true)
                VStack(alignment: .leading, spacing: 2) {
                    Text("Meta Flow").font(.system(size: 16, weight: .bold))
                    Text(state.folder ?? "กำลังเชื่อมต่อ").font(.system(size: 11)).foregroundStyle(muted).lineLimit(1)
                }
                Spacer()
                Label(status, systemImage: "circle.fill")
                    .font(.system(size: 11, weight: .semibold)).foregroundStyle(running ? mint : purple)
                Button(action: close) { Image(systemName: "xmark").frame(width: 24, height: 24) }
                    .buttonStyle(.plain).accessibilityLabel("ปิดหน้าต่างลอย")
            }

            HStack(alignment: .firstTextBaseline, spacing: 8) {
                Text("\(state.ready ?? 0)").font(.system(size: 39, weight: .bold).monospacedDigit())
                Text("คลิปพร้อม").foregroundStyle(muted)
                Spacer()
                Text("รอ \(state.waiting ?? 0)").foregroundStyle(muted)
            }.font(.system(size: 13, weight: .semibold))

            Divider().overlay(purple.opacity(0.24))
            HStack {
                Text(state.shot ?? "—").lineLimit(1).font(.system(size: 13, weight: .bold))
                Spacer()
                if index > 0 { Text("\(index) / \(shots.count)").monospacedDigit().foregroundStyle(purple) }
            }
            Text(monitor.error ?? state.message ?? "")
                .font(.system(size: 12)).foregroundStyle(monitor.error == nil ? muted : Color(red: 1, green: 0.68, blue: 0.73))
                .lineLimit(2).frame(height: 34, alignment: .topLeading)
                .help(monitor.error ?? state.message ?? "")

            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 6) {
                    ForEach(shots.indices, id: \.self) { position in
                        let finished = ["ready", "done"].contains(shots[position])
                        let active = position + 1 == index
                        Text("\(position + 1)").font(.system(size: 10, weight: .bold).monospacedDigit())
                            .frame(width: 24, height: 24)
                            .background((finished ? mint : purple).opacity(active || finished ? 0.25 : 0.09))
                            .clipShape(Circle())
                            .overlay(Circle().strokeBorder(finished ? mint : purple.opacity(active ? 1 : 0.32)))
                            .accessibilityLabel("ช็อต \(position + 1) \(finished ? "คลิปพร้อม" : active ? "ช็อตปัจจุบัน" : "อยู่ในคิว")")
                    }
                }
            }.frame(height: 24)
            HStack {
                Text(state.scene ?? "").font(.system(size: 11)).foregroundStyle(muted).lineLimit(1)
                Spacer()
                ChromeWindowControl(minimized: state.minimized == true, busy: monitor.toggling, action: monitor.toggleChrome)
                    .frame(width: 130, height: 28)
            }
        }
        .padding(16)
        .frame(width: panelSize.width, height: panelSize.height)
        .foregroundStyle(.white)
        .background(RoundedRectangle(cornerRadius: 19).fill(canvas))
        .overlay(RoundedRectangle(cornerRadius: 19).strokeBorder(purple.opacity(0.33)).allowsHitTesting(false))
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

    func applicationDidFinishLaunching(_ notification: Notification) {
        let rect = NSRect(origin: .zero, size: panelSize)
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
        window.contentView = NSHostingView(rootView: MonitorView(monitor: monitor, close: { NSApp.terminate(nil) }))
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
        let app = NSApplication.shared
        let delegate = AppDelegate()
        app.setActivationPolicy(.accessory)
        app.delegate = delegate
        withExtendedLifetime(delegate) { app.run() }
    }
}
