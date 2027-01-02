package dev.gild.app.ui.screens

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.PushPin
import androidx.compose.material.icons.rounded.Refresh
import androidx.compose.material.icons.rounded.SmartToy
import androidx.compose.material.icons.rounded.WarningAmber
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import dev.gild.app.ui.components.EmptyStatePanel
import dev.gild.app.ui.components.GildBrandMark
import dev.gild.app.ui.components.StatusBadge
import dev.gild.app.ui.state.GildUiState
import dev.gild.app.ui.state.preferredTitle
import dev.gild.app.ui.theme.GildTheme
import uniffi.gild_client_core.GildSession
import uniffi.gild_client_core.GildSpaceGroup

@Composable
fun SidebarScreen(
    state: GildUiState,
    onSelectSession: (String) -> Unit,
    onSelectDirectBot: () -> Unit,
    onOpenSettings: () -> Unit,
    onRefresh: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val colors = GildTheme.colors
    Column(
        modifier = modifier
            .fillMaxSize()
            .background(colors.chrome),
    ) {
        BrandHeader(
            state = state,
            onRefresh = onRefresh,
        )

        LazyColumn(
            modifier = Modifier.fillMaxSize(),
            contentPadding = PaddingValues(horizontal = 12.dp, vertical = 12.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            item(key = "directbot-card") {
                DirectBotCard(
                    session = state.directBotSession,
                    detected = state.health?.directBotDetected == true,
                    hostToken = state.directBotHostToken,
                    isSelected = state.directBotSession?.address != null &&
                        state.selectedSessionId == state.directBotSession?.address,
                    onClick = onSelectDirectBot,
                )
            }

            if (state.blockedSessions.isNotEmpty()) {
                item(key = "blocked-summary") {
                    Surface(
                        modifier = Modifier.fillMaxWidth(),
                        shape = RoundedCornerShape(10.dp),
                        color = colors.errorSoft,
                        border = BorderStroke(1.dp, colors.error.copy(alpha = 0.35f)),
                    ) {
                        Row(
                            modifier = Modifier.padding(horizontal = 12.dp, vertical = 10.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(8.dp),
                        ) {
                            Icon(
                                imageVector = Icons.Rounded.WarningAmber,
                                contentDescription = null,
                                tint = colors.errorFg,
                                modifier = Modifier.size(18.dp),
                            )
                            Text(
                                text = "승인/응답 대기 ${state.blockedSessions.size}개",
                                style = MaterialTheme.typography.labelMedium,
                                color = colors.errorFg,
                            )
                        }
                    }
                }
            }

            if (state.spaceGroups.isEmpty()) {
                item(key = "empty-sessions") {
                    EmptyStatePanel(
                        title = if (state.isConfigured) "연결된 세션이 없습니다" else "Gild 서버 연결 필요",
                        description = if (state.isConfigured) {
                            "새로고침하여 호스트의 Spaces & Sessions 목록을 불러오세요."
                        } else {
                            "Settings에서 Relay 또는 gildd 서버 URL과 선택적 Bearer 토큰을 설정하세요."
                        },
                        action = {
                            Button(
                                onClick = if (state.isConfigured) onRefresh else onOpenSettings,
                                colors = ButtonDefaults.buttonColors(
                                    containerColor = colors.accentSolid,
                                    contentColor = colors.accentFg,
                                ),
                            ) {
                                Text(if (state.isConfigured) "새로고침" else "Settings 열기")
                            }
                        },
                    )
                }
            } else {
                items(
                    items = state.spaceGroups,
                    key = { "space-${it.space}" },
                ) { group ->
                    SpaceGroupSection(
                        group = group,
                        selectedSessionId = state.selectedSessionId,
                        onSelectSession = onSelectSession,
                    )
                }
            }
        }
    }
}

@Composable
private fun BrandHeader(
    state: GildUiState,
    onRefresh: () -> Unit,
) {
    val colors = GildTheme.colors
    val connected = state.health?.ok == true
    val e2eeLabel = state.health?.e2eeVersion?.takeIf { it.isNotBlank() }
        ?: state.settings.e2eeKeypair?.suite
        ?: "E2EE v2"

    Surface(
        modifier = Modifier.fillMaxWidth(),
        color = colors.bg,
        border = BorderStroke(0.dp, colors.border),
    ) {
        Column {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(start = 14.dp, end = 6.dp, top = 12.dp, bottom = 12.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                GildBrandMark(size = 30.dp)
                Spacer(Modifier.width(10.dp))
                Column(modifier = Modifier.weight(1f)) {
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        Text(
                            text = "Gild",
                            style = MaterialTheme.typography.titleMedium,
                            color = colors.fg,
                        )
                        Surface(
                            shape = RoundedCornerShape(6.dp),
                            color = colors.accentSoft,
                            border = BorderStroke(1.dp, colors.accent.copy(alpha = 0.25f)),
                        ) {
                            Text(
                                text = e2eeLabel,
                                style = MaterialTheme.typography.labelSmall,
                                color = colors.accentSoftFg,
                                modifier = Modifier.padding(horizontal = 6.dp, vertical = 2.dp),
                            )
                        }
                    }
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(5.dp),
                    ) {
                        Box(
                            modifier = Modifier
                                .size(6.dp)
                                .background(
                                    if (connected) colors.accent else colors.dim,
                                    CircleShape,
                                ),
                        )
                        Text(
                            text = when {
                                connected && state.health?.hostConnected == true -> "Host online"
                                connected -> "Relay connected"
                                state.isConfigured -> "Offline"
                                else -> "Not configured"
                            },
                            style = MaterialTheme.typography.bodySmall,
                            color = colors.dim,
                        )
                    }
                }
                IconButton(onClick = onRefresh) {
                    Icon(
                        imageVector = Icons.Rounded.Refresh,
                        contentDescription = "새로고침",
                        tint = colors.muted,
                    )
                }
            }
            Box(
                modifier = Modifier
                    .fillMaxWidth()
                    .height(1.dp)
                    .background(colors.border),
            )
        }
    }
}

