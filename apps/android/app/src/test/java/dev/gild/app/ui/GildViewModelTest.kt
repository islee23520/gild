package dev.gild.app.ui

import androidx.lifecycle.ViewModel
import androidx.lifecycle.ViewModelProvider
import androidx.lifecycle.ViewModelStore
import dev.gild.app.data.BiometricAuthResult
import dev.gild.app.data.BiometricAuthenticator
import dev.gild.app.data.GildClientFactory
import dev.gild.app.data.InMemorySettingsStore
import dev.gild.app.data.SettingsStore
import dev.gild.app.data.decodeOriginBoundBearerPayload
import dev.gild.app.data.decodePinnedHostKeysPayload
import dev.gild.app.data.encodeOriginBoundBearerPayload
import dev.gild.app.data.encodePinnedHostKeysPayload
import dev.gild.app.data.extractServerOrigin
import dev.gild.app.data.isValidHostCoreId
import dev.gild.app.ui.state.AppDestination
import dev.gild.app.ui.state.ConnectionSettings
import dev.gild.app.ui.state.FactorySubTab
import dev.gild.app.ui.state.InspectorTab
import dev.gild.app.ui.state.TerminalQuickKey
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.asCoroutineDispatcher
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.test.setMain
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import uniffi.gild_client_core.GildChatTurn
import uniffi.gild_client_core.GildClientException
import uniffi.gild_client_core.GildClientInterface
import uniffi.gild_client_core.GildDagNode
import uniffi.gild_client_core.GildDagRun
import uniffi.gild_client_core.GildHealth
import uniffi.gild_client_core.GildKeypair
import uniffi.gild_client_core.GildSession
import uniffi.gild_client_core.GildSpaceGroup
import uniffi.gild_client_core.GildStateSnapshot
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit

@OptIn(ExperimentalCoroutinesApi::class)
class GildViewModelTest {

    private val testDispatcher = StandardTestDispatcher()

    @Before
    fun setUp() {
        Dispatchers.setMain(testDispatcher)
    }

    @After
    fun tearDown() {
        Dispatchers.resetMain()
    }

    @Test
    fun factoryDefaultsToBoardAndRequiresExplicitNodeSelection() = runTest {
        val fake = FakeGildClient()
        val vm = GildViewModel(
            clientFactory = GildClientFactory { _, _ -> fake },
            ioDispatcher = testDispatcher,
            settingsStore = InMemorySettingsStore(ConnectionSettings(serverUrl = "https://relay.example.com")),
        )
        advanceUntilIdle()

        val initial = vm.uiState.value
        assertEquals(InspectorTab.FACTORY, initial.inspectorTab)
        assertEquals(FactorySubTab.BOARD, initial.factorySubTab)
        assertNull(initial.selectedNodeId)
        assertNull(initial.selectedNode)
        assertFalse(initial.shouldShowNodeDetail)

        // Trying to open NODE sub-tab without tapping a node keeps BOARD active.
        vm.selectFactorySubTab(FactorySubTab.NODE)
        assertEquals(FactorySubTab.BOARD, vm.uiState.value.factorySubTab)
        assertFalse(vm.uiState.value.shouldShowNodeDetail)

        // Explicit tap selects the node and switches to NODE detail.
        vm.selectDagNode("n1")
        assertEquals("n1", vm.uiState.value.selectedNodeId)
        assertEquals(FactorySubTab.NODE, vm.uiState.value.factorySubTab)
        assertTrue(vm.uiState.value.shouldShowNodeDetail)
        assertEquals("Plan", vm.uiState.value.selectedNode?.label)

        // Switching runs clears selectedNodeId and returns to BOARD.
        vm.selectDagRun("run-2")
        assertEquals("run-2", vm.uiState.value.selectedRunKey)
        assertNull(vm.uiState.value.selectedNodeId)
        assertEquals(FactorySubTab.BOARD, vm.uiState.value.factorySubTab)
        assertFalse(vm.uiState.value.shouldShowNodeDetail)
    }

    @Test
    fun refreshGroupsSessionsViaClientAndSelectsDirectBot() = runTest {
        val fake = FakeGildClient()
        val vm = GildViewModel(
            clientFactory = GildClientFactory { _, _ -> fake },
            ioDispatcher = testDispatcher,
            settingsStore = InMemorySettingsStore(ConnectionSettings(serverUrl = "https://relay.example.com")),
        )
        advanceUntilIdle()

        assertTrue("groupSessionsBySpace must be invoked", fake.groupCallCount >= 1)
        val groups = vm.uiState.value.spaceGroups
        assertEquals(2, groups.size)
        assertEquals("alpha-repo", groups[0].space)
        assertEquals(1u, groups[0].blockedCount)
        assertEquals("s-bot", vm.uiState.value.selectedSessionId)
    }

    @Test
    fun sendMessageAndTerminalQuickKeysForwardToClient() = runTest {
        val fake = FakeGildClient()
        val vm = GildViewModel(
            clientFactory = GildClientFactory { _, _ -> fake },
            ioDispatcher = testDispatcher,
            settingsStore = InMemorySettingsStore(ConnectionSettings(serverUrl = "https://relay.example.com")),
        )
        advanceUntilIdle()

        vm.updateComposerDraft("Ship Android build")
        vm.sendMessage()
        advanceUntilIdle()

        assertEquals(listOf("s-bot" to "Ship Android build"), fake.sentMessages)
        assertEquals("", vm.uiState.value.composerDraft)

        vm.sendTerminalKey(TerminalQuickKey.ESC)
        vm.sendTerminalKey(TerminalQuickKey.TAB)
        vm.sendTerminalKey(TerminalQuickKey.CTRL_C)
        vm.sendTerminalKey(TerminalQuickKey.ENTER)
        advanceUntilIdle()

        assertEquals(
            listOf(
                "s-bot" to "esc",
                "s-bot" to "tab",
                "s-bot" to "ctrl-c",
                "s-bot" to "enter",
            ),
            fake.sentKeys,
        )

        vm.updateTerminalCommandDraft("echo hi")
        assertEquals("echo hi", vm.uiState.value.terminalCommandDraft)
        vm.sendTerminalCommand("echo hi")
        assertEquals("", vm.uiState.value.terminalCommandDraft)
        advanceUntilIdle()
        assertEquals("", vm.uiState.value.terminalCommandDraft)
        assertEquals(
            listOf("s-bot" to "Ship Android build", "s-bot" to "echo hi"),
            fake.sentMessages,
        )

        fake.sendMessageOverride = { _, _ -> throw GildClientException.Transport("send failed") }
        vm.updateTerminalCommandDraft("retry-me")
        vm.sendTerminalCommand("retry-me")
        advanceUntilIdle()
        assertEquals("retry-me", vm.uiState.value.terminalCommandDraft)
    }

    @Test
    fun generateKeypairAndBackNavigationWorkPredictably() = runTest {
        val fake = FakeGildClient()
        val biometric = FakeBiometricAuthenticator(
            available = true,
            authResult = BiometricAuthResult.Authenticated,
        )
        val vm = GildViewModel(
            clientFactory = GildClientFactory { _, _ -> fake },
            ioDispatcher = testDispatcher,
            settingsStore = InMemorySettingsStore(ConnectionSettings(serverUrl = "https://relay.example.com")),
            defaultBiometricAuthenticator = biometric,
        )
        advanceUntilIdle()

        vm.generateE2eeKeypair()
        advanceUntilIdle()
        val kp = vm.uiState.value.settings.e2eeKeypair
        assertNotNull(kp)
        assertEquals("gild-e2ee-v2", kp?.suite)

        vm.setBiometricHotlEnabled(true)
        advanceUntilIdle()
        assertTrue(vm.uiState.value.settings.biometricHotlEnabled)

        vm.selectDestination(AppDestination.INSPECTOR)
        vm.selectDagNode("n1")
        assertTrue(vm.handleBack())
        assertEquals(AppDestination.INSPECTOR, vm.uiState.value.destination)
        assertNull(vm.uiState.value.selectedNodeId)
        assertEquals(FactorySubTab.BOARD, vm.uiState.value.factorySubTab)

        assertTrue(vm.handleBack())
        assertEquals(AppDestination.SIDEBAR, vm.uiState.value.destination)
        assertFalse(vm.handleBack())
    }

    @Test
    fun directBotUriParsingAcceptsDoriAndRejectsDirectScheme() = runTest {
        val fake = FakeGildClient()
        val vm = GildViewModel(
            clientFactory = GildClientFactory { _, _ -> fake },
            ioDispatcher = testDispatcher,
            settingsStore = InMemorySettingsStore(),
        )

        vm.updateDirectBotUriInput("dori://host-alpha")
        vm.parseDirectBotUri()
        advanceUntilIdle()
        assertEquals("host-alpha", vm.uiState.value.directBotHostToken)

        vm.updateDirectBotUriInput("direct://host-alpha")
        vm.parseDirectBotUri()
        advanceUntilIdle()
        assertNull(vm.uiState.value.directBotHostToken)
        assertNotNull(vm.uiState.value.errorMessage)
    }

