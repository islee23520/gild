import SwiftUI

struct ChatFeedView: View {
    @Bindable var store: GildAppStore
    var showsNavigationTitle: Bool = true
    @FocusState private var isComposerFocused: Bool

    var body: some View {
        VStack(spacing: 0) {
            if showsNavigationTitle, let banner = store.errorMessage {
                StatusBanner(message: banner, isError: true) {
                    store.dismissAlerts()
                }
            }

            if let session = store.selectedSession {
                sessionHeaderStrip(session)
                turnScrollArea
                composerBar
            } else {
                ContentUnavailableView(
                    "세션을 선택하세요",
                    systemImage: "text.alignleft",
                    description: Text("왼쪽 세션 목록이나 DirectBot을 선택해 대화를 이어갈 수 있습니다.")
                )
                .frame(maxWidth: .infinity, maxHeight: .infinity)
            }
        }
        .background(GildTheme.canvas)
        .navigationTitle(showsNavigationTitle ? (store.selectedSession?.resolvedTitle ?? "채팅") : "")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            if showsNavigationTitle, store.selectedSessionAddress != nil {
                ToolbarItem(placement: .topBarTrailing) {
                    Button {
                        if let addr = store.selectedSessionAddress {
                            Task { await store.loadChat(for: addr) }
                        }
                    } label: {
                        Image(systemName: "arrow.clockwise")
                    }
                    .disabled(store.isLoadingChat)
                    .accessibilityLabel("대화 새로고침")
                }
            }
        }
    }

    private func sessionHeaderStrip(_ session: GildSession) -> some View {
        HStack(spacing: 8) {
            Circle()
                .fill(GildTheme.statusColor(session.status))
                .frame(width: 7, height: 7)
            Text(session.resolvedTitle)
                .font(.caption.weight(.semibold))
                .foregroundStyle(.primary)
                .lineLimit(1)
            Text(session.resolvedSubtitle)
                .font(.caption2)
                .foregroundStyle(.secondary)
                .lineLimit(1)
            Spacer()
            if store.isLoadingChat {
                ProgressView()
                    .controlSize(.mini)
            }
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 8)
        .background(GildTheme.chrome)
        .overlay(alignment: .bottom) {
            Rectangle().fill(GildTheme.hairline).frame(height: 1)
        }
    }

    private var turnScrollArea: some View {
        ScrollViewReader { proxy in
            ScrollView {
                LazyVStack(alignment: .leading, spacing: 0) {
                    if store.chatTurns.isEmpty {
                        ContentUnavailableView(
                            store.isLoadingChat ? "불러오는 중…" : "아직 대화가 없습니다",
                            systemImage: "bubble.left.and.text.bubble.right",
                            description: Text("아래 입력창에서 메시지를 보내면 좌측 정렬 타임라인에 표시됩니다.")
                        )
                        .frame(maxWidth: .infinity)
                        .padding(.top, 72)
                    } else {
                        ForEach(Array(store.chatTurns.enumerated()), id: \.offset) { idx, turn in
                            LeftAlignedTurnRow(turn: turn)
                                .id(idx)
                        }
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.bottom, 12)
            }
            .refreshable {
                if let addr = store.selectedSessionAddress {
                    await store.loadChat(for: addr)
                }
            }
            .onChange(of: store.chatTurns.count) { _, newCount in
                guard newCount > 0 else { return }
                withAnimation(.easeOut(duration: 0.2)) {
                    proxy.scrollTo(newCount - 1, anchor: .bottom)
                }
            }
        }
    }

    private var composerBar: some View {
        VStack(spacing: 0) {
            Rectangle().fill(GildTheme.hairline).frame(height: 1)
            HStack(alignment: .bottom, spacing: 10) {
                // Native vertical TextField preserves Hangul IME composition untouched.
                TextField("메시지를 입력하세요…", text: $store.composerText, axis: .vertical)
                    .lineLimit(1...6)
                    .textFieldStyle(.plain)
                    .focused($isComposerFocused)
                    .submitLabel(.return)
                    .padding(.horizontal, 12)
                    .padding(.vertical, 9)
                    .background(GildTheme.raised, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
                    .overlay(
                        RoundedRectangle(cornerRadius: 12, style: .continuous)
                            .strokeBorder(
                                isComposerFocused ? GildTheme.emerald.opacity(0.6) : GildTheme.hairline,
                                lineWidth: 1
                            )
                    )

                Button {
                    Task { await store.sendCurrentMessage() }
                } label: {
                    Group {
                        if store.isSending {
                            ProgressView()
                                .tint(.white)
                                .controlSize(.small)
                        } else {
                            Image(systemName: "arrow.up")
                                .font(.body.weight(.semibold))
                        }
                    }
                    .frame(width: 38, height: 38)
                    .foregroundStyle(.white)
                    .background(
                        store.canSendMessage ? GildTheme.emerald : Color.secondary.opacity(0.35),
                        in: RoundedRectangle(cornerRadius: 11, style: .continuous)
                    )
                }
                .disabled(!store.canSendMessage)
                .accessibilityLabel("메시지 전송")
            }
            .padding(.horizontal, 12)
            .padding(.vertical, 10)
            .background(GildTheme.chrome)
        }
    }
}

private struct LeftAlignedTurnRow: View {
    let turn: GildChatTurn

    var body: some View {
        // Strictly left-aligned for all roles (user, assistant, system).
        HStack(alignment: .top, spacing: 12) {
            roleAvatar
            VStack(alignment: .leading, spacing: 6) {
                HStack(alignment: .firstTextBaseline, spacing: 6) {
                    Text(turn.displayRole)
                        .font(.caption.weight(.bold))
                        .foregroundStyle(turn.isUser ? GildTheme.emerald : .primary)

                    if !turn.model.isEmpty {
                        Text(turn.model)
                            .font(.caption2.monospaced())
                            .foregroundStyle(.secondary)
                            .padding(.horizontal, 5)
                            .padding(.vertical, 1)
                            .background(GildTheme.raised, in: RoundedRectangle(cornerRadius: 4, style: .continuous))
                    }

                    if turn.provisional {
                        Text("임시")
                            .font(.caption2.weight(.medium))
                            .foregroundStyle(GildTheme.warning)
                    }

                    if turn.external {
                        Text("외부")
                            .font(.caption2.weight(.medium))
                            .foregroundStyle(GildTheme.info)
                    }

                    Spacer(minLength: 4)

                    if !turn.at.isEmpty {
                        Text(turn.at)
                            .font(.caption2.monospacedDigit())
                            .foregroundStyle(.tertiary)
                    }
                }

                if !turn.workSummary.isEmpty {
                    Text(turn.workSummary)
                        .font(.caption)
                        .foregroundStyle(.secondary)
                        .frame(maxWidth: .infinity, alignment: .leading)
                }

                Text(turn.text)
                    .font(.body)
                    .foregroundStyle(turn.isSystem ? .secondary : .primary)
                    .textSelection(.enabled)
                    .frame(maxWidth: .infinity, alignment: .leading)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.horizontal, 16)
        .padding(.vertical, 12)
        .background(turn.isUser ? GildTheme.userTurnSurface : GildTheme.canvas)
        .overlay(alignment: .bottom) {
            Rectangle().fill(GildTheme.hairline).frame(height: 1)
        }
    }

    private var roleAvatar: some View {
        ZStack {
            RoundedRectangle(cornerRadius: 8, style: .continuous)
                .fill(turn.isUser ? GildTheme.emeraldSoft : GildTheme.raised)
                .frame(width: 28, height: 28)
                .overlay(
                    RoundedRectangle(cornerRadius: 8, style: .continuous)
                        .strokeBorder(
                            turn.isUser ? GildTheme.emerald.opacity(0.4) : GildTheme.hairline,
                            lineWidth: 1
                        )
                )
            Image(systemName: turn.roleSymbol)
                .font(.caption.weight(.semibold))
                .foregroundStyle(turn.isUser ? GildTheme.emerald : .secondary)
        }
        .padding(.top, 2)
    }
}
