import AppKit
import ApplicationServices
import CoreGraphics
import Foundation

struct ConsentState: Codable {
    var version: Int = 1
    var screenShareEnabled: Bool = false
    var remoteControlEnabled: Bool = false
    var notifyOnConnect: Bool = true
    var hostAppInstalled: Bool = true
    var hostAppKind: String = "macos-app"
    var pausedUntilMs: UInt64 = 0
    var pauseReason: String = ""
    var updatedAt: UInt64 = 0
}

final class ConsentStore {
    let url: URL
    init() {
        let home = FileManager.default.homeDirectoryForCurrentUser
        url = home.appendingPathComponent(".config/gild-remote/consent.json")
    }
    func load() -> ConsentState {
        guard let data = try? Data(contentsOf: url),
              let state = try? JSONDecoder().decode(ConsentState.self, from: data) else {
            return ConsentState()
        }
        return state
    }
    func save(_ state: ConsentState) {
        var next = state
        next.hostAppInstalled = true
        next.hostAppKind = "macos-app"
        next.updatedAt = UInt64(Date().timeIntervalSince1970 * 1000)
        let dir = url.deletingLastPathComponent()
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        let enc = JSONEncoder()
        enc.outputFormatting = [.prettyPrinted, .sortedKeys]
        guard let data = try? enc.encode(next) else { return }
        let tmp = url.appendingPathExtension("tmp")
        try? data.write(to: tmp, options: .atomic)
        try? FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: tmp.path)
        _ = try? FileManager.default.replaceItemAt(url, withItemAt: tmp)
    }
}

final class AppDelegate: NSObject, NSApplicationDelegate {
    private let store = ConsentStore()
    private var statusItem: NSStatusItem!
    private var daemonProc: Process?
    private var refreshTimer: Timer?

