package dev.gild.app.ui.state

import uniffi.gild_client_core.GildChatTurn
import uniffi.gild_client_core.GildDagNode
import uniffi.gild_client_core.GildDagRun
import uniffi.gild_client_core.GildHealth
import uniffi.gild_client_core.GildKeypair
import uniffi.gild_client_core.GildSession
import uniffi.gild_client_core.GildSpaceGroup

enum class AppDestination(val label: String) {
    SIDEBAR("세션"),
    CHAT("Chat"),
    INSPECTOR("Inspector"),
    TERMINAL("Terminal"),
    SETTINGS("Settings"),
}

enum class InspectorTab(val label: String) {
    FACTORY("Factory"),
    GIT("Git"),
    FILES("파일"),
}

enum class FactorySubTab(val label: String) {
    BOARD("보드"),
    NODE("선택 노드"),
}

enum class TerminalQuickKey(val label: String, val wireValue: String) {
    ESC("Esc", "esc"),
    TAB("Tab", "tab"),
    CTRL_C("Ctrl+C", "ctrl-c"),
    ENTER("Enter", "enter"),
}

data class ConnectionSettings(
    val serverUrl: String = "",
    val bearerToken: String = "",
    val biometricHotlEnabled: Boolean = false,
    val e2eeKeypair: GildKeypair? = null,
    val deviceId: String = "",
    val pinnedHostKeys: Map<String, String> = emptyMap(),
    val pinnedHostKeysCorrupted: Boolean = false,
)

data class TerminalEntry(
    val id: Long,
    val timestampLabel: String,
    val kind: String,
    val text: String,
)

data class GildUiState(
    val destination: AppDestination = AppDestination.SIDEBAR,
    val inspectorTab: InspectorTab = InspectorTab.FACTORY,
    val factorySubTab: FactorySubTab = FactorySubTab.BOARD,
    val selectedSessionId: String? = null,
    val selectedRunKey: String? = null,
    val selectedNodeId: String? = null,
    val settings: ConnectionSettings = ConnectionSettings(),
    val health: GildHealth? = null,
    val sessions: List<GildSession> = emptyList(),
    val spaceGroups: List<GildSpaceGroup> = emptyList(),
    val blockedSessions: List<GildSession> = emptyList(),
    val chatTurns: List<GildChatTurn> = emptyList(),
    val dagRuns: List<GildDagRun> = emptyList(),
    val terminalLines: List<TerminalEntry> = emptyList(),
    val composerDraft: String = "",
    val terminalCommandDraft: String = "",
    val directBotUriInput: String = "",
    val directBotHostToken: String? = null,
    val isLoading: Boolean = false,
    val isSending: Boolean = false,
    val isE2eeSecretKeyRevealed: Boolean = false,
    val statusMessage: String? = null,
    val errorMessage: String? = null,
    val lastSyncedMs: Long = 0L,
) {
    val selectedSession: GildSession?
        get() = selectedSessionId?.let { id -> sessions.firstOrNull { it.address == id } }

    val directBotSession: GildSession?
        get() = sessions.firstOrNull { it.isDirectBot }

    val selectedRun: GildDagRun?
        get() = selectedRunKey?.let { key -> dagRuns.firstOrNull { it.key == key } }
            ?: dagRuns.firstOrNull()

    val selectedNode: GildDagNode?
        get() {
            val targetId = selectedNodeId ?: return null
            return selectedRun?.nodes?.firstOrNull { it.id == targetId }
        }

    // Node details are only surfaced when a node was explicitly tapped on the active run.
    val shouldShowNodeDetail: Boolean
        get() = factorySubTab == FactorySubTab.NODE && selectedNode != null

    val isConfigured: Boolean
        get() = settings.serverUrl.isNotBlank()
}

fun GildSession.preferredTitle(): String {
    return listOf(displayName, sessionTitle, title, tabLabel, name, address)
        .firstOrNull { it.isNotBlank() }
        ?: "Session"
}
