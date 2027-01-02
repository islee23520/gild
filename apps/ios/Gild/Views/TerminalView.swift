import SwiftUI

struct TerminalView: View {
    @Bindable var store: GildAppStore
    var showsNavigationTitle: Bool = true
    @State private var rawKeyInput: String = ""

    var body: some View {
        VStack(spacing: 0) {
            terminalHeader
            terminalOutputArea
            quickKeyStrip
            rawKeyBar
        }
        .background(GildTheme.terminalBg)
        .navigationTitle(showsNavigationTitle ? "터미널" : "")
        .navigationBarTitleDisplayMode(.inline)
    }

    private var terminalHeader: some View {
        HStack(spacing: 8) {
            Image(systemName: "terminal.fill")
                .font(.caption)
                .foregroundStyle(GildTheme.emerald)
            Text(store.selectedSession?.address ?? "no session selected")
                .font(.caption.monospaced())
                .foregroundStyle(GildTheme.terminalFg)
                .lineLimit(1)
            Spacer()
            if !store.terminalLogs.isEmpty {
                Button("로그 지우기") {
                    store.terminalLogs.removeAll()
                }
                .font(.caption2)
                .foregroundStyle(GildTheme.terminalMuted)
            }
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 9)
        .background(Color.black.opacity(0.35))
        .overlay(alignment: .bottom) {
            Rectangle().fill(Color.white.opacity(0.08)).frame(height: 1)
        }
    }

    private var terminalOutputArea: some View {
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 6) {
                if let session = store.selectedSession {
                    Text("$ session \(session.address) [\(session.status)]")
                        .font(.caption.monospaced())
                        .foregroundStyle(Color(red: 0.31, green: 0.84, blue: 0.75))
                    if !session.cwd.isEmpty {
                        Text("  cwd: \(session.cwd)")
                            .font(.caption2.monospaced())
                            .foregroundStyle(GildTheme.terminalMuted)
                    }
                    Divider().overlay(Color.white.opacity(0.08))
                } else {
                    Text("세션을 선택하면 터미널 출력과 키 전송 로그가 여기에 표시됩니다.")
                        .font(.caption.monospaced())
                        .foregroundStyle(GildTheme.terminalMuted)
                }

                ForEach(Array(store.chatTurns.suffix(40).enumerated()), id: \.offset) { _, turn in
                    VStack(alignment: .leading, spacing: 2) {
                        Text("[\(turn.displayRole)]\(turn.at.isEmpty ? "" : " \(turn.at)")")
                            .font(.caption2.weight(.semibold).monospaced())
                            .foregroundStyle(turn.isUser ? Color(red: 0.31, green: 0.84, blue: 0.75) : GildTheme.terminalMuted)
                        Text(turn.text)
                            .font(.system(.caption, design: .monospaced))
                            .foregroundStyle(GildTheme.terminalFg)
                            .textSelection(.enabled)
                            .frame(maxWidth: .infinity, alignment: .leading)
                    }
                    .padding(.vertical, 2)
                }

                if !store.terminalLogs.isEmpty {
                    Divider().overlay(Color.white.opacity(0.08))
                    ForEach(store.terminalLogs) { entry in
                        Text("[\(entry.tag)] \(entry.message)")
                            .font(.caption2.monospaced())
                            .foregroundStyle(entry.isError ? GildTheme.danger : Color(red: 0.45, green: 0.86, blue: 0.76))
                            .textSelection(.enabled)
                    }
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(14)
        }
        .refreshable {
            if let addr = store.selectedSessionAddress {
                await store.loadChat(for: addr)
            }
        }
    }

    private var quickKeyStrip: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 8) {
                ForEach(TerminalQuickKey.allCases) { quickKey in
                    Button {
                        Task { await store.sendQuickKey(quickKey) }
                    } label: {
                        Text(quickKey.label)
                            .font(.caption.weight(.semibold).monospaced())
                            .foregroundStyle(quickKey == .ctrlC ? Color(red: 0.99, green: 0.56, blue: 0.56) : GildTheme.terminalFg)
                            .padding(.horizontal, 14)
                            .padding(.vertical, 8)
                            .background(Color.white.opacity(0.08), in: RoundedRectangle(cornerRadius: 8, style: .continuous))
                            .overlay(
                                RoundedRectangle(cornerRadius: 8, style: .continuous)
                                    .strokeBorder(Color.white.opacity(0.14), lineWidth: 1)
                            )
                    }
                    .buttonStyle(.plain)
                    .disabled(store.selectedSessionAddress == nil || !store.isConfigured)
                    .accessibilityLabel("\(quickKey.label) 키 전송")
                }
            }
            .padding(.horizontal, 12)
            .padding(.vertical, 9)
        }
        .background(Color.black.opacity(0.45))
        .overlay(alignment: .top) {
            Rectangle().fill(Color.white.opacity(0.08)).frame(height: 1)
        }
    }

    private var rawKeyBar: some View {
        HStack(spacing: 8) {
            TextField("raw key token (예: shift-tab)", text: $rawKeyInput)
                .font(.caption.monospaced())
                .foregroundStyle(GildTheme.terminalFg)
                .textInputAutocapitalization(.never)
                .autocorrectionDisabled()
                .padding(.horizontal, 10)
                .padding(.vertical, 8)
                .background(Color.white.opacity(0.07), in: RoundedRectangle(cornerRadius: 8, style: .continuous))
            Button("전송") {
                let key = rawKeyInput
                rawKeyInput = ""
                Task { await store.sendRawKey(key) }
            }
            .font(.caption.weight(.semibold))
            .buttonStyle(.borderedProminent)
            .tint(GildTheme.emerald)
            .controlSize(.small)
            .disabled(
                rawKeyInput.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
                    || store.selectedSessionAddress == nil
                    || !store.isConfigured
            )
        }
        .padding(.horizontal, 12)
        .padding(.bottom, 10)
        .padding(.top, 2)
        .background(Color.black.opacity(0.45))
    }
}