    @Test
    fun biometricGuardsEnableDisableAndSecretReveal() = runTest {
        val fake = FakeGildClient()
        val biometric = FakeBiometricAuthenticator(
            available = false,
            authResult = BiometricAuthResult.Unavailable("No biometric hardware"),
        )
        val vm = GildViewModel(
            clientFactory = GildClientFactory { _, _ -> fake },
            ioDispatcher = testDispatcher,
            settingsStore = InMemorySettingsStore(ConnectionSettings(serverUrl = "https://relay.example.com")),
            defaultBiometricAuthenticator = biometric,
        )
        advanceUntilIdle()

        vm.generateE2eeKeypair()
        advanceUntilIdle()

        // Unavailable hardware prevents enabling Biometric HotL.
        vm.setBiometricHotlEnabled(true)
        advanceUntilIdle()
        assertFalse(vm.uiState.value.settings.biometricHotlEnabled)
        assertNotNull(vm.uiState.value.errorMessage)

        // Enabling succeeds once biometrics report available.
        biometric.available = true
        vm.setBiometricHotlEnabled(true)
        advanceUntilIdle()
        assertTrue(vm.uiState.value.settings.biometricHotlEnabled)

        // Failed auth keeps lock active and prevents revealing secret key.
        biometric.authResult = BiometricAuthResult.Failed("User canceled")
        vm.setBiometricHotlEnabled(false)
        advanceUntilIdle()
        assertTrue(vm.uiState.value.settings.biometricHotlEnabled)
        assertEquals("User canceled", vm.uiState.value.errorMessage)

        vm.requestRevealE2eeSecretKey()
        advanceUntilIdle()
        assertFalse(vm.uiState.value.isE2eeSecretKeyRevealed)

        // Successful auth reveals secret key and allows disabling lock.
        biometric.authResult = BiometricAuthResult.Authenticated
        vm.selectDestination(AppDestination.SETTINGS)
        vm.requestRevealE2eeSecretKey()
        advanceUntilIdle()
        assertTrue(vm.uiState.value.isE2eeSecretKeyRevealed)

        // Leaving Settings hides the revealed secret key immediately.
        vm.selectDestination(AppDestination.CHAT)
        assertFalse(vm.uiState.value.isE2eeSecretKeyRevealed)

        vm.setBiometricHotlEnabled(false)
        advanceUntilIdle()
        assertFalse(vm.uiState.value.settings.biometricHotlEnabled)
    }

    @Test
    fun settingsSaveFailurePreservesPreviousSettingsAndOriginChangeDropsToken() = runTest {
        val fake = FakeGildClient()
        val store = MutableResultSettingsStore(
            ConnectionSettings(serverUrl = "https://a.example.com", bearerToken = "token-a"),
        )
        val biometric = FakeBiometricAuthenticator(
            available = true,
            authResult = BiometricAuthResult.Authenticated,
        )
        val vm = GildViewModel(
            clientFactory = GildClientFactory { _, _ -> fake },
            ioDispatcher = testDispatcher,
            settingsStore = store,
            defaultBiometricAuthenticator = biometric,
        )
        advanceUntilIdle()
        assertEquals("https://a.example.com", vm.uiState.value.settings.serverUrl)
        assertEquals("token-a", vm.uiState.value.settings.bearerToken)
        assertFalse(vm.uiState.value.sessions.isEmpty())

        // Keystore save failure rolls back server switch and keeps prior settings intact.
        store.failNextSave = IllegalStateException("Keystore unavailable")
        vm.saveServerSettings("https://b.example.com", "token-b")
        advanceUntilIdle()
        assertEquals("https://a.example.com", vm.uiState.value.settings.serverUrl)
        assertEquals("token-a", vm.uiState.value.settings.bearerToken)
        assertEquals("https://a.example.com", store.load().serverUrl)
        assertEquals("token-a", store.load().bearerToken)
        assertEquals("Keystore unavailable", vm.uiState.value.errorMessage)
        assertFalse(vm.uiState.value.sessions.isEmpty())

        // Save failure on biometric toggle also keeps previous state intact.
        store.failNextSave = IllegalStateException("Commit failed")
        vm.setBiometricHotlEnabled(true)
        advanceUntilIdle()
        assertFalse(vm.uiState.value.settings.biometricHotlEnabled)
        assertEquals("Commit failed", vm.uiState.value.errorMessage)

        // Switching to a new origin with blank token clears the old bearer token and session data.
        store.failNextSave = null
        val createdTokens = mutableListOf<Pair<String, String?>>()
        val isolatedVm = GildViewModel(
            clientFactory = GildClientFactory { url, token ->
                createdTokens.add(url to token)
                fake
            },
            ioDispatcher = testDispatcher,
            settingsStore = store,
            defaultBiometricAuthenticator = biometric,
        )
        advanceUntilIdle()
        isolatedVm.saveServerSettings("https://b.example.com", "", keepExistingTokenIfBlank = true)
        advanceUntilIdle()
        assertEquals("https://b.example.com", isolatedVm.uiState.value.settings.serverUrl)
        assertEquals("", isolatedVm.uiState.value.settings.bearerToken)
        assertEquals("", store.load().bearerToken)
        assertTrue(createdTokens.any { it.first == "https://b.example.com" && it.second == null })
    }

    @Test
    fun staleAsyncChatLoadDiscardedAfterSessionSwitch() = runTest {
        val executor = Executors.newFixedThreadPool(2)
        val io = executor.asCoroutineDispatcher()
        val s1Entered = CountDownLatch(1)
        val releaseS1 = CountDownLatch(1)
        val s2Returned = CountDownLatch(1)
        try {
            val fake = FakeGildClient().apply {
                fetchChatOverride = { sessionId ->
                    when (sessionId) {
                        "s-1" -> {
                            s1Entered.countDown()
                            check(releaseS1.await(5, TimeUnit.SECONDS)) { "Timed out waiting for releaseS1" }
                            listOf(sampleTurn(text = "STALE_S1_REPLY"))
                        }
                        "s-2" -> {
                            val turns = listOf(sampleTurn(text = "FRESH_S2_REPLY"))
                            s2Returned.countDown()
                            turns
                        }
                        else -> listOf(sampleTurn(text = "Ready for $sessionId"))
                    }
                }
            }
            val vm = GildViewModel(
                clientFactory = GildClientFactory { _, _ -> fake },
                ioDispatcher = io,
                settingsStore = InMemorySettingsStore(ConnectionSettings(serverUrl = "https://relay.example.com")),
            )

            // Wait for initial refreshAll to settle on s-bot.
            waitUntil { vm.uiState.value.selectedSessionId == "s-bot" && !vm.uiState.value.isLoading }

            vm.selectSession("s-1")
            assertTrue("selectSession clears chatTurns immediately", vm.uiState.value.chatTurns.isEmpty())
            waitUntil { s1Entered.count == 0L }

            // Switch to s-2 while s-1 fetchChat is still in flight.
            vm.selectSession("s-2")
            assertEquals("s-2", vm.uiState.value.selectedSessionId)
            assertTrue(vm.uiState.value.chatTurns.isEmpty())
            waitUntil { s2Returned.count == 0L }
            waitUntil { vm.uiState.value.chatTurns.any { it.text == "FRESH_S2_REPLY" } }

            // Release the stale s-1 response and let all coroutines drain.
            releaseS1.countDown()
            advanceUntilIdle()
            Thread.sleep(50)
            advanceUntilIdle()

            assertEquals("s-2", vm.uiState.value.selectedSessionId)
            assertEquals(listOf("FRESH_S2_REPLY"), vm.uiState.value.chatTurns.map { it.text })
        } finally {
            releaseS1.countDown()
            executor.shutdownNow()
            executor.awaitTermination(2, TimeUnit.SECONDS)
        }
    }

