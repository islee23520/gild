import XCTest
@testable import Gild

final class GildAppStoreTests: XCTestCase {
    private var suiteName: String!
    private var defaults: UserDefaults!
    private var secrets: InMemorySecretStore!
    private var biometrics: StubBiometricAuthenticator!

    override func setUp() {
        super.setUp()
        suiteName = "dev.gild.app.tests.\(UUID().uuidString)"
        defaults = UserDefaults(suiteName: suiteName)!
        secrets = InMemorySecretStore()
        biometrics = StubBiometricAuthenticator()
    }

    override func tearDown() {
        defaults.removePersistentDomain(forName: suiteName)
        defaults = nil
        secrets = nil
        biometrics = nil
        suiteName = nil
        super.tearDown()
    }

    // MARK: - Live UniFFI GildClient Tests

    func testGildClientRejectsInvalidBaseURL() {
        XCTAssertThrowsError(try GildClient(baseUrl: "ftp://relay.example.com", bearerToken: nil)) { error in
            guard case GildClientError.InvalidUrl = error else {
                return XCTFail("Expected InvalidUrl, got \(error)")
            }
        }
    }

    func testGildClientGroupsSessionsBySpaceDeterministically() throws {
        let client = try GildClient(baseUrl: "http://127.0.0.1:8787", bearerToken: nil)
        let sessions = [
            makeSession(address: "s1", workspace: "Alpha-App", status: "idle"),
            makeSession(address: "s2", workspace: "beta core", status: "blocked"),
            makeSession(address: "s3", workspace: "alpha-app", status: "working", isPinned: true),
        ]

        let groups = client.groupSessionsBySpace(sessions: sessions)
        XCTAssertEqual(groups.count, 2)
        XCTAssertEqual(groups[0].space, "beta core")
        XCTAssertEqual(groups[0].blockedCount, 1)
        XCTAssertEqual(groups[0].monogram, "BC")
        XCTAssertEqual(groups[1].space, "Alpha-App")
        XCTAssertEqual(groups[1].workingCount, 1)
        XCTAssertEqual(groups[1].sessions.first?.address, "s3")
    }

    func testGildClientGeneratesUniqueE2eeV2Keypairs() throws {
        let client = try GildClient(baseUrl: "http://127.0.0.1:8787", bearerToken: nil)
        let first = try client.generateE2eeKeypair()
        let second = try client.generateE2eeKeypair()

        XCTAssertEqual(first.suite, "gild-e2ee-v2")
        XCTAssertFalse(first.publicKeyB64url.isEmpty)
        XCTAssertFalse(first.secretKeyB64url.isEmpty)
        XCTAssertFalse(first.safetyCode.isEmpty)
        XCTAssertNotEqual(first.publicKeyB64url, second.publicKeyB64url)
        XCTAssertNotEqual(first.secretKeyB64url, second.secretKeyB64url)
    }

    func testGildClientParsesDirectBotUriAndValidatesEmptyInputs() throws {
        let client = try GildClient(baseUrl: "http://127.0.0.1:8787", bearerToken: nil)
        XCTAssertEqual(client.parseDirectBotUri(uri: "dori://host-alpha"), "host-alpha")
        XCTAssertNil(client.parseDirectBotUri(uri: "https://example.com"))

        XCTAssertThrowsError(try client.sendMessage(sessionId: "   ", text: "hi")) { error in
            guard case GildClientError.InvalidInput = error else {
                return XCTFail("Expected InvalidInput, got \(error)")
            }
        }
        XCTAssertThrowsError(try client.sendKeys(sessionId: "s1", keys: "")) { error in
            guard case GildClientError.InvalidInput = error else {
                return XCTFail("Expected InvalidInput, got \(error)")
            }
        }
    }

    // MARK: - GildAppStore Tests

    @MainActor
    func testFactoryDefaultsToBoardAndClearsNodeOnRunSwitch() async {
        let stub = StubGildClientService()
        stub.dagRuns = [
            makeRun(key: "run-1", name: "Run One", nodeIds: ["n1", "n2"]),
            makeRun(key: "run-2", name: "Run Two", nodeIds: ["n3"]),
        ]
        let store = GildAppStore(service: stub, defaults: defaults, secrets: secrets, biometrics: biometrics)
        XCTAssertTrue(store.saveSettings(serverURL: "https://relay.example.com", bearerToken: nil))

        await store.refreshAll()

        XCTAssertEqual(store.inspectorTab, .factory)
        XCTAssertEqual(store.factorySubTab, .board)
        XCTAssertEqual(store.selectedRunKey, "run-1")
        XCTAssertNil(store.selectedNodeId)
        XCTAssertNil(store.selectedNode)

        store.selectNode("n2")
        XCTAssertEqual(store.selectedNodeId, "n2")
        XCTAssertEqual(store.selectedNode?.id, "n2")
        XCTAssertEqual(store.factorySubTab, .node)

        store.selectRun("run-2")
        XCTAssertEqual(store.selectedRunKey, "run-2")
        XCTAssertNil(store.selectedNodeId)
        XCTAssertNil(store.selectedNode)
        XCTAssertEqual(store.factorySubTab, .board)

        store.selectNode("n3")
        XCTAssertEqual(store.factorySubTab, .node)
        store.applyDagRuns([makeRun(key: "run-2", name: "Run Two", nodeIds: ["n4"])])
        XCTAssertNil(store.selectedNodeId)
        XCTAssertEqual(store.factorySubTab, .board)
    }

    @MainActor
    func testSendMessageAndQuickKeysDelegateToClient() async {
        let stub = StubGildClientService()
        let store = GildAppStore(service: stub, defaults: defaults, secrets: secrets, biometrics: biometrics)
        XCTAssertTrue(store.saveSettings(serverURL: "https://relay.example.com", bearerToken: "tok-123"))
        await store.refreshAll()

        XCTAssertEqual(
            decodeCredential(secrets.read(key: GildSecretKey.bearerToken)),
            OriginBoundBearerCredential(origin: "https://relay.example.com:443", token: "tok-123")
        )
        XCTAssertNil(defaults.string(forKey: GildSecretKey.bearerToken))

        store.composerText = "  안녕하세요  "
        await store.sendCurrentMessage()
        XCTAssertEqual(stub.lastSentMessage, "안녕하세요")
        XCTAssertEqual(stub.lastSentSession, "sess-1")
        XCTAssertEqual(store.composerText, "")

        await store.sendQuickKey(.ctrlC)
        XCTAssertEqual(stub.lastSentKey, "ctrl-c")
        XCTAssertEqual(store.terminalLogs.last?.tag, "KEY")
        XCTAssertTrue(store.terminalLogs.last?.message.contains("Ctrl+C") ?? false)
    }

    @MainActor
    func testE2eeKeypairStoresSecretOnlyInSecretStore() {
        let stub = StubGildClientService()
        let store = GildAppStore(service: stub, defaults: defaults, secrets: secrets, biometrics: biometrics)
        store.generateE2eeKeypair()

        XCTAssertEqual(store.e2eeSummary?.suite, "gild-e2ee-v2")
        XCTAssertEqual(store.e2eeSummary?.hasSecretKey, true)
        XCTAssertEqual(secrets.read(key: GildSecretKey.e2eeSecretKey), "stub-secret")
        XCTAssertNil(defaults.string(forKey: GildSecretKey.e2eeSecretKey))
        XCTAssertFalse(defaults.dictionaryRepresentation().values.contains { ($0 as? String) == "stub-secret" })
    }

    @MainActor
    func testDirectBotDeepLinkRoutesToChat() {
        let stub = StubGildClientService()
        let store = GildAppStore(service: stub, defaults: defaults, secrets: secrets, biometrics: biometrics)
        store.handleIncomingURL(URL(string: "dori://host-alpha")!)

        XCTAssertEqual(store.selectedSessionAddress, GildAppStore.directBotDefaultAddress)
        XCTAssertEqual(store.compactTab, .chat)
    }

    // MARK: - Blocker #3: Biometric Protection

    @MainActor
    func testBiometricDisableFailsClosedAndProtectsPrivateKey() async {
        let stub = StubGildClientService()
        let store = GildAppStore(service: stub, defaults: defaults, secrets: secrets, biometrics: biometrics)
        store.generateE2eeKeypair()

        biometrics.result = .success(true)
        await store.setHotlBiometricEnabled(true)
        XCTAssertTrue(store.hotlBiometricEnabled)
        XCTAssertTrue(defaults.bool(forKey: "gild.hotlBiometricEnabled"))

        biometrics.result = .success(false)
        await store.setHotlBiometricEnabled(false)
        XCTAssertTrue(store.hotlBiometricEnabled)
        XCTAssertTrue(defaults.bool(forKey: "gild.hotlBiometricEnabled"))
        XCTAssertNotNil(store.errorMessage)

        let deniedReveal = await store.revealE2eeSecretKeyIfAuthorized()
        XCTAssertNil(deniedReveal)
        XCTAssertNotNil(store.errorMessage)

        biometrics.result = .failure(BiometricAuthError.unavailable("biometrics unavailable"))
        await store.setHotlBiometricEnabled(false)
        XCTAssertTrue(store.hotlBiometricEnabled)
        XCTAssertTrue(defaults.bool(forKey: "gild.hotlBiometricEnabled"))
        let errorReveal = await store.revealE2eeSecretKeyIfAuthorized()
        XCTAssertNil(errorReveal)

        biometrics.result = .success(true)
        let allowedReveal = await store.revealE2eeSecretKeyIfAuthorized()
        XCTAssertEqual(allowedReveal, "stub-secret")

        await store.setHotlBiometricEnabled(false)
        XCTAssertFalse(store.hotlBiometricEnabled)
        XCTAssertFalse(defaults.bool(forKey: "gild.hotlBiometricEnabled"))
        XCTAssertNil(store.errorMessage)
    }

