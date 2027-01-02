import SwiftUI

struct InspectorView: View {
    @Bindable var store: GildAppStore
    var showsNavigationTitle: Bool = true

    var body: some View {
        VStack(spacing: 0) {
            Picker("Inspector", selection: $store.inspectorTab) {
                ForEach(InspectorTab.allCases) { tab in
                    Text(tab.title).tag(tab)
                }
            }
            .pickerStyle(.segmented)
            .padding(.horizontal, 12)
            .padding(.vertical, 10)
            .background(GildTheme.chrome)
            .overlay(alignment: .bottom) {
                Rectangle().fill(GildTheme.hairline).frame(height: 1)
            }

            Group {
                switch store.inspectorTab {
                case .factory:
                    factoryPane
                case .git:
                    gitPane
                case .files:
                    filesPane
                }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
        }
        .background(GildTheme.canvas)
        .navigationTitle(showsNavigationTitle ? "인스펙터" : "")
        .navigationBarTitleDisplayMode(.inline)
    }

    private var factoryPane: some View {
        VStack(spacing: 0) {
            if store.dagRuns.isEmpty {
                ContentUnavailableView(
                    "DAG 실행 없음",
                    systemImage: "rectangle.3.group",
                    description: Text("서버의 /api/dags에서 실행 중인 워크플로가 감지되면 보드에 표시됩니다.")
                )
            } else {
                runSelectorStrip
                factorySubTabBar
                if store.factorySubTab == .node, let node = store.selectedNode {
                    nodeDetailScroll(node)
                } else {
                    boardScroll
                }
            }
        }
    }

    private var runSelectorStrip: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 8) {
                ForEach(store.dagRuns) { run in
                    let isSelected = store.selectedRun?.id == run.id
                    Button {
                        store.selectRun(run.id)
                    } label: {
                        HStack(spacing: 6) {
                            Circle()
                                .fill(GildTheme.statusColor(run.status))
                                .frame(width: 7, height: 7)
                            Text(run.resolvedTitle)
                                .font(.caption.weight(isSelected ? .semibold : .medium))
                                .foregroundStyle(isSelected ? .primary : .secondary)
                                .lineLimit(1)
                        }
                        .padding(.horizontal, 10)
                        .padding(.vertical, 6)
                        .background(
                            isSelected ? GildTheme.emeraldSoft : GildTheme.raised,
                            in: Capsule()
                        )
                        .overlay(
                            Capsule().strokeBorder(
                                isSelected ? GildTheme.emerald.opacity(0.55) : GildTheme.hairline,
                                lineWidth: 1
                            )
                        )
                    }
                    .buttonStyle(.plain)
                }
            }
            .padding(.horizontal, 12)
            .padding(.vertical, 8)
        }
        .background(GildTheme.chrome.opacity(0.6))
        .overlay(alignment: .bottom) {
            Rectangle().fill(GildTheme.hairline).frame(height: 1)
        }
    }

    private var factorySubTabBar: some View {
        HStack(spacing: 8) {
            // Only reveal "선택 노드" when the user has explicitly tapped a node.
            if store.selectedNode != nil {
                Picker("Factory View", selection: $store.factorySubTab) {
                    Text(FactorySubTab.board.title).tag(FactorySubTab.board)
                    Text(FactorySubTab.node.title).tag(FactorySubTab.node)
                }
                .pickerStyle(.segmented)
            } else {
                Text(FactorySubTab.board.title)
                    .font(.caption.weight(.bold))
                    .foregroundStyle(GildTheme.emerald)
                    .padding(.horizontal, 8)
                    .padding(.vertical, 4)
                    .background(GildTheme.emeraldSoft, in: Capsule())
                if let run = store.selectedRun {
                    Spacer()
                    Text("\(run.completedCount)/\(run.total) 완료")
                        .font(.caption2.monospacedDigit())
                        .foregroundStyle(.secondary)
                }
            }
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 8)
        .overlay(alignment: .bottom) {
            Rectangle().fill(GildTheme.hairline).frame(height: 1)
        }
    }

    private var boardScroll: some View {
        ScrollView {
            if let run = store.selectedRun {
                VStack(alignment: .leading, spacing: 14) {
                    runSummaryCard(run)
                    ForEach(run.waveGroups) { waveGroup in
                        VStack(alignment: .leading, spacing: 8) {
                            Text("Wave \(waveGroup.wave)")
                                .font(.caption.weight(.bold).monospaced())
                                .foregroundStyle(.secondary)
                            ForEach(waveGroup.nodes) { node in
                                NodeBoardCard(
                                    node: node,
                                    isSelected: store.selectedNodeId == node.id
                                ) {
                                    store.selectNode(node.id)
                                }
                            }
                        }
                    }
                }
                .padding(12)
            }
        }
        .refreshable {
            await store.refreshAll()
        }
    }

    private func runSummaryCard(_ run: GildDagRun) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack {
                Text(run.resolvedTitle)
                    .font(.subheadline.weight(.semibold))
                Spacer()
                Text(GildTheme.statusLabel(run.status))
                    .font(.caption2.weight(.semibold))
                    .foregroundStyle(GildTheme.statusColor(run.status))
                    .padding(.horizontal, 7)
                    .padding(.vertical, 3)
                    .background(GildTheme.statusColor(run.status).opacity(0.14), in: Capsule())
            }
            HStack(spacing: 12) {
                MetricLabel(title: "실행", value: run.runningCount, color: GildTheme.warning)
                MetricLabel(title: "완료", value: run.completedCount, color: GildTheme.emerald)
                MetricLabel(title: "실패", value: run.failedCount, color: GildTheme.danger)
                MetricLabel(title: "대기", value: run.pendingCount, color: .secondary)
            }
            if !run.phase.isEmpty || !run.updatedAt.isEmpty {
                Text([run.phase, run.updatedAt].filter { !$0.isEmpty }.joined(separator: " · "))
                    .font(.caption2.monospaced())
                    .foregroundStyle(.secondary)
            }
        }
        .padding(12)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(GildTheme.raised, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: 12, style: .continuous)
                .strokeBorder(GildTheme.hairline, lineWidth: 1)
        )
    }

    private func nodeDetailScroll(_ node: GildDagNode) -> some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 12) {
                HStack {
                    Button {
                        store.clearNodeSelection()
                    } label: {
                        Label("보드로 돌아가기", systemImage: "chevron.left")
                            .font(.caption.weight(.semibold))
                    }
                    Spacer()
                    Text(GildTheme.statusLabel(node.status))
                        .font(.caption2.weight(.bold))
                        .foregroundStyle(GildTheme.statusColor(node.status))
                        .padding(.horizontal, 8)
                        .padding(.vertical, 3)
                        .background(GildTheme.statusColor(node.status).opacity(0.14), in: Capsule())
                }

                VStack(alignment: .leading, spacing: 6) {
                    Text(node.label.isEmpty ? node.id : node.label)
                        .font(.headline)
                    Text(node.id)
                        .font(.caption.monospaced())
                        .foregroundStyle(.secondary)
                }

                VStack(alignment: .leading, spacing: 6) {
                    DetailKVRow(key: "Wave", value: "\(node.wave)")
                    DetailKVRow(key: "Mode", value: node.mode)
                    if !node.route.isEmpty { DetailKVRow(key: "Route", value: node.route) }
                    if !node.model.isEmpty { DetailKVRow(key: "Model", value: node.model) }
                    if let elapsed = node.elapsedSec {
                        DetailKVRow(key: "소요 시간", value: String(format: "%.1fs", elapsed))
                    }
                    if !node.deps.isEmpty {
                        DetailKVRow(key: "의존성", value: node.deps.joined(separator: ", "))
                    }
                }
                .padding(12)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(GildTheme.raised, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
                .overlay(
                    RoundedRectangle(cornerRadius: 12, style: .continuous)
                        .strokeBorder(GildTheme.hairline, lineWidth: 1)
                )

                if !node.error.isEmpty {
                    VStack(alignment: .leading, spacing: 6) {
                        Text("오류")
                            .font(.caption.weight(.bold))
                            .foregroundStyle(GildTheme.danger)
                        Text(node.error)
                            .font(.caption.monospaced())
                            .foregroundStyle(.primary)
                            .textSelection(.enabled)
                    }
                    .padding(12)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .background(GildTheme.danger.opacity(0.1), in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                }

                if !node.preview.isEmpty {
                    VStack(alignment: .leading, spacing: 6) {
                        Text("미리보기")
                            .font(.caption.weight(.bold))
                            .foregroundStyle(.secondary)
                        Text(node.preview)
                            .font(.caption.monospaced())
                            .foregroundStyle(.primary)
                            .textSelection(.enabled)
                    }
                    .padding(12)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .background(GildTheme.raised, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                    .overlay(
                        RoundedRectangle(cornerRadius: 10, style: .continuous)
                            .strokeBorder(GildTheme.hairline, lineWidth: 1)
                    )
                }
            }
            .padding(12)
            .frame(maxWidth: .infinity, alignment: .leading)
        }
    }

    private var gitPane: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 12) {
                contextCard(title: "Git 상태", symbol: "arrow.triangle.branch")
                Text("현재 Gild Client Core FFI는 /api/health, /api/state, /api/chat, /api/send, /api/keys, /api/dags 엔드포인트를 연결합니다. 저장소 diff/브랜치 조회는 후속 RPC 연결 시 이 탭에 표시됩니다.")
                    .font(.footnote)
                    .foregroundStyle(.secondary)
                    .frame(maxWidth: .infinity, alignment: .leading)
            }
            .padding(16)
        }
    }

    private var filesPane: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 12) {
                contextCard(title: "워크스페이스 파일", symbol: "folder")
                Text("파일 트리 및 읽기 전용 미리보기 RPC가 추가되면 현재 세션의 작업 디렉터리 파일이 여기에 표시됩니다.")
                    .font(.footnote)
                    .foregroundStyle(.secondary)
                    .frame(maxWidth: .infinity, alignment: .leading)
            }
            .padding(16)
        }
    }

    private func contextCard(title: String, symbol: String) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            Label(title, systemImage: symbol)
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(GildTheme.emerald)
            if let session = store.selectedSession {
                DetailKVRow(key: "세션", value: session.resolvedTitle)
                if !session.workspace.isEmpty { DetailKVRow(key: "Space", value: session.workspace) }
                if !session.cwd.isEmpty { DetailKVRow(key: "경로", value: session.cwd) }
            } else {
                Text("선택된 세션이 없습니다.")
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }
        }
        .padding(12)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(GildTheme.raised, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: 12, style: .continuous)
                .strokeBorder(GildTheme.hairline, lineWidth: 1)
        )
    }
}