    @Test
    fun staleAsyncSendAndServerSwitchIsolateSessions() = runTest {
        val executor = Executors.newFixedThreadPool(2)
        val io = executor.asCoroutineDispatcher()
        val sendEntered = CountDownLatch(1)
        val releaseSend = CountDownLatch(1)
        try {
            val serverA = FakeGildClient().apply {
                sendMessageOverride = { _, _ ->
                    sendEntered.countDown()
                    check(releaseSend.await(5, TimeUnit.SECONDS)) { "Timed out waiting for releaseSend" }
                    true
                }
                fetchChatOverride = { sessionId -> listOf(sampleTurn(text = "SERVER_A_$sessionId")) }
            }
            val serverB = FakeGildClient(
                customSessions = listOf(
                    sampleSessionStatic(address = "b-1", workspace = "beta-repo", status = "working"),
                ),
            ).apply {
                fetchChatOverride = { sessionId -> listOf(sampleTurn(text = "SERVER_B_$sessionId")) }
            }
            val vm = GildViewModel(
                clientFactory = GildClientFactory { url, _ ->
                    if (url.contains("b.example.com")) serverB else serverA
                },
                ioDispatcher = io,
                settingsStore = InMemorySettingsStore(ConnectionSettings(serverUrl = "https://a.example.com")),
            )

            waitUntil { vm.uiState.value.selectedSessionId == "s-bot" && !vm.uiState.value.isLoading }

            vm.updateComposerDraft("message for server A")
            vm.sendMessage()
            waitUntil { sendEntered.count == 0L }

            // Switch server origin while server A's sendMessage is still in flight.
            vm.saveServerSettings("https://b.example.com", "token-b")
            waitUntil {
                vm.uiState.value.settings.serverUrl == "https://b.example.com" &&
                    vm.uiState.value.selectedSessionId == "b-1" &&
                    !vm.uiState.value.isLoading
            }
            assertEquals(listOf("b-1"), vm.uiState.value.sessions.map { it.address })
            assertEquals(listOf("SERVER_B_b-1"), vm.uiState.value.chatTurns.map { it.text })

            // Release stale server A completion and ensure server B state stays untouched.
            releaseSend.countDown()
            advanceUntilIdle()
            Thread.sleep(50)
            advanceUntilIdle()

            assertEquals("b-1", vm.uiState.value.selectedSessionId)
            assertEquals(listOf("b-1"), vm.uiState.value.sessions.map { it.address })
            assertEquals(listOf("SERVER_B_b-1"), vm.uiState.value.chatTurns.map { it.text })
            assertFalse(vm.uiState.value.isSending)
        } finally {
            releaseSend.countDown()
            executor.shutdownNow()
            executor.awaitTermination(2, TimeUnit.SECONDS)
        }
    }

    @Test
    fun requireE2eeInvokesHandshakeBeforeRpcsAndPersistsStableDeviceId() = runTest {
        val store = InMemorySettingsStore(ConnectionSettings(serverUrl = "https://relay.example.com"))
        val fake = FakeGildClient().apply {
            requireE2eeInHealth = true
        }
        val vm = GildViewModel(
            clientFactory = GildClientFactory { _, _ -> fake },
            ioDispatcher = testDispatcher,
            settingsStore = store,
        )
        advanceUntilIdle()

        assertEquals(1, fake.establishCalls.size)
        val call = fake.establishCalls.single()
        assertEquals("sec_generated_key_value", call.clientSecretB64url)
        assertTrue("deviceId should start with android-", call.deviceId.startsWith("android-"))
        assertEquals("core-test", call.hostCoreId)
        assertEquals("pub_test", call.pinnedHostPubB64url)
        assertEquals(call.deviceId, store.load().deviceId)
        assertNotNull(store.load().e2eeKeypair)
        assertEquals("pub_test", store.load().pinnedHostKeys["https://relay.example.com:443|core-test"])
        assertTrue(fake.e2eeActiveFlag)
        assertEquals(1, fake.fetchStateCount)
        assertEquals(1, fake.fetchDagsCount)
        assertTrue(fake.fetchChatCount >= 1)
        assertEquals(
            listOf("health", "establish", "fetchState", "fetchDags", "fetchChat"),
            fake.callOrder.take(5),
        )

        // Second refresh reuses the active E2EE session and persisted deviceId.
        vm.refreshAll()
        advanceUntilIdle()
        assertEquals(1, fake.establishCalls.size)
        assertEquals(call.deviceId, vm.uiState.value.settings.deviceId)
        assertEquals(2, fake.fetchStateCount)
    }

    @Test
    fun requireE2eeHandshakeFailureAbortsBeforeFetchRpcs() = runTest {
        val fake = FakeGildClient().apply {
            requireE2eeInHealth = true
            establishE2eeOverride = { _, _, _, _ ->
                throw GildClientException.Crypto("confirmHost verification failed")
            }
        }
        val vm = GildViewModel(
            clientFactory = GildClientFactory { _, _ -> fake },
            ioDispatcher = testDispatcher,
            settingsStore = InMemorySettingsStore(ConnectionSettings(serverUrl = "https://relay.example.com")),
        )
        advanceUntilIdle()

        assertEquals(1, fake.establishCalls.size)
        assertEquals(0, fake.fetchStateCount)
        assertEquals(0, fake.fetchDagsCount)
        assertEquals(0, fake.fetchChatCount)
        assertFalse(vm.uiState.value.isLoading)
        assertTrue(vm.uiState.value.sessions.isEmpty())
        assertTrue(vm.uiState.value.errorMessage.orEmpty().contains("confirmHost verification failed"))
    }

    @Test
    fun requireE2eeMissingHandshakeMetadataFailsClosed() = runTest {
        val fake = FakeGildClient().apply {
            healthOverride = {
                GildHealth(
                    ok = true,
                    version = "0.9.0",
                    coreId = "",
                    e2eeSupported = true,
                    e2eeVersion = "gild-e2ee-v2",
                    e2eeSafetyCode = "",
                    e2eePubKey = "",
                    hcConnected = true,
                    hostConnected = true,
                    directBotDetected = false,
                    requireE2ee = true,
                    capabilities = listOf("chat"),
                )
            }
        }
        val vm = GildViewModel(
            clientFactory = GildClientFactory { _, _ -> fake },
            ioDispatcher = testDispatcher,
            settingsStore = InMemorySettingsStore(ConnectionSettings(serverUrl = "https://relay.example.com")),
        )
        advanceUntilIdle()

        assertEquals(0, fake.establishCalls.size)
        assertEquals(0, fake.fetchStateCount)
        assertEquals(0, fake.fetchDagsCount)
        assertEquals(0, fake.fetchChatCount)
        assertFalse(vm.uiState.value.isLoading)
        assertNotNull(vm.uiState.value.errorMessage)
    }

    @Test
    fun sameOriginBearerTokenChangeClearsPriorStateEvenWhenProbeFails() = runTest {
        val clientOld = FakeGildClient()
        val clientNew = FakeGildClient().apply {
            healthOverride = { throw GildClientException.Transport("offline") }
        }
        val store = InMemorySettingsStore(
            ConnectionSettings(serverUrl = "https://a.example.com", bearerToken = "token-old"),
        )
        val vm = GildViewModel(
            clientFactory = GildClientFactory { _, token ->
                if (token == "token-new") clientNew else clientOld
            },
            ioDispatcher = testDispatcher,
            settingsStore = store,
        )
        advanceUntilIdle()

        vm.selectDagNode("n1")
        vm.updateComposerDraft("unsent draft for old token")
        vm.updateTerminalCommandDraft("unsent command for old token")
        vm.updateDirectBotUriInput("dori://host-old")
        vm.parseDirectBotUri()
        advanceUntilIdle()
        assertFalse(vm.uiState.value.sessions.isEmpty())
        assertFalse(vm.uiState.value.spaceGroups.isEmpty())
        assertFalse(vm.uiState.value.blockedSessions.isEmpty())
        assertFalse(vm.uiState.value.dagRuns.isEmpty())
        assertFalse(vm.uiState.value.chatTurns.isEmpty())
        assertNotNull(vm.uiState.value.selectedSessionId)
        assertNotNull(vm.uiState.value.selectedRunKey)
        assertNotNull(vm.uiState.value.selectedNodeId)
        assertNotNull(vm.uiState.value.health)
        assertEquals("unsent draft for old token", vm.uiState.value.composerDraft)
        assertEquals("unsent command for old token", vm.uiState.value.terminalCommandDraft)
        assertEquals("dori://host-old", vm.uiState.value.directBotUriInput)
        assertEquals("host-old", vm.uiState.value.directBotHostToken)
        assertTrue(vm.uiState.value.lastSyncedMs > 0L)
        assertNotNull(vm.uiState.value.statusMessage)

        // Same origin, rotated token, offline probe: all prior connection state must be cleared.
        vm.saveServerSettings("https://a.example.com", "token-new")
        advanceUntilIdle()

        val after = vm.uiState.value
        assertEquals("https://a.example.com", after.settings.serverUrl)
        assertEquals("token-new", after.settings.bearerToken)
        assertEquals("token-new", store.load().bearerToken)
        assertTrue(after.sessions.isEmpty())
        assertTrue(after.spaceGroups.isEmpty())
        assertTrue(after.blockedSessions.isEmpty())
        assertTrue(after.dagRuns.isEmpty())
        assertTrue(after.chatTurns.isEmpty())
        assertTrue(after.terminalLines.isEmpty())
        assertNull(after.selectedSessionId)
        assertNull(after.selectedRunKey)
        assertNull(after.selectedNodeId)
        assertNull(after.health)
        assertEquals("", after.composerDraft)
        assertEquals("", after.terminalCommandDraft)
        assertEquals("", after.directBotUriInput)
        assertNull(after.directBotHostToken)
        assertEquals(0L, after.lastSyncedMs)
        assertNull(after.statusMessage)
        assertFalse(after.isLoading)
        assertNotNull(after.errorMessage)
    }