    @MainActor
    func testRevealE2eeSecretKeyRequiresBiometricEvenWhenHotlDisabled() async {
        let stub = StubGildClientService()
        let store = GildAppStore(service: stub, defaults: defaults, secrets: secrets, biometrics: biometrics)
        store.generateE2eeKeypair()
        XCTAssertFalse(store.hotlBiometricEnabled)

        biometrics.result = .success(false)
        let cancelledReveal = await store.revealE2eeSecretKeyIfAuthorized()
        XCTAssertNil(cancelledReveal)
        XCTAssertNotNil(store.errorMessage)

        biometrics.result = .failure(BiometricAuthError.unavailable("biometrics unavailable"))
        let failedReveal = await store.revealE2eeSecretKeyIfAuthorized()
        XCTAssertNil(failedReveal)
        XCTAssertNotNil(store.errorMessage)

        biometrics.result = .success(true)
        let allowedReveal = await store.revealE2eeSecretKeyIfAuthorized()
        XCTAssertEqual(allowedReveal, "stub-secret")
        XCTAssertNil(store.errorMessage)
    }

    // MARK: - Blocker #2: Retained Client & Fail-Closed E2EE Session

    @MainActor
    func testRetainedClientPersistsAcrossRpcsAndInvalidatesOnConfigChange() async {
        let stub = StubGildClientService()
        let store = GildAppStore(service: stub, defaults: defaults, secrets: secrets, biometrics: biometrics)
        XCTAssertTrue(store.saveSettings(serverURL: "https://alpha.example.com", bearerToken: "tok-1"))

        await store.refreshAll()
        XCTAssertEqual(stub.createdClients.count, 1)
        let firstClient = stub.createdClients[0]

        store.composerText = "hello"
        await store.sendCurrentMessage()
        await store.sendQuickKey(.ctrlC)
        await store.loadChat(for: "sess-1")

        XCTAssertEqual(stub.createdClients.count, 1)
        XCTAssertEqual(firstClient.healthCallCount, 1)
        XCTAssertEqual(firstClient.fetchStateCallCount, 1)
        XCTAssertEqual(firstClient.fetchDagsCallCount, 1)
        XCTAssertEqual(firstClient.sendMessageCallCount, 1)
        XCTAssertEqual(firstClient.sendKeysCallCount, 1)
        XCTAssertGreaterThanOrEqual(firstClient.fetchChatCallCount, 2)

        // Token change invalidates the retained client immediately.
        XCTAssertTrue(store.saveSettings(serverURL: "https://alpha.example.com", bearerToken: "tok-2"))
        await store.refreshAll()
        XCTAssertEqual(stub.createdClients.count, 2)
        XCTAssertEqual(stub.createdClients[1].bearerToken, "tok-2")
        XCTAssertEqual(stub.createdClients[1].baseURL, "https://alpha.example.com")
    }

    @MainActor
    func testRequireE2eeEstablishesSessionBeforeTenantRpcsAndReusesIt() async {
        let stub = StubGildClientService()
        stub.requireE2ee = true
        let store = GildAppStore(service: stub, defaults: defaults, secrets: secrets, biometrics: biometrics)
        XCTAssertTrue(store.saveSettings(serverURL: "https://relay.example.com", bearerToken: "tok-e2ee"))

        await store.refreshAll()

        XCTAssertNil(store.errorMessage)
        XCTAssertEqual(stub.createdClients.count, 1)
        let client = stub.createdClients[0]
        XCTAssertTrue(client.isE2eeActive())
        XCTAssertEqual(client.establishCalls.count, 1)
        XCTAssertEqual(client.establishCalls[0].clientSecretB64url, "stub-secret")
        XCTAssertEqual(client.establishCalls[0].hostCoreId, "core-test")
        XCTAssertEqual(client.establishCalls[0].pinnedHostPubB64url, "pub")
        let storedDeviceId = defaults.string(forKey: "gild.deviceId")
        XCTAssertEqual(client.establishCalls[0].deviceId, storedDeviceId)
        XCTAssertTrue(storedDeviceId?.hasPrefix("ios-") ?? false)
        XCTAssertEqual(secrets.read(key: GildSecretKey.e2eeSecretKey), "stub-secret")
        XCTAssertEqual(client.callOrder.prefix(3), ["health", "establishE2eeSession", "fetchState"])
        XCTAssertEqual(store.sessions.count, 1)

        // Second refresh and message/key sends reuse the SAME negotiated client without re-handshaking.
        await store.refreshAll()
        store.composerText = "encrypted hello"
        await store.sendCurrentMessage()
        await store.sendQuickKey(.enter)

        XCTAssertEqual(stub.createdClients.count, 1)
        XCTAssertEqual(client.establishCalls.count, 1)
        XCTAssertEqual(client.sendMessageCallCount, 1)
        XCTAssertEqual(client.sendKeysCallCount, 1)
    }

    @MainActor
    func testRequireE2eeHandshakeFailureAbortsFailClosedBeforeTenantRpcs() async {
        let stub = StubGildClientService()
        stub.requireE2ee = true
        stub.establishError = GildClientError.Crypto(detail: "pin mismatch")
        let store = GildAppStore(service: stub, defaults: defaults, secrets: secrets, biometrics: biometrics)
        XCTAssertTrue(store.saveSettings(serverURL: "https://relay.example.com", bearerToken: "tok-e2ee"))

        await store.refreshAll()

        XCTAssertEqual(stub.createdClients.count, 1)
        let client = stub.createdClients[0]
        XCTAssertEqual(client.healthCallCount, 1)
        XCTAssertEqual(client.establishCalls.count, 1)
        XCTAssertEqual(client.fetchStateCallCount, 0)
        XCTAssertEqual(client.fetchDagsCallCount, 0)
        XCTAssertEqual(client.fetchChatCallCount, 0)
        XCTAssertTrue(store.sessions.isEmpty)
        XCTAssertTrue(store.chatTurns.isEmpty)
        XCTAssertNotNil(store.errorMessage)
        XCTAssertFalse(store.isRefreshing)
    }

    @MainActor
    func testRequireE2eeKeychainWriteFailureAbortsFailClosed() async {
        let stub = StubGildClientService()
        stub.requireE2ee = true
        let store = GildAppStore(service: stub, defaults: defaults, secrets: secrets, biometrics: biometrics)
        XCTAssertTrue(store.saveSettings(serverURL: "https://relay.example.com", bearerToken: "tok-e2ee"))
        secrets.saveError = KeychainStoreError.unexpectedStatus(
            errSecInteractionNotAllowed,
            operation: "add",
            key: GildSecretKey.e2eeSecretKey
        )

        await store.refreshAll()

        XCTAssertEqual(stub.createdClients.count, 1)
        let client = stub.createdClients[0]
        XCTAssertEqual(client.healthCallCount, 1)
        XCTAssertEqual(client.establishCalls.count, 0)
        XCTAssertEqual(client.fetchStateCallCount, 0)
        XCTAssertEqual(client.fetchDagsCallCount, 0)
        XCTAssertEqual(client.fetchChatCallCount, 0)
        XCTAssertNil(store.e2eeSummary)
        XCTAssertNotNil(store.errorMessage)
    }

    @MainActor
    func testRequireE2eeIncompleteHostMetadataAbortsFailClosed() async {
        let stub = StubGildClientService()
        stub.requireE2ee = true
        stub.e2eePubKey = "   "
        let store = GildAppStore(service: stub, defaults: defaults, secrets: secrets, biometrics: biometrics)
        XCTAssertTrue(store.saveSettings(serverURL: "https://relay.example.com", bearerToken: "tok-e2ee"))

        await store.refreshAll()

        XCTAssertEqual(stub.createdClients.count, 1)
        let client = stub.createdClients[0]
        XCTAssertEqual(client.healthCallCount, 1)
        XCTAssertEqual(client.establishCalls.count, 0)
        XCTAssertEqual(client.fetchStateCallCount, 0)
        XCTAssertNotNil(store.errorMessage)
    }

    // MARK: - Blocker #4: Fail-Closed Atomic Origin-Bound Keychain Persistence

    @MainActor
    func testAtomicOriginBoundCredentialSavesAndLoadsForMatchingOrigin() throws {
        let stub = StubGildClientService()
        let store = GildAppStore(service: stub, defaults: defaults, secrets: secrets, biometrics: biometrics)
        XCTAssertTrue(store.saveSettings(serverURL: "https://alpha.example.com", bearerToken: "tok-alpha"))

        let raw = secrets.read(key: GildSecretKey.bearerToken)
        XCTAssertEqual(
            raw,
            #"{"origin":"https://alpha.example.com:443","token":"tok-alpha"}"#
        )

        // Matching canonical origin (even with explicit default port) loads the token on restart.
        defaults.set("https://alpha.example.com:443/path", forKey: "gild.serverURL")
        let reloaded = GildAppStore(service: stub, defaults: defaults, secrets: secrets, biometrics: biometrics)
        XCTAssertEqual(reloaded.bearerToken, "tok-alpha")
        XCTAssertTrue(reloaded.hasStoredBearerToken)
    }

    @MainActor
    func testStartupRejectsMismatchedMalformedAndLegacyBearerCredentials() throws {
        let stub = StubGildClientService()
        defaults.set("https://alpha.example.com", forKey: "gild.serverURL")

        let rejectedPayloads = [
            #"{"origin":"https://beta.example.com:443","token":"tok-beta"}"#,
            "tok-legacy-raw",
            #"{"token":"tok-missing-origin"}"#,
            #"{"origin":"https://alpha.example.com:443""#,
            #"{"origin":"https://alpha.example.com","token":"tok-noncanonical"}"#,
            #"{"origin":"https://alpha.example.com:443","token":"   "}"#,
        ]

        for payload in rejectedPayloads {
            try secrets.save(payload, for: GildSecretKey.bearerToken)
            let reloaded = GildAppStore(service: stub, defaults: defaults, secrets: secrets, biometrics: biometrics)
            XCTAssertEqual(reloaded.bearerToken, "", "Expected rejection for payload: \(payload)")
            XCTAssertFalse(reloaded.hasStoredBearerToken, "Expected no token for payload: \(payload)")
        }

        // Empty serverURL also rejects any stored origin-bound record.
        defaults.set("", forKey: "gild.serverURL")
        try secrets.save(
            #"{"origin":"https://alpha.example.com:443","token":"tok-alpha"}"#,
            for: GildSecretKey.bearerToken
        )
        let emptyUrlStore = GildAppStore(service: stub, defaults: defaults, secrets: secrets, biometrics: biometrics)
        XCTAssertEqual(emptyUrlStore.bearerToken, "")
        XCTAssertFalse(emptyUrlStore.hasStoredBearerToken)
    }

