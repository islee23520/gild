package dev.gild.app.ui.screens

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.ContentCopy
import androidx.compose.material.icons.rounded.Fingerprint
import androidx.compose.material.icons.rounded.Key
import androidx.compose.material.icons.rounded.Visibility
import androidx.compose.material.icons.rounded.VisibilityOff
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.Surface
import androidx.compose.material3.Switch
import androidx.compose.material3.SwitchDefaults
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import dev.gild.app.data.BiometricAuthenticator
import dev.gild.app.data.UnavailableBiometricAuthenticator
import dev.gild.app.data.extractServerOrigin
import dev.gild.app.ui.components.StatusBadge
import dev.gild.app.ui.state.GildUiState
import dev.gild.app.ui.theme.GildTheme

@Composable
fun SettingsScreen(
    state: GildUiState,
    onSaveServer: (url: String, token: String, keepExistingTokenIfBlank: Boolean) -> Unit,
    onGenerateKeypair: () -> Unit,
    onRevealE2eeSecretKey: () -> Unit,
    onHideE2eeSecretKey: () -> Unit,
    onToggleBiometricHotl: (Boolean) -> Unit,
    onDirectBotUriChange: (String) -> Unit,
    onParseDirectBotUri: () -> Unit,
    modifier: Modifier = Modifier,
    biometricAuthenticator: BiometricAuthenticator = UnavailableBiometricAuthenticator,
) {
    val colors = GildTheme.colors
    val lifecycleOwner = LocalLifecycleOwner.current
    val clipboard = LocalClipboardManager.current

    var serverUrl by rememberSaveable(state.settings.serverUrl) {
        mutableStateOf(state.settings.serverUrl)
    }
    // Never store plaintext secrets in saved-instance-state bundles.
    var bearerDraft by remember { mutableStateOf("") }
    var showToken by remember { mutableStateOf(false) }

    LaunchedEffect(state.settings.serverUrl, state.settings.bearerToken) {
        bearerDraft = ""
        showToken = false
    }

    val sameOriginAsSaved = remember(serverUrl, state.settings.serverUrl) {
        val savedOrigin = extractServerOrigin(state.settings.serverUrl)
        val draftOrigin = extractServerOrigin(serverUrl)
        savedOrigin != null && savedOrigin == draftOrigin
    }

    var biometricAvailable by remember(biometricAuthenticator) {
        mutableStateOf(biometricAuthenticator.canAuthenticate())
    }
    var biometricStatusLabel by remember(biometricAuthenticator) {
        mutableStateOf(biometricAuthenticator.statusLabel())
    }

    DisposableEffect(lifecycleOwner, biometricAuthenticator) {
        val observer = LifecycleEventObserver { _, event ->
            if (event == Lifecycle.Event.ON_RESUME) {
                biometricAvailable = biometricAuthenticator.canAuthenticate()
                biometricStatusLabel = biometricAuthenticator.statusLabel()
            }
        }
        lifecycleOwner.lifecycle.addObserver(observer)
        onDispose { lifecycleOwner.lifecycle.removeObserver(observer) }
    }

    LazyColumn(
        modifier = modifier
            .fillMaxSize()
            .background(colors.bg),
        contentPadding = PaddingValues(14.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        item(key = "server-card") {
            SettingsCard(title = "서버 연결") {
                OutlinedTextField(
                    value = serverUrl,
                    onValueChange = { serverUrl = it },
                    modifier = Modifier.fillMaxWidth(),
                    singleLine = true,
                    label = { Text("Server URL") },
                    placeholder = { Text("https://relay.example.com") },
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Uri),
                    colors = fieldColors(),
                    shape = RoundedCornerShape(10.dp),
                )
                OutlinedTextField(
                    value = bearerDraft,
                    onValueChange = { bearerDraft = it },
                    modifier = Modifier.fillMaxWidth(),
                    singleLine = true,
                    label = { Text("Bearer Token (선택)") },
                    placeholder = {
                        Text(
                            if (sameOriginAsSaved && state.settings.bearerToken.isNotBlank()) {
                                "저장된 토큰 유지 (변경 시 입력)"
                            } else {
                                "새 서버용 Bearer Token"
                            },
                        )
                    },
                    visualTransformation = if (showToken) {
                        VisualTransformation.None
                    } else {
                        PasswordVisualTransformation()
                    },
                    trailingIcon = {
                        IconButton(onClick = { showToken = !showToken }) {
                            Icon(
                                imageVector = if (showToken) {
                                    Icons.Rounded.VisibilityOff
                                } else {
                                    Icons.Rounded.Visibility
                                },
                                contentDescription = "토큰 표시 전환",
                                tint = colors.muted,
                            )
                        }
                    },
                    colors = fieldColors(),
                    shape = RoundedCornerShape(10.dp),
                )
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(10.dp),
                ) {
                    Button(
                        onClick = { onSaveServer(serverUrl, bearerDraft, sameOriginAsSaved) },
                        enabled = !state.isLoading && serverUrl.isNotBlank(),
                        colors = ButtonDefaults.buttonColors(
                            containerColor = colors.accentSolid,
                            contentColor = colors.accentFg,
                        ),
                    ) {
                        Text(if (state.isLoading) "연결 중..." else "저장 및 연결")
                    }
                    if (sameOriginAsSaved && state.settings.bearerToken.isNotBlank()) {
                        TextButton(
                            onClick = {
                                bearerDraft = ""
                                onSaveServer(serverUrl, "", false)
                            },
                            enabled = !state.isLoading,
                        ) {
                            Text("토큰 삭제", color = colors.muted)
                        }
                    }
                    state.health?.let { health ->
                        StatusBadge(status = if (health.ok) "online" else "error")
                    }
                }
                state.health?.let { health ->
                    Surface(
                        modifier = Modifier.fillMaxWidth(),
                        shape = RoundedCornerShape(8.dp),
                        color = colors.bg,
                        border = BorderStroke(1.dp, colors.border),
                    ) {
                        Column(
                            modifier = Modifier.padding(10.dp),
                            verticalArrangement = Arrangement.spacedBy(4.dp),
                        ) {
                            Text(
                                text = "Version: ${health.version.ifBlank { "-" }}  ·  E2EE: ${health.e2eeVersion.ifBlank { "-" }}",
                                style = MaterialTheme.typography.labelSmall,
                                color = colors.muted,
                            )
                            Text(
                                text = "Host: ${if (health.hostConnected) "connected" else "disconnected"}  ·  DirectBot: ${if (health.directBotDetected) "detected" else "none"}",
                                style = MaterialTheme.typography.labelSmall,
                                color = colors.dim,
                            )
                        }
                    }
                }
            }
        }

        item(key = "e2ee-card") {
            SettingsCard(title = "E2EE v2 키쌍") {
                val kp = state.settings.e2eeKeypair
                if (kp != null) {
                    Surface(
                        modifier = Modifier.fillMaxWidth(),
                        shape = RoundedCornerShape(8.dp),
                        color = colors.bg,
                        border = BorderStroke(1.dp, colors.borderStrong),
                    ) {
                        Column(
                            modifier = Modifier.padding(12.dp),
                            verticalArrangement = Arrangement.spacedBy(6.dp),
                        ) {
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                Text(
                                    text = kp.suite,
                                    style = MaterialTheme.typography.labelSmall,
                                    color = colors.accentSoftFg,
                                    modifier = Modifier.weight(1f),
                                )
                                Text(
                                    text = kp.safetyCode,
                                    style = MaterialTheme.typography.labelSmall,
                                    color = colors.fg,
                                )
                            }
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                Text(
                                    text = "Public: ${kp.publicKeyB64url.take(24)}...",
                                    style = MaterialTheme.typography.bodySmall.copy(fontFamily = FontFamily.Monospace),
                                    color = colors.muted,
                                    modifier = Modifier.weight(1f),
                                )
                                IconButton(
                                    onClick = { clipboard.setText(AnnotatedString(kp.publicKeyB64url)) },
                                ) {
                                    Icon(
                                        imageVector = Icons.Rounded.ContentCopy,
                                        contentDescription = "공개키 복사",
                                        tint = colors.muted,
                                        modifier = Modifier.size(18.dp),
                                    )
                                }
                            }
                            if (state.isE2eeSecretKeyRevealed) {
                                Text(
                                    text = "Secret: ${kp.secretKeyB64url}",
                                    style = MaterialTheme.typography.bodySmall.copy(fontFamily = FontFamily.Monospace),
                                    color = colors.fg,
                                )
                            }
                            Text(
                                text = "비밀키는 Android Keystore AES-256-GCM으로 봉인 저장되며 생체인증 후에만 표시됩니다.",
                                style = MaterialTheme.typography.bodySmall,
                                color = colors.dim,
                            )
                            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                OutlinedButton(
                                    onClick = if (state.isE2eeSecretKeyRevealed) {
                                        onHideE2eeSecretKey
                                    } else {
                                        onRevealE2eeSecretKey
                                    },
                                    border = BorderStroke(1.dp, colors.borderStrong),
                                ) {
                                    Icon(
                                        imageVector = if (state.isE2eeSecretKeyRevealed) {
                                            Icons.Rounded.VisibilityOff
                                        } else {
                                            Icons.Rounded.Fingerprint
                                        },
                                        contentDescription = null,
                                        tint = colors.muted,
                                        modifier = Modifier.size(16.dp),
                                    )
                                    Spacer(Modifier.width(6.dp))
                                    Text(
                                        text = if (state.isE2eeSecretKeyRevealed) "비밀키 숨기기" else "비밀키 보기",
                                        color = colors.fg,
                                    )
                                }
                            }
                        }
                    }
                } else {
                    Text(
                        text = "생성된 로컬 X25519 키쌍이 없습니다. gild-crypto 엔진으로 새 키쌍을 생성하세요.",
                        style = MaterialTheme.typography.bodySmall,
                        color = colors.muted,
                    )
                }
                OutlinedButton(
                    onClick = onGenerateKeypair,
                    border = BorderStroke(1.dp, colors.accent.copy(alpha = 0.5f)),
                ) {
                    Icon(
                        imageVector = Icons.Rounded.Key,
                        contentDescription = null,
                        tint = colors.accent,
                        modifier = Modifier.size(18.dp),
                    )
                    Spacer(Modifier.width(8.dp))
                    Text(
                        text = if (kp == null) "E2EE v2 키쌍 생성" else "키쌍 새로 생성",
                        color = colors.accentSoftFg,
                    )
                }
            }
        }

        item(key = "biometric-card") {
            SettingsCard(title = "Biometric HotL") {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Icon(
                        imageVector = Icons.Rounded.Fingerprint,
                        contentDescription = null,
                        tint = if (state.settings.biometricHotlEnabled) colors.accent else colors.dim,
                        modifier = Modifier.size(26.dp),
                    )
                    Spacer(Modifier.width(12.dp))
                    Column(modifier = Modifier.weight(1f)) {
                        Text(
                            text = "생체인증 승인 게이트",
                            style = MaterialTheme.typography.bodyMedium,
                            color = colors.fg,
                        )
                        Text(
                            text = biometricStatusLabel,
                            style = MaterialTheme.typography.bodySmall,
                            color = colors.dim,
                        )
                    }
                    Switch(
                        checked = state.settings.biometricHotlEnabled,
                        onCheckedChange = onToggleBiometricHotl,
                        enabled = biometricAvailable || state.settings.biometricHotlEnabled,
                        colors = SwitchDefaults.colors(
                            checkedThumbColor = colors.accentFg,
                            checkedTrackColor = colors.accentSolid,
                            uncheckedThumbColor = colors.muted,
                            uncheckedTrackColor = colors.raisedStrong,
                        ),
                    )
                }
            }
        }

        item(key = "directbot-uri-card") {
            SettingsCard(title = "DirectBot URI 확인") {
                OutlinedTextField(
                    value = state.directBotUriInput,
                    onValueChange = onDirectBotUriChange,
                    modifier = Modifier.fillMaxWidth(),
                    singleLine = true,
                    label = { Text("DirectBot URI") },
                    placeholder = { Text("scheme://host-token") },
                    colors = fieldColors(),
                    shape = RoundedCornerShape(10.dp),
                )
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(10.dp),
                ) {
                    OutlinedButton(
                        onClick = onParseDirectBotUri,
                        border = BorderStroke(1.dp, colors.borderStrong),
                    ) {
                        Text("URI 검증", color = colors.fg)
                    }
                    state.directBotHostToken?.let { token ->
                        Text(
                            text = "Host: $token",
                            style = MaterialTheme.typography.labelSmall,
                            color = colors.accentSoftFg,
                        )
                    }
                }
            }
        }
    }
}

@Composable
private fun SettingsCard(
    title: String,
    content: @Composable () -> Unit,
) {
    val colors = GildTheme.colors
    Surface(
        modifier = Modifier.fillMaxWidth(),
        shape = RoundedCornerShape(12.dp),
        color = colors.raised,
        border = BorderStroke(1.dp, colors.border),
    ) {
        Column(
            modifier = Modifier.padding(14.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            Text(
                text = title,
                style = MaterialTheme.typography.titleSmall,
                color = colors.fg,
            )
            content()
        }
    }
}

@Composable
private fun fieldColors() = OutlinedTextFieldDefaults.colors(
    focusedBorderColor = GildTheme.colors.accent,
    unfocusedBorderColor = GildTheme.colors.borderStrong,
    focusedContainerColor = GildTheme.colors.bg,
    unfocusedContainerColor = GildTheme.colors.bg,
    cursorColor = GildTheme.colors.accent,
    focusedTextColor = GildTheme.colors.fg,
    unfocusedTextColor = GildTheme.colors.fg,
    focusedLabelColor = GildTheme.colors.accentSoftFg,
    unfocusedLabelColor = GildTheme.colors.muted,
)