    @Test
    fun concurrentSaveServerSettingsPreservesBiometricToggleAndKeypair() = runTest {
        val executor = Executors.newFixedThreadPool(2)
        val io = executor.asCoroutineDispatcher()
        val probeEntered = CountDownLatch(1)
        val releaseProbe = CountDownLatch(1)
        try {
            val serverA = FakeGildClient()
            val serverB = FakeGildClient().apply {
                healthOverride = {
                    probeEntered.countDown()
                    check(releaseProbe.await(5, TimeUnit.SECONDS)) { "Timed out waiting for releaseProbe" }
                    defaultHealth()
                }
            }
            val store = InMemorySettingsStore(
                ConnectionSettings(serverUrl = "https://a.example.com", bearerToken = "token-a"),
            )
            val biometric = FakeBiometricAuthenticator(
                available = true,
                authResult = BiometricAuthResult.Authenticated,
            )
            val vm = GildViewModel(
                clientFactory = GildClientFactory { url, _ ->
                    if (url.contains("b.example.com")) serverB else serverA
                },
                ioDispatcher = io,
                settingsStore = store,
                defaultBiometricAuthenticator = biometric,
            )
            waitUntil { vm.uiState.value.selectedSessionId == "s-bot" && !vm.uiState.value.isLoading }

            vm.saveServerSettings("https://b.example.com", "token-b")
            waitUntil { probeEntered.count == 0L }

            // Commit biometric HotL and E2EE keypair while saveServerSettings probe is still in flight.
            vm.setBiometricHotlEnabled(true)
            waitUntil { vm.uiState.value.settings.biometricHotlEnabled }
            vm.generateE2eeKeypair()
            waitUntil { vm.uiState.value.settings.e2eeKeypair != null }

            releaseProbe.countDown()
            waitUntil {
                vm.uiState.value.settings.serverUrl == "https://b.example.com" &&
                    !vm.uiState.value.isLoading
            }

            assertEquals("https://b.example.com", vm.uiState.value.settings.serverUrl)
            assertEquals("token-b", vm.uiState.value.settings.bearerToken)
            assertTrue("biometric toggle must not be clobbered", vm.uiState.value.settings.biometricHotlEnabled)
            assertNotNull("e2ee keypair must not be clobbered", vm.uiState.value.settings.e2eeKeypair)
            assertTrue(store.load().biometricHotlEnabled)
            assertNotNull(store.load().e2eeKeypair)
            assertEquals("https://b.example.com", store.load().serverUrl)
            assertEquals("token-b", store.load().bearerToken)
        } finally {
            releaseProbe.countDown()
            executor.shutdownNow()
        }
    }

    @Test
    fun originBoundBearerPayloadRejectsMismatchedMissingMalformedAndLegacyValues() {
        val originA = requireNotNull(extractServerOrigin("https://a.example.com"))
        val originB = requireNotNull(extractServerOrigin("https://b.example.com"))
        val tokenWithEscapes = "tok_\"quoted\"\\slash/line\n"
        val sealed = encodeOriginBoundBearerPayload(originA, tokenWithEscapes)

        assertEquals(tokenWithEscapes, decodeOriginBoundBearerPayload(sealed, originA))
        assertEquals(
            tokenWithEscapes,
            decodeOriginBoundBearerPayload(sealed, extractServerOrigin("HTTPS://A.EXAMPLE.COM:443/api")),
        )
        assertEquals("", decodeOriginBoundBearerPayload(sealed, originB))
        assertEquals("", decodeOriginBoundBearerPayload(sealed, null))
        assertEquals("", decodeOriginBoundBearerPayload(sealed, ""))

        // Legacy raw token without origin envelope is rejected.
        assertEquals("", decodeOriginBoundBearerPayload("legacy-raw-bearer-token", originA))
        // Missing, blank, non-string, duplicate, and malformed origin payloads are rejected.
        assertEquals("", decodeOriginBoundBearerPayload("""{"token":"abc"}""", originA))
        assertEquals("", decodeOriginBoundBearerPayload("""{"origin":"","token":"abc"}""", originA))
        assertEquals("", decodeOriginBoundBearerPayload("""{"origin":123,"token":"abc"}""", originA))
        assertEquals("", decodeOriginBoundBearerPayload("""{"origin":"$originA","token":null}""", originA))
        assertEquals(
            "",
            decodeOriginBoundBearerPayload("""{"origin":"$originA","token":"abc","origin":"$originB"}""", originA),
        )
        assertEquals("", decodeOriginBoundBearerPayload("""{"origin":"$originA","token":"abc"} garbage""", originA))
        assertEquals("", decodeOriginBoundBearerPayload("""["$originA","abc"]""", originA))
    }

    @Test
    fun unchangedConfigProbeFailurePreservesAuthenticatedE2eeClient() = runTest {
        val initialClient = FakeGildClient().apply { requireE2eeInHealth = true }
        val probeClient = FakeGildClient().apply {
            requireE2eeInHealth = true
            healthOverride = { throw GildClientException.Transport("transient outage") }
        }
        val created = mutableListOf<FakeGildClient>()
        val store = InMemorySettingsStore(
            ConnectionSettings(serverUrl = "https://relay.example.com", bearerToken = "tok-1"),
        )
        val vm = GildViewModel(
            clientFactory = GildClientFactory { _, _ ->
                val next = if (created.isEmpty()) initialClient else probeClient
                created.add(next)
                next
            },
            ioDispatcher = testDispatcher,
            settingsStore = store,
        )
        advanceUntilIdle()

        assertTrue(initialClient.e2eeActiveFlag)
        assertEquals(1, initialClient.establishCalls.size)
        assertFalse(vm.uiState.value.sessions.isEmpty())

        // Re-saving unchanged server/token with a failing health probe must preserve initialClient.
        vm.saveServerSettings("https://relay.example.com", "", keepExistingTokenIfBlank = true)
        advanceUntilIdle()

        assertTrue("failing probe client must be closed", probeClient.closed)
        assertFalse("authenticated active client must remain open", initialClient.closed)
        assertTrue("authenticated E2EE session must stay active", initialClient.e2eeActiveFlag)
        assertFalse(vm.uiState.value.sessions.isEmpty())
        assertNotNull(vm.uiState.value.health)
        assertNotNull(vm.uiState.value.errorMessage)

        vm.updateComposerDraft("still authenticated")
        vm.sendMessage()
        advanceUntilIdle()

        assertEquals(listOf("s-bot" to "still authenticated"), initialClient.sentMessages)
        assertTrue(probeClient.sentMessages.isEmpty())
        assertEquals(1, initialClient.establishCalls.size)
    }