    @MainActor
    func testKeychainFailureAbortsSaveSettingsAndOriginChangeClearsToken() async {
        let stub = StubGildClientService()
        stub.dagRuns = [makeRun(key: "run-1", name: "Run One", nodeIds: ["n1"])]
        let store = GildAppStore(service: stub, defaults: defaults, secrets: secrets, biometrics: biometrics)

        XCTAssertTrue(store.saveSettings(serverURL: "https://alpha.example.com", bearerToken: "tok-alpha"))
        await store.refreshAll()
        let initialGen = store.connectionGeneration
        XCTAssertEqual(store.sessions.count, 1)
        XCTAssertFalse(store.chatTurns.isEmpty)

        // Invalid URL is rejected before mutating Keychain or defaults.
        XCTAssertFalse(store.saveSettings(serverURL: "ftp://invalid.example.com", bearerToken: "tok-bad"))
        XCTAssertEqual(store.serverURL, "https://alpha.example.com")
        XCTAssertEqual(
            decodeCredential(secrets.read(key: GildSecretKey.bearerToken)),
            OriginBoundBearerCredential(origin: "https://alpha.example.com:443", token: "tok-alpha")
        )
        XCTAssertNotNil(store.errorMessage)

        // Keychain save failure aborts settings update and preserves previous config & data.
        secrets.saveError = KeychainStoreError.unexpectedStatus(
            errSecInteractionNotAllowed,
            operation: "update",
            key: GildSecretKey.bearerToken
        )
        XCTAssertFalse(store.saveSettings(serverURL: "https://beta.example.com", bearerToken: "tok-beta"))
        XCTAssertEqual(store.serverURL, "https://alpha.example.com")
        XCTAssertEqual(defaults.string(forKey: "gild.serverURL"), "https://alpha.example.com")
        XCTAssertEqual(store.bearerToken, "tok-alpha")
        XCTAssertEqual(
            decodeCredential(secrets.read(key: GildSecretKey.bearerToken)),
            OriginBoundBearerCredential(origin: "https://alpha.example.com:443", token: "tok-alpha")
        )
        XCTAssertEqual(store.connectionGeneration, initialGen)
        XCTAssertEqual(store.sessions.count, 1)
        XCTAssertFalse(store.chatTurns.isEmpty)
        XCTAssertNotNil(store.errorMessage)

        // Same-origin save with nil token keeps existing bearer token.
        secrets.saveError = nil
        XCTAssertTrue(store.saveSettings(serverURL: "https://alpha.example.com:443", bearerToken: nil))
        XCTAssertEqual(store.bearerToken, "tok-alpha")
        XCTAssertEqual(
            decodeCredential(secrets.read(key: GildSecretKey.bearerToken)),
            OriginBoundBearerCredential(origin: "https://alpha.example.com:443", token: "tok-alpha")
        )

        // Keychain delete failure on origin change aborts and keeps previous config.
        secrets.deleteError = KeychainStoreError.unexpectedStatus(
            errSecInteractionNotAllowed,
            operation: "delete",
            key: GildSecretKey.bearerToken
        )
        XCTAssertFalse(store.saveSettings(serverURL: "https://beta.example.com", bearerToken: nil))
        XCTAssertEqual(store.serverURL, "https://alpha.example.com:443")
        XCTAssertEqual(defaults.string(forKey: "gild.serverURL"), "https://alpha.example.com:443")
        XCTAssertEqual(store.bearerToken, "tok-alpha")
        XCTAssertEqual(
            decodeCredential(secrets.read(key: GildSecretKey.bearerToken)),
            OriginBoundBearerCredential(origin: "https://alpha.example.com:443", token: "tok-alpha")
        )

        // Origin change without new token clears old bearer token and resets state.
        secrets.deleteError = nil
        XCTAssertTrue(store.saveSettings(serverURL: "https://beta.example.com", bearerToken: nil))
        XCTAssertEqual(store.serverURL, "https://beta.example.com")
        XCTAssertEqual(defaults.string(forKey: "gild.serverURL"), "https://beta.example.com")
        XCTAssertEqual(store.bearerToken, "")
        XCTAssertNil(secrets.read(key: GildSecretKey.bearerToken))
        XCTAssertTrue(store.sessions.isEmpty)
        XCTAssertTrue(store.spaceGroups.isEmpty)
        XCTAssertTrue(store.dagRuns.isEmpty)
        XCTAssertTrue(store.chatTurns.isEmpty)
        XCTAssertNil(store.selectedSessionAddress)
        XCTAssertGreaterThan(store.connectionGeneration, initialGen)

        // Scheme downgrade is also treated as an origin change and clears token.
        XCTAssertTrue(store.saveSettings(serverURL: "https://beta.example.com", bearerToken: "tok-tls"))
        XCTAssertEqual(
            decodeCredential(secrets.read(key: GildSecretKey.bearerToken)),
            OriginBoundBearerCredential(origin: "https://beta.example.com:443", token: "tok-tls")
        )
        XCTAssertTrue(store.saveSettings(serverURL: "http://beta.example.com", bearerToken: nil))
        XCTAssertEqual(store.bearerToken, "")
        XCTAssertNil(secrets.read(key: GildSecretKey.bearerToken))
    }

    @MainActor
    func testGenerateE2eeKeypairAbortsWhenKeychainSaveFails() {
        let stub = StubGildClientService()
        secrets.saveError = KeychainStoreError.unexpectedStatus(
            errSecInteractionNotAllowed,
            operation: "add",
            key: GildSecretKey.e2eeSecretKey
        )
        let store = GildAppStore(service: stub, defaults: defaults, secrets: secrets, biometrics: biometrics)
        store.generateE2eeKeypair()

        XCTAssertNil(store.e2eeSummary)
        XCTAssertNil(defaults.string(forKey: "gild.e2ee.suite"))
        XCTAssertNil(defaults.string(forKey: "gild.e2ee.publicKey"))
        XCTAssertNil(defaults.string(forKey: "gild.e2ee.safetyCode"))
        XCTAssertNil(secrets.read(key: GildSecretKey.e2eeSecretKey))
        XCTAssertNotNil(store.errorMessage)
    }

    // MARK: - Blocker #6: Stale Session & Server Isolation

    @MainActor
    func testSessionSwitchClearsChatAndDiscardsStaleSlowResponses() async {
        let stub = StubGildClientService()
        stub.configuredSessions = [
            makeSession(address: "sess-1", workspace: "Gild", status: "working"),
            makeSession(address: "sess-2", workspace: "Gild", status: "idle"),
        ]
        stub.chatResponses["sess-1"] = [Self.makeTurn(text: "initial-sess-1")]
        stub.chatResponses["sess-2"] = [Self.makeTurn(text: "from-sess-2")]

        let store = GildAppStore(service: stub, defaults: defaults, secrets: secrets, biometrics: biometrics)
        XCTAssertTrue(store.saveSettings(serverURL: "https://relay.example.com", bearerToken: nil))
        await store.refreshAll()
        XCTAssertEqual(store.selectedSessionAddress, "sess-1")
        XCTAssertEqual(store.chatTurns.map(\.text), ["initial-sess-1"])

        // Start a slow fetchChat for sess-1, switch to sess-2, and verify stale turn is dropped.
        let slowFirst = AsyncGate()
        stub.chatHandler = { sessionId, callIndex in
            if sessionId == "sess-1", callIndex == 1 {
                slowFirst.arriveAndWait()
                return [Self.makeTurn(text: "stale-from-sess-1")]
            }
            if sessionId == "sess-2" {
                return [Self.makeTurn(text: "from-sess-2")]
            }
            return [Self.makeTurn(text: "fresh-from-sess-1")]
        }
        stub.resetChatCallCounts()

        let slowTask = Task { await store.loadChat(for: "sess-1") }
        await slowFirst.waitForArrival()

        store.selectSession("sess-2")
        XCTAssertEqual(store.selectedSessionAddress, "sess-2")
        XCTAssertTrue(store.chatTurns.isEmpty)

        await waitUntil { store.chatTurns.map(\.text) == ["from-sess-2"] }

        // Even switching back to sess-1 (ABA) must discard the older sess-1 request.
        store.selectSession("sess-1")
        XCTAssertTrue(store.chatTurns.isEmpty)
        await waitUntil { store.chatTurns.map(\.text) == ["fresh-from-sess-1"] }

        slowFirst.release()
        await slowTask.value
        XCTAssertEqual(store.chatTurns.map(\.text), ["fresh-from-sess-1"])
    }

