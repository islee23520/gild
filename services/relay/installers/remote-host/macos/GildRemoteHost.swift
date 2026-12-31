import AppKit
import ApplicationServices
import AVFoundation
import Carbon
import CoreGraphics
import CoreMedia
import Darwin
import Foundation
import ScreenCaptureKit

private let gildEventTag: Int64 = 0x47494C44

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
    let dirUrl: URL
    let url: URL
    let sockPath: String

    init() {
        let home = FileManager.default.homeDirectoryForCurrentUser
        dirUrl = home.appendingPathComponent(".config/gild-remote")
        url = dirUrl.appendingPathComponent("consent.json")
        sockPath = dirUrl.appendingPathComponent("host.sock").path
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
        try? FileManager.default.createDirectory(at: dirUrl, withIntermediateDirectories: true)
        let enc = JSONEncoder()
        enc.outputFormatting = [.prettyPrinted, .sortedKeys]
        guard let data = try? enc.encode(next) else { return }
        let tmp = url.appendingPathExtension("tmp")
        try? data.write(to: tmp, options: .atomic)
        try? FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: tmp.path)
        _ = try? FileManager.default.replaceItemAt(url, withItemAt: tmp)
    }
}

final class HostIpcServer {
    private let sockPath: String
    private let onRequestPermissions: (String) -> Void
    private let consentStore = ConsentStore()
    private var listenFd: Int32 = -1
    private var stopped = false
    private let acceptQueue = DispatchQueue(label: "dev.gild.remote-host.ipc.accept", qos: .userInitiated)
    private let workQueue = DispatchQueue(label: "dev.gild.remote-host.ipc.work", qos: .userInitiated, attributes: .concurrent)
    private var lastKoreanSourceId: String?
    private var lastLatinSourceId: String?
    private let inputStateLock = NSLock()
    private let hidEventSource = CGEventSource(stateID: .hidSystemState)
    private var pressedKeyCodes = Set<CGKeyCode>()
    private var pressedButtons = Set<String>()
    private var lastCursorPos = CGPoint.zero

    init(sockPath: String, onRequestPermissions: @escaping (String) -> Void) {
        self.sockPath = sockPath
        self.onRequestPermissions = onRequestPermissions
    }

    func start() {
        signal(SIGPIPE, SIG_IGN)
        let dir = (sockPath as NSString).deletingLastPathComponent
        try? FileManager.default.createDirectory(atPath: dir, withIntermediateDirectories: true)
        unlink(sockPath)

        let fd = socket(AF_UNIX, SOCK_STREAM, 0)
        guard fd >= 0 else { return }

        var addr = sockaddr_un()
        addr.sun_family = sa_family_t(AF_UNIX)
        let pathBytes = Array(sockPath.utf8)
        let maxLen = MemoryLayout.size(ofValue: addr.sun_path) - 1
        guard pathBytes.count <= maxLen else {
            close(fd)
            return
        }
        withUnsafeMutablePointer(to: &addr.sun_path.0) { ptr in
            ptr.initialize(repeating: 0, count: maxLen + 1)
            for (i, b) in pathBytes.enumerated() {
                ptr.advanced(by: i).pointee = CChar(bitPattern: b)
            }
        }

        let bindOk = withUnsafePointer(to: &addr) { ptr -> Int32 in
            ptr.withMemoryRebound(to: sockaddr.self, capacity: 1) { saPtr in
                bind(fd, saPtr, socklen_t(MemoryLayout<sockaddr_un>.size))
            }
        }
        guard bindOk == 0 else {
            close(fd)
            return
        }
        chmod(sockPath, 0o600)
        guard listen(fd, 16) == 0 else {
            close(fd)
            unlink(sockPath)
            return
        }

        listenFd = fd
        acceptQueue.async { [weak self] in
            self?.acceptLoop()
        }
    }

    func stop() {
        stopped = true
        if listenFd >= 0 {
            close(listenFd)
            listenFd = -1
        }
        unlink(sockPath)
    }

    private func acceptLoop() {
        while !stopped && listenFd >= 0 {
            let clientFd = accept(listenFd, nil, nil)
            if clientFd < 0 {
                if errno == EINTR { continue }
                break
            }
            workQueue.async { [weak self] in
                self?.handleClient(clientFd)
            }
        }
    }