    @Test
    fun persistedHostPinTofuMatchesAndMismatchFailsClosed() = runTest {
        val store = InMemorySettingsStore(ConnectionSettings(serverUrl = "https://relay.example.com"))
        val firstClient = FakeGildClient().apply { requireE2eeInHealth = true }
        val firstVm = GildViewModel(
            clientFactory = GildClientFactory { _, _ -> firstClient },
            ioDispatcher = testDispatcher,
            settingsStore = store,
        )
        advanceUntilIdle()

        val pinKey = "https://relay.example.com:443|core-test"
        assertEquals("pub_test", store.load().pinnedHostKeys[pinKey])
        assertEquals("pub_test", firstVm.uiState.value.settings.pinnedHostKeys[pinKey])

        // If the live key rotates after first connect, refreshAll must clear the active session and fail closed.
        firstClient.healthOverride = {
            firstClient.defaultHealth().copy(e2eePubKey = "pub_rotated_evil")
        }
        val stateBeforeMismatch = firstClient.fetchStateCount
        firstVm.refreshAll()
        advanceUntilIdle()
        assertFalse(firstClient.e2eeActiveFlag)
        assertEquals(stateBeforeMismatch, firstClient.fetchStateCount)
        assertTrue(firstVm.uiState.value.errorMessage.orEmpty().contains("호스트 공개키가 기존 신뢰 핀과 일치하지 않습니다"))

        // Fresh VM with matching pin succeeds and passes the persisted pin into establishE2eeSession.
        val matchingClient = FakeGildClient().apply { requireE2eeInHealth = true }
        val matchingVm = GildViewModel(
            clientFactory = GildClientFactory { _, _ -> matchingClient },
            ioDispatcher = testDispatcher,
            settingsStore = store,
        )
        advanceUntilIdle()
        assertEquals(1, matchingClient.establishCalls.size)
        assertEquals("pub_test", matchingClient.establishCalls.single().pinnedHostPubB64url)
        assertEquals(1, matchingClient.fetchStateCount)
        assertFalse(matchingVm.uiState.value.sessions.isEmpty())

        // Fresh VM encountering a mismatched live key fails closed before handshake or any tenant RPC.
        val mismatchedClient = FakeGildClient().apply {
            requireE2eeInHealth = true
            healthOverride = { defaultHealth().copy(e2eePubKey = "pub_mitm") }
        }
        val mismatchedVm = GildViewModel(
            clientFactory = GildClientFactory { _, _ -> mismatchedClient },
            ioDispatcher = testDispatcher,
            settingsStore = store,
        )
        advanceUntilIdle()
        assertEquals(0, mismatchedClient.establishCalls.size)
        assertEquals(0, mismatchedClient.fetchStateCount)
        assertEquals(0, mismatchedClient.fetchDagsCount)
        assertEquals(0, mismatchedClient.fetchChatCount)
        assertTrue(mismatchedVm.uiState.value.sessions.isEmpty())
        assertTrue(mismatchedVm.uiState.value.errorMessage.orEmpty().contains("호스트 공개키가 기존 신뢰 핀과 일치하지 않습니다"))
    }

    @Test
    fun persistedHostPinTofuSaveFailureAbortsAndClearsSession() = runTest {
        val store = MutableResultSettingsStore(
            ConnectionSettings(
                serverUrl = "https://relay.example.com",
                e2eeKeypair = GildKeypair(
                    suite = "gild-e2ee-v2",
                    publicKeyB64url = "pub_client",
                    secretKeyB64url = "sec_client",
                    safetyCode = "1234-5678-90AB",
                ),
                deviceId = "android-fixed",
            ),
        ).apply {
            failNextSave = IllegalStateException("pin write failed")
        }
        val fake = FakeGildClient().apply { requireE2eeInHealth = true }
        val vm = GildViewModel(
            clientFactory = GildClientFactory { _, _ -> fake },
            ioDispatcher = testDispatcher,
            settingsStore = store,
        )
        advanceUntilIdle()

        assertEquals(1, fake.establishCalls.size)
        assertFalse("active E2EE session must be cleared when TOFU pin save fails", fake.e2eeActiveFlag)
        assertEquals(0, fake.fetchStateCount)
        assertEquals(0, fake.fetchDagsCount)
        assertEquals(0, fake.fetchChatCount)
        assertTrue(store.load().pinnedHostKeys.isEmpty())
        assertEquals("pin write failed", vm.uiState.value.errorMessage)
    }

    @Test
    fun corruptPinStoreFailsClosedWithoutTofuOrRpcs() = runTest {
        val store = InMemorySettingsStore(
            ConnectionSettings(
                serverUrl = "https://relay.example.com",
                pinnedHostKeysCorrupted = true,
            ),
        )
        val fake = FakeGildClient().apply { requireE2eeInHealth = true }
        val vm = GildViewModel(
            clientFactory = GildClientFactory { _, _ -> fake },
            ioDispatcher = testDispatcher,
            settingsStore = store,
        )
        advanceUntilIdle()

        assertEquals(0, fake.establishCalls.size)
        assertEquals(0, fake.fetchStateCount)
        assertEquals(0, fake.fetchDagsCount)
        assertEquals(0, fake.fetchChatCount)
        assertTrue(vm.uiState.value.sessions.isEmpty())
        assertNotNull(vm.uiState.value.errorMessage)
    }

    @Test
    fun corruptPinStoreFailsClosedWhenRequireE2eeIsFalse() = runTest {
        val store = InMemorySettingsStore(
            ConnectionSettings(
                serverUrl = "https://relay.example.com",
                pinnedHostKeysCorrupted = true,
            ),
        )
        val fake = FakeGildClient().apply {
            requireE2eeInHealth = false
            e2eeActiveFlag = true
        }
        val vm = GildViewModel(
            clientFactory = GildClientFactory { _, _ -> fake },
            ioDispatcher = testDispatcher,
            settingsStore = store,
        )
        advanceUntilIdle()

        assertFalse("active E2EE session must be cleared on corrupt pin store", fake.e2eeActiveFlag)
        assertEquals(0, fake.establishCalls.size)
        assertEquals(0, fake.fetchStateCount)
        assertEquals(0, fake.fetchDagsCount)
        assertEquals(0, fake.fetchChatCount)
        assertTrue(vm.uiState.value.sessions.isEmpty())
        assertTrue(
            vm.uiState.value.errorMessage.orEmpty().contains("저장된 신뢰 호스트 핀을 확인할 수 없어 연결을 중단했습니다"),
        )
    }

    @Test
    fun pinnedOriginRejectsPlaintextDowngradeWhenRequireE2eeIsFalse() = runTest {
        val store = InMemorySettingsStore(ConnectionSettings(serverUrl = "https://relay.example.com"))
        val firstClient = FakeGildClient().apply { requireE2eeInHealth = true }
        val vm = GildViewModel(
            clientFactory = GildClientFactory { _, _ -> firstClient },
            ioDispatcher = testDispatcher,
            settingsStore = store,
        )
        advanceUntilIdle()
        assertTrue(firstClient.e2eeActiveFlag)
        assertEquals(1, firstClient.fetchStateCount)

        // Downgrading requireE2ee to false for an already-pinned origin clears the session and fails closed.
        firstClient.requireE2eeInHealth = false
        vm.refreshAll()
        advanceUntilIdle()

        assertFalse("active E2EE session must be cleared on downgrade", firstClient.e2eeActiveFlag)
        assertEquals(1, firstClient.fetchStateCount)
        assertTrue(
            vm.uiState.value.errorMessage.orEmpty().contains("신뢰된 E2EE 호스트의 평문 다운그레이드가 차단되었습니다"),
        )

        // Fresh VM with a pin for any coreId on the target origin also rejects requireE2ee == false.
        val otherCoreStore = InMemorySettingsStore(
            ConnectionSettings(
                serverUrl = "https://relay.example.com",
                pinnedHostKeys = mapOf("https://relay.example.com:443|core-other" to "pub_other"),
            ),
        )
        val downgradedClient = FakeGildClient().apply { requireE2eeInHealth = false }
        val downgradedVm = GildViewModel(
            clientFactory = GildClientFactory { _, _ -> downgradedClient },
            ioDispatcher = testDispatcher,
            settingsStore = otherCoreStore,
        )
        advanceUntilIdle()

        assertEquals(0, downgradedClient.establishCalls.size)
        assertEquals(0, downgradedClient.fetchStateCount)
        assertEquals(0, downgradedClient.fetchDagsCount)
        assertEquals(0, downgradedClient.fetchChatCount)
        assertTrue(downgradedVm.uiState.value.sessions.isEmpty())
        assertTrue(
            downgradedVm.uiState.value.errorMessage.orEmpty()
                .contains("신뢰된 E2EE 호스트의 평문 다운그레이드가 차단되었습니다"),
        )
    }