    @MainActor
    func testServerSwitchClearsStateAndDiscardsStaleConnectionCompletions() async {
        let stub = StubGildClientService()
        stub.dagRuns = [makeRun(key: "run-a", name: "Run A", nodeIds: ["n1"])]
        let store = GildAppStore(service: stub, defaults: defaults, secrets: secrets, biometrics: biometrics)

        XCTAssertTrue(store.saveSettings(serverURL: "https://server-a.example.com", bearerToken: "tok-a"))
        await store.refreshAll()
        XCTAssertEqual(store.selectedSessionAddress, "sess-1")
        XCTAssertFalse(store.sessions.isEmpty)

        let refreshGate = AsyncGate()
        let sendGate = AsyncGate()
        let keysGate = AsyncGate()
        stub.stateGate = refreshGate
        stub.sendMessageGate = sendGate
        stub.sendKeysGate = keysGate

        store.composerText = "in-flight"
        let staleRefresh = Task { await store.refreshAll() }
        let staleSend = Task { await store.sendCurrentMessage() }
        let staleKeys = Task { await store.sendQuickKey(.ctrlC) }

        await refreshGate.waitForArrival()
        await sendGate.waitForArrival()
        await keysGate.waitForArrival()
        XCTAssertTrue(store.isRefreshing)
        XCTAssertTrue(store.isSending)

        XCTAssertTrue(store.saveSettings(serverURL: "https://server-b.example.com", bearerToken: "tok-b"))
        XCTAssertTrue(store.sessions.isEmpty)
        XCTAssertTrue(store.spaceGroups.isEmpty)
        XCTAssertTrue(store.dagRuns.isEmpty)
        XCTAssertTrue(store.chatTurns.isEmpty)
        XCTAssertTrue(store.terminalLogs.isEmpty)
        XCTAssertNil(store.selectedSessionAddress)
        XCTAssertFalse(store.isRefreshing)
        XCTAssertFalse(store.isSending)

        refreshGate.release()
        sendGate.release()
        keysGate.release()
        await staleRefresh.value
        await staleSend.value
        await staleKeys.value

        XCTAssertTrue(store.sessions.isEmpty)
        XCTAssertTrue(store.spaceGroups.isEmpty)
        XCTAssertTrue(store.dagRuns.isEmpty)
        XCTAssertTrue(store.chatTurns.isEmpty)
        XCTAssertTrue(store.terminalLogs.isEmpty)
        XCTAssertNil(store.selectedSessionAddress)
        XCTAssertNotEqual(store.statusNotice, "전송 완료")
    }

    // MARK: - Blockers #1, #3 & Durable SessionRegistry Wiring

    func testLiveGildClientServiceUsesDurableRegistryPath() throws {
        let registryURL = try LiveGildClientService.defaultRegistryURL()
        XCTAssertEqual(registryURL.lastPathComponent, "e2ee-registry.json")
        XCTAssertEqual(registryURL.deletingLastPathComponent().lastPathComponent, "gild")
        var isDir: ObjCBool = false
        XCTAssertTrue(FileManager.default.fileExists(atPath: registryURL.deletingLastPathComponent().path, isDirectory: &isDir))
        XCTAssertTrue(isDir.boolValue)

        let client = try LiveGildClientService().makeClient(baseURL: "http://127.0.0.1:8787", bearerToken: nil)
        XCTAssertFalse(client.isE2eeActive())
    }

    @MainActor
    func testDirectTenantRpcsWaitForHealthAndE2eeHandshakeBeforeRunning() async {
        // loadChat before refreshAll
        do {
            let stub = StubGildClientService()
            stub.requireE2ee = true
            let store = GildAppStore(service: stub, defaults: defaults, secrets: secrets, biometrics: biometrics)
            XCTAssertTrue(store.saveSettings(serverURL: "https://relay.example.com", bearerToken: "tok"))
            store.selectedSessionAddress = "sess-1"

            await store.loadChat(for: "sess-1")

            XCTAssertNil(store.errorMessage)
            let client = stub.createdClients[0]
            XCTAssertEqual(client.callOrder, ["health", "establishE2eeSession", "fetchChat"])
            XCTAssertFalse(store.chatTurns.isEmpty)
        }

        // sendCurrentMessage before refreshAll
        do {
            try? secrets.delete(key: GildSecretKey.pinnedHostKeys)
            let stub = StubGildClientService()
            stub.requireE2ee = true
            let store = GildAppStore(service: stub, defaults: defaults, secrets: secrets, biometrics: biometrics)
            XCTAssertTrue(store.saveSettings(serverURL: "https://relay.example.com", bearerToken: "tok"))
            store.selectedSessionAddress = "sess-1"
            store.composerText = "direct message"

            await store.sendCurrentMessage()

            XCTAssertNil(store.errorMessage)
            let client = stub.createdClients[0]
            XCTAssertEqual(client.callOrder, ["health", "establishE2eeSession", "sendMessage", "fetchChat"])
            XCTAssertEqual(stub.lastSentMessage, "direct message")
            XCTAssertEqual(client.healthCallCount, 1)
            XCTAssertEqual(client.establishCalls.count, 1)
        }

        // sendRawKey before refreshAll
        do {
            try? secrets.delete(key: GildSecretKey.pinnedHostKeys)
            let stub = StubGildClientService()
            stub.requireE2ee = true
            let store = GildAppStore(service: stub, defaults: defaults, secrets: secrets, biometrics: biometrics)
            XCTAssertTrue(store.saveSettings(serverURL: "https://relay.example.com", bearerToken: "tok"))
            store.selectedSessionAddress = "sess-1"

            await store.sendRawKey("ctrl-c", displayLabel: "Ctrl+C")

            XCTAssertNil(store.errorMessage)
            let client = stub.createdClients[0]
            XCTAssertEqual(client.callOrder, ["health", "establishE2eeSession", "sendKeys"])
            XCTAssertEqual(stub.lastSentKey, "ctrl-c")
        }
    }

    @MainActor
    func testDirectTenantRpcsBlockedWhenE2eeHandshakeFails() async {
        let stub = StubGildClientService()
        stub.requireE2ee = true
        stub.establishError = GildClientError.Crypto(detail: "handshake rejected")
        let store = GildAppStore(service: stub, defaults: defaults, secrets: secrets, biometrics: biometrics)
        XCTAssertTrue(store.saveSettings(serverURL: "https://relay.example.com", bearerToken: "tok"))
        store.selectedSessionAddress = "sess-1"
        store.composerText = "must not send"

        await store.loadChat(for: "sess-1")
        await store.sendCurrentMessage()
        await store.sendRawKey("ctrl-c", displayLabel: "Ctrl+C")

        XCTAssertEqual(stub.createdClients.count, 1)
        let client = stub.createdClients[0]
        XCTAssertEqual(client.fetchStateCallCount, 0)
        XCTAssertEqual(client.fetchChatCallCount, 0)
        XCTAssertEqual(client.sendMessageCallCount, 0)
        XCTAssertEqual(client.sendKeysCallCount, 0)
        XCTAssertEqual(store.composerText, "must not send")
        XCTAssertTrue(store.chatTurns.isEmpty)
        XCTAssertNil(secrets.read(key: GildSecretKey.pinnedHostKeys))
        XCTAssertNotNil(store.errorMessage)
    }

    @MainActor
    func testConcurrentTenantRpcsShareSingleFlightReadinessGate() async {
        let stub = StubGildClientService()
        stub.requireE2ee = true
        let healthGate = AsyncGate()
        stub.healthGate = healthGate
        let store = GildAppStore(service: stub, defaults: defaults, secrets: secrets, biometrics: biometrics)
        XCTAssertTrue(store.saveSettings(serverURL: "https://relay.example.com", bearerToken: "tok"))
        store.selectedSessionAddress = "sess-1"
        store.composerText = "concurrent hello"

        let chatTask = Task { await store.loadChat(for: "sess-1") }
        let sendTask = Task { await store.sendCurrentMessage() }
        let keyTask = Task { await store.sendRawKey("enter", displayLabel: "Enter") }

        await healthGate.waitForArrival()
        healthGate.release()

        await chatTask.value
        await sendTask.value
        await keyTask.value

        XCTAssertNil(store.errorMessage)
        XCTAssertEqual(stub.createdClients.count, 1)
        let client = stub.createdClients[0]
        XCTAssertEqual(client.healthCallCount, 1)
        XCTAssertEqual(client.establishCalls.count, 1)
        XCTAssertEqual(Array(client.callOrder.prefix(2)), ["health", "establishE2eeSession"])
        XCTAssertGreaterThanOrEqual(client.fetchChatCallCount, 1)
        XCTAssertEqual(client.sendMessageCallCount, 1)
        XCTAssertEqual(client.sendKeysCallCount, 1)
    }

