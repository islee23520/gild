import SwiftUI

struct RootView: View {
    @Bindable var store: GildAppStore
    @Environment(\.horizontalSizeClass) private var horizontalSizeClass
    @State private var showInspectorColumn: Bool = true
    @State private var showSettingsSheet: Bool = false
    @State private var activeWorkspaceMode: WorkspaceMode = .chat

    enum WorkspaceMode: String, CaseIterable, Identifiable {
        case chat
        case terminal

        var id: String { rawValue }

        var title: String {
            switch self {
            case .chat: return "채팅"
            case .terminal: return "터미널"
            }
        }

        var systemImage: String {
            switch self {
            case .chat: return "text.alignleft"
            case .terminal: return "terminal"
            }
        }
    }

    var body: some View {
        Group {
            if horizontalSizeClass == .regular {
                regularSplitLayout
            } else {
                compactTabLayout
            }
        }
        .background(GildTheme.canvas)
        .task {
            if store.isConfigured && store.snapshot == nil && !store.isRefreshing {
                await store.refreshAll()
            }
        }
    }

    private var regularSplitLayout: some View {
        NavigationSplitView {
            SidebarView(
                store: store,
                onOpenSettings: { showSettingsSheet = true }
            )
            .navigationSplitViewColumnWidth(min: 250, ideal: 290, max: 360)
        } detail: {
            VStack(spacing: 0) {
                if let banner = store.errorMessage {
                    StatusBanner(message: banner, isError: true) {
                        store.dismissAlerts()
                    }
                }
                HStack(spacing: 0) {
                    Group {
                        switch activeWorkspaceMode {
                        case .chat:
                            ChatFeedView(store: store, showsNavigationTitle: false)
                        case .terminal:
                            TerminalView(store: store, showsNavigationTitle: false)
                        }
                    }
                    .frame(maxWidth: .infinity, maxHeight: .infinity)

                    if showInspectorColumn {
                        Rectangle()
                            .fill(GildTheme.hairline)
                            .frame(width: 1)
                        InspectorView(store: store, showsNavigationTitle: false)
                            .frame(minWidth: 300, idealWidth: 350, maxWidth: 420)
                    }
                }
            }
            .navigationTitle(store.selectedSession?.resolvedTitle ?? "Gild")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .principal) {
                    Picker("Workspace", selection: $activeWorkspaceMode) {
                        ForEach(WorkspaceMode.allCases) { mode in
                            Label(mode.title, systemImage: mode.systemImage)
                                .tag(mode)
                        }
                    }
                    .pickerStyle(.segmented)
                    .frame(width: 196)
                }
                ToolbarItemGroup(placement: .topBarTrailing) {
                    Button {
                        Task { await store.refreshAll() }
                    } label: {
                        Image(systemName: "arrow.clockwise")
                    }
                    .disabled(store.isRefreshing)
                    .accessibilityLabel("새로고침")

                    Button {
                        withAnimation(.snappy(duration: 0.2)) {
                            showInspectorColumn.toggle()
                        }
                    } label: {
                        Image(systemName: "sidebar.right")
                    }
                    .accessibilityLabel(showInspectorColumn ? "인스펙터 숨기기" : "인스펙터 보기")

                    Button {
                        showSettingsSheet = true
                    } label: {
                        Image(systemName: "gearshape")
                    }
                    .accessibilityLabel("설정")
                }
            }
            .sheet(isPresented: $showSettingsSheet) {
                NavigationStack {
                    SettingsView(store: store)
                        .toolbar {
                            ToolbarItem(placement: .confirmationAction) {
                                Button("완료") { showSettingsSheet = false }
                            }
                        }
                }
            }
        }
    }

    private var compactTabLayout: some View {
        TabView(selection: $store.compactTab) {
            NavigationStack {
                SidebarView(store: store, onOpenSettings: { store.compactTab = .settings })
            }
            .tabItem {
                Label(CompactTab.sessions.title, systemImage: CompactTab.sessions.systemImage)
            }
            .tag(CompactTab.sessions)

            NavigationStack {
                ChatFeedView(store: store, showsNavigationTitle: true)
            }
            .tabItem {
                Label(CompactTab.chat.title, systemImage: CompactTab.chat.systemImage)
            }
            .tag(CompactTab.chat)

            NavigationStack {
                InspectorView(store: store, showsNavigationTitle: true)
            }
            .tabItem {
                Label(CompactTab.inspector.title, systemImage: CompactTab.inspector.systemImage)
            }
            .tag(CompactTab.inspector)

            NavigationStack {
                TerminalView(store: store, showsNavigationTitle: true)
            }
            .tabItem {
                Label(CompactTab.terminal.title, systemImage: CompactTab.terminal.systemImage)
            }
            .tag(CompactTab.terminal)

            NavigationStack {
                SettingsView(store: store)
            }
            .tabItem {
                Label(CompactTab.settings.title, systemImage: CompactTab.settings.systemImage)
            }
            .tag(CompactTab.settings)
        }
    }
}

struct StatusBanner: View {
    let message: String
    let isError: Bool
    let onDismiss: () -> Void

    var body: some View {
        HStack(alignment: .center, spacing: 10) {
            Image(systemName: isError ? "exclamationmark.triangle.fill" : "checkmark.circle.fill")
                .foregroundStyle(isError ? GildTheme.danger : GildTheme.emerald)
                .font(.subheadline)
            Text(message)
                .font(.footnote)
                .foregroundStyle(.primary)
                .frame(maxWidth: .infinity, alignment: .leading)
                .lineLimit(2)
            Button(action: onDismiss) {
                Image(systemName: "xmark")
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(.secondary)
            }
            .accessibilityLabel("닫기")
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 10)
        .background(isError ? GildTheme.danger.opacity(0.12) : GildTheme.emeraldSoft)
        .overlay(alignment: .bottom) {
            Rectangle().fill(GildTheme.hairline).frame(height: 1)
        }
    }
}
