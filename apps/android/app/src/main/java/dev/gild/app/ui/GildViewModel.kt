package dev.gild.app.ui

import androidx.lifecycle.ViewModel
import androidx.lifecycle.ViewModelProvider
import androidx.lifecycle.viewModelScope
import dev.gild.app.data.BiometricAuthResult
import dev.gild.app.data.BiometricAuthenticator
import dev.gild.app.data.GildClientFactory
import dev.gild.app.data.InMemorySettingsStore
import dev.gild.app.data.SettingsStore
import dev.gild.app.data.UnavailableBiometricAuthenticator
import dev.gild.app.data.extractServerOrigin
import dev.gild.app.data.isValidHostCoreId
import dev.gild.app.ui.state.AppDestination
import dev.gild.app.ui.state.FactorySubTab
import dev.gild.app.ui.state.GildUiState
import dev.gild.app.ui.state.InspectorTab
import dev.gild.app.ui.state.TerminalEntry
import dev.gild.app.ui.state.TerminalQuickKey
import dev.gild.app.ui.state.preferredTitle
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import uniffi.gild_client_core.GildChatTurn
import uniffi.gild_client_core.GildClientException
import uniffi.gild_client_core.GildClientInterface
import uniffi.gild_client_core.GildHealth
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.UUID
import java.util.concurrent.atomic.AtomicLong