    @MainActor
    func testPersistedHostPinReusedAndMismatchFailsClosedWithoutHandshake() async throws {
        let unrelatedPinKey = "https://other.example.com:443|core-other"
        try secrets.save(
            PinnedHostKeyStore.encode([unrelatedPinKey: "pub-other"]),
            for: GildSecretKey.pinnedHostKeys
        )

        let stub = StubGildClientService()
        stub.requireE2ee = true
        stub.e2eePubKey = "pub-1"
        let store = GildAppStore(service: stub, defaults: defaults, secrets: secrets, biometrics: biometrics)
        XCTAssertTrue(store.saveSettings(serverURL: "https://relay.example.com", bearerToken: "tok-1"))

        // First-use TOFU persists pin only after handshake succeeds.
        await store.refreshAll()
        XCTAssertNil(store.errorMessage)
        let expectedPinKey = "https://relay.example.com:443|core-test"
        let pinsAfterFirst = try PinnedHostKeyStore.decode(raw: secrets.read(key: GildSecretKey.pinnedHostKeys))
        XCTAssertEqual(pinsAfterFirst[expectedPinKey], "pub-1")
        XCTAssertEqual(pinsAfterFirst[unrelatedPinKey], "pub-other")
        XCTAssertEqual(
            secrets.read(key: GildSecretKey.pinnedHostKeys),
            #"{"https://other.example.com:443|core-other":"pub-other","https://relay.example.com:443|core-test":"pub-1"}"#
        )

        // Token rotation invalidates client while keeping persisted pin; matching key succeeds.
        XCTAssertTrue(store.saveSettings(serverURL: "https://relay.example.com", bearerToken: "tok-2"))
        await store.refreshAll()
        XCTAssertNil(store.errorMessage)
        XCTAssertEqual(stub.createdClients[1].establishCalls.count, 1)
        XCTAssertEqual(stub.createdClients[1].establishCalls[0].pinnedHostPubB64url, "pub-1")

        // Mismatched /api/health key MUST fail closed with zero handshake and zero tenant RPCs.
        stub.e2eePubKey = "pub-rogue"
        XCTAssertTrue(store.saveSettings(serverURL: "https://relay.example.com", bearerToken: "tok-3"))
        store.selectedSessionAddress = "sess-1"
        store.composerText = "secret payload"

        await store.refreshAll()
        await store.loadChat(for: "sess-1")
        await store.sendCurrentMessage()
        await store.sendRawKey("ctrl-c", displayLabel: "Ctrl+C")

        let mismatchClients = Array(stub.createdClients.dropFirst(2))
        XCTAssertEqual(mismatchClients.count, 4)
        for mismatchClient in mismatchClients {
            XCTAssertEqual(mismatchClient.establishCalls.count, 0)
            XCTAssertEqual(mismatchClient.fetchStateCallCount, 0)
            XCTAssertEqual(mismatchClient.fetchDagsCallCount, 0)
            XCTAssertEqual(mismatchClient.fetchChatCallCount, 0)
            XCTAssertEqual(mismatchClient.sendMessageCallCount, 0)
            XCTAssertEqual(mismatchClient.sendKeysCallCount, 0)
        }
        XCTAssertNil(store.health)
        XCTAssertTrue(store.errorMessage?.contains("호스트 공개키가 기존 신뢰 핀과 일치하지 않습니다") ?? false)
        let pinsAfterMismatch = try PinnedHostKeyStore.decode(raw: secrets.read(key: GildSecretKey.pinnedHostKeys))
        XCTAssertEqual(pinsAfterMismatch[expectedPinKey], "pub-1")

        // Explicit re-pairing clears only the requested pin and allows the rotated key.
        let clientsBeforeRepair = stub.createdClients.count
        stub.e2eePubKey = "pub-2"
        XCTAssertTrue(store.clearPinnedHostKey(origin: "https://relay.example.com", coreId: "core-test"))
        let pinsAfterClear = try PinnedHostKeyStore.decode(raw: secrets.read(key: GildSecretKey.pinnedHostKeys))
        XCTAssertNil(pinsAfterClear[expectedPinKey])
        XCTAssertEqual(pinsAfterClear[unrelatedPinKey], "pub-other")

        await store.refreshAll()
        XCTAssertNil(store.errorMessage)
        XCTAssertEqual(stub.createdClients.count, clientsBeforeRepair + 1)
        let repairedClient = try XCTUnwrap(stub.createdClients.last)
        XCTAssertEqual(repairedClient.establishCalls.count, 1)
        XCTAssertEqual(repairedClient.establishCalls[0].pinnedHostPubB64url, "pub-2")
        let pinsAfterRepair = try PinnedHostKeyStore.decode(raw: secrets.read(key: GildSecretKey.pinnedHostKeys))
        XCTAssertEqual(pinsAfterRepair[expectedPinKey], "pub-2")
        XCTAssertEqual(pinsAfterRepair[unrelatedPinKey], "pub-other")
    }

    @MainActor
    func testCorruptPinnedHostKeysAndPinWriteFailureAbortFailClosed() async throws {
        // Corrupt stored pin payload aborts fail-closed without wiping or handshaking.
        try secrets.save("{not-valid-json", for: GildSecretKey.pinnedHostKeys)
        let stub = StubGildClientService()
        stub.requireE2ee = true
        let store = GildAppStore(service: stub, defaults: defaults, secrets: secrets, biometrics: biometrics)
        XCTAssertTrue(store.saveSettings(serverURL: "https://relay.example.com", bearerToken: "tok"))

        await store.refreshAll()
        XCTAssertEqual(stub.createdClients[0].establishCalls.count, 0)
        XCTAssertEqual(stub.createdClients[0].fetchStateCallCount, 0)
        XCTAssertNotNil(store.errorMessage)
        XCTAssertFalse(store.clearPinnedHostKey(origin: "https://relay.example.com", coreId: "core-test"))
        XCTAssertEqual(secrets.read(key: GildSecretKey.pinnedHostKeys), "{not-valid-json")

        // Pin write failure after handshake aborts fail-closed and clears active client for clean retry.
        try secrets.delete(key: GildSecretKey.pinnedHostKeys)
        try secrets.save("existing-secret", for: GildSecretKey.e2eeSecretKey)
        secrets.saveErrorByKey[GildSecretKey.pinnedHostKeys] = KeychainStoreError.unexpectedStatus(
            errSecInteractionNotAllowed,
            operation: "add",
            key: GildSecretKey.pinnedHostKeys
        )
        await store.refreshAll()

        XCTAssertEqual(stub.createdClients.count, 2)
        XCTAssertEqual(stub.createdClients[1].establishCalls.count, 1)
        XCTAssertEqual(stub.createdClients[1].clearE2eeSessionCallCount, 1)
        XCTAssertEqual(stub.createdClients[1].fetchStateCallCount, 0)
        XCTAssertNil(secrets.read(key: GildSecretKey.pinnedHostKeys))
        XCTAssertNotNil(store.errorMessage)

        // Retry after Keychain recovers performs fresh handshake and persists the pin.
        secrets.saveErrorByKey.removeValue(forKey: GildSecretKey.pinnedHostKeys)
        await store.refreshAll()

        XCTAssertNil(store.errorMessage)
        XCTAssertEqual(stub.createdClients.count, 3)
        XCTAssertEqual(stub.createdClients[2].establishCalls.count, 1)
        XCTAssertEqual(stub.createdClients[2].fetchStateCallCount, 1)
        let pins = try PinnedHostKeyStore.decode(raw: secrets.read(key: GildSecretKey.pinnedHostKeys))
        XCTAssertEqual(pins["https://relay.example.com:443|core-test"], "pub")
    }

    // MARK: - Fourth Review Blockers #1-#4

    @MainActor
    func testPinnedHostKeysReadStrictErrorFailsClosedWithoutTofu() async throws {
        let readError = KeychainStoreError.unexpectedStatus(
            errSecInteractionNotAllowed,
            operation: "read",
            key: GildSecretKey.pinnedHostKeys
        )

        // With requireE2ee == true and NO existing pin, Keychain read error must NOT fall back to TOFU.
        let stub = StubGildClientService()
        stub.requireE2ee = true
        let store = GildAppStore(service: stub, defaults: defaults, secrets: secrets, biometrics: biometrics)
        XCTAssertTrue(store.saveSettings(serverURL: "https://relay.example.com", bearerToken: "tok"))
        secrets.readErrorByKey[GildSecretKey.pinnedHostKeys] = readError

        await store.refreshAll()

        XCTAssertEqual(stub.createdClients.count, 1)
        XCTAssertEqual(stub.createdClients[0].establishCalls.count, 0)
        XCTAssertEqual(stub.createdClients[0].fetchStateCallCount, 0)
        XCTAssertNil(store.health)
        XCTAssertTrue(store.errorMessage?.contains("Keychain read 실패") ?? false)

        // clearPinnedHostKey also fails closed on strict read error without wiping existing pins.
        let existingPinKey = "https://relay.example.com:443|core-test"
        try secrets.save(PinnedHostKeyStore.encode([existingPinKey: "pub-1"]), for: GildSecretKey.pinnedHostKeys)
        XCTAssertFalse(store.clearPinnedHostKey(origin: "https://relay.example.com", coreId: "core-test"))

        // With requireE2ee == false, strict read error still fails closed and clears activeClient.
        stub.requireE2ee = false
        await store.refreshAll()

        XCTAssertEqual(stub.createdClients.count, 2)
        XCTAssertEqual(stub.createdClients[1].fetchStateCallCount, 0)
        XCTAssertNil(store.health)
        XCTAssertTrue(store.errorMessage?.contains("Keychain read 실패") ?? false)

        // Once Keychain read recovers, the original pin is intact and downgrade is still blocked.
        secrets.readErrorByKey.removeValue(forKey: GildSecretKey.pinnedHostKeys)
        let pinsAfterRecovery = try PinnedHostKeyStore.decode(raw: secrets.read(key: GildSecretKey.pinnedHostKeys))
        XCTAssertEqual(pinsAfterRecovery[existingPinKey], "pub-1")
    }

    @MainActor
    func testPlaintextDowngradeRejectedOnPinnedOriginAndCorruptStore() async throws {
        // Pinned origin rejecting requireE2ee == false downgrade (even with a different coreId).
        let pinKey = "https://relay.example.com:443|core-original"
        try secrets.save(PinnedHostKeyStore.encode([pinKey: "pub-1"]), for: GildSecretKey.pinnedHostKeys)
        let stub = StubGildClientService()
        stub.requireE2ee = false
        stub.startWithE2eeActive = true
        let store = GildAppStore(service: stub, defaults: defaults, secrets: secrets, biometrics: biometrics)
        XCTAssertTrue(store.saveSettings(serverURL: "https://relay.example.com", bearerToken: "tok"))

        await store.refreshAll()

        XCTAssertEqual(stub.createdClients.count, 1)
        XCTAssertEqual(stub.createdClients[0].clearE2eeSessionCallCount, 1)
        XCTAssertEqual(stub.createdClients[0].establishCalls.count, 0)
        XCTAssertEqual(stub.createdClients[0].fetchStateCallCount, 0)
        XCTAssertNil(store.health)
        XCTAssertEqual(store.errorMessage, "신뢰된 E2EE 호스트의 평문 다운그레이드가 차단되었습니다.")

        // Corrupt pin store also fails closed even when requireE2ee == false.
        stub.startWithE2eeActive = false
        try secrets.save("{corrupt-json", for: GildSecretKey.pinnedHostKeys)
        await store.refreshAll()

        XCTAssertEqual(stub.createdClients.count, 2)
        XCTAssertEqual(stub.createdClients[1].fetchStateCallCount, 0)
        XCTAssertNil(store.health)
        XCTAssertTrue(store.errorMessage?.contains("Keychain 데이터 손상") ?? false)

        // Unpinned origin (and port-prefix neighbor 4430) is still allowed when requireE2ee == false.
        try secrets.save(
            PinnedHostKeyStore.encode([
                "https://other.example.com:443|core-other": "pub-other",
                "https://relay.example.com:4430|core-port": "pub-port",
            ]),
            for: GildSecretKey.pinnedHostKeys
        )
        await store.refreshAll()

        XCTAssertNil(store.errorMessage)
        XCTAssertEqual(stub.createdClients.count, 3)
        XCTAssertEqual(stub.createdClients[2].fetchStateCallCount, 1)
        XCTAssertEqual(store.health?.requireE2ee, false)
    }