    private let statusHeader = NSMenuItem(title: "Gild Remote Host", action: nil, keyEquivalent: "")
    private let shareItem = NSMenuItem(title: "이 Mac 화면 공유 허용", action: #selector(toggleShare), keyEquivalent: "")
    private let controlItem = NSMenuItem(title: "원격 마우스·키보드 제어 허용", action: #selector(toggleControl), keyEquivalent: "")
    private let pauseItem = NSMenuItem(title: "원격 제어 즉시 일시중단 (30초 Takeover)", action: #selector(triggerTakeoverPause), keyEquivalent: "")
    private let screenPermItem = NSMenuItem(title: "화면 기록 권한 요청 (Screen Recording)", action: #selector(requestScreenPerm), keyEquivalent: "")
    private let axPermItem = NSMenuItem(title: "손쉬운 사용 권한 요청 (Accessibility)", action: #selector(requestAxPerm), keyEquivalent: "")

    func applicationDidFinishLaunching(_ notification: Notification) {
        NSApp.setActivationPolicy(.accessory)
        statusItem = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
        let menu = NSMenu()
        statusHeader.isEnabled = false
        for item in [shareItem, controlItem, pauseItem, screenPermItem, axPermItem] {
            item.target = self
        }
        menu.addItem(statusHeader)
        menu.addItem(NSMenuItem.separator())
        menu.addItem(shareItem)
        menu.addItem(controlItem)
        menu.addItem(pauseItem)
        menu.addItem(NSMenuItem.separator())
        menu.addItem(screenPermItem)
        menu.addItem(axPermItem)
        menu.addItem(NSMenuItem.separator())
        let quitItem = NSMenuItem(title: "종료", action: #selector(quitApp), keyEquivalent: "q")
        quitItem.target = self
        menu.addItem(quitItem)
        statusItem.menu = menu

        var initState = store.load()
        initState.hostAppInstalled = true
        store.save(initState)
        refreshMenu()
        startGilddIfPresent()
        refreshTimer = Timer.scheduledTimer(withTimeInterval: 3.0, repeats: true) { [weak self] _ in
            self?.refreshMenu()
        }
    }

    func applicationWillTerminate(_ notification: Notification) {
        refreshTimer?.invalidate()
        daemonProc?.terminate()
    }

    private func startGilddIfPresent() {
        let home = FileManager.default.homeDirectoryForCurrentUser.path
        let candidates = ["\(home)/.local/bin/gildd", "/usr/local/bin/gildd", "/opt/homebrew/bin/gildd"]
        guard let bin = candidates.first(where: { FileManager.default.isExecutableFile(atPath: $0) }) else { return }
        let proc = Process()
        proc.executableURL = URL(fileURLWithPath: bin)
        proc.arguments = ["start"]
        try? proc.run()
        daemonProc = proc
    }

    private func refreshMenu() {
        let st = store.load()
        let nowMs = UInt64(Date().timeIntervalSince1970 * 1000)
        let paused = st.pausedUntilMs > nowMs
        let hasScreen = CGPreflightScreenCaptureAccess()
        let hasAx = AXIsProcessTrusted()

        let title: String
        let badge: String
        if !st.screenShareEnabled {
            title = "상태: 화면 공유 꺼짐 (비공개)"
            badge = "Gild"
        } else if paused {
            title = "상태: 일시중단됨 (Human Takeover)"
            badge = "Gild ⏸"
        } else if st.remoteControlEnabled {
            title = "상태: 화면 공유 + 원격 제어 활성"
            badge = "Gild ●"
        } else {
            title = "상태: 보기 전용 화면 공유 활성"
            badge = "Gild ○"
        }
        statusItem.button?.title = badge
        statusHeader.title = title
        shareItem.state = st.screenShareEnabled ? .on : .off
        controlItem.state = st.remoteControlEnabled ? .on : .off
        controlItem.isEnabled = st.screenShareEnabled
        pauseItem.title = paused ? "일시중단 해제 (재개)" : "원격 제어 즉시 일시중단 (30초 Takeover)"
        screenPermItem.title = hasScreen ? "화면 기록 권한: 허용됨 ✓" : "화면 기록 권한 요청 (Screen Recording)"
        axPermItem.title = hasAx ? "손쉬운 사용 권한: 허용됨 ✓" : "손쉬운 사용 권한 요청 (Accessibility)"
    }

    @objc private func toggleShare() {
        var st = store.load()
        st.screenShareEnabled.toggle()
        if !st.screenShareEnabled { st.remoteControlEnabled = false }
        st.pausedUntilMs = 0
        store.save(st)
        if st.screenShareEnabled && !CGPreflightScreenCaptureAccess() {
            CGRequestScreenCaptureAccess()
        }
        refreshMenu()
    }

    @objc private func toggleControl() {
        var st = store.load()
        st.remoteControlEnabled.toggle()
        if st.remoteControlEnabled {
            st.screenShareEnabled = true
            let opts = [kAXTrustedCheckOptionPrompt.takeUnretainedValue() as String: true] as CFDictionary
            _ = AXIsProcessTrustedWithOptions(opts)
        }
        store.save(st)
        refreshMenu()
    }

    @objc private func triggerTakeoverPause() {
        var st = store.load()
        let nowMs = UInt64(Date().timeIntervalSince1970 * 1000)
        if st.pausedUntilMs > nowMs {
            st.pausedUntilMs = 0
            st.pauseReason = ""
        } else {
            st.pausedUntilMs = nowMs + 30_000
            st.pauseReason = "human_takeover"
        }
        store.save(st)
        refreshMenu()
    }

    @objc private func requestScreenPerm() {
        CGRequestScreenCaptureAccess()
        if let u = URL(string: "x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture") {
            NSWorkspace.shared.open(u)
        }
        refreshMenu()
    }

    @objc private func requestAxPerm() {
        let opts = [kAXTrustedCheckOptionPrompt.takeUnretainedValue() as String: true] as CFDictionary
        _ = AXIsProcessTrustedWithOptions(opts)
        if let u = URL(string: "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility") {
            NSWorkspace.shared.open(u)
        }
        refreshMenu()
    }

    @objc private func quitApp() {
        NSApp.terminate(nil)
    }
}

let app = NSApplication.shared
let delegate = AppDelegate()
app.delegate = delegate
app.run()