    @Test
    fun cancelledSaveServerSettingsWhileAwaitingSettingsMutexClosesProbeClient() = runTest {
        val executor = Executors.newFixedThreadPool(3)
        val io = executor.asCoroutineDispatcher()
        val save1Entered = CountDownLatch(1)
        val releaseSave1 = CountDownLatch(1)
        val probe2HealthDone = CountDownLatch(1)
        var probe2: FakeGildClient? = null
        val viewModelStore = ViewModelStore()
        try {
            val store = LatchingSettingsStore(
                initial = ConnectionSettings(serverUrl = "https://a.example.com", bearerToken = "token-0"),
                onSave = { next ->
                    if (next.bearerToken == "token-1" && save1Entered.count > 0L) {
                        save1Entered.countDown()
                        check(releaseSave1.await(5, TimeUnit.SECONDS)) { "Timed out waiting for releaseSave1" }
                    }
                },
            )
            val factory = object : ViewModelProvider.Factory {
                @Suppress("UNCHECKED_CAST")
                override fun <T : ViewModel> create(modelClass: Class<T>): T {
                    return GildViewModel(
                        clientFactory = GildClientFactory { url, _ ->
                            val client = FakeGildClient()
                            if (url.contains("b.example.com")) {
                                probe2 = client
                                client.healthOverride = {
                                    val h = client.defaultHealth()
                                    probe2HealthDone.countDown()
                                    h
                                }
                            }
                            client
                        },
                        ioDispatcher = io,
                        settingsStore = store,
                    ) as T
                }
            }
            val vm = ViewModelProvider(viewModelStore, factory)[GildViewModel::class.java]
            waitUntil { vm.uiState.value.selectedSessionId == "s-bot" && !vm.uiState.value.isLoading }

            // Call 1 acquires settingsMutex and blocks inside settingsStore.save.
            vm.saveServerSettings("https://a.example.com", "token-1")
            waitUntil { save1Entered.count == 0L }

            // Call 2 completes health() and suspends waiting for settingsMutex.
            vm.saveServerSettings("https://b.example.com", "token-2")
            waitUntil { probe2HealthDone.count == 0L }
            Thread.sleep(50)
            testScheduler.runCurrent()

            val createdProbe2 = checkNotNull(probe2) { "probe2 should have been created" }
            assertFalse("probe2 must remain open while suspended on settingsMutex", createdProbe2.closed)

            // Cancelling viewModelScope via ViewModelStore.clear() must close probe2 in finally.
            viewModelStore.clear()
            waitUntil { createdProbe2.closed }

            assertTrue("cancelled saveServerSettings must close probeClient", createdProbe2.closed)
        } finally {
            releaseSave1.countDown()
            viewModelStore.clear()
            executor.shutdownNow()
            executor.awaitTermination(2, TimeUnit.SECONDS)
        }
    }

    @Test
    fun tenantRpcsWaitForE2eeReadinessGateBeforeIssuingRpc() = runTest {
        var offline = true
        val fake = FakeGildClient().apply {
            requireE2eeInHealth = true
            healthOverride = {
                if (offline) {
                    throw GildClientException.Transport("offline at startup")
                }
                defaultHealth()
            }
        }
        val vm = GildViewModel(
            clientFactory = GildClientFactory { _, _ -> fake },
            ioDispatcher = testDispatcher,
            settingsStore = InMemorySettingsStore(ConnectionSettings(serverUrl = "https://relay.example.com")),
        )
        advanceUntilIdle()
        assertEquals(0, fake.establishCalls.size)
        assertFalse(fake.e2eeActiveFlag)

        // Server recovers without calling refreshAll(); direct tenant RPCs must run health + handshake first.
        offline = false
        vm.selectSession("s-1")
        advanceUntilIdle()
        assertEquals(1, fake.establishCalls.size)
        assertTrue(fake.e2eeActiveFlag)
        assertEquals(listOf("health", "establish", "fetchChat"), fake.callOrder.takeLast(3))

        vm.updateComposerDraft("hello after recovery")
        vm.sendMessage()
        advanceUntilIdle()
        vm.sendTerminalKey(TerminalQuickKey.ENTER)
        advanceUntilIdle()
        vm.sendTerminalCommand("ls -la")
        advanceUntilIdle()

        assertEquals(1, fake.establishCalls.size)
        assertEquals(listOf("s-1" to "hello after recovery", "s-1" to "ls -la"), fake.sentMessages)
        assertEquals(listOf("s-1" to "enter"), fake.sentKeys)
    }

    @Test
    fun overlappingBlankSaveNeverResurrectsRotatedToken() {
        assertOverlappingBlankSavePreservesToken(replacementToken = "token-new", keepExistingOnFirst = false)
    }

    @Test
    fun overlappingBlankSaveNeverResurrectsDeletedToken() {
        assertOverlappingBlankSavePreservesToken(replacementToken = "", keepExistingOnFirst = false)
    }

    private fun assertOverlappingBlankSavePreservesToken(
        replacementToken: String,
        keepExistingOnFirst: Boolean,
    ) = runTest {
        val executor = Executors.newFixedThreadPool(3)
        val io = executor.asCoroutineDispatcher()
        val saveEntered = CountDownLatch(1)
        val releaseSave = CountDownLatch(1)
        val blankProbeEntered = CountDownLatch(1)
        val releaseBlankProbe = CountDownLatch(1)
        var blankProbeClient: FakeGildClient? = null
        try {
            val store = LatchingSettingsStore(
                initial = ConnectionSettings(serverUrl = "https://a.example.com", bearerToken = "token-old"),
                onSave = { next ->
                    if (next.bearerToken == replacementToken && saveEntered.count > 0L) {
                        saveEntered.countDown()
                        check(releaseSave.await(5, TimeUnit.SECONDS)) { "Timed out waiting for releaseSave" }
                    }
                },
            )
            val vm = GildViewModel(
                clientFactory = GildClientFactory { _, token ->
                    val client = FakeGildClient()
                    if (token == "token-old" && saveEntered.count == 0L) {
                        blankProbeClient = client
                        client.healthOverride = {
                            blankProbeEntered.countDown()
                            check(releaseBlankProbe.await(5, TimeUnit.SECONDS)) {
                                "Timed out waiting for releaseBlankProbe"
                            }
                            client.defaultHealth()
                        }
                    }
                    client
                },
                ioDispatcher = io,
                settingsStore = store,
            )
            waitUntil { vm.uiState.value.selectedSessionId == "s-bot" && !vm.uiState.value.isLoading }

            // Start Call 1 (rotate or delete token) and pause it inside settingsStore.save before _uiState updates.
            vm.saveServerSettings("https://a.example.com", replacementToken, keepExistingTokenIfBlank = keepExistingOnFirst)
            waitUntil { saveEntered.count == 0L }

            // Start Call 2 (blank save keeping existing token) while UI state still exposes "token-old".
            vm.saveServerSettings("https://a.example.com", "", keepExistingTokenIfBlank = true)
            waitUntil { blankProbeEntered.count == 0L }

            // Let Call 1 finish committing the rotated/deleted token.
            releaseSave.countDown()
            waitUntil {
                store.load().bearerToken == replacementToken &&
                    vm.uiState.value.settings.bearerToken == replacementToken
            }

            // Release Call 2's probe: it must detect resolvedToken != probedToken and abort cleanly.
            releaseBlankProbe.countDown()
            waitUntil { blankProbeClient?.closed == true && !vm.uiState.value.isLoading }

            assertEquals(replacementToken, store.load().bearerToken)
            assertEquals(replacementToken, vm.uiState.value.settings.bearerToken)
            assertTrue("stale blank probe client must be closed", blankProbeClient?.closed == true)
        } finally {
            releaseSave.countDown()
            releaseBlankProbe.countDown()
            executor.shutdownNow()
        }
    }

    @Test
    fun staleDirectBotUriParseIgnoredAfterServerSwitch() = runTest {
        val executor = Executors.newFixedThreadPool(2)
        val io = executor.asCoroutineDispatcher()
        val parseEntered = CountDownLatch(1)
        val releaseParse = CountDownLatch(1)
        try {
            val serverA = FakeGildClient().apply {
                parseDirectBotUriOverride = {
                    parseEntered.countDown()
                    check(releaseParse.await(5, TimeUnit.SECONDS)) { "Timed out waiting for releaseParse" }
                    "host-stale"
                }
            }
            val serverB = FakeGildClient()
            val vm = GildViewModel(
                clientFactory = GildClientFactory { url, _ ->
                    if (url.contains("b.example.com")) serverB else serverA
                },
                ioDispatcher = io,
                settingsStore = InMemorySettingsStore(ConnectionSettings(serverUrl = "https://a.example.com")),
            )
            waitUntil { vm.uiState.value.selectedSessionId == "s-bot" && !vm.uiState.value.isLoading }

            vm.updateDirectBotUriInput("dori://host-stale")
            vm.parseDirectBotUri()
            waitUntil { parseEntered.count == 0L }

            vm.saveServerSettings("https://b.example.com", "token-b")
            waitUntil {
                vm.uiState.value.settings.serverUrl == "https://b.example.com" &&
                    !vm.uiState.value.isLoading
            }

            releaseParse.countDown()
            advanceUntilIdle()
            Thread.sleep(50)
            advanceUntilIdle()

            assertNull(vm.uiState.value.directBotHostToken)
            assertFalse(vm.uiState.value.statusMessage.orEmpty().contains("host-stale"))
        } finally {
            releaseParse.countDown()
            executor.shutdownNow()
            executor.awaitTermination(2, TimeUnit.SECONDS)
        }
    }

