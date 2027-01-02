import SwiftUI

struct SidebarView: View {
    @Bindable var store: GildAppStore
    var onOpenSettings: () -> Void

    var body: some View {
        List {
            Section {
                brandHeader
                    .listRowInsets(EdgeInsets(top: 10, leading: 14, bottom: 10, trailing: 14))
                    .listRowBackground(Color.clear)
            }

            Section("Direct") {
                Button {
                    store.selectDirectBot()
                } label: {
                    HStack(spacing: 12) {
                        ZStack {
                            RoundedRectangle(cornerRadius: 9, style: .continuous)
                                .fill(GildTheme.emeraldSoft)
                                .frame(width: 34, height: 34)
                            Image(systemName: "bolt.horizontal.fill")
                                .font(.subheadline.weight(.semibold))
                                .foregroundStyle(GildTheme.emerald)
                        }
                        VStack(alignment: .leading, spacing: 2) {
                            Text("DirectBot")
                                .font(.subheadline.weight(.semibold))
                                .foregroundStyle(.primary)
                            Text(directBotSubtitle)
                                .font(.caption)
                                .foregroundStyle(.secondary)
                        }
                        Spacer(minLength: 4)
                        Circle()
                            .fill(directBotStatusColor)
                            .frame(width: 8, height: 8)
                    }
                    .padding(.vertical, 2)
                }
                .listRowBackground(
                    store.selectedSession?.isDirectBot == true
                        ? GildTheme.emeraldSoft
                        : GildTheme.raised
                )
            }

            if !store.isConfigured {
                Section {
                    VStack(alignment: .leading, spacing: 10) {
                        Text("서버 연결이 필요합니다")
                            .font(.subheadline.weight(.semibold))
                        Text("설정 탭에서 Gild Relay/Core URL과 선택적 Bearer 토큰을 입력하면 세션과 Factory 상태를 불러옵니다.")
                            .font(.caption)
                            .foregroundStyle(.secondary)
                        Button("설정 열기", action: onOpenSettings)
                            .buttonStyle(.borderedProminent)
                            .tint(GildTheme.emerald)
                            .controlSize(.small)
                    }
                    .padding(.vertical, 6)
                }
            } else if store.spaceGroups.isEmpty {
                Section("Spaces") {
                    if store.isRefreshing {
                        HStack(spacing: 10) {
                            ProgressView()
                            Text("세션 불러오는 중…")
                                .font(.footnote)
                                .foregroundStyle(.secondary)
                        }
                    } else {
                        ContentUnavailableView(
                            "활성 세션 없음",
                            systemImage: "square.stack.3d.up.slash",
                            description: Text("아래로 당겨 새로고침하거나 서버 상태를 확인하세요.")
                        )
                        .listRowBackground(Color.clear)
                    }
                }
            } else {
                ForEach(store.spaceGroups) { group in
                    Section {
                        ForEach(group.sessions) { session in
                            SessionRowView(
                                session: session,
                                isSelected: store.selectedSessionAddress == session.address
                            ) {
                                store.selectSession(session.address)
                            }
                        }
                    } header: {
                        SpaceGroupHeader(group: group)
                    }
                }
            }
        }
        .listStyle(.insetGrouped)
        .scrollContentBackground(.hidden)
        .background(GildTheme.chrome)
        .navigationTitle("Gild")
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) {
                Button {
                    Task { await store.refreshAll() }
                } label: {
                    if store.isRefreshing {
                        ProgressView()
                            .controlSize(.small)
                    } else {
                        Image(systemName: "arrow.clockwise")
                    }
                }
                .disabled(store.isRefreshing)
                .accessibilityLabel("세션 새로고침")
            }
        }
        .refreshable {
            await store.refreshAll()
        }
    }

    private var brandHeader: some View {
        HStack(spacing: 12) {
            Image(systemName: "circle.hexagonpath.fill")
                .font(.title2.weight(.semibold))
                .foregroundStyle(GildTheme.emerald)
                .frame(width: 40, height: 40)
                .background(GildTheme.emeraldSoft, in: RoundedRectangle(cornerRadius: 11, style: .continuous))
                .overlay(
                    RoundedRectangle(cornerRadius: 11, style: .continuous)
                        .strokeBorder(GildTheme.emerald.opacity(0.32), lineWidth: 1)
                )

            VStack(alignment: .leading, spacing: 3) {
                HStack(spacing: 6) {
                    Text("Gild")
                        .font(.headline.weight(.bold))
                        .foregroundStyle(.primary)
                    if let version = store.health?.version, !version.isEmpty {
                        Text("v\(version)")
                            .font(.caption2.monospaced())
                            .foregroundStyle(.secondary)
                            .padding(.horizontal, 5)
                            .padding(.vertical, 1)
                            .background(GildTheme.raised, in: Capsule())
                    }
                }
                HStack(spacing: 6) {
                    Circle()
                        .fill(connectionDotColor)
                        .frame(width: 7, height: 7)
                    Text(connectionSubtitle)
                        .font(.caption)
                        .foregroundStyle(.secondary)
                        .lineLimit(1)
                }
            }
            Spacer()
        }
    }

    private var connectionDotColor: Color {
        guard store.isConfigured else { return .secondary }
        if store.health?.ok == true {
            return (store.health?.hcConnected == true) ? GildTheme.emerald : GildTheme.warning
        }
        return store.errorMessage != nil ? GildTheme.danger : .secondary
    }

    private var connectionSubtitle: String {
        guard store.isConfigured else { return "미연결 · 서버 설정 필요" }
        if let health = store.health, health.ok {
            let e2eeTag = health.e2eeSupported ? " · E2EE \(health.e2eeVersion)" : ""
            return (health.hcConnected ? "연결됨" : "호스트 대기") + e2eeTag
        }
        return store.isRefreshing ? "연결 확인 중…" : "연결 대기"
    }

    private var directBotSubtitle: String {
        if let session = store.directBotSession {
            return GildTheme.statusLabel(session.status)
        }
        return (store.health?.directBotDetected ?? false) ? "감지됨 · 빠른 대화" : "빠른 에이전트 채널"
    }

    private var directBotStatusColor: Color {
        if let session = store.directBotSession {
            return GildTheme.statusColor(session.status)
        }
        return (store.health?.directBotDetected ?? false) ? GildTheme.emerald : .secondary
    }
}

