package dev.gild.app.ui.screens

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.KeyboardReturn
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.unit.dp
import dev.gild.app.ui.components.StatusBadge
import dev.gild.app.ui.state.GildUiState
import dev.gild.app.ui.state.TerminalQuickKey
import dev.gild.app.ui.state.preferredTitle
import dev.gild.app.ui.theme.GildTheme

@Composable
fun TerminalScreen(
    state: GildUiState,
    onTerminalCommandDraftChange: (String) -> Unit,
    onSendKey: (TerminalQuickKey) -> Unit,
    onSendCommand: (String) -> Unit,
    modifier: Modifier = Modifier,
) {
    val colors = GildTheme.colors
    val listState = rememberLazyListState()
    val command = state.terminalCommandDraft
    val session = state.selectedSession

    LaunchedEffect(state.terminalLines.size) {
        if (state.terminalLines.isNotEmpty()) {
            listState.animateScrollToItem(state.terminalLines.lastIndex)
        }
    }

    Column(
        modifier = modifier
            .fillMaxSize()
            .background(colors.bg)
            .imePadding(),
    ) {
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
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    Column(modifier = Modifier.weight(1f)) {
                        Text(
                            text = "Terminal · ${session?.preferredTitle() ?: "미연결"}",
                            style = MaterialTheme.typography.titleSmall,
                            color = colors.fg,
                        )
                        Text(
                            text = session?.address ?: "세션을 선택하면 키 입력을 전송할 수 있습니다",
                            style = MaterialTheme.typography.labelSmall,
                            color = colors.dim,
                        )
                    }
                    if (session != null) {
                        StatusBadge(status = session.status)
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

        // Monospace terminal output surface.
        Surface(
            modifier = Modifier
                .weight(1f)
                .fillMaxWidth()
                .padding(12.dp),
            shape = RoundedCornerShape(12.dp),
            color = colors.terminalBg,
            border = BorderStroke(1.dp, colors.borderStrong),
        ) {
            SelectionContainer {
                LazyColumn(
                    modifier = Modifier.fillMaxSize(),
                    state = listState,
                    contentPadding = PaddingValues(12.dp),
                    verticalArrangement = Arrangement.spacedBy(5.dp),
                ) {
                    if (state.terminalLines.isEmpty()) {
                        item(key = "term-placeholder") {
                            Text(
                                text = "$ ready — 아래 빠른 키(Esc / Tab / Ctrl+C / Enter) 또는 명령을 전송하세요.",
                                style = MaterialTheme.typography.bodySmall.copy(fontFamily = FontFamily.Monospace),
                                color = colors.dim,
                            )
                        }
                    } else {
                        items(
                            items = state.terminalLines,
                            key = { it.id },
                        ) { entry ->
                            val lineColor = when (entry.kind) {
                                "err" -> colors.errorFg
                                "key" -> colors.working
                                "tx" -> colors.accentSoftFg
                                else -> colors.terminalFg
                            }
                            Text(
                                text = "[${entry.timestampLabel}] ${entry.text}",
                                style = MaterialTheme.typography.bodySmall.copy(fontFamily = FontFamily.Monospace),
                                color = lineColor,
                            )
                        }
                    }
                }
            }
        }

        // Quick key strip wired to GildClient.sendKeys(...)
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
                        .horizontalScroll(rememberScrollState())
                        .padding(horizontal = 12.dp, vertical = 8.dp),
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    TerminalQuickKey.entries.forEach { key ->
                        OutlinedButton(
                            onClick = { onSendKey(key) },
                            enabled = session != null,
                            shape = RoundedCornerShape(8.dp),
                            border = BorderStroke(1.dp, colors.borderStrong),
                            contentPadding = PaddingValues(horizontal = 14.dp, vertical = 8.dp),
                        ) {
                            Text(
                                text = key.label,
                                style = MaterialTheme.typography.labelSmall,
                                color = if (session != null) colors.fg else colors.dim,
                            )
                        }
                    }
                }

                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(start = 12.dp, end = 12.dp, bottom = 10.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    OutlinedTextField(
                        value = command,
                        onValueChange = onTerminalCommandDraftChange,
                        modifier = Modifier.weight(1f),
                        enabled = session != null,
                        singleLine = true,
                        placeholder = {
                            Text(
                                text = "명령 입력...",
                                style = MaterialTheme.typography.bodySmall.copy(fontFamily = FontFamily.Monospace),
                                color = colors.dim,
                            )
                        },
                        textStyle = MaterialTheme.typography.bodySmall.copy(
                            fontFamily = FontFamily.Monospace,
                            color = colors.fg,
                        ),
                        keyboardOptions = KeyboardOptions(imeAction = ImeAction.Send),
                        keyboardActions = KeyboardActions(
                            onSend = {
                                if (command.isNotBlank() && session != null) {
                                    onSendCommand(command)
                                }
                            },
                        ),
                        colors = OutlinedTextFieldDefaults.colors(
                            focusedBorderColor = colors.accent,
                            unfocusedBorderColor = colors.borderStrong,
                            focusedContainerColor = colors.terminalBg,
                            unfocusedContainerColor = colors.terminalBg,
                            cursorColor = colors.accent,
                        ),
                        shape = RoundedCornerShape(10.dp),
                    )
                    Surface(
                        shape = RoundedCornerShape(10.dp),
                        color = if (session != null && command.isNotBlank()) colors.accentSolid else colors.raisedStrong,
                    ) {
                        IconButton(
                            onClick = {
                                onSendCommand(command)
                            },
                            enabled = session != null && command.isNotBlank(),
                            modifier = Modifier.size(48.dp),
                        ) {
                            Icon(
                                imageVector = Icons.AutoMirrored.Rounded.KeyboardReturn,
                                contentDescription = "실행",
                                tint = if (session != null && command.isNotBlank()) colors.accentFg else colors.dim,
                            )
                        }
                    }
                }
            }
        }
    }
}