    @MainActor
    func testAlreadyActiveClientWithMissingPinFailsClosedWithoutPersistingPin() async throws {
        let stub = StubGildClientService()
        stub.requireE2ee = true
        stub.startWithE2eeActive = true
        let store = GildAppStore(service: stub, defaults: defaults, secrets: secrets, biometrics: biometrics)
        XCTAssertTrue(store.saveSettings(serverURL: "https://relay.example.com", bearerToken: "tok"))

        await store.refreshAll()

        XCTAssertEqual(stub.createdClients.count, 1)
        let badClient = stub.createdClients[0]
        XCTAssertFalse(badClient.isE2eeActive())
        XCTAssertEqual(badClient.clearE2eeSessionCallCount, 1)
        XCTAssertEqual(badClient.establishCalls.count, 0)
        XCTAssertEqual(badClient.fetchStateCallCount, 0)
        XCTAssertNil(secrets.read(key: GildSecretKey.pinnedHostKeys))
        XCTAssertTrue(store.errorMessage?.contains("호스트 공개키가 기존 신뢰 핀과 일치하지 않습니다") ?? false)

        // Subsequent refresh creates a fresh client, completes a verified handshake, and persists the pin.
        stub.startWithE2eeActive = false
        await store.refreshAll()

        XCTAssertNil(store.errorMessage)
        XCTAssertEqual(stub.createdClients.count, 2)
        XCTAssertEqual(stub.createdClients[1].establishCalls.count, 1)
        XCTAssertEqual(stub.createdClients[1].fetchStateCallCount, 1)
        let pins = try PinnedHostKeyStore.decode(raw: secrets.read(key: GildSecretKey.pinnedHostKeys))
        XCTAssertEqual(pins["https://relay.example.com:443|core-test"], "pub")
    }

