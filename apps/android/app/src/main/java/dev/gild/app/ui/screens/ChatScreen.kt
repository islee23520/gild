package dev.gild.app.ui.screens

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.IntrinsicSize
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.Send
import androidx.compose.material.icons.rounded.AccountTree
import androidx.compose.material.icons.rounded.Terminal
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import dev.gild.app.ui.components.EmptyStatePanel
import dev.gild.app.ui.components.StatusBadge
import dev.gild.app.ui.state.GildUiState
import dev.gild.app.ui.state.preferredTitle
import dev.gild.app.ui.theme.GildTheme
import uniffi.gild_client_core.GildChatTurn
import java.util.Locale

@Composable
fun ChatScreen(
    state: GildUiState,
    onDraftChange: (String) -> Unit,
    onSend: () -> Unit,
    onOpenTerminal: () -> Unit,
    onOpenInspector: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val colors = GildTheme.colors
    val listState = rememberLazyListState()
    val session = state.selectedSession

    LaunchedEffect(state.chatTurns.size, state.selectedSessionId) {
        if (state.chatTurns.isNotEmpty()) {
            listState.animateScrollToItem(state.chatTurns.lastIndex)
        }
    }

    Column(
        modifier = modifier
            .fillMaxSize()
            .background(colors.bg)
            .imePadding(),
    ) {
        // Active session header strip.
        Surface(
            modifier = Modifier.fillMaxWidth(),
            color = colors.chrome,
        ) {
            Column {
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(horizontal = 14.dp, vertical = 10.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Column(modifier = Modifier.weight(1f)) {
                        Text(
                            text = session?.preferredTitle() ?: "세션 미선택",
                            style = MaterialTheme.typography.titleSmall,
                            color = colors.fg,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                        Text(
                            text = if (session != null) {
                                listOfNotNull(
                                    session.workspace.takeIf { it.isNotBlank() },
                                    session.provider.takeIf { it.isNotBlank() },
                                    session.machine?.takeIf { it.isNotBlank() },
                                ).joinToString(" · ")
                            } else {
                                "세션 목록에서 대상을 선택하세요"
                            },
                            style = MaterialTheme.typography.bodySmall,
                            color = colors.dim,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                    }
                    if (session != null) {
                        StatusBadge(status = session.status)
                    }
                    IconButton(onClick = onOpenInspector) {
                        Icon(
                            imageVector = Icons.Rounded.AccountTree,
                            contentDescription = "Factory Inspector",
                            tint = colors.muted,
                        )
                    }
                    IconButton(onClick = onOpenTerminal) {
                        Icon(
                            imageVector = Icons.Rounded.Terminal,
                            contentDescription = "Terminal",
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

        // Strictly left-aligned turn stream (user and assistant both align left).
        LazyColumn(
            modifier = Modifier
                .weight(1f)
                .fillMaxWidth(),
            state = listState,
            contentPadding = PaddingValues(horizontal = 14.dp, vertical = 12.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp),
            horizontalAlignment = Alignment.Start,
        ) {
            if (state.chatTurns.isEmpty()) {
                item(key = "chat-empty") {
                    EmptyStatePanel(
                        title = if (session == null) "대화할 세션을 선택하세요" else "아직 대화가 없습니다",
                        description = if (session == null) {
                            "사이드바에서 DirectBot 또는 작업 중인 에이전트 세션을 탭하세요."
                        } else {
                            "아래 입력창에서 메시지를 보내면 해당 세션으로 전송됩니다."
                        },
                    )
                }
            } else {
                itemsIndexed(
                    items = state.chatTurns,
                    key = { index, turn -> "${turn.role}-${turn.at}-$index" },
                ) { _, turn ->
                    LeftAlignedTurnRow(turn = turn)
                }
            }
        }

        // Native IME composer pinned cleanly to bottom.
        Surface(
            modifier = Modifier.fillMaxWidth(),
            color = colors.chrome,
        ) {
            Column {
                Box(
                    modifier = Modifier
                        .fillMaxWidth()
                        .height(1.dp)
                        .background(colors.border),
                )
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(horizontal = 12.dp, vertical = 10.dp),
                    verticalAlignment = Alignment.Bottom,
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    OutlinedTextField(
                        value = state.composerDraft,
                        onValueChange = onDraftChange,
                        modifier = Modifier.weight(1f),
                        enabled = session != null && !state.isSending,
                        placeholder = {
                            Text(
                                text = if (session != null) "메시지 입력..." else "세션을 먼저 선택하세요",
                                color = colors.dim,
                            )
                        },
                        maxLines = 5,
                        keyboardOptions = KeyboardOptions(
                            capitalization = KeyboardCapitalization.Sentences,
                            imeAction = ImeAction.Send,
                        ),
                        keyboardActions = KeyboardActions(
                            onSend = {
                                if (state.composerDraft.isNotBlank() && session != null) onSend()
                            },
                        ),
                        colors = OutlinedTextFieldDefaults.colors(
                            focusedBorderColor = colors.accent,
                            unfocusedBorderColor = colors.borderStrong,
                            focusedContainerColor = colors.raised,
                            unfocusedContainerColor = colors.raised,
                            cursorColor = colors.accent,
                            focusedTextColor = colors.fg,
                            unfocusedTextColor = colors.fg,
                        ),
                        shape = RoundedCornerShape(12.dp),
                    )
                    Surface(
                        shape = RoundedCornerShape(12.dp),
                        color = if (session != null && state.composerDraft.isNotBlank()) {
                            colors.accentSolid
                        } else {
                            colors.raisedStrong
                        },
                    ) {
                        IconButton(
                            onClick = onSend,
                            enabled = session != null && state.composerDraft.isNotBlank() && !state.isSending,
                            modifier = Modifier.size(48.dp),
                        ) {
                            if (state.isSending) {
                                CircularProgressIndicator(
                                    modifier = Modifier.size(18.dp),
                                    strokeWidth = 2.dp,
                                    color = colors.accentFg,
                                )
                            } else {
                                Icon(
                                    imageVector = Icons.AutoMirrored.Rounded.Send,
                                    contentDescription = "전송",
                                    tint = if (session != null && state.composerDraft.isNotBlank()) {
                                        colors.accentFg
                                    } else {
                                        colors.dim
                                    },
                                )
                            }
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun LeftAlignedTurnRow(turn: GildChatTurn) {
    val colors = GildTheme.colors
    val isUser = turn.role.trim().lowercase(Locale.ROOT) == "user"
    val stripeColor = if (isUser) colors.accent else colors.borderStrong
    val surfaceColor = if (isUser) colors.raised else colors.chrome
    val author = when {
        turn.sender.isNotBlank() -> turn.sender
        isUser -> "You"
        turn.model.isNotBlank() -> turn.model
        else -> "Assistant"
    }

    Surface(
        modifier = Modifier.fillMaxWidth(),
        shape = RoundedCornerShape(10.dp),
        color = surfaceColor,
        border = BorderStroke(1.dp, if (isUser) colors.accent.copy(alpha = 0.25f) else colors.border),
    ) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .height(IntrinsicSize.Min),
            horizontalArrangement = Arrangement.Start,
            verticalAlignment = Alignment.Top,
        ) {
            Box(
                modifier = Modifier
                    .width(3.dp)
                    .fillMaxHeight()
                    .background(stripeColor),
            )
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = 12.dp, vertical = 10.dp),
                horizontalAlignment = Alignment.Start,
                verticalArrangement = Arrangement.spacedBy(5.dp),
            ) {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    Text(
                        text = author,
                        style = MaterialTheme.typography.labelMedium,
                        fontWeight = FontWeight.SemiBold,
                        color = if (isUser) colors.accentSoftFg else colors.fg,
                    )
                    if (turn.provisional) {
                        Text(
                            text = "전송 중",
                            style = MaterialTheme.typography.labelSmall,
                            color = colors.working,
                        )
                    } else if (turn.source.isNotBlank() && turn.source != "direct") {
                        Text(
                            text = turn.source,
                            style = MaterialTheme.typography.labelSmall,
                            color = colors.dim,
                        )
                    }
                    Spacer(Modifier.weight(1f))
                    if (turn.at.isNotBlank()) {
                        Text(
                            text = turn.at,
                            style = MaterialTheme.typography.labelSmall,
                            color = colors.dim,
                        )
                    }
                }
                SelectionContainer {
                    Text(
                        text = turn.text,
                        style = MaterialTheme.typography.bodyMedium,
                        color = colors.fg,
                    )
                }
                if (turn.workSummary.isNotBlank()) {
                    Surface(
                        modifier = Modifier.fillMaxWidth(),
                        shape = RoundedCornerShape(6.dp),
                        color = colors.bg,
                        border = BorderStroke(1.dp, colors.border),
                    ) {
                        Text(
                            text = turn.workSummary,
                            style = MaterialTheme.typography.bodySmall.copy(fontFamily = FontFamily.Monospace),
                            color = colors.muted,
                            modifier = Modifier.padding(8.dp),
                        )
                    }
                }
            }
        }
    }
}