@Composable
private fun DirectBotCard(
    session: GildSession?,
    detected: Boolean,
    hostToken: String?,
    isSelected: Boolean,
    onClick: () -> Unit,
) {
    val colors = GildTheme.colors
    Surface(
        modifier = Modifier
            .fillMaxWidth()
            .clickable(onClick = onClick),
        shape = RoundedCornerShape(12.dp),
        color = if (isSelected) colors.accentSoft else colors.raised,
        border = BorderStroke(
            width = 1.dp,
            color = if (isSelected) colors.accent.copy(alpha = 0.55f) else colors.borderStrong,
        ),
    ) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 12.dp, vertical = 12.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Box(
                modifier = Modifier
                    .size(34.dp)
                    .background(colors.accentSoft, RoundedCornerShape(9.dp)),
                contentAlignment = Alignment.Center,
            ) {
                Icon(
                    imageVector = Icons.Rounded.SmartToy,
                    contentDescription = null,
                    tint = colors.accent,
                    modifier = Modifier.size(19.dp),
                )
            }
            Spacer(Modifier.width(10.dp))
            Column(modifier = Modifier.weight(1f)) {
                Text(
                    text = "DirectBot",
                    style = MaterialTheme.typography.titleSmall,
                    color = colors.fg,
                )
                Text(
                    text = when {
                        session != null -> session.preferredTitle()
                        !hostToken.isNullOrBlank() -> "Host token: $hostToken"
                        detected -> "DirectBot detected · refresh to attach"
                        else -> "Configure or pair DirectBot"
                    },
                    style = MaterialTheme.typography.bodySmall,
                    color = colors.muted,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
            }
            if (session != null) {
                StatusBadge(status = session.status)
            }
        }
    }
}