private struct NodeBoardCard: View {
    let node: GildDagNode
    let isSelected: Bool
    let onTap: () -> Void

    var body: some View {
        Button(action: onTap) {
            VStack(alignment: .leading, spacing: 6) {
                HStack(spacing: 8) {
                    Circle()
                        .fill(GildTheme.statusColor(node.status))
                        .frame(width: 8, height: 8)
                    Text(node.label.isEmpty ? node.id : node.label)
                        .font(.subheadline.weight(.medium))
                        .foregroundStyle(.primary)
                        .lineLimit(1)
                    Spacer()
                    if let elapsed = node.elapsedSec {
                        Text(String(format: "%.1fs", elapsed))
                            .font(.caption2.monospacedDigit())
                            .foregroundStyle(.secondary)
                    }
                    Image(systemName: "chevron.right")
                        .font(.caption2.weight(.semibold))
                        .foregroundStyle(.tertiary)
                }
                HStack(spacing: 6) {
                    if !node.route.isEmpty {
                        MetaPill(text: node.route)
                    }
                    if !node.model.isEmpty {
                        MetaPill(text: node.model)
                    }
                    if !node.deps.isEmpty {
                        MetaPill(text: "deps:\(node.deps.count)")
                    }
                }
                if !node.error.isEmpty {
                    Text(node.error)
                        .font(.caption2.monospaced())
                        .foregroundStyle(GildTheme.danger)
                        .lineLimit(2)
                }
            }
            .padding(11)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(isSelected ? GildTheme.emeraldSoft : GildTheme.raised, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
            .overlay(
                RoundedRectangle(cornerRadius: 10, style: .continuous)
                    .strokeBorder(isSelected ? GildTheme.emerald : GildTheme.hairline, lineWidth: 1)
            )
        }
        .buttonStyle(.plain)
    }
}

private struct MetricLabel: View {
    let title: String
    let value: UInt32
    let color: Color

    var body: some View {
        VStack(alignment: .leading, spacing: 1) {
            Text(title)
                .font(.caption2)
                .foregroundStyle(.secondary)
            Text("\(value)")
                .font(.subheadline.weight(.bold).monospacedDigit())
                .foregroundStyle(color)
        }
    }
}

private struct MetaPill: View {
    let text: String

    var body: some View {
        Text(text)
            .font(.caption2.monospaced())
            .foregroundStyle(.secondary)
            .padding(.horizontal, 6)
            .padding(.vertical, 2)
            .background(GildTheme.chrome, in: RoundedRectangle(cornerRadius: 4, style: .continuous))
    }
}

private struct DetailKVRow: View {
    let key: String
    let value: String

    var body: some View {
        HStack(alignment: .top, spacing: 10) {
            Text(key)
                .font(.caption)
                .foregroundStyle(.secondary)
                .frame(width: 68, alignment: .leading)
            Text(value)
                .font(.caption.monospaced())
                .foregroundStyle(.primary)
                .textSelection(.enabled)
                .frame(maxWidth: .infinity, alignment: .leading)
        }
    }
}