    @Test
    fun pinnedHostKeysCodecRoundTripsAndRejectsCorruptPayloads() {
        val pins = linkedMapOf(
            "https://relay.example.com:443|core-1" to "pub_key_\"quoted\"\\slash",
            "https://other.example.com:8443|core-2" to "pub_key_2",
        )
        val encoded = encodePinnedHostKeysPayload(pins)
        assertEquals(pins, decodePinnedHostKeysPayload(encoded))
        assertEquals(emptyMap<String, String>(), decodePinnedHostKeysPayload("{}"))

        assertNull(decodePinnedHostKeysPayload(null))
        assertNull(decodePinnedHostKeysPayload(""))
        assertNull(decodePinnedHostKeysPayload("   "))
        assertNull(decodePinnedHostKeysPayload("not-json"))
        assertNull(decodePinnedHostKeysPayload("""{"k":"v","k":"v2"}"""))
        assertNull(decodePinnedHostKeysPayload("""{"k":123}"""))
        assertNull(decodePinnedHostKeysPayload("""{"":"v"}"""))
        assertNull(decodePinnedHostKeysPayload("""{"k":"   "}"""))
        assertNull(decodePinnedHostKeysPayload("""{"k":"v"} trailing"""))
        assertNull(decodePinnedHostKeysPayload("""{"https://relay.example.com:443":"pub"}"""))
        assertNull(decodePinnedHostKeysPayload("""{"https://relay.example.com:443|":"pub"}"""))
        assertNull(decodePinnedHostKeysPayload("""{"https://relay.example.com:443|core 1":"pub"}"""))
        assertNull(decodePinnedHostKeysPayload("""{"not-an-origin|core-1":"pub"}"""))
        assertNull(extractServerOrigin("ftp://relay.example.com"))
        assertNull(extractServerOrigin("https://relay.example.com:0"))
        assertNull(extractServerOrigin("https://relay.example.com:65536"))
        assertNull(extractServerOrigin("https://user:pass@relay.example.com"))
        assertNull(extractServerOrigin("https://@relay.example.com"))
        assertNull(extractServerOrigin("https://relay.example.com:"))
        assertNull(extractServerOrigin("https://relay.example.com:99999"))
        assertNull(extractServerOrigin("https://relay\t"))
        assertNull(extractServerOrigin("https://relay:443\n"))
        assertNull(extractServerOrigin("https://a%40b:443"))
        assertEquals("https://[2001:db8::1]:443", extractServerOrigin("https://[2001:0DB8::1]:443"))
        assertEquals(
            "https://[2001:db8::1]:443",
            extractServerOrigin("https://[2001:0db8:0000:0000:0000:0000:0000:0001]:443"),
        )
        assertEquals("https://[::ffff:192.0.2.1]:443", extractServerOrigin("https://[::ffff:192.0.2.1]:443"))
        assertEquals("", decodeOriginBoundBearerPayload("""{"origin":" https://relay.example.com:443 ","token":"tok"}""", "https://relay.example.com:443"))
        assertNull(decodePinnedHostKeysPayload("""{"ftp://relay.example.com|core":"pub"}"""))
        assertNull(decodePinnedHostKeysPayload("""{"https://relay.example.com:0|core":"pub"}"""))
        assertNull(decodePinnedHostKeysPayload("""{"https://relay.example.com:65536|core":"pub"}"""))
        assertFalse(isValidHostCoreId("core 1"))
        assertFalse(isValidHostCoreId("core|1"))
        assertFalse(isValidHostCoreId(" core-1\t"))
        assertFalse(isValidHostCoreId("\u093Ecore"))
        assertFalse(isValidHostCoreId("\uD83C\uDFFBcore"))
        assertTrue(runCatching { encodePinnedHostKeysPayload(mapOf("https://relay.example.com:443|core 1" to "pub")) }.isFailure)

        // Non-canonical numeric IPv4 aliases and trailing dots must be rejected; punycode stays ASCII.
        assertNull(extractServerOrigin("http://0177.0.0.1:8080"))
        assertNull(extractServerOrigin("http://0x7f.0.0.1:8080"))
        assertNull(extractServerOrigin("http://0x7f000001:8080"))
        assertNull(extractServerOrigin("http://2130706433:8080"))
        assertNull(extractServerOrigin("http://127.1:8080"))
        assertNull(extractServerOrigin("http://127.0.1:8080"))
        assertNull(extractServerOrigin("http://127.00.0.1:8080"))
        assertNull(extractServerOrigin("http://127.0.0.1.:8080"))
        assertEquals("http://127.0.0.1:8080", extractServerOrigin("http://127.0.0.1:8080"))
        assertEquals("https://xn--bcher-kva.example:443", extractServerOrigin("https://XN--BCHER-KVA.EXAMPLE"))
        // Unanchored :// in path must be rejected; explicit port on digit-leading TLD must be preserved.
        assertNull(extractServerOrigin("https:/alpha.example/https://beta.example"))
        assertEquals("https://relay.1abc:8443", extractServerOrigin("https://relay.1abc:8443/"))
        assertEquals("https://relay.1abc:443", extractServerOrigin("https://relay.1abc/"))
    }

    @Test
    fun persistedInvalidOrPaddedServerUrlFailsBeforeClientCreationOrHealthProbe() = runTest {
        for (badUrl in listOf("https://relay.example.com\t", "https://[abc]")) {
            var createdCount = 0
            val vm = GildViewModel(
                clientFactory = GildClientFactory { _, _ ->
                    createdCount += 1
                    FakeGildClient()
                },
                ioDispatcher = StandardTestDispatcher(testScheduler),
                settingsStore = InMemorySettingsStore(ConnectionSettings(serverUrl = badUrl)),
            )
            vm.refreshAll()
            advanceUntilIdle()
            assertEquals("No client should be created for invalid persisted URL: $badUrl", 0, createdCount)
            assertNotNull("Error message expected for invalid persisted URL: $badUrl", vm.uiState.value.errorMessage)
        }
    }

    @Test
    fun cancelledSaveServerSettingsDuringClientCreationClosesProbeClient() = runTest {
        val ioExecutor = java.util.concurrent.Executors.newSingleThreadExecutor()
        val ioDispatcher = ioExecutor.asCoroutineDispatcher()
        val vmStore = androidx.lifecycle.ViewModelStore()
        val createdProbe = FakeGildClient()
        try {
            val store = InMemorySettingsStore(ConnectionSettings(serverUrl = ""))
            val vm = GildViewModel(
                clientFactory = GildClientFactory { _, _ ->
                    // Trigger prompt cancellation right as factory returns probeClient across withContext(ioDispatcher).
                    vmStore.clear()
                    createdProbe
                },
                ioDispatcher = ioDispatcher,
                settingsStore = store,
            )
            vmStore.put("test-vm", vm)
            vm.saveServerSettings("https://relay.example.com", "tok-1")
            waitUntil { createdProbe.closed }
            assertTrue("probeClient must be closed on prompt cancellation", createdProbe.closed)
        } finally {
            vmStore.clear()
            ioExecutor.shutdownNow()
        }
    }

    private suspend fun kotlinx.coroutines.test.TestScope.waitUntil(predicate: () -> Boolean) {
        val deadline = System.currentTimeMillis() + 5_000L
        while (!predicate()) {
            testScheduler.runCurrent()
            if (predicate()) return
            check(System.currentTimeMillis() < deadline) { "Timed out waiting for condition" }
            Thread.sleep(10)
        }
    }

    private class FakeBiometricAuthenticator(
        var available: Boolean,
        var authResult: BiometricAuthResult,
    ) : BiometricAuthenticator {
        override fun canAuthenticate(): Boolean = available
        override fun statusLabel(): String = if (available) "Available" else "Unavailable"
        override fun unavailabilityReason(): String? = if (available) null else "Unavailable"
        override suspend fun authenticate(title: String, subtitle: String): BiometricAuthResult {
            return if (available) authResult else BiometricAuthResult.Unavailable("Unavailable")
        }
    }

    private class MutableResultSettingsStore(
        initial: ConnectionSettings,
    ) : SettingsStore {
        private var current: ConnectionSettings = initial
        var failNextSave: Throwable? = null

        override fun load(): ConnectionSettings = current

        override fun save(settings: ConnectionSettings): Result<Unit> {
            failNextSave?.let { err ->
                failNextSave = null
                return Result.failure(err)
            }
            current = settings
            return Result.success(Unit)
        }
    }

    private class LatchingSettingsStore(
        initial: ConnectionSettings,
        private val onSave: (ConnectionSettings) -> Unit,
    ) : SettingsStore {
        @Volatile
        private var current: ConnectionSettings = initial

        override fun load(): ConnectionSettings = current

        override fun save(settings: ConnectionSettings): Result<Unit> {
            onSave(settings)
            current = settings
            return Result.success(Unit)
        }
    }

    private data class EstablishCall(
        val clientSecretB64url: String,
        val deviceId: String,
        val hostCoreId: String,
        val pinnedHostPubB64url: String,
    )