private struct SpaceGroupHeader: View {
    let group: GildSpaceGroup

    var body: some View {
        HStack(spacing: 8) {
            Text(group.monogram)
                .font(.caption2.weight(.bold).monospaced())
                .foregroundStyle(GildTheme.emerald)
                .padding(.horizontal, 5)
                .padding(.vertical, 2)
                .background(GildTheme.emeraldSoft, in: RoundedRectangle(cornerRadius: 4, style: .continuous))
            Text(group.space)
                .font(.caption.weight(.semibold))
                .foregroundStyle(.secondary)
            Spacer()
            if group.blockedCount > 0 {
                CountChip(count: group.blockedCount, color: GildTheme.danger)
            }
            if group.workingCount > 0 {
                CountChip(count: group.workingCount, color: GildTheme.warning)
            }
            Text("\(group.totalCount)")
                .font(.caption2.monospacedDigit())
                .foregroundStyle(.tertiary)
        }
        .textCase(nil)
    }
}

private struct CountChip: View {
    let count: UInt32
    let color: Color

    var body: some View {
        Text("\(count)")
            .font(.caption2.weight(.bold).monospacedDigit())
            .foregroundStyle(color)
            .padding(.horizontal, 5)
            .padding(.vertical, 1)
            .background(color.opacity(0.14), in: Capsule())
    }
}

private struct SessionRowView: View {
    let session: GildSession
    let isSelected: Bool
    let onTap: () -> Void

    var body: some View {
        Button(action: onTap) {
            HStack(spacing: 10) {
                Circle()
                    .fill(GildTheme.statusColor(session.status))
                    .frame(width: 8, height: 8)
                VStack(alignment: .leading, spacing: 2) {
                    HStack(spacing: 5) {
                        Text(session.resolvedTitle)
                            .font(.subheadline.weight(isSelected ? .semibold : .medium))
                            .foregroundStyle(.primary)
                            .lineLimit(1)
                        if session.isPinned {
                            Image(systemName: "pin.fill")
                                .font(.caption2)
                                .foregroundStyle(GildTheme.emerald)
                        }
                    }
                    Text(session.resolvedSubtitle)
                        .font(.caption)
                        .foregroundStyle(.secondary)
                        .lineLimit(1)
                }
                Spacer(minLength: 4)
                Text(GildTheme.statusLabel(session.status))
                    .font(.caption2.weight(.medium))
                    .foregroundStyle(GildTheme.statusColor(session.status))
            }
            .padding(.vertical, 3)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .listRowBackground(isSelected ? GildTheme.emeraldSoft : GildTheme.raised)
    }
}