    @MainActor
    func testMalformedPinKeyAndActiveClientClearOnReadErrorFailClosed() async throws {
        // Malformed pin keys missing |coreId or valid canonical origin must fail decoding.
        XCTAssertThrowsError(try PinnedHostKeyStore.decode(raw: #"{"https://relay.example.com:443":"pub"}"#))
        XCTAssertThrowsError(try PinnedHostKeyStore.decode(raw: #"{"https://relay.example.com:443|":"pub"}"#))
        XCTAssertThrowsError(try PinnedHostKeyStore.decode(raw: #"{"not-an-origin|core-1":"pub"}"#))

        // Corrupt malformed pin store on an initially active client must clear E2EE session for both requireE2ee=false and true.
        for reqE2ee in [false, true] {
            let stub = StubGildClientService()
            stub.requireE2ee = reqE2ee
            stub.startWithE2eeActive = true
            try secrets.save(#"{"https://relay.example.com:443":"pub"}"#, for: GildSecretKey.pinnedHostKeys)
            let store = GildAppStore(service: stub, defaults: defaults, secrets: secrets, biometrics: biometrics)
            XCTAssertTrue(store.saveSettings(serverURL: "https://relay.example.com", bearerToken: "tok"))

            await store.refreshAll()

            XCTAssertEqual(stub.createdClients.count, 1)
            XCTAssertFalse(stub.createdClients[0].isE2eeActive())
            XCTAssertEqual(stub.createdClients[0].clearE2eeSessionCallCount, 1)
            XCTAssertEqual(stub.createdClients[0].fetchStateCallCount, 0)
            XCTAssertNotNil(store.errorMessage)
        }

        // readStrict error on an initially active client must also clear E2EE session.
        let stub = StubGildClientService()
        stub.requireE2ee = true
        stub.startWithE2eeActive = true
        secrets.readErrorByKey[GildSecretKey.pinnedHostKeys] = KeychainStoreError.unexpectedStatus(-25308, operation: "read", key: GildSecretKey.pinnedHostKeys)
        let store = GildAppStore(service: stub, defaults: defaults, secrets: secrets, biometrics: biometrics)
        XCTAssertTrue(store.saveSettings(serverURL: "https://relay.example.com", bearerToken: "tok"))

        await store.refreshAll()

        XCTAssertEqual(stub.createdClients.count, 1)
        XCTAssertFalse(stub.createdClients[0].isE2eeActive())
        XCTAssertEqual(stub.createdClients[0].clearE2eeSessionCallCount, 1)
        XCTAssertEqual(stub.createdClients[0].fetchStateCallCount, 0)

        // IPv6 normalizedOrigin must be idempotent and round-trip through PinnedHostKeyStore.
        let ipv6Origin = GildAppStore.normalizedOrigin(for: "https://[::1]:443")
        XCTAssertEqual(ipv6Origin, "https://[::1]:443")
        XCTAssertEqual(GildAppStore.normalizedOrigin(for: ipv6Origin ?? ""), "https://[::1]:443")
        let ipv6PinKey = PinnedHostKeyStore.pinKey(origin: ipv6Origin ?? "", coreId: "core-v6")
        let ipv6Encoded = try PinnedHostKeyStore.encode([ipv6PinKey: "pub-v6"])
        XCTAssertEqual(try PinnedHostKeyStore.decode(raw: ipv6Encoded), [ipv6PinKey: "pub-v6"])

        // Malformed coreId must be rejected by encoder and before handshake.
        XCTAssertThrowsError(try PinnedHostKeyStore.encode(["https://relay.example.com:443|core 1": "pub"]))
        XCTAssertThrowsError(try PinnedHostKeyStore.encode(["https://relay.example.com:443|core|1": "pub"]))

        // clearPinnedHostKey failure after warming an authenticated client must clear session & readiness.
        secrets.readErrorByKey.removeAll()
        try? secrets.delete(key: GildSecretKey.pinnedHostKeys)
        let warmStub = StubGildClientService()
        warmStub.requireE2ee = true
        let warmStore = GildAppStore(service: warmStub, defaults: defaults, secrets: secrets, biometrics: biometrics)
        XCTAssertTrue(warmStore.saveSettings(serverURL: "https://relay.example.com", bearerToken: "tok"))
        await warmStore.refreshAll()
        XCTAssertEqual(warmStub.createdClients.count, 1)
        XCTAssertTrue(warmStub.createdClients[0].isE2eeActive())

        secrets.readErrorByKey[GildSecretKey.pinnedHostKeys] = KeychainStoreError.unexpectedStatus(-25308, operation: "read", key: GildSecretKey.pinnedHostKeys)
        let genBeforeFailedClear = warmStore.connectionGeneration
        XCTAssertFalse(warmStore.clearPinnedHostKey(origin: "https://relay.example.com", coreId: "core-test"))
        XCTAssertFalse(warmStub.createdClients[0].isE2eeActive())
        XCTAssertEqual(warmStub.createdClients[0].clearE2eeSessionCallCount, 1)
        XCTAssertGreaterThan(warmStore.connectionGeneration, genBeforeFailedClear)

        // normalizedOrigin must reject userinfo, empty/overflowing port, whitespace/control, malformed IPv6, and %.
        XCTAssertNil(GildAppStore.normalizedOrigin(for: "https://user:pass@relay.example.com"))
        XCTAssertNil(GildAppStore.normalizedOrigin(for: "https://@relay.example.com"))
        XCTAssertNil(GildAppStore.normalizedOrigin(for: "https://relay.example.com:"))
        XCTAssertNil(GildAppStore.normalizedOrigin(for: "https://relay.example.com:99999"))
        XCTAssertNil(GildAppStore.normalizedOrigin(for: "https://relay\t"))
        XCTAssertNil(GildAppStore.normalizedOrigin(for: "https://relay:443\n"))
        XCTAssertNil(GildAppStore.normalizedOrigin(for: "https://[abc]:443"))
        XCTAssertNil(GildAppStore.normalizedOrigin(for: "https://[]:443"))
        XCTAssertNil(GildAppStore.normalizedOrigin(for: "https://[::g]:443"))
        XCTAssertNil(GildAppStore.normalizedOrigin(for: "https://a%40b:443"))

        // Grapheme-composed delimiter, combining marks, and variation-selector authority bypass must be rejected.
        XCTAssertNil(GildAppStore.normalizedOrigin(for: "https://a%\u{FE0F}40b:443"))
        XCTAssertFalse(PinnedHostKeyStore.isValidCoreId("core|\u{0301}id"))
        XCTAssertFalse(PinnedHostKeyStore.isValidCoreId("\u{0301}core"))
        XCTAssertFalse(PinnedHostKeyStore.isValidCoreId("\u{093E}core"))
        XCTAssertFalse(PinnedHostKeyStore.isValidCoreId("\u{1F3FB}core"))
        XCTAssertThrowsError(try PinnedHostKeyStore.decode(raw: #"{"https://relay.example.com:443|core|\#( "\u{0301}" )id":"pub"}"#))

        // Equivalent IPv6 spellings must canonicalize to the exact same RFC 5952 origin.
        XCTAssertEqual(
            GildAppStore.normalizedOrigin(for: "https://[2001:0DB8::1]:443"),
            "https://[2001:db8::1]:443"
        )
        XCTAssertEqual(
            GildAppStore.normalizedOrigin(for: "https://[2001:0db8:0000:0000:0000:0000:0000:0001]:443"),
            "https://[2001:db8::1]:443"
        )
        XCTAssertEqual(
            GildAppStore.normalizedOrigin(for: "https://[::c000:201]:443"),
            "https://[::c000:201]:443"
        )
        XCTAssertNil(GildAppStore.normalizedOrigin(for: "https://[00000::1]:443"))
        XCTAssertNil(GildAppStore.normalizedOrigin(for: "https://[::ffff:192.00.2.1]:443"))
        XCTAssertNil(GildAppStore.normalizedOrigin(for: "https://[::ffff:00001.0.2.1]:443"))

        // Non-canonical numeric IPv4 aliases and trailing dots must be rejected; punycode stays ASCII.
        XCTAssertNil(GildAppStore.normalizedOrigin(for: "http://0177.0.0.1:8080"))
        XCTAssertNil(GildAppStore.normalizedOrigin(for: "http://0x7f.0.0.1:8080"))
        XCTAssertNil(GildAppStore.normalizedOrigin(for: "http://0x7f000001:8080"))
        XCTAssertNil(GildAppStore.normalizedOrigin(for: "http://2130706433:8080"))
        XCTAssertNil(GildAppStore.normalizedOrigin(for: "http://127.1:8080"))
        XCTAssertNil(GildAppStore.normalizedOrigin(for: "http://127.0.1:8080"))
        XCTAssertNil(GildAppStore.normalizedOrigin(for: "http://127.00.0.1:8080"))
        XCTAssertNil(GildAppStore.normalizedOrigin(for: "http://127.0.0.1.:8080"))
        XCTAssertEqual(GildAppStore.normalizedOrigin(for: "http://127.0.0.1:8080"), "http://127.0.0.1:8080")
        XCTAssertEqual(
            GildAppStore.normalizedOrigin(for: "https://XN--BCHER-KVA.EXAMPLE:443"),
            "https://xn--bcher-kva.example:443"
        )
        // Unanchored :// in path must be rejected; explicit port on digit-leading TLD must be preserved.
        XCTAssertNil(GildAppStore.normalizedOrigin(for: "https:/alpha.example/https://beta.example"))
        XCTAssertEqual(GildAppStore.normalizedOrigin(for: "https://relay.1abc:8443/"), "https://relay.1abc:8443")
        XCTAssertEqual(GildAppStore.normalizedOrigin(for: "https://relay.1abc/"), "https://relay.1abc:443")
        // Padded URL must be rejected directly by saveSettings without pre-trimming.
        XCTAssertFalse(warmStore.saveSettings(serverURL: "https://relay.example.com\t", bearerToken: "tok"))

        // Raw coreId with leading/trailing whitespace must be rejected before handshake.
        secrets.readErrorByKey.removeAll()
        try? secrets.delete(key: GildSecretKey.pinnedHostKeys)
        let badCoreStub = StubGildClientService()
        badCoreStub.requireE2ee = true
        badCoreStub.coreId = " core-1\t"
        let badCoreStore = GildAppStore(service: badCoreStub, defaults: defaults, secrets: secrets, biometrics: biometrics)
        XCTAssertTrue(badCoreStore.saveSettings(serverURL: "https://relay.example.com", bearerToken: "tok"))
        await badCoreStore.refreshAll()
        XCTAssertEqual(badCoreStub.createdClients.count, 1)
        XCTAssertEqual(badCoreStub.createdClients[0].establishCalls.count, 0)
        XCTAssertNil(secrets.read(key: GildSecretKey.pinnedHostKeys))
    }

    @MainActor
    func testCancelledReadinessFastPathAndRefreshDagsErrorPropagation() async {
        let stub = StubGildClientService()
        stub.dagRuns = [makeRun(key: "run-1", name: "Run One", nodeIds: ["n1"])]
        let store = GildAppStore(service: stub, defaults: defaults, secrets: secrets, biometrics: biometrics)
        XCTAssertTrue(store.saveSettings(serverURL: "https://relay.example.com", bearerToken: "tok"))

        // Warm up readiness fast path.
        await store.refreshAll()
        let client = stub.createdClients[0]
        XCTAssertEqual(client.healthCallCount, 1)
        XCTAssertEqual(client.fetchStateCallCount, 1)
        XCTAssertEqual(client.fetchDagsCallCount, 1)

        // Cancelled task hitting readiness fast path must bail out before making any RPC.
        let cancelledRefresh = Task { @MainActor in
            withUnsafeCurrentTask { $0?.cancel() }
            await store.refreshAll()
        }
        await cancelledRefresh.value
        XCTAssertEqual(client.fetchStateCallCount, 1)
        XCTAssertEqual(client.fetchDagsCallCount, 1)
        XCTAssertNil(store.errorMessage)
        XCTAssertFalse(store.isRefreshing)

        // Generation change during fetchState must skip fetchDags on the abandoned client.
        let stateGate = AsyncGate()
        stub.stateGate = stateGate
        let switchingRefresh = Task { await store.refreshAll() }
        await stateGate.waitForArrival()
        XCTAssertTrue(store.saveSettings(serverURL: "https://other.example.com", bearerToken: "tok-2"))
        stateGate.release()
        await switchingRefresh.value
        stub.stateGate = nil
        XCTAssertEqual(client.fetchDagsCallCount, 1)

        // Switch back and verify fetchDags errors: E2eeRequired clears readiness & surfaces error.
        XCTAssertTrue(store.saveSettings(serverURL: "https://relay.example.com", bearerToken: "tok"))
        await store.refreshAll()
        let activeClient = stub.createdClients[1]
        XCTAssertEqual(activeClient.healthCallCount, 1)
        XCTAssertEqual(store.dagRuns.count, 1)

        // CancellationError from fetchDags is NOT swallowed into empty dagRuns.
        stub.fetchDagsError = CancellationError()
        await store.refreshAll()
        XCTAssertNil(store.errorMessage)
        XCTAssertEqual(store.dagRuns.count, 1)

        // E2eeRequired from fetchDags clears readyConnectionGeneration and surfaces the error.
        stub.fetchDagsError = GildClientError.E2eeRequired(detail: "session expired")
        await store.refreshAll()
        XCTAssertTrue(store.errorMessage?.contains("E2EE v2 연결 필요") ?? false)
        XCTAssertEqual(activeClient.healthCallCount, 1)

        // Next refresh re-runs health/readiness check instead of reusing stale readyConnectionGeneration.
        stub.fetchDagsError = nil
        await store.refreshAll()
        XCTAssertNil(store.errorMessage)
        XCTAssertEqual(activeClient.healthCallCount, 2)

        // Non-E2EE fetchDags failure still degrades cleanly to empty DAG list.
        stub.fetchDagsError = GildClientError.HttpStatus(status: 404, detail: "not found")
        await store.refreshAll()
        XCTAssertNil(store.errorMessage)
        XCTAssertTrue(store.dagRuns.isEmpty)
    }

    // MARK: - Fixtures

    private func decodeCredential(_ raw: String?) -> OriginBoundBearerCredential? {
        guard let raw, let data = raw.data(using: .utf8) else { return nil }
        return try? JSONDecoder().decode(OriginBoundBearerCredential.self, from: data)
    }

    private func makeSession(
        address: String,
        workspace: String,
        status: String,
        isPinned: Bool = false
    ) -> GildSession {
        GildSession(
            address: address,
            machine: "node-a",
            name: address,
            workspace: workspace,
            tabLabel: address,
            displayName: address,
            sessionTitle: address,
            title: address,
            cwd: "/workspace/repo",
            provider: "agy",
            status: status,
            parent: nil,
            isAgent: true,
            isSubAgent: false,
            isDirectBot: false,
            isPinned: isPinned,
            fgPid: 100,
            createdMs: 1_000
        )
    }

    private static func makeTurn(role: String = "assistant", text: String) -> GildChatTurn {
        GildChatTurn(
            role: role,
            text: text,
            at: "12:00",
            model: "test",
            workSummary: "",
            source: "direct",
            sender: "",
            external: false,
            provisional: false
        )
    }

    @MainActor
    private func waitUntil(timeoutSeconds: TimeInterval = 5.0, _ condition: () -> Bool) async {
        let deadline = Date().addingTimeInterval(timeoutSeconds)
        while !condition(), Date() < deadline {
            try? await Task.sleep(nanoseconds: 10_000_000)
        }
        XCTAssertTrue(condition(), "Timed out waiting for condition")
    }

    private func makeRun(key: String, name: String, nodeIds: [String]) -> GildDagRun {
        let nodes = nodeIds.enumerated().map { idx, id in
            GildDagNode(
                id: id,
                label: "Node \(id)",
                status: idx == 0 ? "completed" : "running",
                wave: UInt32(idx + 1),
                route: "worker",
                model: "test-model",
                mode: "agent",
                deps: idx == 0 ? [] : [nodeIds[idx - 1]],
                elapsedSec: 1.5,
                error: "",
                preview: "ok"
            )
        }
        return GildDagRun(
            key: key,
            name: name,
            kind: "dag",
            phase: "execute",
            status: "running",
            total: UInt32(nodes.count),
            runningCount: 1,
            completedCount: 1,
            failedCount: 0,
            pendingCount: 0,
            updatedAt: "2027-01-02T00:00:00Z",
            nodes: nodes
        )
    }
}

private final class AsyncGate: @unchecked Sendable {
    private let condition = NSCondition()
    private var hasArrived = false
    private var isReleased = false
    private var arrivalWaiters: [CheckedContinuation<Void, Never>] = []

    func arriveAndWait(timeout: TimeInterval = 5.0) {
        condition.lock()
        hasArrived = true
        let waiters = arrivalWaiters
        arrivalWaiters.removeAll()
        condition.unlock()

        for waiter in waiters {
            waiter.resume()
        }

        let deadline = Date().addingTimeInterval(timeout)
        condition.lock()
        while !isReleased, Date() < deadline {
            condition.wait(until: deadline)
        }
        condition.unlock()
    }

    func waitForArrival() async {
        await withCheckedContinuation { continuation in
            condition.lock()
            if hasArrived {
                condition.unlock()
                continuation.resume()
            } else {
                arrivalWaiters.append(continuation)
                condition.unlock()
            }
        }
    }

    func release() {
        condition.lock()
        isReleased = true
        condition.broadcast()
        condition.unlock()
    }
}

private final class StubBiometricAuthenticator: BiometricAuthenticating, @unchecked Sendable {
    private let lock = NSLock()
    var result: Result<Bool, Error> = .success(true)

    func authenticate(reason: String) async throws -> Bool {
        try lock.withLock {
            try result.get()
        }
    }
}

private final class InMemorySecretStore: SecretStoring, @unchecked Sendable {
    private let lock = NSLock()
    private var storage: [String: String] = [:]
    var readErrorByKey: [String: Error] = [:]
    var saveError: Error?
    var saveErrorByKey: [String: Error] = [:]
    var deleteError: Error?

    func read(key: String) -> String? {
        try? readStrict(key: key)
    }

    func readStrict(key: String) throws -> String? {
        try lock.withLock {
            if let readError = readErrorByKey[key] {
                throw readError
            }
            return storage[key]
        }
    }

    func save(_ value: String, for key: String) throws {
        try lock.withLock {
            if let saveError = saveErrorByKey[key] ?? saveError {
                throw saveError
            }
            if value.isEmpty {
                storage.removeValue(forKey: key)
            } else {
                storage[key] = value
            }
        }
    }

    func delete(key: String) throws {
        try lock.withLock {
            if let deleteError {
                throw deleteError
            }
            storage.removeValue(forKey: key)
        }
    }
}

private struct EstablishCall: Equatable {
    let clientSecretB64url: String
    let deviceId: String
    let hostCoreId: String
    let pinnedHostPubB64url: String
}

private final class StubGildClientSession: GildClientSessionProtocol, @unchecked Sendable {
    private let lock = NSLock()
    private unowned let owner: StubGildClientService
    let baseURL: String
    let bearerToken: String?

    private(set) var e2eeActive: Bool
    private(set) var callOrder: [String] = []
    private(set) var establishCalls: [EstablishCall] = []
    private(set) var clearE2eeSessionCallCount = 0
    private(set) var healthCallCount = 0
    private(set) var fetchStateCallCount = 0
    private(set) var fetchDagsCallCount = 0
    private(set) var fetchChatCallCount = 0
    private(set) var sendMessageCallCount = 0
    private(set) var sendKeysCallCount = 0

    init(owner: StubGildClientService, baseURL: String, bearerToken: String?, e2eeActive: Bool = false) {
        self.owner = owner
        self.baseURL = baseURL
        self.bearerToken = bearerToken
        self.e2eeActive = e2eeActive
    }

    func health() throws -> GildHealth {
        lock.withLock {
            healthCallCount += 1
            callOrder.append("health")
        }
        return owner.makeHealth()
    }

    func establishE2eeSession(
        clientSecretB64url: String,
        deviceId: String,
        hostCoreId: String,
        pinnedHostPubB64url: String
    ) throws -> String {
        let error = lock.withLock { () -> Error? in
            callOrder.append("establishE2eeSession")
            establishCalls.append(
                EstablishCall(
                    clientSecretB64url: clientSecretB64url,
                    deviceId: deviceId,
                    hostCoreId: hostCoreId,
                    pinnedHostPubB64url: pinnedHostPubB64url
                )
            )
            return owner.establishError
        }
        if let error {
            throw error
        }
        lock.withLock {
            e2eeActive = true
        }
        return "1234-5678"
    }

    func isE2eeActive() -> Bool {
        lock.withLock { e2eeActive }
    }

    func clearE2eeSession() {
        lock.withLock {
            clearE2eeSessionCallCount += 1
            callOrder.append("clearE2eeSession")
            e2eeActive = false
        }
    }

    func fetchState() throws -> GildStateSnapshot {
        lock.withLock {
            fetchStateCallCount += 1
            callOrder.append("fetchState")
        }
        return try owner.fetchState()
    }

    func fetchChat(sessionId: String, limit: UInt32) throws -> [GildChatTurn] {
        lock.withLock {
            fetchChatCallCount += 1
            callOrder.append("fetchChat")
        }
        return try owner.fetchChat(sessionId: sessionId, limit: limit)
    }

    func sendMessage(sessionId: String, text: String) throws -> Bool {
        lock.withLock {
            sendMessageCallCount += 1
            callOrder.append("sendMessage")
        }
        return try owner.sendMessage(sessionId: sessionId, text: text)
    }

    func sendKeys(sessionId: String, keys: String) throws -> Bool {
        lock.withLock {
            sendKeysCallCount += 1
            callOrder.append("sendKeys")
        }
        return try owner.sendKeys(sessionId: sessionId, keys: keys)
    }

    func fetchDags() throws -> [GildDagRun] {
        lock.withLock {
            fetchDagsCallCount += 1
            callOrder.append("fetchDags")
        }
        if let error = owner.fetchDagsError {
            throw error
        }
        return owner.dagRuns
    }
}

private final class StubGildClientService: GildClientServiceProtocol, @unchecked Sendable {
    private let lock = NSLock()
    var createdClients: [StubGildClientSession] = []
    var requireE2ee = false
    var startWithE2eeActive = false
    var e2eePubKey = "pub"
    var establishError: Error?
    var fetchDagsError: Error?
    var dagRuns: [GildDagRun] = []
    var configuredSessions: [GildSession] = []
    var chatResponses: [String: [GildChatTurn]] = [:]
    var chatHandler: ((String, Int) -> [GildChatTurn])?
    private var chatCallCounts: [String: Int] = [:]
    var healthGate: AsyncGate?
    var stateGate: AsyncGate?
    var sendMessageGate: AsyncGate?
    var sendKeysGate: AsyncGate?
    var lastSentSession: String?
    var lastSentMessage: String?
    var lastSentKey: String?

    func resetChatCallCounts() {
        lock.withLock { chatCallCounts.removeAll() }
    }

    var coreId: String = "core-test"

    func makeClient(baseURL: String, bearerToken: String?) throws -> any GildClientSessionProtocol {
        lock.withLock {
            let session = StubGildClientSession(
                owner: self,
                baseURL: baseURL,
                bearerToken: bearerToken,
                e2eeActive: startWithE2eeActive
            )
            createdClients.append(session)
            return session
        }
    }

    fileprivate func makeHealth() -> GildHealth {
        let gate = lock.withLock { healthGate }
        gate?.arriveAndWait()
        return lock.withLock {
            GildHealth(
                ok: true,
                version: "2.0.0",
                coreId: coreId,
                e2eeSupported: true,
                e2eeVersion: "v2",
                e2eeSafetyCode: "1234-5678",
                e2eePubKey: e2eePubKey,
                hcConnected: true,
                hostConnected: true,
                directBotDetected: true,
                requireE2ee: requireE2ee,
                capabilities: ["chat", "dags"]
            )
        }
    }

    fileprivate func fetchState() throws -> GildStateSnapshot {
        let gate = lock.withLock { stateGate }
        gate?.arriveAndWait()
        let sessions: [GildSession] = lock.withLock {
            if !configuredSessions.isEmpty {
                return configuredSessions
            }
            return [
                GildSession(
                    address: "sess-1",
                    machine: "node-a",
                    name: "Main",
                    workspace: "Gild",
                    tabLabel: "Main",
                    displayName: "Main Session",
                    sessionTitle: "Main Session",
                    title: "Main Session",
                    cwd: "/repo",
                    provider: "agy",
                    status: "working",
                    parent: nil,
                    isAgent: true,
                    isSubAgent: false,
                    isDirectBot: false,
                    isPinned: true,
                    fgPid: 42,
                    createdMs: 1_000
                ),
            ]
        }
        return GildStateSnapshot(
            version: "2.0.0",
            coreId: "core-test",
            e2eeVersion: "v2",
            hcConnected: true,
            hostConnected: true,
            ts: 1_000,
            sessions: sessions,
            rootAgents: sessions,
            blocked: [],
            spaces: []
        )
    }

    fileprivate func fetchChat(sessionId: String, limit: UInt32) throws -> [GildChatTurn] {
        let (handler, callIndex, preset) = lock.withLock { () -> (((String, Int) -> [GildChatTurn])?, Int, [GildChatTurn]?) in
            let next = (chatCallCounts[sessionId] ?? 0) + 1
            chatCallCounts[sessionId] = next
            return (chatHandler, next, chatResponses[sessionId])
        }
        if let handler {
            return handler(sessionId, callIndex)
        }
        if let preset {
            return preset
        }
        return [
            GildChatTurn(
                role: "user",
                text: "Hello",
                at: "12:00",
                model: "",
                workSummary: "",
                source: "direct",
                sender: "",
                external: false,
                provisional: false
            ),
            GildChatTurn(
                role: "assistant",
                text: "Hi there",
                at: "12:01",
                model: "test",
                workSummary: "",
                source: "direct",
                sender: "",
                external: false,
                provisional: false
            ),
        ]
    }

    fileprivate func sendMessage(sessionId: String, text: String) throws -> Bool {
        let gate = lock.withLock {
            lastSentSession = sessionId
            lastSentMessage = text
            return sendMessageGate
        }
        gate?.arriveAndWait()
        return true
    }

    fileprivate func sendKeys(sessionId: String, keys: String) throws -> Bool {
        let gate = lock.withLock {
            lastSentSession = sessionId
            lastSentKey = keys
            return sendKeysGate
        }
        gate?.arriveAndWait()
        return true
    }

    func groupSessionsBySpace(_ sessions: [GildSession]) -> [GildSpaceGroup] {
        [
            GildSpaceGroup(
                space: "Gild",
                monogram: "GI",
                totalCount: UInt32(sessions.count),
                workingCount: UInt32(sessions.count),
                blockedCount: 0,
                sessions: sessions
            ),
        ]
    }

    func generateE2eeKeypair() throws -> GildKeypair {
        GildKeypair(
            suite: "gild-e2ee-v2",
            publicKeyB64url: "stub-pub",
            secretKeyB64url: "stub-secret",
            safetyCode: "0000-1111"
        )
    }

    func parseDirectBotUri(_ uri: String) -> String? {
        uri.hasPrefix("dori://") ? String(uri.dropFirst("dori://".count)) : nil
    }
}