    private func handleClient(_ fd: Int32) {
        defer { close(fd) }
        var tv = timeval(tv_sec: 12, tv_usec: 0)
        setsockopt(fd, SOL_SOCKET, SO_RCVTIMEO, &tv, socklen_t(MemoryLayout<timeval>.size))
        setsockopt(fd, SOL_SOCKET, SO_SNDTIMEO, &tv, socklen_t(MemoryLayout<timeval>.size))

        var buf = Data()
        var chunk = [UInt8](repeating: 0, count: 4096)
        while buf.count < 65536 {
            let n = read(fd, &chunk, chunk.count)
            if n <= 0 { break }
            buf.append(contentsOf: chunk[0..<n])
            if buf.contains(0x0A) { break }
        }
        if let nl = buf.firstIndex(of: 0x0A) {
            buf = buf.subdata(in: 0..<nl)
        }
        let resp: [String: Any]
        if let obj = try? JSONSerialization.jsonObject(with: buf) as? [String: Any] {
            let cmd = (obj["cmd"] as? String ?? "").lowercased()
            if cmd == "audio_stream" || cmd == "audio_probe" {
                var one: Int32 = 1
                setsockopt(fd, SOL_SOCKET, SO_NOSIGPIPE, &one, socklen_t(MemoryLayout<Int32>.size))
                var stv = timeval(tv_sec: 2, tv_usec: 0)
                setsockopt(fd, SOL_SOCKET, SO_SNDTIMEO, &stv, socklen_t(MemoryLayout<timeval>.size))
                if #available(macOS 13.0, *) {
                    let sem = DispatchSemaphore(value: 0)
                    let cap = SystemAudioCapture(targetFd: fd) { sem.signal() }
                    cap.start(probeOnly: cmd == "audio_probe")
                    sem.wait()
                } else {
                    let errLine = "{\"ok\":false,\"error\":\"macos_13_required\"}\n"
                    _ = errLine.withCString { Darwin.write(fd, $0, strlen($0)) }
                }
                return
            }
            resp = dispatch(obj)
        } else {
            resp = ["ok": false, "error": "invalid json request"]
        }
        if var out = try? JSONSerialization.data(withJSONObject: resp) {
            out.append(0x0A)
            out.withUnsafeBytes { raw in
                guard let base = raw.baseAddress else { return }
                var sent = 0
                while sent < out.count {
                    let w = write(fd, base.advanced(by: sent), out.count - sent)
                    if w <= 0 { break }
                    sent += w
                }
            }
        }
    }

    private func macosVersionInfo() -> (String, Int) {
        let v = ProcessInfo.processInfo.operatingSystemVersion
        return ("\(v.majorVersion).\(v.minorVersion).\(v.patchVersion)", v.majorVersion)
    }

    private func permissionsDict() -> [String: Any] {
        let (ver, major) = macosVersionInfo()
        return [
            "screenRecording": CGPreflightScreenCaptureAccess(),
            "accessibility": AXIsProcessTrusted(),
            "postEvent": CGPreflightPostEventAccess(),
            "inputMonitoring": CGPreflightListenEventAccess(),
            "macosVersion": ver,
            "macosMajor": major,
            "needsLocalNetwork": major >= 15,
            "needsInputMonitoring": major >= 13,
        ]
    }

    private func listDisplays() -> [[String: Any]] {
        var ids = [CGDirectDisplayID](repeating: 0, count: 16)
        var count: UInt32 = 0
        guard CGGetActiveDisplayList(16, &ids, &count) == .success, count > 0 else {
            return []
        }
        let mainId = CGMainDisplayID()
        var out: [[String: Any]] = []
        for i in 0..<Int(count) {
            let did = ids[i]
            let b = CGDisplayBounds(did)
            out.append([
                "id": "\(i + 1)",
                "name": "Display \(i + 1)",
                "x": Int(round(b.origin.x)),
                "y": Int(round(b.origin.y)),
                "width": Int(round(b.size.width)),
                "height": Int(round(b.size.height)),
                "primary": did == mainId,
            ])
        }
        return out
    }

    private func runProcess(_ path: String, _ args: [String], timeoutSec: TimeInterval = 8.0) -> (Int32, String) {
        let proc = Process()
        proc.executableURL = URL(fileURLWithPath: path)
        proc.arguments = args
        let errPipe = Pipe()
        proc.standardOutput = FileHandle.nullDevice
        proc.standardError = errPipe
        do {
            try proc.run()
        } catch {
            return (1, error.localizedDescription)
        }
        let deadline = Date().addingTimeInterval(timeoutSec)
        while proc.isRunning && Date() < deadline {
            Thread.sleep(forTimeInterval: 0.02)
        }
        if proc.isRunning {
            proc.terminate()
            return (124, "command timed out")
        }
        let errData = errPipe.fileHandleForReading.readDataToEndOfFile()
        let errStr = String(data: errData, encoding: .utf8)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        return (proc.terminationStatus, errStr)
    }

    private func captureFrame(_ req: [String: Any]) -> [String: Any] {
        let outPath = (req["outPath"] as? String ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        guard !outPath.isEmpty else {
            return ["ok": false, "error": "outPath required", "permissions": permissionsDict()]
        }
        let displayId = (req["displayId"] as? String ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        var args = ["-x", "-t", "jpg"]
        if let n = Int(displayId), n > 0 {
            args += ["-D", "\(n)"]
        }
        args.append(outPath)

        var (rc, err) = runProcess("/usr/sbin/screencapture", args, timeoutSec: 8.0)
        if (rc != 0 || !FileManager.default.fileExists(atPath: outPath)) && err.lowercased().contains("could not create image from display") {
            _ = runProcess("/usr/bin/caffeinate", ["-u", "-t", "2"], timeoutSec: 2.0)
            Thread.sleep(forTimeInterval: 0.18)
            (rc, err) = runProcess("/usr/sbin/screencapture", args, timeoutSec: 8.0)
        }
        let perms = permissionsDict()
        let fsize = (try? FileManager.default.attributesOfItem(atPath: outPath)[.size] as? NSNumber)?.intValue ?? 0
        guard rc == 0, fsize > 0 else {
            let msg: String
            if (perms["screenRecording"] as? Bool) == false {
                msg = "macOS 화면 기록(Screen Recording) 권한에서 'Gild Remote Host'를 켜 주세요."
            } else if err.lowercased().contains("could not create image") {
                msg = "Mac 디스플레이가 절전/잠금 상태여서 캡처할 수 없습니다 (\(err))."
            } else {
                msg = err.isEmpty ? "화면 캡처에 실패했습니다." : err
            }
            return ["ok": false, "code": "permission_missing", "error": msg, "permissions": perms]
        }
        return [
            "ok": true,
            "outPath": outPath,
            "backend": "gildhost-screencapture",
            "displays": listDisplays(),
            "permissions": perms,
        ]
    }

    private func postEvent(_ ev: CGEvent?) {
        guard let ev = ev else { return }
        ev.setIntegerValueField(.eventSourceUserData, value: gildEventTag)
        ev.post(tap: .cghidEventTap)
    }

    private func runOnMain<T>(_ block: () -> T) -> T {
        if Thread.isMainThread { return block() }
        return DispatchQueue.main.sync(execute: block)
    }

    private func tisString(_ src: TISInputSource, _ key: CFString) -> String? {
        guard let raw = TISGetInputSourceProperty(src, key) else { return nil }
        return Unmanaged<CFTypeRef>.fromOpaque(raw).takeUnretainedValue() as? String
    }

    private func isKoreanSource(_ id: String) -> Bool {
        let lower = id.lowercased()
        return lower.contains("korean") || lower.contains("hangul")
    }

    private func currentInputSourceId() -> String {
        guard let src = TISCopyCurrentKeyboardInputSource()?.takeRetainedValue() else { return "" }
        return tisString(src, kTISPropertyInputSourceID) ?? ""
    }

    private func listSelectableSources() -> [(id: String, src: TISInputSource)] {
        let filter: [CFString: Any] = [
            kTISPropertyInputSourceCategory: kTISCategoryKeyboardInputSource as Any,
            kTISPropertyInputSourceIsSelectCapable: true,
        ]
        guard let cfList = TISCreateInputSourceList(filter as CFDictionary, false)?.takeRetainedValue() as? [TISInputSource] else {
            return []
        }
        return cfList.compactMap { src in
            guard let sid = tisString(src, kTISPropertyInputSourceID), !sid.isEmpty else { return nil }
            return (sid, src)
        }
    }

    private func imePayload(_ sourceId: String) -> [String: Any] {
        let ko = isKoreanSource(sourceId)
        return [
            "ok": true,
            "lang": ko ? "ko" : "en",
            "mode": ko ? "native" : "latin",
            "sourceId": sourceId,
            "label": ko ? "한" : "EN",
            "backend": "tis",
        ]
    }

    private func readInputSwitchHotkey() -> (keyCode: CGKeyCode, flags: CGEventFlags)? {
        let plistUrl = FileManager.default.homeDirectoryForCurrentUser
            .appendingPathComponent("Library/Preferences/com.apple.symbolichotkeys.plist")
        guard let dict = NSDictionary(contentsOf: plistUrl) as? [String: Any],
              let hotkeys = dict["AppleSymbolicHotKeys"] as? [String: Any] else {
            return nil
        }
        for key in ["60", "61"] {
            guard let entry = hotkeys[key] as? [String: Any],
                  (entry["enabled"] as? Bool) == true,
                  let val = entry["value"] as? [String: Any],
                  let params = val["parameters"] as? [NSNumber],
                  params.count >= 3 else { continue }
            let kc = params[1].intValue
            let mod = params[2].uint64Value
            if kc >= 0 && kc <= 0xFFFF {
                return (CGKeyCode(kc), CGEventFlags(rawValue: mod))
            }
        }
        return nil
    }

    private func postInputSwitchHotkey(_ hk: (keyCode: CGKeyCode, flags: CGEventFlags)) {
        let flags = hk.flags.union(.maskNonCoalesced)
        for down in [true, false] {
            if let ev = CGEvent(keyboardEventSource: hidEventSource, virtualKey: hk.keyCode, keyDown: down) {
                ev.flags = flags
                postEvent(ev)
            }
        }
    }

    private func handleIme(_ req: [String: Any]) -> [String: Any] {
        let action = (req["action"] as? String ?? "get").lowercased()
        let reqSourceId = (req["sourceId"] as? String ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        let lang = (req["lang"] as? String ?? "").lowercased()
        let prep: (curId: String, targetId: String?, count: Int, latinId: String?, err: String?) = runOnMain {
            let curId = currentInputSourceId()
            if !curId.isEmpty {
                if isKoreanSource(curId) { lastKoreanSourceId = curId } else { lastLatinSourceId = curId }
            }
            let sources = listSelectableSources()
            if lastKoreanSourceId == nil {
                lastKoreanSourceId = sources.first(where: { $0.id.localizedCaseInsensitiveContains("2setkorean") })?.id
                    ?? sources.first(where: { isKoreanSource($0.id) })?.id
            }
            if lastLatinSourceId == nil {
                lastLatinSourceId = sources.first(where: { $0.id == "com.apple.keylayout.ABC" })?.id
                    ?? sources.first(where: { $0.id == "com.apple.keylayout.US" })?.id
                    ?? sources.first(where: { $0.id.contains(".keylayout.") && !isKoreanSource($0.id) })?.id
                    ?? sources.first(where: { !isKoreanSource($0.id) })?.id
            }
            if action == "get" { return (curId, curId, sources.count, lastLatinSourceId, nil) }
            let wantedId: String?
            if !reqSourceId.isEmpty {
                wantedId = reqSourceId
            } else if action == "toggle" {
                wantedId = isKoreanSource(curId) ? lastLatinSourceId : lastKoreanSourceId
            } else if action == "set" {
                if lang == "ko" || lang == "korean" || lang == "hangul" { wantedId = lastKoreanSourceId }
                else if lang == "en" || lang == "latin" || lang == "abc" || lang == "us" { wantedId = lastLatinSourceId }
                else { return (curId, nil, sources.count, lastLatinSourceId, "unsupported ime lang: \(lang)") }
            } else {
                return (curId, nil, sources.count, lastLatinSourceId, "unknown ime action: \(action)")
            }
            return (curId, wantedId, sources.count, lastLatinSourceId, nil)
        }
        if let err = prep.err { return ["ok": false, "error": err, "sourceId": prep.curId, "backend": "tis"] }
        if action == "get" { return imePayload(prep.curId) }
        guard let targetId = prep.targetId, !targetId.isEmpty else {
            return ["ok": false, "error": "matching input source not enabled", "sourceId": prep.curId, "backend": "tis"]
        }
        if targetId == prep.curId { return imePayload(prep.curId) }
        let wantKo = isKoreanSource(targetId)
        if let hk = readInputSwitchHotkey() {
            let maxTries = max(1, min(prep.count, 4))
            for _ in 0..<maxTries {
                postInputSwitchHotkey(hk)
                Thread.sleep(forTimeInterval: 0.06)
                let afterId = runOnMain { self.currentInputSourceId() }
                if !afterId.isEmpty && (afterId == targetId || (reqSourceId.isEmpty && isKoreanSource(afterId) == wantKo)) {
                    runOnMain {
                        if self.isKoreanSource(afterId) { self.lastKoreanSourceId = afterId } else { self.lastLatinSourceId = afterId }
                    }
                    return imePayload(afterId)
                }
            }
        }
        if wantKo, let latId = prep.latinId, latId != prep.curId {
            runOnMain {
                if let lat = self.listSelectableSources().first(where: { $0.id == latId }) {
                    TISSelectInputSource(lat.src)
                }
            }
            Thread.sleep(forTimeInterval: 0.03)
        }
        return runOnMain {
            let sources = self.listSelectableSources()
            guard let match = sources.first(where: { $0.id == targetId }) else {
                return ["ok": false, "error": "input source not selectable: \(targetId)", "sourceId": prep.curId, "backend": "tis"]
            }
            let status = TISSelectInputSource(match.src)
            if status != noErr {
                return ["ok": false, "error": "TISSelectInputSource failed (\(status))", "sourceId": prep.curId, "backend": "tis"]
            }
            let updatedId = self.currentInputSourceId()
            let effectiveId = (!updatedId.isEmpty && updatedId != prep.curId) ? updatedId : targetId
            if self.isKoreanSource(effectiveId) { self.lastKoreanSourceId = effectiveId } else { self.lastLatinSourceId = effectiveId }
            return self.imePayload(effectiveId)
        }
    }

    private func resolvePoint(_ req: [String: Any]) -> CGPoint {
        if let ax = (req["ax"] as? NSNumber)?.doubleValue,
           let ay = (req["ay"] as? NSNumber)?.doubleValue {
            let pt = CGPoint(x: round(ax), y: round(ay))
            inputStateLock.lock(); lastCursorPos = pt; inputStateLock.unlock()
            return pt
        }
        if let disp = req["disp"] as? [String: Any] {
            let nx = max(0.0, min(1.0, (req["x"] as? NSNumber)?.doubleValue ?? 0.5))
            let ny = max(0.0, min(1.0, (req["y"] as? NSNumber)?.doubleValue ?? 0.5))
            let dx0 = (disp["x"] as? NSNumber)?.doubleValue ?? 0.0
            let dy0 = (disp["y"] as? NSNumber)?.doubleValue ?? 0.0
            let dw = max(1.0, (disp["width"] as? NSNumber)?.doubleValue ?? 1920.0)
            let dh = max(1.0, (disp["height"] as? NSNumber)?.doubleValue ?? 1080.0)
            let pt = CGPoint(x: round(dx0 + nx * dw), y: round(dy0 + ny * dh))
            inputStateLock.lock(); lastCursorPos = pt; inputStateLock.unlock()
            return pt
        }
        if let loc = CGEvent(source: nil)?.location {
            inputStateLock.lock(); lastCursorPos = loc; inputStateLock.unlock()
            return loc
        }
        inputStateLock.lock(); let pt = lastCursorPos; inputStateLock.unlock()
        return pt
    }

    private func mouseButtonTypes(_ btn: String) -> (dn: CGEventType, up: CGEventType, drag: CGEventType, mb: CGMouseButton) {
        switch btn {
        case "right": return (.rightMouseDown, .rightMouseUp, .rightMouseDragged, .right)
        case "middle": return (.otherMouseDown, .otherMouseUp, .otherMouseDragged, .center)
        default: return (.leftMouseDown, .leftMouseUp, .leftMouseDragged, .left)
        }
    }

    private func handleRawInput(_ req: [String: Any]) -> [String: Any] {
        guard AXIsProcessTrusted() else {
            return [
                "ok": false,
                "code": "permission_missing",
                "error": "macOS 손쉬운 사용(Accessibility) 권한에서 'Gild Remote Host'를 켜 주세요.",
                "permissions": permissionsDict(),
            ]
        }
        let kind = (req["t"] as? String ?? "").lowercased()
        switch kind {
        case "move":
            let pt = resolvePoint(req)
            inputStateLock.lock()
            let activeBtn = pressedButtons.contains("left") ? "left"
                : (pressedButtons.contains("right") ? "right"
                    : (pressedButtons.contains("middle") ? "middle" : ""))
            inputStateLock.unlock()
            let mt: CGEventType
            let mb: CGMouseButton
            if activeBtn.isEmpty {
                mt = .mouseMoved; mb = .left
            } else {
                let info = mouseButtonTypes(activeBtn)
                mt = info.drag; mb = info.mb
            }
            postEvent(CGEvent(mouseEventSource: nil, mouseType: mt, mouseCursorPosition: pt, mouseButton: mb))
            return ["ok": true, "backend": "gildhost-cgevent"]
        case "mouse":
            let action = (req["action"] as? String ?? "click").lowercased()
            let rawBtn = (req["btn"] as? String ?? req["button"] as? String ?? "left").lowercased()
            let btn = (rawBtn == "right" || rawBtn == "middle") ? rawBtn : "left"
            let cnt = max(1, min(3, (req["count"] as? NSNumber)?.intValue ?? 1))
            let pt = resolvePoint(req)
            let info = mouseButtonTypes(btn)
            if action == "down" {
                inputStateLock.lock(); pressedButtons.insert(btn); inputStateLock.unlock()
                if let ev = CGEvent(mouseEventSource: nil, mouseType: info.dn, mouseCursorPosition: pt, mouseButton: info.mb) {
                    ev.setIntegerValueField(.mouseEventClickState, value: Int64(cnt))
                    postEvent(ev)
                }
            } else if action == "up" {
                inputStateLock.lock(); pressedButtons.remove(btn); inputStateLock.unlock()
                if let ev = CGEvent(mouseEventSource: nil, mouseType: info.up, mouseCursorPosition: pt, mouseButton: info.mb) {
                    ev.setIntegerValueField(.mouseEventClickState, value: Int64(cnt))
                    postEvent(ev)
                }
            } else {
                for i in 1...cnt {
                    if let e1 = CGEvent(mouseEventSource: nil, mouseType: info.dn, mouseCursorPosition: pt, mouseButton: info.mb) {
                        e1.setIntegerValueField(.mouseEventClickState, value: Int64(i))
                        postEvent(e1)
                    }
                    if let e2 = CGEvent(mouseEventSource: nil, mouseType: info.up, mouseCursorPosition: pt, mouseButton: info.mb) {
                        e2.setIntegerValueField(.mouseEventClickState, value: Int64(i))
                        postEvent(e2)
                    }
                }
            }
            return ["ok": true, "backend": "gildhost-cgevent"]
        case "wheel":
            if req["ax"] != nil || req["disp"] != nil {
                let pt = resolvePoint(req)
                postEvent(CGEvent(mouseEventSource: nil, mouseType: .mouseMoved, mouseCursorPosition: pt, mouseButton: .left))
            }
            let sdy = Int32(round((req["dy"] as? NSNumber)?.doubleValue ?? 0.0))
            let sdx = Int32(round((req["dx"] as? NSNumber)?.doubleValue ?? 0.0))
            postEvent(CGEvent(scrollWheelEvent2Source: nil, units: .line, wheelCount: 2, wheel1: -sdy, wheel2: -sdx, wheel3: 0))
            return ["ok": true, "backend": "gildhost-cgevent"]
        case "key":
            guard let kcNum = (req["cgKeyCode"] as? NSNumber)?.intValue, kcNum >= 0, kcNum <= 0xFFFF else {
                return ["ok": false, "error": "valid cgKeyCode required"]
            }
            let kc = CGKeyCode(kcNum)
            let isDown = (req["action"] as? String ?? "down").lowercased() != "up"
            inputStateLock.lock()
            if isDown { pressedKeyCodes.insert(kc) } else { pressedKeyCodes.remove(kc) }
            inputStateLock.unlock()
            if let ev = CGEvent(keyboardEventSource: hidEventSource, virtualKey: kc, keyDown: isDown) {
                let rawFlags = (req["flags"] as? NSNumber)?.uint64Value ?? 0
                ev.flags = CGEventFlags(rawValue: rawFlags | CGEventFlags.maskNonCoalesced.rawValue)
                postEvent(ev)
            }
            return ["ok": true, "backend": "gildhost-cgevent"]
        case "text":
            let text = String((req["text"] as? String ?? "").prefix(400))
            for ch in text {
                let u16 = Array(String(ch).utf16)
                for down in [true, false] {
                    if let ev = CGEvent(keyboardEventSource: nil, virtualKey: 0, keyDown: down) {
                        u16.withUnsafeBufferPointer { bp in
                            if let base = bp.baseAddress {
                                ev.keyboardSetUnicodeString(stringLength: u16.count, unicodeString: base)
                            }
                        }
                        postEvent(ev)
                    }
                }
            }
            return ["ok": true, "backend": "gildhost-cgevent"]
        case "release_all":
            inputStateLock.lock()
            let keys = Array(pressedKeyCodes)
            let btns = Array(pressedButtons)
            let pt = lastCursorPos
            pressedKeyCodes.removeAll()
            pressedButtons.removeAll()
            inputStateLock.unlock()
            for kc in keys {
                if let ev = CGEvent(keyboardEventSource: hidEventSource, virtualKey: kc, keyDown: false) {
                    ev.flags = [.maskNonCoalesced]
                    postEvent(ev)
                }
            }
            for btn in btns {
                let info = mouseButtonTypes(btn)
                postEvent(CGEvent(mouseEventSource: nil, mouseType: info.up, mouseCursorPosition: pt, mouseButton: info.mb))
            }
            return ["ok": true, "releasedKeys": keys.count, "releasedButtons": btns.count, "backend": "gildhost-cgevent"]
        default:
            return ["ok": false, "error": "unknown raw_input type: \(kind)"]
        }
    }

    private func applyInput(_ req: [String: Any]) -> [String: Any] {
        guard AXIsProcessTrusted() else {
            return [
                "ok": false,
                "code": "permission_missing",
                "error": "macOS 손쉬운 사용(Accessibility) 권한에서 'Gild Remote Host'를 켜 주세요.",
                "permissions": permissionsDict(),
            ]
        }
        guard let payload = req["payload"] as? [String: Any],
              let disp = req["display"] as? [String: Any] else {
            return ["ok": false, "error": "payload and display required"]
        }
        let kind = (payload["kind"] as? String ?? "").lowercased()
        let nx = max(0.0, min(1.0, (payload["x"] as? NSNumber)?.doubleValue ?? 0.5))
        let ny = max(0.0, min(1.0, (payload["y"] as? NSNumber)?.doubleValue ?? 0.5))
        let dx0 = (disp["x"] as? NSNumber)?.doubleValue ?? 0.0
        let dy0 = (disp["y"] as? NSNumber)?.doubleValue ?? 0.0
        let dw = max(1.0, (disp["width"] as? NSNumber)?.doubleValue ?? 1920.0)
        let dh = max(1.0, (disp["height"] as? NSNumber)?.doubleValue ?? 1080.0)
        let pt = CGPoint(x: round(dx0 + nx * dw), y: round(dy0 + ny * dh))

        if kind == "move" {
            postEvent(CGEvent(mouseEventSource: nil, mouseType: .mouseMoved, mouseCursorPosition: pt, mouseButton: .left))
            return ["ok": true, "backend": "gildhost-cgevent"]
        }
        if kind == "click" {
            let btn = (payload["button"] as? String ?? "left").lowercased()
            let cnt = max(1, min(3, (payload["count"] as? NSNumber)?.intValue ?? 1))
            let (dn, up, mb): (CGEventType, CGEventType, CGMouseButton) = {
                switch btn {
                case "right": return (.rightMouseDown, .rightMouseUp, .right)
                case "middle": return (.otherMouseDown, .otherMouseUp, .center)
                default: return (.leftMouseDown, .leftMouseUp, .left)
                }
            }()
            for i in 1...cnt {
                if let e1 = CGEvent(mouseEventSource: nil, mouseType: dn, mouseCursorPosition: pt, mouseButton: mb) {
                    e1.setIntegerValueField(.mouseEventClickState, value: Int64(i))
                    postEvent(e1)
                }
                if let e2 = CGEvent(mouseEventSource: nil, mouseType: up, mouseCursorPosition: pt, mouseButton: mb) {
                    e2.setIntegerValueField(.mouseEventClickState, value: Int64(i))
                    postEvent(e2)
                }
            }
            return ["ok": true, "backend": "gildhost-cgevent"]
        }
        if kind == "scroll" {
            postEvent(CGEvent(mouseEventSource: nil, mouseType: .mouseMoved, mouseCursorPosition: pt, mouseButton: .left))
            let sdy = Int32(round((payload["dy"] as? NSNumber)?.doubleValue ?? 0.0))
            let sdx = Int32(round((payload["dx"] as? NSNumber)?.doubleValue ?? 0.0))
            postEvent(CGEvent(scrollWheelEvent2Source: nil, units: .line, wheelCount: 2, wheel1: -sdy, wheel2: -sdx, wheel3: 0))
            return ["ok": true, "backend": "gildhost-cgevent"]
        }
        if kind == "text" {
            let text = String((payload["text"] as? String ?? "").prefix(400))
            for ch in text {
                let u16 = Array(String(ch).utf16)
                for down in [true, false] {
                    if let ev = CGEvent(keyboardEventSource: nil, virtualKey: 0, keyDown: down) {
                        u16.withUnsafeBufferPointer { bp in
                            if let base = bp.baseAddress {
                                ev.keyboardSetUnicodeString(stringLength: u16.count, unicodeString: base)
                            }
                        }
                        postEvent(ev)
                    }
                }
            }
            return ["ok": true, "backend": "gildhost-cgevent"]
        }
        if kind == "key" {
            let kmap: [String: CGKeyCode] = [
                "enter": 36, "return": 36, "tab": 48, "space": 49, "backspace": 51, "escape": 53, "esc": 53,
                "delete": 117, "left": 123, "right": 124, "down": 125, "up": 126, "home": 115, "end": 119,
                "pageup": 116, "pagedown": 121,
                "a": 0, "s": 1, "d": 2, "f": 3, "h": 4, "g": 5, "z": 6, "x": 7, "c": 8, "v": 9, "b": 11, "q": 12,
                "w": 13, "e": 14, "r": 15, "y": 16, "t": 17, "1": 18, "2": 19, "3": 20, "4": 21, "6": 22, "5": 23,
                "9": 25, "7": 26, "8": 28, "0": 29, "o": 31, "u": 32, "i": 34, "p": 35, "l": 37, "j": 38, "k": 40,
                "n": 45, "m": 46,
            ]
            let key = (payload["key"] as? String ?? "").lowercased()
            guard let kc = kmap[key] else {
                return ["ok": false, "error": "unsupported key on macOS"]
            }
            let mods = (payload["modifiers"] as? [String] ?? []).map { $0.lowercased() }
            var flags: CGEventFlags = []
            for m in mods {
                switch m {
                case "shift": flags.insert(.maskShift)
                case "ctrl": flags.insert(.maskControl)
                case "alt": flags.insert(.maskAlternate)
                case "cmd", "meta", "super": flags.insert(.maskCommand)
                default: break
                }
            }
            for down in [true, false] {
                if let ev = CGEvent(keyboardEventSource: nil, virtualKey: kc, keyDown: down) {
                    if !flags.isEmpty { ev.flags = flags }
                    postEvent(ev)
                }
            }
            return ["ok": true, "backend": "gildhost-cgevent"]
        }
        return ["ok": false, "error": "unknown input kind: \(kind)"]
    }

    private func dispatch(_ req: [String: Any]) -> [String: Any] {
        let cmd = (req["cmd"] as? String ?? "").lowercased()
        let nowMs = UInt64(Date().timeIntervalSince1970 * 1000)
        switch cmd {
        case "ping", "permissions":
            return [
                "ok": true,
                "app": "Gild Remote Host",
                "pid": ProcessInfo.processInfo.processIdentifier,
                "permissions": permissionsDict(),
            ]
        case "displays":
            return ["ok": true, "displays": listDisplays(), "permissions": permissionsDict()]
        case "frame":
            guard consentStore.load().screenShareEnabled else {
                return ["ok": false, "code": "consent_required", "error": "screen share consent disabled"]
            }
            return captureFrame(req)
        case "input":
            let c = consentStore.load()
            guard c.screenShareEnabled && c.remoteControlEnabled && c.pausedUntilMs <= nowMs else {
                return ["ok": false, "code": c.pausedUntilMs > nowMs ? "paused" : "control_disabled", "error": "remote control disabled or paused"]
            }
            return applyInput(req)
        case "raw_input":
            let c = consentStore.load()
            guard c.screenShareEnabled && c.remoteControlEnabled && c.pausedUntilMs <= nowMs else {
                return ["ok": false, "code": c.pausedUntilMs > nowMs ? "paused" : "control_disabled", "error": "remote control disabled or paused"]
            }
            return handleRawInput(req)
        case "ime":
            let c = consentStore.load()
            let act = (req["action"] as? String ?? "get").lowercased()
            if act == "get" {
                guard c.screenShareEnabled else {
                    return ["ok": false, "code": "consent_required", "error": "screen share consent disabled"]
                }
            } else {
                guard c.screenShareEnabled && c.remoteControlEnabled && c.pausedUntilMs <= nowMs else {
                    return ["ok": false, "code": c.pausedUntilMs > nowMs ? "paused" : "control_disabled", "error": "remote control disabled or paused"]
                }
            }
            return handleIme(req)
        case "request-permissions":
            let scope = (req["scope"] as? String ?? "all").lowercased()
            let (ver, major) = macosVersionInfo()
            DispatchQueue.main.async { [weak self] in
                self?.onRequestPermissions(scope)
            }
            let note = major >= 15
                ? "macOS \(ver): 화면 및 시스템 오디오 기록 · 손쉬운 사용 · 입력 모니터링 · 원격 데스크탑 · 로컬 네트워크에서 'Gild Remote Host'를 허용하세요 (이미 켜져 있으면 껐다 다시 켜기)."
                : "macOS \(ver): 화면 기록 · 손쉬운 사용 · 입력 모니터링에서 'Gild Remote Host'를 허용하세요."
            return [
                "ok": true,
                "opened": [scope],
                "message": note,
                "permissions": permissionsDict(),
            ]
        default:
            return ["ok": false, "error": "unknown ipc cmd: \(cmd)"]
        }
    }
}

final class AppDelegate: NSObject, NSApplicationDelegate {
    private let store = ConsentStore()
    private var statusItem: NSStatusItem!
    private var daemonProc: Process?
    private var ipcServer: HostIpcServer?
    private var refreshTimer: Timer?
    private var baseIcon: NSImage?

    private let statusHeader = NSMenuItem(title: "Gild Remote Host", action: nil, keyEquivalent: "")
    private let targetInfoItem = NSMenuItem(title: "권한 대상 앱: Gild Remote Host", action: nil, keyEquivalent: "")
    private let shareItem = NSMenuItem(title: "이 Mac 화면 공유 허용", action: #selector(toggleShare), keyEquivalent: "")
    private let controlItem = NSMenuItem(title: "원격 마우스·키보드 제어 허용", action: #selector(toggleControl), keyEquivalent: "")
    private let pauseItem = NSMenuItem(title: "원격 제어 즉시 일시중단 (30초 Takeover)", action: #selector(triggerTakeoverPause), keyEquivalent: "")
    private let screenPermItem = NSMenuItem(title: "화면 기록 권한 요청 (Screen Recording)", action: #selector(requestScreenPerm), keyEquivalent: "")
    private let axPermItem = NSMenuItem(title: "손쉬운 사용 권한 요청 (Accessibility)", action: #selector(requestAxPerm), keyEquivalent: "")
    private let inputMonPermItem = NSMenuItem(title: "입력 모니터링 권한 요청 (Input Monitoring)", action: #selector(requestInputMonPerm), keyEquivalent: "")
    private let remoteDeskPermItem = NSMenuItem(title: "원격 데스크탑 권한 열기 (macOS 15+)", action: #selector(requestRemoteDeskPerm), keyEquivalent: "")
    private let localNetPermItem = NSMenuItem(title: "로컬 네트워크 권한 열기 (macOS 15+)", action: #selector(requestLocalNetPerm), keyEquivalent: "")
    private let allPermItem = NSMenuItem(title: "다음 필수 권한 바로 열기", action: #selector(requestAllPerms), keyEquivalent: "")
    private let guideInfoItem = NSMenuItem(title: "권한 경로 안내", action: nil, keyEquivalent: "")
    private let restartAppItem = NSMenuItem(title: "GildHost 재실행 (권한 허용 직후 반영)", action: #selector(restartSelf), keyEquivalent: "r")

    private func macosGenerationName(_ major: Int) -> String {
        switch major {
        case 12: return "Monterey"
        case 13: return "Ventura"
        case 14: return "Sonoma"
        case 15: return "Sequoia"
        case 26: return "Tahoe"
        default: return major >= 27 ? "macOS \(major)" : "macOS"
        }
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        terminateOlderInstances()
        NSApp.setActivationPolicy(.accessory)
        if let iconPath = Bundle.main.path(forResource: "GildHost", ofType: "png"),
           let loaded = NSImage(contentsOfFile: iconPath) {
            baseIcon = loaded
            NSApp.applicationIconImage = loaded
        }

        statusItem = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
        let menu = NSMenu()
        statusHeader.isEnabled = false
        targetInfoItem.isEnabled = false
        guideInfoItem.isEnabled = false
        let macMajor = ProcessInfo.processInfo.operatingSystemVersion.majorVersion
        for item in [shareItem, controlItem, pauseItem, screenPermItem, axPermItem, inputMonPermItem, remoteDeskPermItem, localNetPermItem, allPermItem, restartAppItem] {
            item.target = self
        }
        menu.addItem(statusHeader)
        menu.addItem(targetInfoItem)
        menu.addItem(guideInfoItem)
        menu.addItem(NSMenuItem.separator())
        menu.addItem(shareItem)
        menu.addItem(controlItem)
        menu.addItem(pauseItem)
        menu.addItem(NSMenuItem.separator())
        menu.addItem(screenPermItem)
        menu.addItem(axPermItem)
        menu.addItem(inputMonPermItem)
        if macMajor >= 15 {
            menu.addItem(remoteDeskPermItem)
            menu.addItem(localNetPermItem)
        }
        menu.addItem(allPermItem)
        menu.addItem(restartAppItem)
        menu.addItem(NSMenuItem.separator())
        let quitItem = NSMenuItem(title: "종료", action: #selector(quitApp), keyEquivalent: "q")
        quitItem.target = self
        menu.addItem(quitItem)
        statusItem.menu = menu

        var initState = store.load()
        initState.hostAppInstalled = true
        store.save(initState)

        let server = HostIpcServer(sockPath: store.sockPath) { [weak self] scope in
            self?.triggerPermissions(scope: scope)
        }
        server.start()
        ipcServer = server

        refreshMenu()
        startGilddIfPresent()
        refreshTimer = Timer.scheduledTimer(withTimeInterval: 3.0, repeats: true) { [weak self] _ in
            self?.refreshMenu()
        }
    }

    func applicationWillTerminate(_ notification: Notification) {
        refreshTimer?.invalidate()
        ipcServer?.stop()
        daemonProc?.terminate()
    }

    private func terminateOlderInstances() {
        guard let bid = Bundle.main.bundleIdentifier else { return }
        let myPid = ProcessInfo.processInfo.processIdentifier
        for app in NSRunningApplication.runningApplications(withBundleIdentifier: bid) {
            if app.processIdentifier != myPid {
                app.terminate()
            }
        }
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

    private func makeStatusBarIcon(dotColor: NSColor, dimmed: Bool) -> NSImage {
        let size = NSSize(width: 20, height: 18)
        let img = NSImage(size: size, flipped: false) { _ in
            let iconRect = NSRect(x: 1, y: 1, width: 16, height: 16)
            NSGraphicsContext.saveGraphicsState()
            let clip = NSBezierPath(roundedRect: iconRect, xRadius: 4, yRadius: 4)
            clip.addClip()
            if let base = self.baseIcon {
                base.draw(in: iconRect, from: .zero, operation: .sourceOver, fraction: dimmed ? 0.55 : 1.0)
            } else {
                NSColor(calibratedRed: 0.14, green: 0.22, blue: 0.28, alpha: dimmed ? 0.6 : 1.0).setFill()
                iconRect.fill()
                let bezel = NSBezierPath(roundedRect: NSRect(x: 3.5, y: 5, width: 11, height: 8), xRadius: 1.5, yRadius: 1.5)
                NSColor(calibratedRed: 0.56, green: 0.91, blue: 0.81, alpha: dimmed ? 0.6 : 1.0).setStroke()
                bezel.lineWidth = 1.4
                bezel.stroke()
            }
            NSGraphicsContext.restoreGraphicsState()

            let ringRect = NSRect(x: 12.2, y: 0.2, width: 7.4, height: 7.4)
            NSColor(calibratedWhite: 0.08, alpha: 0.92).setFill()
            NSBezierPath(ovalIn: ringRect).fill()

            let dotRect = NSRect(x: 13.4, y: 1.4, width: 5.0, height: 5.0)
            dotColor.setFill()
            NSBezierPath(ovalIn: dotRect).fill()
            return true
        }
        img.isTemplate = false
        return img
    }

    private func refreshMenu() {
        let st = store.load()
        let nowMs = UInt64(Date().timeIntervalSince1970 * 1000)
        let paused = st.pausedUntilMs > nowMs
        let hasScreen = CGPreflightScreenCaptureAccess()
        let hasAx = AXIsProcessTrusted()
        let hasPost = CGPreflightPostEventAccess()
        let hasListen = CGPreflightListenEventAccess()
        let osVer = ProcessInfo.processInfo.operatingSystemVersion
        let verStr = "\(osVer.majorVersion).\(osVer.minorVersion)"
        let gen = macosGenerationName(osVer.majorVersion)
        let verTag = gen.hasPrefix("macOS ") ? "macOS \(verStr)" : "macOS \(verStr) \(gen)"
        let screenLabel = osVer.majorVersion >= 15 ? "화면·시스템 오디오 기록" : "화면 기록"
        let settingsRoot = osVer.majorVersion < 13 ? "시스템 환경설정 > 보안 및 개인 정보 보호" : "시스템 설정 > 개인정보 보호 및 보안"

        let title: String
        let badge: String
        let dotColor: NSColor
        let dimmed: Bool
        if !st.screenShareEnabled {
            title = "상태: 화면 공유 꺼짐 (비공개)"
            badge = "Gild"
            dotColor = NSColor(calibratedWhite: 0.55, alpha: 1.0)
            dimmed = true
        } else if paused {
            title = "상태: 일시중단됨 (Human Takeover)"
            badge = "Gild 일시중단"
            dotColor = NSColor(calibratedRed: 0.96, green: 0.72, blue: 0.18, alpha: 1.0)
            dimmed = false
        } else if st.remoteControlEnabled {
            title = "상태: 화면 공유 + 원격 제어 활성"
            badge = "Gild 제어"
            dotColor = NSColor(calibratedRed: 0.95, green: 0.36, blue: 0.32, alpha: 1.0)
            dimmed = false
        } else {
            title = "상태: 보기 전용 화면 공유 활성"
            badge = "Gild 보기"
            dotColor = NSColor(calibratedRed: 0.20, green: 0.83, blue: 0.60, alpha: 1.0)
            dimmed = false
        }

        if let btn = statusItem.button {
            btn.image = makeStatusBarIcon(dotColor: dotColor, dimmed: dimmed)
            btn.imagePosition = .imageLeading
            btn.title = " \(badge)"
            btn.toolTip = "Gild Remote Host (\(verTag)) · \(title)\n경로: \(settingsRoot)\n\(screenLabel): \(hasScreen ? "허용됨" : "필요") · 손쉬운 사용: \(hasAx && hasPost ? "허용됨" : "필요") · 입력 모니터링: \(hasListen ? "허용됨" : "필요")"
        }
        statusHeader.title = title
        targetInfoItem.title = "감지 OS: \(verTag) · 대상 앱: Gild Remote Host"
        guideInfoItem.title = osVer.majorVersion >= 26
            ? "팁: 켜져 있는데 미인식 시 '-' 삭제 → '+' 재추가 후 아래 재실행"
            : (osVer.majorVersion == 15
                ? "Sequoia: 화면·오디오/손쉬운사용/입력모니터링/원격데스크탑/로컬네트워크"
                : "경로: \(settingsRoot) (화면기록/손쉬운사용/입력모니터링)")
        shareItem.state = st.screenShareEnabled ? .on : .off
        controlItem.state = st.remoteControlEnabled ? .on : .off
        controlItem.isEnabled = st.screenShareEnabled
        pauseItem.title = paused ? "일시중단 해제 (재개)" : "원격 제어 즉시 일시중단 (30초 Takeover)"
        screenPermItem.title = hasScreen ? "\(screenLabel): 허용됨 ✓" : "\(screenLabel): 필요 — 열기"
        axPermItem.title = (hasAx && hasPost) ? "손쉬운 사용/이벤트 주입: 허용됨 ✓" : "손쉬운 사용/이벤트 주입: 필요 — 열기"
        inputMonPermItem.title = hasListen ? "입력 모니터링: 허용됨 ✓" : "입력 모니터링: 필요 — 열기"
        remoteDeskPermItem.title = "원격 데스크탑 권한 열기 (\(verTag))"
        localNetPermItem.title = "로컬 네트워크 권한 열기 (\(verTag))"
        let nextTitle = !hasScreen ? "다음 필수 권한 열기: \(screenLabel)" : (!(hasAx && hasPost) ? "다음 필수 권한 열기: 손쉬운 사용" : (!hasListen ? "다음 필수 권한 열기: 입력 모니터링" : (osVer.majorVersion >= 15 ? "원격 데스크탑 권한 확인 열기" : "모든 핵심 권한 허용됨 ✓")))
        allPermItem.title = nextTitle
    }

    private func openPrivacyAnchor(_ anchor: String) {
        let major = ProcessInfo.processInfo.operatingSystemVersion.majorVersion
        let pane = major >= 13
            ? "com.apple.settings.PrivacySecurity.extension?\(anchor)"
            : "com.apple.preference.security?\(anchor)"
        let urlStr = "x-apple.systempreferences:\(pane)"
        let proc = Process()
        proc.executableURL = URL(fileURLWithPath: "/usr/bin/open")
        proc.arguments = [urlStr]
        if (try? proc.run()) == nil, let u = URL(string: urlStr) {
            NSWorkspace.shared.open(u)
        }
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.15) {
            for app in NSRunningApplication.runningApplications(withBundleIdentifier: "com.apple.systempreferences") {
                app.activate()
            }
        }
    }

    private func triggerPermissions(scope: String) {
        let major = ProcessInfo.processInfo.operatingSystemVersion.majorVersion
        switch scope {
        case "screen", "screen-recording":
            CGRequestScreenCaptureAccess()
            openPrivacyAnchor("Privacy_ScreenCapture")
        case "accessibility", "post-event":
            _ = CGRequestPostEventAccess()
            let opts = [kAXTrustedCheckOptionPrompt.takeUnretainedValue() as String: true] as CFDictionary
            _ = AXIsProcessTrustedWithOptions(opts)
            openPrivacyAnchor("Privacy_Accessibility")
        case "input-monitoring", "listen", "input":
            _ = CGRequestListenEventAccess()
            openPrivacyAnchor("Privacy_ListenEvent")
        case "remote-desktop":
            openPrivacyAnchor("Privacy_RemoteDesktop")
        case "local-network", "network":
            openPrivacyAnchor("Privacy_LocalNetwork")
        case "automation", "apple-events":
            openPrivacyAnchor("Privacy_Automation")
        case "sharing", "vnc":
            if let u = URL(string: "x-apple.systempreferences:com.apple.Sharing-Settings.extension") {
                NSWorkspace.shared.open(u)
            }
        default:
            // "all": register missing TCC prompts and open the FIRST missing pane so panes don't overwrite each other.
            if !CGPreflightScreenCaptureAccess() {
                CGRequestScreenCaptureAccess()
                openPrivacyAnchor("Privacy_ScreenCapture")
            } else if !AXIsProcessTrusted() || !CGPreflightPostEventAccess() {
                _ = CGRequestPostEventAccess()
                let opts = [kAXTrustedCheckOptionPrompt.takeUnretainedValue() as String: true] as CFDictionary
                _ = AXIsProcessTrustedWithOptions(opts)
                openPrivacyAnchor("Privacy_Accessibility")
            } else if !CGPreflightListenEventAccess() {
                _ = CGRequestListenEventAccess()
                openPrivacyAnchor("Privacy_ListenEvent")
            } else if major >= 15 {
                openPrivacyAnchor("Privacy_RemoteDesktop")
            } else {
                openPrivacyAnchor("Privacy_Accessibility")
            }
        }
        refreshMenu()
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
        triggerPermissions(scope: "screen")
    }

    @objc private func requestAxPerm() {
        triggerPermissions(scope: "accessibility")
    }

    @objc private func requestInputMonPerm() {
        triggerPermissions(scope: "input-monitoring")
    }

    @objc private func requestRemoteDeskPerm() {
        triggerPermissions(scope: "remote-desktop")
    }

    @objc private func requestLocalNetPerm() {
        triggerPermissions(scope: "local-network")
    }

    @objc private func requestAllPerms() {
        triggerPermissions(scope: "all")
    }

    @objc private func restartSelf() {
        let appUrl = Bundle.main.bundleURL
        let proc = Process()
        proc.executableURL = URL(fileURLWithPath: "/usr/bin/open")
        proc.arguments = ["-n", appUrl.path]
        try? proc.run()
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.3) {
            NSApp.terminate(nil)
        }
    }

    @objc private func quitApp() {
        NSApp.terminate(nil)
    }
}

@available(macOS 13.0, *)
final class SystemAudioCapture: NSObject, SCStreamOutput, SCStreamDelegate {
    private var stream: SCStream?
    private let targetFd: Int32
    private let onDone: () -> Void
    private let stateLock = NSLock()
    private var finished = false
    private let queue = DispatchQueue(label: "dev.gild.remote-host.audio", qos: .userInteractive)

    init(targetFd: Int32, onDone: @escaping () -> Void) {
        self.targetFd = targetFd
        self.onDone = onDone
    }

    private func writeAll(_ ptr: UnsafeRawPointer, _ count: Int) -> Bool {
        var off = 0
        while off < count {
            let w = Darwin.write(targetFd, ptr.advanced(by: off), count - off)
            if w <= 0 { return false }
            off += w
        }
        return true
    }

    private func writeLine(_ line: String) {
        let data = Data((line + "\n").utf8)
        _ = data.withUnsafeBytes { raw in
            guard let base = raw.baseAddress else { return true }
            return writeAll(base, raw.count)
        }
    }

    private func finish() {
        stateLock.lock()
        if finished {
            stateLock.unlock()
            return
        }
        finished = true
        let s = stream
        stream = nil
        stateLock.unlock()
        s?.stopCapture { _ in }
        onDone()
    }

    func start(probeOnly: Bool) {
        SCShareableContent.getExcludingDesktopWindows(false, onScreenWindowsOnly: false) { [weak self] content, err in
            guard let self = self else { return }
            if let err = err {
                let msg = err.localizedDescription.replacingOccurrences(of: "\"", with: "'")
                self.writeLine("{\"ok\":false,\"error\":\"\(msg)\"}")
                self.finish()
                return
            }
            guard let display = content?.displays.first else {
                self.writeLine("{\"ok\":false,\"error\":\"no_display\"}")
                self.finish()
                return
            }
            if probeOnly {
                self.writeLine("{\"ok\":true,\"backend\":\"screencapturekit\",\"sampleRate\":48000,\"channels\":2}")
                self.finish()
                return
            }
            let filter = SCContentFilter(display: display, excludingWindows: [])
            let cfg = SCStreamConfiguration()
            cfg.capturesAudio = true
            cfg.excludesCurrentProcessAudio = true
            cfg.sampleRate = 48000
            cfg.channelCount = 2
            cfg.width = 2
            cfg.height = 2
            cfg.minimumFrameInterval = CMTime(value: 1, timescale: 1)
            let s = SCStream(filter: filter, configuration: cfg, delegate: self)
            do {
                try s.addStreamOutput(self, type: .audio, sampleHandlerQueue: self.queue)
            } catch {
                self.writeLine("{\"ok\":false,\"error\":\"add_output_failed\"}")
                self.finish()
                return
            }
            self.stateLock.lock()
            let alreadyDone = self.finished
            if !alreadyDone { self.stream = s }
            self.stateLock.unlock()
            if alreadyDone { return }
            s.startCapture { [weak self] startErr in
                guard let self = self else { return }
                if let startErr = startErr {
                    let msg = startErr.localizedDescription.replacingOccurrences(of: "\"", with: "'")
                    self.writeLine("{\"ok\":false,\"error\":\"\(msg)\"}")
                    self.finish()
                } else {
                    self.writeLine("{\"ok\":true,\"backend\":\"screencapturekit\",\"sampleRate\":48000,\"channels\":2}")
                }
            }
        }
    }

    func stream(_ stream: SCStream, didOutputSampleBuffer sampleBuffer: CMSampleBuffer, of type: SCStreamOutputType) {
        guard type == .audio, CMSampleBufferDataIsReady(sampleBuffer),
              let fmt = CMSampleBufferGetFormatDescription(sampleBuffer),
              let asbdPtr = CMAudioFormatDescriptionGetStreamBasicDescription(fmt) else { return }
        let asbd = asbdPtr.pointee
        let frames = CMSampleBufferGetNumSamples(sampleBuffer)
        if frames <= 0 { return }

        var blockBuf: CMBlockBuffer?
        let ablSize = MemoryLayout<AudioBufferList>.size + MemoryLayout<AudioBuffer>.size
        let ablRaw = UnsafeMutableRawPointer.allocate(byteCount: ablSize, alignment: MemoryLayout<AudioBufferList>.alignment)
        defer { ablRaw.deallocate() }
        let ablPtr = ablRaw.bindMemory(to: AudioBufferList.self, capacity: 1)
        let status = CMSampleBufferGetAudioBufferListWithRetainedBlockBuffer(
            sampleBuffer, bufferListSizeNeededOut: nil, bufferListOut: ablPtr,
            bufferListSize: ablSize, blockBufferAllocator: nil, blockBufferMemoryAllocator: nil,
            flags: kCMSampleBufferFlag_AudioBufferList_Assure16ByteAlignment, blockBufferOut: &blockBuf
        )
        guard status == noErr else { return }

        let bufs = UnsafeMutableAudioBufferListPointer(ablPtr)
        let isFloat = (asbd.mFormatFlags & kAudioFormatFlagIsFloat) != 0
        guard isFloat, bufs.count > 0 else { return }

        var pcm = [Int16](repeating: 0, count: frames * 2)
        if bufs.count >= 2, let lPtr = bufs[0].mData?.assumingMemoryBound(to: Float.self),
           let rPtr = bufs[1].mData?.assumingMemoryBound(to: Float.self) {
            let lCnt = Int(bufs[0].mDataByteSize) / MemoryLayout<Float>.size
            let rCnt = Int(bufs[1].mDataByteSize) / MemoryLayout<Float>.size
            let n = min(frames, lCnt, rCnt)
            for i in 0..<n {
                pcm[i * 2] = Int16(max(-1.0, min(1.0, lPtr[i])) * 32767.0)
                pcm[i * 2 + 1] = Int16(max(-1.0, min(1.0, rPtr[i])) * 32767.0)
            }
        } else if let ptr = bufs[0].mData?.assumingMemoryBound(to: Float.self) {
            let ch = max(1, Int(bufs[0].mNumberChannels))
            let total = Int(bufs[0].mDataByteSize) / MemoryLayout<Float>.size
            let n = min(frames, total / ch)
            for i in 0..<n {
                let l = ptr[i * ch]
                let r = ch > 1 ? ptr[i * ch + 1] : l
                pcm[i * 2] = Int16(max(-1.0, min(1.0, l)) * 32767.0)
                pcm[i * 2 + 1] = Int16(max(-1.0, min(1.0, r)) * 32767.0)
            }
        }
        let ok = pcm.withUnsafeBytes { raw -> Bool in
            guard let base = raw.baseAddress else { return true }
            return writeAll(base, raw.count)
        }
        if !ok { finish() }
    }

    func stream(_ stream: SCStream, didStopWithError error: Error) {
        finish()
    }
}

let app = NSApplication.shared
let delegate = AppDelegate()
app.delegate = delegate
app.run()