class GildViewModel(
    private val clientFactory: GildClientFactory,
    private val ioDispatcher: CoroutineDispatcher = Dispatchers.IO,
    private val settingsStore: SettingsStore = InMemorySettingsStore(),
    private val defaultBiometricAuthenticator: BiometricAuthenticator = UnavailableBiometricAuthenticator,
) : ViewModel() {

    private val initialSettings = settingsStore.load()
    private val _uiState = MutableStateFlow(
        GildUiState(
            settings = initialSettings,
            destination = if (initialSettings.serverUrl.isBlank()) {
                AppDestination.SIDEBAR
            } else {
                AppDestination.CHAT
            },
        ),
    )
    val uiState: StateFlow<GildUiState> = _uiState.asStateFlow()

    private val terminalSeq = AtomicLong(1L)
    private val connectionGeneration = AtomicLong(0L)
    private val readyConnectionGeneration = AtomicLong(-1L)
    private val sessionGeneration = AtomicLong(0L)
    private val saveSettingsGeneration = AtomicLong(0L)
    private val connectionInitMutex = Mutex()
    private val settingsMutex = Mutex()
    private val clientLock = Any()
    private var activeClient: GildClientInterface? = null
    private var activeClientKey: Pair<String, String>? = null
    private var biometricAuthInFlight: Boolean = false

    init {
        if (initialSettings.serverUrl.isNotBlank()) {
            refreshAll()
        }
    }

    fun selectDestination(destination: AppDestination) {
        _uiState.update { state ->
            state.copy(
                destination = destination,
                isE2eeSecretKeyRevealed = if (destination == AppDestination.SETTINGS) {
                    state.isE2eeSecretKeyRevealed
                } else {
                    false
                },
            )
        }
    }

    fun selectSession(sessionId: String, navigateToChat: Boolean = true) {
        sessionGeneration.incrementAndGet()
        val current = _uiState.value
        val session = current.sessions.firstOrNull { it.address == sessionId }
        _uiState.update {
            it.copy(
                selectedSessionId = sessionId,
                chatTurns = emptyList(),
                isSending = false,
                destination = if (navigateToChat) AppDestination.CHAT else it.destination,
                errorMessage = null,
            )
        }
        appendTerminalLine(
            kind = "sys",
            text = "Attached to ${session?.preferredTitle() ?: sessionId} ($sessionId)",
        )
        refreshChat(sessionId)
    }

    fun selectDirectBot(navigateToChat: Boolean = true) {
        val bot = _uiState.value.directBotSession
        if (bot != null) {
            selectSession(bot.address, navigateToChat = navigateToChat)
        } else {
            _uiState.update {
                it.copy(
                    destination = AppDestination.SETTINGS,
                    statusMessage = "DirectBot 세션이 감지되지 않았습니다. 서버 연결 또는 DirectBot URI를 확인하세요.",
                )
            }
        }
    }

    fun selectInspectorTab(tab: InspectorTab) {
        _uiState.update { it.copy(inspectorTab = tab) }
    }

    fun selectFactorySubTab(subTab: FactorySubTab) {
        _uiState.update { state ->
            // Prevent opening an empty node detail tab without an explicit node tap.
            if (subTab == FactorySubTab.NODE && state.selectedNode == null) {
                state.copy(factorySubTab = FactorySubTab.BOARD)
            } else {
                state.copy(factorySubTab = subTab)
            }
        }
    }

    fun selectDagRun(runKey: String) {
        _uiState.update { state ->
            if (state.selectedRunKey == runKey) {
                state
            } else {
                state.copy(
                    selectedRunKey = runKey,
                    selectedNodeId = null,
                    factorySubTab = FactorySubTab.BOARD,
                )
            }
        }
    }

    fun selectDagNode(nodeId: String) {
        _uiState.update { state ->
            val exists = state.selectedRun?.nodes?.any { it.id == nodeId } == true
            if (!exists) {
                state
            } else {
                state.copy(
                    selectedNodeId = nodeId,
                    factorySubTab = FactorySubTab.NODE,
                )
            }
        }
    }

    fun clearSelectedNode() {
        _uiState.update {
            it.copy(
                selectedNodeId = null,
                factorySubTab = FactorySubTab.BOARD,
            )
        }
    }

    fun updateComposerDraft(draft: String) {
        _uiState.update { it.copy(composerDraft = draft) }
    }

    fun updateTerminalCommandDraft(draft: String) {
        _uiState.update { it.copy(terminalCommandDraft = draft) }
    }

    fun updateDirectBotUriInput(uri: String) {
        _uiState.update { it.copy(directBotUriInput = uri) }
    }

    fun parseDirectBotUri() {
        val rawUri = _uiState.value.directBotUriInput.trim()
        if (rawUri.isEmpty()) {
            _uiState.update { it.copy(directBotHostToken = null, errorMessage = "URI를 입력하세요.") }
            return
        }
        val expectedGen = connectionGeneration.get()
        viewModelScope.launch {
            runCatching {
                withContext(ioDispatcher) {
                    val client = ensureUtilityClient()
                    client.parseDirectBotUri(rawUri)
                }
            }.onSuccess { token ->
                if (connectionGeneration.get() != expectedGen) return@onSuccess
                _uiState.update {
                    if (connectionGeneration.get() != expectedGen) return@update it
                    if (token != null) {
                        it.copy(
                            directBotHostToken = token,
                            statusMessage = "DirectBot 대상 확인: $token",
                            errorMessage = null,
                        )
                    } else {
                        it.copy(
                            directBotHostToken = null,
                            errorMessage = "올바른 DirectBot URI 형식이 아닙니다.",
                        )
                    }
                }
            }.onFailure { err ->
                if (err is CancellationException || connectionGeneration.get() != expectedGen) {
                    return@onFailure
                }
                _uiState.update {
                    if (connectionGeneration.get() != expectedGen) {
                        it
                    } else {
                        it.copy(errorMessage = formatError(err))
                    }
                }
            }
        }
    }

    fun refreshAll() {
        val currentSettings = _uiState.value.settings
        val serverUrl = currentSettings.serverUrl
        if (serverUrl.isEmpty()) {
            _uiState.update {
                it.copy(
                    isLoading = false,
                    statusMessage = "Settings에서 서버 URL을 설정한 뒤 연결하세요.",
                )
            }
            return
        }
        val reqConnGen = connectionGeneration.get()
        val reqSessionGen = sessionGeneration.get()
        val reqSessionId = _uiState.value.selectedSessionId
        val reqClientKey = serverUrl to currentSettings.bearerToken.trim()

        _uiState.update { it.copy(isLoading = true, errorMessage = null) }
        viewModelScope.launch {
            runCatching {
                val (client, maybeHealth) = ensureConnectionReady(
                    reqClientKey = reqClientKey,
                    reqConnGen = reqConnGen,
                    forceHealthCheck = true,
                )
                val health = requireNotNull(maybeHealth)
                if (connectionGeneration.get() != reqConnGen) {
                    throw CancellationException("Connection changed")
                }
                withContext(ioDispatcher) {
                    val snapshot = client.fetchState()
                    // Exercise the exported grouping helper explicitly so space groups stay canonical.
                    val groups = client.groupSessionsBySpace(snapshot.sessions)
                    val dags = runCatching { client.fetchDags() }.getOrDefault(emptyList())
                    val activeId = reqSessionId
                        ?.takeIf { id -> snapshot.sessions.any { it.address == id } }
                        ?: snapshot.sessions.firstOrNull { it.isDirectBot }?.address
                        ?: snapshot.sessions.firstOrNull()?.address
                    val turns = if (connectionGeneration.get() == reqConnGen && sessionGeneration.get() == reqSessionGen) {
                        activeId?.let { id ->
                            runCatching { client.fetchChat(id, DEFAULT_CHAT_LIMIT) }.getOrDefault(emptyList())
                        }.orEmpty()
                    } else {
                        emptyList()
                    }
                    Triple(Pair(health, snapshot), Pair(groups, dags), Pair(activeId, turns))
                }
            }.onSuccess { (healthAndSnap, groupsAndDags, sessionAndTurns) ->
                if (connectionGeneration.get() != reqConnGen) return@onSuccess
                val (health, snapshot) = healthAndSnap
                val (groups, dags) = groupsAndDags
                val (activeId, turns) = sessionAndTurns
                _uiState.update { state ->
                    if (connectionGeneration.get() != reqConnGen) return@update state
                    val nextRunKey = state.selectedRunKey
                        ?.takeIf { key -> dags.any { it.key == key } }
                        ?: dags.firstOrNull()?.key
                    val runChanged = nextRunKey != state.selectedRunKey
                    val nextNodeId = if (runChanged) {
                        null
                    } else {
                        state.selectedNodeId?.takeIf { nid ->
                            dags.firstOrNull { it.key == nextRunKey }?.nodes?.any { it.id == nid } == true
                        }
                    }
                    val nextFactoryTab = if (nextNodeId == null) {
                        FactorySubTab.BOARD
                    } else {
                        state.factorySubTab
                    }
                    val sessionStable = sessionGeneration.get() == reqSessionGen &&
                        state.selectedSessionId == reqSessionId
                    state.copy(
                        health = health,
                        sessions = snapshot.sessions,
                        spaceGroups = groups,
                        blockedSessions = snapshot.blocked,
                        dagRuns = dags,
                        selectedSessionId = if (sessionStable) activeId else state.selectedSessionId,
                        selectedRunKey = nextRunKey,
                        selectedNodeId = nextNodeId,
                        factorySubTab = nextFactoryTab,
                        chatTurns = if (sessionStable) turns else state.chatTurns,
                        isLoading = false,
                        lastSyncedMs = System.currentTimeMillis(),
                        errorMessage = null,
                    )
                }
            }.onFailure { err ->
                if (err is CancellationException || connectionGeneration.get() != reqConnGen) {
                    return@onFailure
                }
                if (err is GildClientException.E2eeRequired) {
                    readyConnectionGeneration.compareAndSet(reqConnGen, -1L)
                }
                _uiState.update {
                    if (connectionGeneration.get() != reqConnGen) {
                        it
                    } else {
                        it.copy(
                            isLoading = false,
                            errorMessage = formatError(err),
                        )
                    }
                }
            }
        }
    }

    fun refreshChat(sessionId: String? = _uiState.value.selectedSessionId) {
        val target = sessionId?.trim().orEmpty()
        val currentSettings = _uiState.value.settings
        val serverUrl = currentSettings.serverUrl
        if (target.isEmpty() || serverUrl.isEmpty()) return
        val reqConnGen = connectionGeneration.get()
        val reqSessionGen = sessionGeneration.get()
        val reqClientKey = serverUrl to currentSettings.bearerToken.trim()
        viewModelScope.launch {
            runCatching {
                val (client, _) = ensureConnectionReady(reqClientKey, reqConnGen)
                withContext(ioDispatcher) {
                    client.fetchChat(target, DEFAULT_CHAT_LIMIT)
                }
            }.onSuccess { turns ->
                if (!isRequestCurrent(reqConnGen, reqSessionGen, target)) return@onSuccess
                _uiState.update { state ->
                    if (isRequestCurrent(reqConnGen, reqSessionGen, target, state.selectedSessionId)) {
                        state.copy(chatTurns = turns, errorMessage = null)
                    } else {
                        state
                    }
                }
            }.onFailure { err ->
                if (err is CancellationException || !isRequestCurrent(reqConnGen, reqSessionGen, target)) {
                    return@onFailure
                }
                if (err is GildClientException.E2eeRequired) {
                    readyConnectionGeneration.compareAndSet(reqConnGen, -1L)
                }
                _uiState.update { state ->
                    if (isRequestCurrent(reqConnGen, reqSessionGen, target, state.selectedSessionId)) {
                        state.copy(errorMessage = formatError(err))
                    } else {
                        state
                    }
                }
            }
        }
    }

    fun sendMessage() {
        val state = _uiState.value
        val sessionId = state.selectedSessionId?.trim().orEmpty()
        val text = state.composerDraft.trim()
        val serverUrl = state.settings.serverUrl
        if (sessionId.isEmpty() || text.isEmpty() || state.isSending || serverUrl.isEmpty()) return
        val reqConnGen = connectionGeneration.get()
        val reqSessionGen = sessionGeneration.get()
        val reqClientKey = serverUrl to state.settings.bearerToken.trim()

        val optimisticTurn = GildChatTurn(
            role = "user",
            text = text,
            at = nowShortTime(),
            model = "",
            workSummary = "",
            source = "android",
            sender = "You",
            external = false,
            provisional = true,
        )
        _uiState.update {
            it.copy(
                isSending = true,
                composerDraft = "",
                chatTurns = it.chatTurns + optimisticTurn,
                errorMessage = null,
            )
        }
        viewModelScope.launch {
            runCatching {
                val (client, _) = ensureConnectionReady(reqClientKey, reqConnGen)
                withContext(ioDispatcher) {
                    val accepted = client.sendMessage(sessionId, text)
                    if (!accepted) {
                        error("서버가 메시지를 수락하지 않았습니다.")
                    }
                    if (isRequestCurrent(reqConnGen, reqSessionGen, sessionId)) {
                        runCatching { client.fetchChat(sessionId, DEFAULT_CHAT_LIMIT) }.getOrNull()
                    } else {
                        null
                    }
                }
            }.onSuccess { refreshedTurns ->
                if (!isRequestCurrent(reqConnGen, reqSessionGen, sessionId)) return@onSuccess
                appendTerminalLine(kind = "tx", text = "> $text")
                _uiState.update { current ->
                    if (!isRequestCurrent(reqConnGen, reqSessionGen, sessionId, current.selectedSessionId)) {
                        current
                    } else {
                        current.copy(
                            isSending = false,
                            chatTurns = refreshedTurns ?: current.chatTurns,
                            statusMessage = "메시지를 전송했습니다.",
                        )
                    }
                }
            }.onFailure { err ->
                if (err is CancellationException || !isRequestCurrent(reqConnGen, reqSessionGen, sessionId)) {
                    return@onFailure
                }
                if (err is GildClientException.E2eeRequired) {
                    readyConnectionGeneration.compareAndSet(reqConnGen, -1L)
                }
                _uiState.update { current ->
                    if (!isRequestCurrent(reqConnGen, reqSessionGen, sessionId, current.selectedSessionId)) {
                        current
                    } else {
                        current.copy(
                            isSending = false,
                            composerDraft = current.composerDraft.ifBlank { text },
                            chatTurns = current.chatTurns.filterNot { it === optimisticTurn },
                            errorMessage = formatError(err),
                        )
                    }
                }
            }
        }
    }

    fun sendTerminalKey(key: TerminalQuickKey) {
        val state = _uiState.value
        val sessionId = state.selectedSessionId?.trim().orEmpty()
        val serverUrl = state.settings.serverUrl
        if (sessionId.isEmpty()) {
            _uiState.update { it.copy(errorMessage = "먼저 세션을 선택하세요.") }
            return
        }
        if (serverUrl.isEmpty()) return
        val reqConnGen = connectionGeneration.get()
        val reqSessionGen = sessionGeneration.get()
        val reqClientKey = serverUrl to state.settings.bearerToken.trim()
        viewModelScope.launch {
            runCatching {
                val (client, _) = ensureConnectionReady(reqClientKey, reqConnGen)
                withContext(ioDispatcher) {
                    client.sendKeys(sessionId, key.wireValue)
                }
            }.onSuccess { ok ->
                if (!isRequestCurrent(reqConnGen, reqSessionGen, sessionId)) return@onSuccess
                if (ok) {
                    appendTerminalLine(kind = "key", text = "[key] ${key.label} (${key.wireValue})")
                } else {
                    _uiState.update { current ->
                        if (isRequestCurrent(reqConnGen, reqSessionGen, sessionId, current.selectedSessionId)) {
                            current.copy(errorMessage = "${key.label} 전송이 거부되었습니다.")
                        } else {
                            current
                        }
                    }
                }
            }.onFailure { err ->
                if (err is CancellationException || !isRequestCurrent(reqConnGen, reqSessionGen, sessionId)) {
                    return@onFailure
                }
                if (err is GildClientException.E2eeRequired) {
                    readyConnectionGeneration.compareAndSet(reqConnGen, -1L)
                }
                appendTerminalLine(kind = "err", text = "ERR ${key.label}: ${formatError(err)}")
                _uiState.update { current ->
                    if (isRequestCurrent(reqConnGen, reqSessionGen, sessionId, current.selectedSessionId)) {
                        current.copy(errorMessage = formatError(err))
                    } else {
                        current
                    }
                }
            }
        }
    }

    fun sendTerminalCommand(command: String) {
        val state = _uiState.value
        val sessionId = state.selectedSessionId?.trim().orEmpty()
        val serverUrl = state.settings.serverUrl
        val trimmed = command.trim()
        if (sessionId.isEmpty() || trimmed.isEmpty() || serverUrl.isEmpty()) return
        val reqConnGen = connectionGeneration.get()
        val reqSessionGen = sessionGeneration.get()
        val reqClientKey = serverUrl to state.settings.bearerToken.trim()
        _uiState.update { current ->
            if (current.terminalCommandDraft.trim() == trimmed) {
                current.copy(terminalCommandDraft = "")
            } else {
                current
            }
        }
        viewModelScope.launch {
            runCatching {
                val (client, _) = ensureConnectionReady(reqClientKey, reqConnGen)
                withContext(ioDispatcher) {
                    client.sendMessage(sessionId, trimmed)
                }
            }.onSuccess { ok ->
                if (!isRequestCurrent(reqConnGen, reqSessionGen, sessionId)) return@onSuccess
                if (ok) {
                    appendTerminalLine(kind = "tx", text = "$ $trimmed")
                } else {
                    _uiState.update { current ->
                        if (isRequestCurrent(reqConnGen, reqSessionGen, sessionId, current.selectedSessionId)) {
                            current.copy(
                                terminalCommandDraft = current.terminalCommandDraft.ifBlank { trimmed },
                                errorMessage = "명령 전송이 거부되었습니다.",
                            )
                        } else {
                            current
                        }
                    }
                }
            }.onFailure { err ->
                if (err is CancellationException || !isRequestCurrent(reqConnGen, reqSessionGen, sessionId)) {
                    return@onFailure
                }
                if (err is GildClientException.E2eeRequired) {
                    readyConnectionGeneration.compareAndSet(reqConnGen, -1L)
                }
                appendTerminalLine(kind = "err", text = "ERR: ${formatError(err)}")
                _uiState.update { current ->
                    if (isRequestCurrent(reqConnGen, reqSessionGen, sessionId, current.selectedSessionId)) {
                        current.copy(
                            terminalCommandDraft = current.terminalCommandDraft.ifBlank { trimmed },
                            errorMessage = formatError(err),
                        )
                    } else {
                        current
                    }
                }
            }
        }
    }

    fun saveServerSettings(
        serverUrl: String,
        bearerToken: String,
        keepExistingTokenIfBlank: Boolean = false,
    ) {
        val rawToken = bearerToken.trim()
        if (serverUrl.isEmpty()) {
            _uiState.update { it.copy(errorMessage = "서버 URL을 입력하세요.") }
            return
        }
        val targetOrigin = extractServerOrigin(serverUrl)
        if (targetOrigin == null) {
            _uiState.update { it.copy(errorMessage = "올바른 http:// 또는 https:// 서버 URL을 입력하세요.") }
            return
        }
        val trimmedUrl = serverUrl
        val saveGen = saveSettingsGeneration.incrementAndGet()
        val previousSettings = _uiState.value.settings
        val sameOriginPreProbe = targetOrigin == extractServerOrigin(previousSettings.serverUrl)
        // Drop the prior bearer token whenever the server origin changes or URL is invalid.
        val probedToken = if (rawToken.isEmpty() && keepExistingTokenIfBlank && sameOriginPreProbe) {
            previousSettings.bearerToken
        } else {
            rawToken
        }

        _uiState.update { it.copy(isLoading = true, errorMessage = null) }
        viewModelScope.launch {
            var probeClient: GildClientInterface? = null
            var adopted = false
            var shouldRefresh = false
            try {
                try {
                    withContext(ioDispatcher) {
                        probeClient = clientFactory.create(trimmedUrl, probedToken.ifBlank { null })
                    }
                } catch (err: Throwable) {
                    if (err is CancellationException || saveSettingsGeneration.get() != saveGen) {
                        return@launch
                    }
                    _uiState.update {
                        it.copy(
                            isLoading = false,
                            errorMessage = formatError(err),
                        )
                    }
                    return@launch
                }
                val client = probeClient ?: return@launch

                val healthResult = runCatching {
                    withContext(ioDispatcher) { client.health() }
                }
                if (saveSettingsGeneration.get() != saveGen) {
                    return@launch
                }

                val health = healthResult.getOrNull()
                val healthErr = healthResult.exceptionOrNull()
                if (healthErr is CancellationException) {
                    return@launch
                }

                // Do not persist URL/token when URL validation itself fails.
                if (healthErr is GildClientException.InvalidUrl) {
                    _uiState.update {
                        it.copy(
                            isLoading = false,
                            errorMessage = formatError(healthErr),
                        )
                    }
                    return@launch
                }

                settingsMutex.withLock {
                    if (saveSettingsGeneration.get() != saveGen) {
                        return@withLock
                    }
                    val latest = _uiState.value.settings
                    val sameOriginLatest = targetOrigin == extractServerOrigin(latest.serverUrl)
                    val resolvedToken = if (rawToken.isEmpty() && keepExistingTokenIfBlank && sameOriginLatest) {
                        latest.bearerToken
                    } else {
                        rawToken
                    }
                    // Abort if an overlapping save rotated or cleared the token while probing.
                    if (resolvedToken != probedToken) {
                        _uiState.update {
                            it.copy(
                                isLoading = false,
                                statusMessage = "연결 설정이 동시에 변경되었습니다. 다시 저장하세요.",
                            )
                        }
                        return@withLock
                    }
                    // Merge only URL/token onto the latest committed settings so concurrent updates stay intact.
                    val updated = latest.copy(
                        serverUrl = trimmedUrl,
                        bearerToken = resolvedToken,
                    )
                    val configChanged = extractServerOrigin(latest.serverUrl) != targetOrigin ||
                        trimmedUrl != latest.serverUrl ||
                        resolvedToken != latest.bearerToken

                    val saveResult = withContext(ioDispatcher) {
                        settingsStore.save(updated)
                    }
                    saveResult.onFailure { saveErr ->
                        _uiState.update {
                            it.copy(
                                isLoading = false,
                                errorMessage = formatError(saveErr),
                            )
                        }
                        return@withLock
                    }

                    val nextClientKey = trimmedUrl to resolvedToken
                    if (configChanged) {
                        connectionGeneration.incrementAndGet()
                        sessionGeneration.incrementAndGet()
                        replaceActiveClient(client, nextClientKey)
                        adopted = true
                    } else if (health != null) {
                        val keptExisting = synchronized(clientLock) {
                            val matches = activeClient != null && activeClientKey == nextClientKey
                            if (matches) {
                                readyConnectionGeneration.set(-1L)
                            }
                            matches
                        }
                        if (!keptExisting) {
                            replaceActiveClient(client, nextClientKey)
                            adopted = true
                        }
                    }

                    if (health != null) {
                        _uiState.update { state ->
                            val base = if (configChanged) state.clearedForServerSwitch() else state
                            base.copy(
                                settings = updated,
                                health = health,
                                isLoading = false,
                                statusMessage = "서버 연결됨 (v${health.version.ifBlank { "?" }})",
                                errorMessage = null,
                            )
                        }
                        shouldRefresh = saveSettingsGeneration.get() == saveGen
                    } else {
                        _uiState.update { state ->
                            val base = if (configChanged) {
                                state.clearedForServerSwitch().copy(health = null)
                            } else {
                                state
                            }
                            base.copy(
                                settings = updated,
                                isLoading = false,
                                errorMessage = formatError(healthErr ?: IllegalStateException("서버 연결 실패")),
                            )
                        }
                    }
                }
            } finally {
                if (!adopted) {
                    closeQuietly(probeClient)
                }
            }
            if (shouldRefresh) {
                refreshAll()
            }
        }
    }

    fun generateE2eeKeypair() {
        viewModelScope.launch {
            val keypair = runCatching {
                withContext(ioDispatcher) {
                    val client = ensureUtilityClient()
                    client.generateE2eeKeypair()
                }
            }.getOrElse { err ->
                if (err is CancellationException) return@launch
                _uiState.update { it.copy(errorMessage = formatError(err)) }
                return@launch
            }
            settingsMutex.withLock {
                val updated = _uiState.value.settings.copy(e2eeKeypair = keypair)
                val saveResult = withContext(ioDispatcher) {
                    settingsStore.save(updated)
                }
                saveResult.onSuccess {
                    _uiState.update {
                        it.copy(
                            settings = it.settings.copy(e2eeKeypair = keypair),
                            isE2eeSecretKeyRevealed = false,
                            statusMessage = "새 ${keypair.suite} 키쌍 생성됨 (${keypair.safetyCode})",
                            errorMessage = null,
                        )
                    }
                }.onFailure { err ->
                    _uiState.update { it.copy(errorMessage = formatError(err)) }
                }
            }
        }
    }

    fun setBiometricHotlEnabled(
        enabled: Boolean,
        authenticator: BiometricAuthenticator = defaultBiometricAuthenticator,
    ) {
        if (enabled) {
            if (!authenticator.canAuthenticate()) {
                _uiState.update {
                    it.copy(
                        errorMessage = authenticator.unavailabilityReason() ?: "생체인증을 사용할 수 없습니다.",
                    )
                }
                return
            }
            if (_uiState.value.settings.biometricHotlEnabled) return
            viewModelScope.launch {
                settingsMutex.withLock {
                    if (_uiState.value.settings.biometricHotlEnabled) return@withLock
                    val updated = _uiState.value.settings.copy(biometricHotlEnabled = true)
                    val saveResult = withContext(ioDispatcher) {
                        settingsStore.save(updated)
                    }
                    saveResult.onSuccess {
                        _uiState.update {
                            it.copy(
                                settings = it.settings.copy(biometricHotlEnabled = true),
                                statusMessage = "생체인증 HotL 승인 게이트가 활성화되었습니다.",
                                errorMessage = null,
                            )
                        }
                    }.onFailure { err ->
                        _uiState.update { it.copy(errorMessage = formatError(err)) }
                    }
                }
            }
            return
        }

        if (!_uiState.value.settings.biometricHotlEnabled || biometricAuthInFlight) return
        biometricAuthInFlight = true
        viewModelScope.launch {
            try {
                val authResult = authenticator.authenticate(
                    title = "생체인증 잠금 해제",
                    subtitle = "Biometric HotL 승인 게이트를 비활성화하려면 인증하세요.",
                )
                if (authResult !is BiometricAuthResult.Authenticated) {
                    val reason = when (authResult) {
                        is BiometricAuthResult.Unavailable -> authResult.reason
                        is BiometricAuthResult.Failed -> authResult.reason
                        BiometricAuthResult.Authenticated -> ""
                    }
                    _uiState.update { it.copy(errorMessage = reason) }
                    return@launch
                }
                settingsMutex.withLock {
                    val updated = _uiState.value.settings.copy(biometricHotlEnabled = false)
                    val saveResult = withContext(ioDispatcher) {
                        settingsStore.save(updated)
                    }
                    saveResult.onSuccess {
                        _uiState.update {
                            it.copy(
                                settings = it.settings.copy(biometricHotlEnabled = false),
                                statusMessage = "생체인증 HotL 승인 게이트가 비활성화되었습니다.",
                                errorMessage = null,
                            )
                        }
                    }.onFailure { err ->
                        _uiState.update { it.copy(errorMessage = formatError(err)) }
                    }
                }
            } finally {
                biometricAuthInFlight = false
            }
        }
    }

    fun requestRevealE2eeSecretKey(
        authenticator: BiometricAuthenticator = defaultBiometricAuthenticator,
    ) {
        val state = _uiState.value
        if (state.settings.e2eeKeypair == null || state.isE2eeSecretKeyRevealed || biometricAuthInFlight) {
            return
        }
        biometricAuthInFlight = true
        viewModelScope.launch {
            try {
                val authResult = authenticator.authenticate(
                    title = "E2EE 비밀키 확인",
                    subtitle = "비밀키를 표시하려면 생체인증이 필요합니다.",
                )
                if (authResult is BiometricAuthResult.Authenticated) {
                    _uiState.update { current ->
                        if (current.settings.e2eeKeypair != null) {
                            current.copy(isE2eeSecretKeyRevealed = true, errorMessage = null)
                        } else {
                            current
                        }
                    }
                } else {
                    val reason = when (authResult) {
                        is BiometricAuthResult.Unavailable -> authResult.reason
                        is BiometricAuthResult.Failed -> authResult.reason
                        BiometricAuthResult.Authenticated -> ""
                    }
                    _uiState.update {
                        it.copy(
                            isE2eeSecretKeyRevealed = false,
                            errorMessage = reason,
                        )
                    }
                }
            } finally {
                biometricAuthInFlight = false
            }
        }
    }

    fun hideE2eeSecretKey() {
        _uiState.update {
            if (it.isE2eeSecretKeyRevealed) it.copy(isE2eeSecretKeyRevealed = false) else it
        }
    }

    fun dismissError() {
        _uiState.update { it.copy(errorMessage = null) }
    }

    fun dismissStatus() {
        _uiState.update { it.copy(statusMessage = null) }
    }

    fun canHandleBack(): Boolean {
        val state = _uiState.value
        return (state.destination == AppDestination.INSPECTOR && state.shouldShowNodeDetail) ||
            state.destination != AppDestination.SIDEBAR
    }

    fun handleBack(): Boolean {
        val state = _uiState.value
        if (state.destination == AppDestination.INSPECTOR && state.shouldShowNodeDetail) {
            clearSelectedNode()
            return true
        }
        if (state.destination != AppDestination.SIDEBAR) {
            _uiState.update {
                it.copy(
                    destination = AppDestination.SIDEBAR,
                    isE2eeSecretKeyRevealed = false,
                )
            }
            return true
        }
        return false
    }

    override fun onCleared() {
        val previous = synchronized(clientLock) {
            val prev = activeClient
            activeClient = null
            activeClientKey = null
            readyConnectionGeneration.set(-1L)
            prev
        }
        closeQuietly(previous)
        super.onCleared()
    }

    private suspend fun ensureConnectionReady(
        reqClientKey: Pair<String, String>,
        reqConnGen: Long,
        forceHealthCheck: Boolean = false,
    ): Pair<GildClientInterface, GildHealth?> {
        return connectionInitMutex.withLock {
            if (connectionGeneration.get() != reqConnGen) {
                throw CancellationException("Connection changed")
            }
            val canonicalOrigin = extractServerOrigin(reqClientKey.first)
                ?: run {
                    readyConnectionGeneration.compareAndSet(reqConnGen, -1L)
                    throw GildClientException.InvalidUrl("올바른 서버 URL origin을 확인할 수 없습니다.")
                }
            val client = withContext(ioDispatcher) {
                ensureConfiguredClient(reqClientKey, reqConnGen)
            }
            if (readyConnectionGeneration.get() == reqConnGen && !forceHealthCheck) {
                return@withLock client to null
            }

            val health = withContext(ioDispatcher) { client.health() }
            if (connectionGeneration.get() != reqConnGen) {
                throw CancellationException("Connection changed")
            }

            val currentSettings = _uiState.value.settings
            if (currentSettings.pinnedHostKeysCorrupted) {
                readyConnectionGeneration.compareAndSet(reqConnGen, -1L)
                withContext(ioDispatcher) { client.clearE2eeSession() }
                throw GildClientException.Crypto(PIN_STORE_CORRUPT_MESSAGE)
            }
            val originPrefix = "$canonicalOrigin|"
            val hasPinForOrigin = currentSettings.pinnedHostKeys.keys.any { it.startsWith(originPrefix) }
            if (hasPinForOrigin && !health.requireE2ee) {
                readyConnectionGeneration.compareAndSet(reqConnGen, -1L)
                withContext(ioDispatcher) { client.clearE2eeSession() }
                throw GildClientException.Crypto(E2EE_DOWNGRADE_REJECTED_MESSAGE)
            }

            if (health.requireE2ee) {
                val hostCoreId = health.coreId
                val liveHostPub = health.e2eePubKey.trim()
                if (!isValidHostCoreId(hostCoreId) || liveHostPub.isEmpty()) {
                    readyConnectionGeneration.compareAndSet(reqConnGen, -1L)
                    withContext(ioDispatcher) { client.clearE2eeSession() }
                    throw GildClientException.E2eeRequired(
                        "서버가 E2EE 핸드셰이크 정보(coreId/e2eePubKey)를 제공하지 않았습니다.",
                    )
                }
                val pinKey = "$canonicalOrigin|$hostCoreId"
                val existingPin = currentSettings.pinnedHostKeys[pinKey]
                if (existingPin != null && existingPin != liveHostPub) {
                    readyConnectionGeneration.compareAndSet(reqConnGen, -1L)
                    withContext(ioDispatcher) { client.clearE2eeSession() }
                    throw GildClientException.Crypto(HOST_PIN_MISMATCH_MESSAGE)
                }
                val isAlreadyActive = withContext(ioDispatcher) { client.isE2eeActive() }
                if (!isAlreadyActive) {
                    val pinnedHostPub = existingPin ?: liveHostPub
                    val (clientSecret, deviceId) = ensureE2eeCredentials(client)
                    if (connectionGeneration.get() != reqConnGen) {
                        throw CancellationException("Connection changed")
                    }
                    withContext(ioDispatcher) {
                        client.establishE2eeSession(
                            clientSecretB64url = clientSecret,
                            deviceId = deviceId,
                            hostCoreId = hostCoreId,
                            pinnedHostPubB64url = pinnedHostPub,
                        )
                    }
                    if (connectionGeneration.get() != reqConnGen) {
                        readyConnectionGeneration.compareAndSet(reqConnGen, -1L)
                        withContext(ioDispatcher) { client.clearE2eeSession() }
                        throw CancellationException("Connection changed")
                    }
                    if (existingPin == null) {
                        persistTofuHostPin(client, pinKey, liveHostPub, reqConnGen)
                    }
                } else if (existingPin == null) {
                    readyConnectionGeneration.compareAndSet(reqConnGen, -1L)
                    withContext(ioDispatcher) { client.clearE2eeSession() }
                    throw GildClientException.Crypto(HOST_PIN_MISSING_MESSAGE)
                }
            }

            if (connectionGeneration.get() != reqConnGen) {
                throw CancellationException("Connection changed")
            }
            readyConnectionGeneration.set(reqConnGen)
            client to health
        }
    }

    private suspend fun persistTofuHostPin(
        client: GildClientInterface,
        pinKey: String,
        hostPubB64url: String,
        reqConnGen: Long,
    ) {
        settingsMutex.withLock {
            if (connectionGeneration.get() != reqConnGen) {
                readyConnectionGeneration.compareAndSet(reqConnGen, -1L)
                withContext(ioDispatcher) { client.clearE2eeSession() }
                throw CancellationException("Connection changed")
            }
            val latest = _uiState.value.settings
            if (latest.pinnedHostKeysCorrupted) {
                readyConnectionGeneration.compareAndSet(reqConnGen, -1L)
                withContext(ioDispatcher) { client.clearE2eeSession() }
                throw GildClientException.Crypto(PIN_STORE_CORRUPT_MESSAGE)
            }
            val latestPin = latest.pinnedHostKeys[pinKey]
            if (latestPin != null && latestPin != hostPubB64url) {
                readyConnectionGeneration.compareAndSet(reqConnGen, -1L)
                withContext(ioDispatcher) { client.clearE2eeSession() }
                throw GildClientException.Crypto(HOST_PIN_MISMATCH_MESSAGE)
            }
            if (latestPin == null) {
                val updated = latest.copy(
                    pinnedHostKeys = latest.pinnedHostKeys + (pinKey to hostPubB64url),
                )
                val saveResult = withContext(ioDispatcher) {
                    settingsStore.save(updated)
                }
                saveResult.onFailure { saveErr ->
                    readyConnectionGeneration.compareAndSet(reqConnGen, -1L)
                    withContext(ioDispatcher) { client.clearE2eeSession() }
                    throw saveErr
                }
                _uiState.update { state ->
                    state.copy(
                        settings = state.settings.copy(pinnedHostKeys = updated.pinnedHostKeys),
                    )
                }
            }
        }
    }

    private suspend fun ensureE2eeCredentials(
        client: GildClientInterface,
    ): Pair<String, String> {
        val current = _uiState.value.settings
        val existingSecret = current.e2eeKeypair?.secretKeyB64url?.takeIf { it.isNotBlank() }
        val existingDeviceId = current.deviceId.trim().takeIf { it.isNotEmpty() }
        if (existingSecret != null && existingDeviceId != null) {
            return existingSecret to existingDeviceId
        }
        // Generate outside settingsMutex so FFI crypto never blocks unrelated settings writes.
        val generatedKeypair = if (existingSecret == null) {
            withContext(ioDispatcher) { client.generateE2eeKeypair() }
        } else {
            null
        }
        return settingsMutex.withLock {
            val latest = _uiState.value.settings
            val nextKeypair = latest.e2eeKeypair
                ?.takeIf { it.secretKeyB64url.isNotBlank() }
                ?: generatedKeypair
                ?: throw GildClientException.Crypto("E2EE identity keypair is required")
            val nextDeviceId = latest.deviceId.trim().ifEmpty { "android-${UUID.randomUUID()}" }
            if (nextKeypair !== latest.e2eeKeypair || nextDeviceId != latest.deviceId) {
                val updated = latest.copy(
                    e2eeKeypair = nextKeypair,
                    deviceId = nextDeviceId,
                )
                withContext(ioDispatcher) {
                    settingsStore.save(updated).getOrThrow()
                }
                _uiState.update { state ->
                    state.copy(
                        settings = state.settings.copy(
                            e2eeKeypair = nextKeypair,
                            deviceId = nextDeviceId,
                        ),
                        isE2eeSecretKeyRevealed = if (nextKeypair !== latest.e2eeKeypair) {
                            false
                        } else {
                            state.isE2eeSecretKeyRevealed
                        },
                    )
                }
            }
            nextKeypair.secretKeyB64url to nextDeviceId
        }
    }

    private fun isRequestCurrent(
        reqConnGen: Long,
        reqSessionGen: Long,
        targetSessionId: String,
        currentSessionId: String? = _uiState.value.selectedSessionId,
    ): Boolean {
        return connectionGeneration.get() == reqConnGen &&
            sessionGeneration.get() == reqSessionGen &&
            currentSessionId == targetSessionId
    }

    private fun GildUiState.clearedForServerSwitch(): GildUiState {
        return copy(
            sessions = emptyList(),
            spaceGroups = emptyList(),
            blockedSessions = emptyList(),
            dagRuns = emptyList(),
            chatTurns = emptyList(),
            terminalLines = emptyList(),
            selectedSessionId = null,
            selectedRunKey = null,
            selectedNodeId = null,
            factorySubTab = FactorySubTab.BOARD,
            composerDraft = "",
            terminalCommandDraft = "",
            directBotUriInput = "",
            directBotHostToken = null,
            lastSyncedMs = 0L,
            statusMessage = null,
            isSending = false,
            isE2eeSecretKeyRevealed = false,
        )
    }

    private fun ensureConfiguredClient(
        expectedKey: Pair<String, String>,
        expectedConnGen: Long,
    ): GildClientInterface {
        var previousToClose: GildClientInterface? = null
        val client = synchronized(clientLock) {
            if (connectionGeneration.get() != expectedConnGen) {
                throw CancellationException("Connection changed")
            }
            val existing = activeClient
            if (existing != null && activeClientKey == expectedKey) {
                return@synchronized existing
            }
            val created = clientFactory.create(expectedKey.first, expectedKey.second.ifBlank { null })
            previousToClose = activeClient.takeIf { it !== created }
            activeClient = created
            activeClientKey = expectedKey
            readyConnectionGeneration.set(-1L)
            created
        }
        closeQuietly(previousToClose)
        return client
    }

    private fun ensureUtilityClient(): GildClientInterface {
        synchronized(clientLock) {
            val existing = activeClient
            if (existing != null) return existing
            val settings = _uiState.value.settings
            val url = if (settings.serverUrl.isEmpty()) LOCAL_UTILITY_URL else settings.serverUrl
            if (extractServerOrigin(url) == null) {
                throw GildClientException.InvalidUrl("올바른 서버 URL origin을 확인할 수 없습니다.")
            }
            val token = settings.bearerToken.trim().ifBlank { null }
            val created = clientFactory.create(url, token)
            activeClient = created
            activeClientKey = url to token.orEmpty()
            readyConnectionGeneration.set(-1L)
            return created
        }
    }

    private fun replaceActiveClient(next: GildClientInterface, key: Pair<String, String>) {
        val previous = synchronized(clientLock) {
            val prev = activeClient
            activeClient = next
            activeClientKey = key
            readyConnectionGeneration.set(-1L)
            prev
        }
        if (previous !== next) {
            closeQuietly(previous)
        }
    }

    private fun closeQuietly(client: GildClientInterface?) {
        if (client is AutoCloseable) {
            runCatching { client.close() }
        }
    }

    private fun appendTerminalLine(kind: String, text: String) {
        val entry = TerminalEntry(
            id = terminalSeq.getAndIncrement(),
            timestampLabel = nowShortTime(),
            kind = kind,
            text = text,
        )
        _uiState.update { state ->
            state.copy(terminalLines = (state.terminalLines + entry).takeLast(MAX_TERMINAL_LINES))
        }
    }

    private fun nowShortTime(): String = TIME_FMT.format(Instant.now().atZone(ZoneId.systemDefault()))

    private fun formatError(err: Throwable): String {
        return when (err) {
            is GildClientException.InvalidUrl -> "잘못된 서버 URL: ${err.detail}"
            is GildClientException.InvalidInput -> "입력 오류: ${err.detail}"
            is GildClientException.HttpStatus -> "HTTP ${err.status}: ${err.detail}"
            is GildClientException.E2eeRequired -> "E2EE v2 필수: ${err.detail}"
            is GildClientException.Transport -> "네트워크 오류: ${err.detail}"
            is GildClientException.Decode -> "응답 파싱 오류: ${err.detail}"
            is GildClientException.Crypto -> "암호화 오류: ${err.detail}"
            else -> err.message ?: "알 수 없는 오류가 발생했습니다."
        }
    }

    companion object {
        private const val DEFAULT_CHAT_LIMIT: UInt = 120u
        private const val MAX_TERMINAL_LINES: Int = 200
        private const val LOCAL_UTILITY_URL: String = "http://127.0.0.1:1"
        private const val HOST_PIN_MISMATCH_MESSAGE: String = "호스트 공개키가 기존 신뢰 핀과 일치하지 않습니다."
        private const val HOST_PIN_MISSING_MESSAGE: String = "신뢰 호스트 핀이 없어 기존 E2EE 세션을 재사용할 수 없습니다."
        private const val PIN_STORE_CORRUPT_MESSAGE: String = "저장된 신뢰 호스트 핀을 확인할 수 없어 연결을 중단했습니다."
        private const val E2EE_DOWNGRADE_REJECTED_MESSAGE: String = "신뢰된 E2EE 호스트의 평문 다운그레이드가 차단되었습니다."
        private val TIME_FMT: DateTimeFormatter = DateTimeFormatter.ofPattern("HH:mm:ss")

        fun factory(
            settingsStore: SettingsStore,
            clientFactory: GildClientFactory,
        ): ViewModelProvider.Factory {
            return object : ViewModelProvider.Factory {
                @Suppress("UNCHECKED_CAST")
                override fun <T : ViewModel> create(modelClass: Class<T>): T {
                    return GildViewModel(
                        clientFactory = clientFactory,
                        ioDispatcher = Dispatchers.IO,
                        settingsStore = settingsStore,
                    ) as T
                }
            }
        }
    }
}