    private class FakeGildClient(
        customSessions: List<GildSession>? = null,
    ) : GildClientInterface, AutoCloseable {
        @Volatile
        var closed: Boolean = false
        var groupCallCount: Int = 0
        var fetchStateCount: Int = 0
        var fetchDagsCount: Int = 0
        var fetchChatCount: Int = 0
        var e2eeActiveFlag: Boolean = false
        var e2eeRequiredFlag: Boolean = false
        var requireE2eeInHealth: Boolean = false
        var healthOverride: (() -> GildHealth)? = null
        var establishE2eeOverride: ((String, String, String, String) -> String)? = null
        var fetchChatOverride: ((String) -> List<GildChatTurn>)? = null
        var sendMessageOverride: ((String, String) -> Boolean)? = null
        var parseDirectBotUriOverride: ((String) -> String?)? = null
        val establishCalls = mutableListOf<EstablishCall>()
        val callOrder = mutableListOf<String>()
        val sentMessages = mutableListOf<Pair<String, String>>()
        val sentKeys = mutableListOf<Pair<String, String>>()

        override fun close() {
            closed = true
        }

        private val sessions = customSessions ?: listOf(
            sampleSessionStatic(address = "s-bot", workspace = "DirectBot", status = "idle", isDirectBot = true),
            sampleSessionStatic(address = "s-1", workspace = "alpha-repo", status = "blocked"),
            sampleSessionStatic(address = "s-2", workspace = "alpha-repo", status = "working"),
        )

        private val runs = listOf(
            GildDagRun(
                key = "run-1",
                name = "Release Pipeline",
                kind = "dag",
                phase = "execute",
                status = "running",
                total = 2u,
                runningCount = 1u,
                completedCount = 1u,
                failedCount = 0u,
                pendingCount = 0u,
                updatedAt = "12:00:00",
                nodes = listOf(
                    GildDagNode(
                        id = "n1",
                        label = "Plan",
                        status = "completed",
                        wave = 1u,
                        route = "architect",
                        model = "neon",
                        mode = "agent",
                        deps = emptyList(),
                        elapsedSec = 4.2,
                        error = "",
                        preview = "Plan ready",
                    ),
                    GildDagNode(
                        id = "n2",
                        label = "Build",
                        status = "running",
                        wave = 2u,
                        route = "deep",
                        model = "neon",
                        mode = "agent",
                        deps = listOf("n1"),
                        elapsedSec = 12.8,
                        error = "",
                        preview = "",
                    ),
                ),
            ),
            GildDagRun(
                key = "run-2",
                name = "Smoke Check",
                kind = "dag",
                phase = "verify",
                status = "pending",
                total = 1u,
                runningCount = 0u,
                completedCount = 0u,
                failedCount = 0u,
                pendingCount = 1u,
                updatedAt = "12:05:00",
                nodes = listOf(
                    GildDagNode(
                        id = "m1",
                        label = "Check",
                        status = "pending",
                        wave = 1u,
                        route = "quick",
                        model = "flash",
                        mode = "agent",
                        deps = emptyList(),
                        elapsedSec = null,
                        error = "",
                        preview = "",
                    ),
                ),
            ),
        )

        override fun clearE2eeSession() {
            e2eeActiveFlag = false
        }

        override fun establishE2eeSession(
            clientSecretB64url: String,
            deviceId: String,
            hostCoreId: String,
            pinnedHostPubB64url: String,
        ): String {
            callOrder.add("establish")
            establishCalls.add(
                EstablishCall(
                    clientSecretB64url = clientSecretB64url,
                    deviceId = deviceId,
                    hostCoreId = hostCoreId,
                    pinnedHostPubB64url = pinnedHostPubB64url,
                ),
            )
            establishE2eeOverride?.let { return it(clientSecretB64url, deviceId, hostCoreId, pinnedHostPubB64url) }
            e2eeActiveFlag = true
            return "AAAA-BBBB-CCCC"
        }

        override fun decryptRpcEnvelope(envelopeJson: String, aad: String): String = envelopeJson

        override fun encryptRpcEnvelope(plaintextJson: String, aad: String): String = plaintextJson

        override fun isE2eeActive(): Boolean = e2eeActiveFlag

        override fun setE2eeRequired(required: Boolean) {
            e2eeRequiredFlag = required
        }

        fun defaultHealth(): GildHealth = GildHealth(
            ok = true,
            version = "0.9.0",
            coreId = "core-test",
            e2eeSupported = true,
            e2eeVersion = "gild-e2ee-v2",
            e2eeSafetyCode = "AAAA-BBBB-CCCC",
            e2eePubKey = "pub_test",
            hcConnected = true,
            hostConnected = true,
            directBotDetected = true,
            requireE2ee = requireE2eeInHealth,
            capabilities = listOf("chat", "dags"),
        )

        override fun health(): GildHealth {
            callOrder.add("health")
            val h = healthOverride?.invoke() ?: defaultHealth()
            if (h.requireE2ee) {
                e2eeRequiredFlag = true
            }
            return h
        }

        override fun fetchState(): GildStateSnapshot {
            fetchStateCount += 1
            callOrder.add("fetchState")
            return GildStateSnapshot(
                version = "0.9.0",
                coreId = "core-test",
                e2eeVersion = "gild-e2ee-v2",
                hcConnected = true,
                hostConnected = true,
                ts = 1000uL,
                sessions = sessions,
                rootAgents = sessions,
                blocked = sessions.filter { it.status == "blocked" },
                spaces = emptyList(),
            )
        }

        override fun fetchChat(sessionId: String, limit: UInt): List<GildChatTurn> {
            fetchChatCount += 1
            callOrder.add("fetchChat")
            fetchChatOverride?.let { return it(sessionId) }
            return listOf(sampleTurn(text = "Ready for $sessionId"))
        }

        override fun sendMessage(sessionId: String, text: String): Boolean {
            sendMessageOverride?.let { return it(sessionId, text) }
            sentMessages.add(sessionId to text)
            return true
        }

        override fun sendKeys(sessionId: String, keys: String): Boolean {
            sentKeys.add(sessionId to keys)
            return true
        }

        override fun fetchDags(): List<GildDagRun> {
            fetchDagsCount += 1
            callOrder.add("fetchDags")
            return runs
        }

        override fun groupSessionsBySpace(sessions: List<GildSession>): List<GildSpaceGroup> {
            groupCallCount += 1
            return sessions
                .groupBy { it.workspace }
                .entries
                .map { (space, items) ->
                    GildSpaceGroup(
                        space = space,
                        monogram = space.take(2).uppercase(),
                        totalCount = items.size.toUInt(),
                        workingCount = items.count { it.status == "working" }.toUInt(),
                        blockedCount = items.count { it.status == "blocked" }.toUInt(),
                        sessions = items,
                    )
                }
                .sortedWith(
                    compareByDescending<GildSpaceGroup> { it.blockedCount > 0u }
                        .thenBy { it.space.lowercase() },
                )
        }

        override fun generateE2eeKeypair(): GildKeypair = GildKeypair(
            suite = "gild-e2ee-v2",
            publicKeyB64url = "pub_generated_key_value",
            secretKeyB64url = "sec_generated_key_value",
            safetyCode = "1234-5678-90AB",
        )

        override fun parseDirectBotUri(uri: String): String? {
            parseDirectBotUriOverride?.let { return it(uri) }
            val trimmed = uri.trim()
            val scheme = "dori://"
            if (!trimmed.regionMatches(0, scheme, 0, scheme.length, ignoreCase = true)) {
                return null
            }
            val target = trimmed.substring(scheme.length)
                .substringBefore('/')
                .substringBefore('?')
                .substringBefore('#')
                .trim()
            if (target.isEmpty() || target.startsWith('.') || target.endsWith('.') || target.contains("..")) {
                return null
            }
            val validChars = target.all { ch ->
                ch in 'a'..'z' || ch in 'A'..'Z' || ch in '0'..'9' || ch == '-' || ch == '_' || ch == '.'
            }
            return if (validChars) target else null
        }

    }

    private companion object {
        fun sampleSessionStatic(
            address: String,
            workspace: String,
            status: String,
            isDirectBot: Boolean = false,
        ) = GildSession(
            address = address,
            machine = "host-alpha",
            name = address,
            workspace = workspace,
            tabLabel = address,
            displayName = address,
            sessionTitle = address,
            title = address,
            cwd = "/workspace/$workspace",
            provider = "agy",
            status = status,
            parent = null,
            isAgent = true,
            isSubAgent = false,
            isDirectBot = isDirectBot,
            isPinned = false,
            fgPid = 100uL,
            createdMs = 1000uL,
        )

        fun sampleTurn(text: String) = GildChatTurn(
            role = "assistant",
            text = text,
            at = "12:00",
            model = "neon",
            workSummary = "",
            source = "direct",
            sender = "DirectBot",
            external = false,
            provisional = false,
        )
    }
}
