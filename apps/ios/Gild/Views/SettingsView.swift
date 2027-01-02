import SwiftUI

struct SettingsView: View {
    @Bindable var store: GildAppStore
    @State private var draftServerURL: String = ""
    @State private var draftBearerToken: String = ""
    @State private var clearStoredToken: Bool = false
    @State private var hasLoadedDraft: Bool = false
    @State private var revealedSecretKey: String?

    var body: some View {
        Form {
            connectionSection
            e2eeSection
            securitySection
            if let health = store.health {
                diagnosticsSection(health)
            }
            if let notice = store.statusNotice {
                Section {
                    Label(notice, systemImage: "checkmark.circle.fill")
                        .font(.footnote)
                        .foregroundStyle(GildTheme.emerald)
                }
            }
            if let error = store.errorMessage {
                Section {
                    Label(error, systemImage: "exclamationmark.triangle.fill")
                        .font(.footnote)
                        .foregroundStyle(GildTheme.danger)
                }
            }
        }
        .navigationTitle("설정")
        .onAppear {
            if !hasLoadedDraft {
                draftServerURL = store.serverURL
                draftBearerToken = ""
                clearStoredToken = false
                hasLoadedDraft = true
            }
        }
    }

    private var connectionSection: some View {
        let originChanged = store.serverOriginChanged(for: draftServerURL)
        let hasNewToken = !draftBearerToken.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty

        return Section {
            VStack(alignment: .leading, spacing: 6) {
                Text("서버 URL")
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(.secondary)
                TextField("https://relay.example.com", text: $draftServerURL)
                    .textInputAutocapitalization(.never)
                    .keyboardType(.URL)
                    .autocorrectionDisabled()
                    .font(.body.monospaced())
            }

            VStack(alignment: .leading, spacing: 6) {
                Text("Bearer 토큰 (선택 · Keychain 저장)")
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(.secondary)
                SecureField(
                    store.hasStoredBearerToken && !originChanged
                        ? "새 토큰 입력 (비워두면 기존 토큰 유지)"
                        : "토큰 입력",
                    text: $draftBearerToken
                )
                .textInputAutocapitalization(.never)
                .autocorrectionDisabled()
                .font(.body.monospaced())
                .onChange(of: draftBearerToken) { _, newValue in
                    if !newValue.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                        clearStoredToken = false
                    }
                }
                if store.hasStoredBearerToken && originChanged && !hasNewToken {
                    Text("서버 origin이 변경되어 저장 시 기존 토큰이 삭제됩니다.")
                        .font(.caption2)
                        .foregroundStyle(GildTheme.warning)
                } else if store.hasStoredBearerToken && !hasNewToken {
                    Toggle("저장 시 기존 토큰 삭제", isOn: $clearStoredToken)
                        .font(.caption)
                }
            }

            HStack {
                Button("저장") {
                    commitDraftSettings()
                }
                .buttonStyle(.borderedProminent)
                .tint(GildTheme.emerald)

                Spacer()

                Button("연결 테스트") {
                    if commitDraftSettings(), store.isConfigured {
                        Task { await store.refreshAll() }
                    }
                }
                .buttonStyle(.bordered)
                .disabled(
                    draftServerURL.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
                        || store.isRefreshing
                )
            }
        } header: {
            Text("연결")
        } footer: {
            Text("서버 URL은 UserDefaults에, Bearer 토큰은 iOS Keychain에 저장되며 저장 버튼을 눌러야 적용됩니다.")
        }
    }

    @discardableResult
    private func commitDraftSettings() -> Bool {
        let saved = store.saveSettings(
            serverURL: draftServerURL,
            bearerToken: draftBearerToken,
            clearBearerToken: clearStoredToken
        )
        if saved {
            draftServerURL = store.serverURL
            draftBearerToken = ""
            clearStoredToken = false
        }
        return saved
    }

    private var e2eeSection: some View {
        Section {
            if let summary = store.e2eeSummary {
                VStack(alignment: .leading, spacing: 8) {
                    LabeledContent("Suite", value: summary.suite)
                        .font(.caption.monospaced())
                    LabeledContent("Safety Code", value: summary.safetyCode)
                        .font(.caption.monospaced())
                    VStack(alignment: .leading, spacing: 3) {
                        Text("공개키 (X25519 base64url)")
                            .font(.caption2)
                            .foregroundStyle(.secondary)
                        Text(summary.publicKeyB64url)
                            .font(.caption2.monospaced())
                            .textSelection(.enabled)
                    }
                    if summary.hasSecretKey {
                        if let secret = revealedSecretKey {
                            VStack(alignment: .leading, spacing: 3) {
                                Text("비밀키 (Keychain)")
                                    .font(.caption2)
                                    .foregroundStyle(GildTheme.warning)
                                Text(secret)
                                    .font(.caption2.monospaced())
                                    .textSelection(.enabled)
                            }
                            Button("비밀키 숨기기") {
                                revealedSecretKey = nil
                            }
                            .font(.caption)
                        } else {
                            Button("비밀키 확인") {
                                Task {
                                    revealedSecretKey = await store.revealE2eeSecretKeyIfAuthorized()
                                }
                            }
                            .font(.caption)
                        }
                    }
                }
            } else {
                Text("아직 생성된 E2EE v2 키페어가 없습니다.")
                    .font(.footnote)
                    .foregroundStyle(.secondary)
            }

            Button {
                revealedSecretKey = nil
                store.generateE2eeKeypair()
            } label: {
                Label("새 E2EE v2 키페어 생성", systemImage: "key.horizontal.fill")
            }
        } header: {
            Text("E2EE v2 (gild-crypto)")
        } footer: {
            Text("비밀키는 iOS Keychain에만 저장되며 UserDefaults나 로그에 기록되지 않습니다.")
        }
    }

    private var securitySection: some View {
        Section {
            Toggle(isOn: Binding(
                get: { store.hotlBiometricEnabled },
                set: { newValue in
                    if newValue {
                        revealedSecretKey = nil
                    }
                    Task { await store.setHotlBiometricEnabled(newValue) }
                }
            )) {
                VStack(alignment: .leading, spacing: 2) {
                    Text("HotL 생체 인증 (Face ID / Touch ID)")
                    Text("민감 승인 및 비밀키 확인 시 생체 인증 요구")
                        .font(.caption)
                        .foregroundStyle(.secondary)
                }
            }

            Button {
                Task {
                    _ = await store.authenticateBiometric(reason: "Gild 생체 인증을 테스트합니다.")
                }
            } label: {
                Label("생체 인증 테스트", systemImage: "faceid")
            }

            if let status = store.lastBiometricStatus {
                Text(status)
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }
        } header: {
            Text("보안")
        }
    }

    private func diagnosticsSection(_ health: GildHealth) -> some View {
        Section("서버 진단") {
            LabeledContent("상태", value: health.ok ? "정상" : "이상")
            if !health.version.isEmpty { LabeledContent("버전", value: health.version) }
            if !health.coreId.isEmpty {
                LabeledContent("Core ID") {
                    Text(health.coreId).font(.caption.monospaced())
                }
            }
            LabeledContent("Host 연결", value: health.hostConnected ? "연결됨" : "끊김")
            LabeledContent("hc 연결", value: health.hcConnected ? "연결됨" : "끊김")
            LabeledContent("E2EE 필수", value: health.requireE2ee ? "예" : "아니오")
        }
    }
}
