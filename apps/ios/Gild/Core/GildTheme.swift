import SwiftUI
import UIKit

enum GildTheme {
    // Emerald brand accents calibrated for WCAG readability in both modes.
    static let emerald = Color(uiColor: UIColor { traits in
        traits.userInterfaceStyle == .dark
            ? UIColor(red: 0.310, green: 0.839, blue: 0.745, alpha: 1) // #4FD6BE
            : UIColor(red: 0.020, green: 0.588, blue: 0.412, alpha: 1) // #059669
    })

    static let emeraldSoft = Color(uiColor: UIColor { traits in
        traits.userInterfaceStyle == .dark
            ? UIColor(red: 0.310, green: 0.839, blue: 0.745, alpha: 0.14)
            : UIColor(red: 0.063, green: 0.725, blue: 0.506, alpha: 0.12)
    })

    static let canvas = Color(uiColor: UIColor { traits in
        traits.userInterfaceStyle == .dark
            ? UIColor(red: 0.059, green: 0.067, blue: 0.086, alpha: 1) // #0F1116
            : UIColor(red: 0.976, green: 0.980, blue: 0.984, alpha: 1) // #F9FAFB
    })

    static let chrome = Color(uiColor: UIColor { traits in
        traits.userInterfaceStyle == .dark
            ? UIColor(red: 0.082, green: 0.094, blue: 0.118, alpha: 1) // #15181E
            : UIColor(red: 0.945, green: 0.953, blue: 0.961, alpha: 1) // #F1F3F5
    })

    static let raised = Color(uiColor: UIColor { traits in
        traits.userInterfaceStyle == .dark
            ? UIColor(red: 0.114, green: 0.129, blue: 0.161, alpha: 1) // #1D2129
            : UIColor.white
    })

    static let userTurnSurface = Color(uiColor: UIColor { traits in
        traits.userInterfaceStyle == .dark
            ? UIColor(red: 0.102, green: 0.141, blue: 0.149, alpha: 1) // subtle emerald slate
            : UIColor(red: 0.925, green: 0.969, blue: 0.953, alpha: 1) // #ECF7F3
    })

    static let terminalBg = Color(uiColor: UIColor(red: 0.043, green: 0.051, blue: 0.071, alpha: 1))
    static let terminalFg = Color(uiColor: UIColor(red: 0.898, green: 0.914, blue: 0.941, alpha: 1))
    static let terminalMuted = Color(uiColor: UIColor(red: 0.561, green: 0.608, blue: 0.682, alpha: 1))

    static let hairline = Color(uiColor: UIColor { traits in
        traits.userInterfaceStyle == .dark
            ? UIColor(white: 1.0, alpha: 0.09)
            : UIColor(white: 0.0, alpha: 0.09)
    })

    static let warning = Color(uiColor: UIColor { traits in
        traits.userInterfaceStyle == .dark
            ? UIColor(red: 0.980, green: 0.749, blue: 0.255, alpha: 1)
            : UIColor(red: 0.706, green: 0.431, blue: 0.0, alpha: 1)
    })

    static let danger = Color(uiColor: UIColor { traits in
        traits.userInterfaceStyle == .dark
            ? UIColor(red: 0.973, green: 0.443, blue: 0.443, alpha: 1)
            : UIColor(red: 0.725, green: 0.110, blue: 0.110, alpha: 1)
    })

    static let info = Color(uiColor: UIColor { traits in
        traits.userInterfaceStyle == .dark
            ? UIColor(red: 0.490, green: 0.812, blue: 1.0, alpha: 1)
            : UIColor(red: 0.059, green: 0.420, blue: 0.725, alpha: 1)
    })

    static func statusColor(_ status: String) -> Color {
        switch status.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() {
        case "working", "running", "in_progress":
            return warning
        case "blocked", "failed", "error":
            return danger
        case "done", "completed", "ok", "success":
            return emerald
        case "idle", "pending", "queued":
            return .secondary
        default:
            return info
        }
    }

    static func statusLabel(_ status: String) -> String {
        switch status.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() {
        case "working": return "작업 중"
        case "running": return "실행 중"
        case "blocked": return "차단됨"
        case "failed", "error": return "실패"
        case "done", "completed": return "완료"
        case "idle": return "대기"
        case "pending", "queued": return "대기열"
        default:
            return status.isEmpty ? "알 수 없음" : status
        }
    }
}
