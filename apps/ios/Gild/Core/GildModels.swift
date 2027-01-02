import Foundation

enum InspectorTab: String, CaseIterable, Identifiable, Sendable {
    case factory
    case git
    case files

    var id: String { rawValue }

    var title: String {
        switch self {
        case .factory: return "Factory"
        case .git: return "Git"
        case .files: return "파일"
        }
    }
}

enum FactorySubTab: String, CaseIterable, Identifiable, Sendable {
    case board
    case node

    var id: String { rawValue }

    var title: String {
        switch self {
        case .board: return "보드"
        case .node: return "선택 노드"
        }
    }
}

enum CompactTab: String, CaseIterable, Identifiable, Sendable {
    case sessions
    case chat
    case inspector
    case terminal
    case settings

    var id: String { rawValue }

    var title: String {
        switch self {
        case .sessions: return "세션"
        case .chat: return "채팅"
        case .inspector: return "인스펙터"
        case .terminal: return "터미널"
        case .settings: return "설정"
        }
    }

    var systemImage: String {
        switch self {
        case .sessions: return "square.stack.3d.up"
        case .chat: return "text.alignleft"
        case .inspector: return "rectangle.3.group"
        case .terminal: return "terminal"
        case .settings: return "gearshape"
        }
    }
}

enum TerminalQuickKey: String, CaseIterable, Identifiable, Sendable {
    case escape
    case tab
    case ctrlC
    case enter

    var id: String { rawValue }

    var label: String {
        switch self {
        case .escape: return "Esc"
        case .tab: return "Tab"
        case .ctrlC: return "Ctrl+C"
        case .enter: return "Enter"
        }
    }

    var wireKey: String {
        switch self {
        case .escape: return "esc"
        case .tab: return "tab"
        case .ctrlC: return "ctrl-c"
        case .enter: return "enter"
        }
    }
}

struct TerminalLogEntry: Identifiable, Equatable, Sendable {
    let id: UUID
    let timestamp: Date
    let tag: String
    let message: String
    let isError: Bool

    init(id: UUID = UUID(), timestamp: Date = Date(), tag: String, message: String, isError: Bool = false) {
        self.id = id
        self.timestamp = timestamp
        self.tag = tag
        self.message = message
        self.isError = isError
    }
}

struct E2eeKeySummary: Equatable, Sendable {
    let suite: String
    let publicKeyB64url: String
    let safetyCode: String
    let hasSecretKey: Bool
}

struct WaveGroup: Identifiable, Equatable {
    let wave: UInt32
    let nodes: [GildDagNode]
    var id: UInt32 { wave }
}

extension GildSession: Identifiable {
    public var id: String { address }

    var resolvedTitle: String {
        let candidates = [displayName, tabLabel, sessionTitle, title, name, address]
        for candidate in candidates {
            let trimmed = candidate.trimmingCharacters(in: .whitespacesAndNewlines)
            if !trimmed.isEmpty {
                return trimmed
            }
        }
        return "Session"
    }

    var resolvedSubtitle: String {
        if isDirectBot { return "DirectBot" }
        let parts = [provider, machine].compactMap { value -> String? in
            guard let trimmed = value?.trimmingCharacters(in: .whitespacesAndNewlines), !trimmed.isEmpty else {
                return nil
            }
            return trimmed
        }
        if !parts.isEmpty {
            return parts.joined(separator: " · ")
        }
        return cwd
    }

    var isBlocked: Bool {
        status.caseInsensitiveCompare("blocked") == .orderedSame
    }
}

extension GildSpaceGroup: Identifiable {
    public var id: String { space.lowercased() }
}

extension GildDagRun: Identifiable {
    public var id: String { key.isEmpty ? name : key }

    var resolvedTitle: String {
        let trimmed = name.trimmingCharacters(in: .whitespacesAndNewlines)
        return trimmed.isEmpty ? (key.isEmpty ? "DAG Run" : key) : trimmed
    }

    var waveGroups: [WaveGroup] {
        let grouped = Dictionary(grouping: nodes, by: \.wave)
        return grouped.keys.sorted().map { wave in
            WaveGroup(wave: wave, nodes: grouped[wave] ?? [])
        }
    }
}

extension GildDagNode: Identifiable {}

extension GildChatTurn {
    var isUser: Bool {
        role.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() == "user"
    }

    var isSystem: Bool {
        role.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() == "system"
    }

    var displayRole: String {
        let trimmedSender = sender.trimmingCharacters(in: .whitespacesAndNewlines)
        if !trimmedSender.isEmpty {
            return trimmedSender
        }
        switch role.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() {
        case "user": return "You"
        case "assistant", "agent": return "Assistant"
        case "system": return "System"
        default:
            let trimmed = role.trimmingCharacters(in: .whitespacesAndNewlines)
            return trimmed.isEmpty ? "Agent" : trimmed.capitalized
        }
    }

    var roleSymbol: String {
        switch role.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() {
        case "user": return "person.fill"
        case "system": return "info.circle"
        default: return "sparkles"
        }
    }
}

enum GildErrorFormatter {
    static func describe(_ error: Error) -> String {
        if let gildError = error as? GildClientError {
            switch gildError {
            case let .InvalidUrl(message):
                return "올바르지 않은 서버 URL: \(message)"
            case let .InvalidInput(message):
                return "입력 오류: \(message)"
            case let .Transport(message):
                return "연결 오류: \(message)"
            case let .HttpStatus(status, message):
                return message.isEmpty ? "HTTP \(status)" : "HTTP \(status): \(message)"
            case let .Decode(message):
                return "응답 해석 오류: \(message)"
            case let .Crypto(message):
                return "암호화 오류: \(message)"
            case let .E2eeRequired(message):
                return "E2EE v2 연결 필요: \(message)"
            }
        }
        return error.localizedDescription
    }
}