@Composable
private fun SpaceGroupSection(
    group: GildSpaceGroup,
    selectedSessionId: String?,
    onSelectSession: (String) -> Unit,
) {
    val colors = GildTheme.colors
    Column(
        modifier = Modifier.fillMaxWidth(),
        verticalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 4.dp, vertical = 2.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Surface(
                shape = RoundedCornerShape(6.dp),
                color = colors.raisedStrong,
                border = BorderStroke(1.dp, colors.borderStrong),
            ) {
                Text(
                    text = group.monogram,
                    style = MaterialTheme.typography.labelSmall,
                    color = colors.accentSoftFg,
                    modifier = Modifier.padding(horizontal = 6.dp, vertical = 3.dp),
                )
            }
            Spacer(Modifier.width(8.dp))
            Text(
                text = group.space,
                style = MaterialTheme.typography.labelMedium,
                color = colors.fg,
                fontWeight = FontWeight.SemiBold,
                modifier = Modifier.weight(1f),
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
            if (group.blockedCount > 0u) {
                CountPill(label = "${group.blockedCount} blocked", isAlert = true, isWorking = false)
                Spacer(Modifier.width(4.dp))
            }
            if (group.workingCount > 0u) {
                CountPill(label = "${group.workingCount} run", isAlert = false, isWorking = true)
                Spacer(Modifier.width(4.dp))
            }
            Text(
                text = "${group.totalCount}",
                style = MaterialTheme.typography.labelSmall,
                color = colors.dim,
            )
        }

        group.sessions.forEach { session ->
            SessionRow(
                session = session,
                isSelected = session.address == selectedSessionId,
                onClick = { onSelectSession(session.address) },
            )
        }
    }
}

@Composable
private fun CountPill(
    label: String,
    isAlert: Boolean,
    isWorking: Boolean,
) {
    val colors = GildTheme.colors
    val bg = when {
        isAlert -> colors.errorSoft
        isWorking -> colors.workingSoft
        else -> colors.raisedStrong
    }
    val fg = when {
        isAlert -> colors.errorFg
        isWorking -> colors.working
        else -> colors.muted
    }
    Surface(
        shape = RoundedCornerShape(5.dp),
        color = bg,
    ) {
        Text(
            text = label,
            style = MaterialTheme.typography.labelSmall,
            color = fg,
            modifier = Modifier.padding(horizontal = 5.dp, vertical = 2.dp),
        )
    }
}

@Composable
private fun SessionRow(
    session: GildSession,
    isSelected: Boolean,
    onClick: () -> Unit,
) {
    val colors = GildTheme.colors
    Surface(
        modifier = Modifier
            .fillMaxWidth()
            .clickable(onClick = onClick),
        shape = RoundedCornerShape(10.dp),
        color = if (isSelected) colors.raisedStrong else colors.raised,
        border = BorderStroke(
            width = 1.dp,
            color = if (isSelected) colors.accent.copy(alpha = 0.5f) else colors.border,
        ),
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 12.dp, vertical = 10.dp),
            verticalArrangement = Arrangement.spacedBy(5.dp),
        ) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                if (session.isPinned) {
                    Icon(
                        imageVector = Icons.Rounded.PushPin,
                        contentDescription = "고정됨",
                        tint = colors.accent,
                        modifier = Modifier.size(13.dp),
                    )
                }
                Text(
                    text = session.preferredTitle(),
                    style = MaterialTheme.typography.bodyMedium,
                    fontWeight = if (isSelected) FontWeight.SemiBold else FontWeight.Medium,
                    color = colors.fg,
                    modifier = Modifier.weight(1f),
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
                StatusBadge(status = session.status)
            }
            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                Text(
                    text = session.provider.ifBlank { "generic" },
                    style = MaterialTheme.typography.labelSmall,
                    color = colors.accentSoftFg,
                )
                session.machine?.takeIf { it.isNotBlank() }?.let { machine ->
                    Text(
                        text = "· $machine",
                        style = MaterialTheme.typography.labelSmall,
                        color = colors.dim,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
            }
        }
    }
}
