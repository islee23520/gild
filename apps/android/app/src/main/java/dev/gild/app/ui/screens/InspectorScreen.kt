package dev.gild.app.ui.screens

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.FilterChip
import androidx.compose.material3.FilterChipDefaults
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Surface
import androidx.compose.material3.Tab
import androidx.compose.material3.TabRow
import androidx.compose.material3.TabRowDefaults.SecondaryIndicator
import androidx.compose.material3.TabRowDefaults.tabIndicatorOffset
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import dev.gild.app.ui.components.EmptyStatePanel
import dev.gild.app.ui.components.StatusBadge
import dev.gild.app.ui.state.FactorySubTab
import dev.gild.app.ui.state.GildUiState
import dev.gild.app.ui.state.InspectorTab
import dev.gild.app.ui.theme.GildTheme
import uniffi.gild_client_core.GildDagNode
import uniffi.gild_client_core.GildDagRun
import java.util.Locale

@Composable
fun InspectorScreen(
    state: GildUiState,
    onSelectTab: (InspectorTab) -> Unit,
    onSelectFactorySubTab: (FactorySubTab) -> Unit,
    onSelectRun: (String) -> Unit,
    onSelectNode: (String) -> Unit,
    onClearSelectedNode: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val colors = GildTheme.colors
    Column(
        modifier = modifier
            .fillMaxSize()
            .background(colors.bg),
    ) {
        TabRow(
            selectedTabIndex = state.inspectorTab.ordinal,
            containerColor = colors.chrome,
            contentColor = colors.fg,
            indicator = { tabPositions ->
                val index = state.inspectorTab.ordinal
                if (index < tabPositions.size) {
                    SecondaryIndicator(
                        modifier = Modifier.tabIndicatorOffset(tabPositions[index]),
                        color = colors.accent,
                    )
                }
            },
            divider = {
                Box(
                    modifier = Modifier
                        .fillMaxWidth()
                        .height(1.dp)
                        .background(colors.border),
                )
            },
        ) {
            InspectorTab.entries.forEach { tab ->
                Tab(
                    selected = state.inspectorTab == tab,
                    onClick = { onSelectTab(tab) },
                    text = {
                        Text(
                            text = tab.label,
                            style = MaterialTheme.typography.labelMedium,
                            color = if (state.inspectorTab == tab) colors.accentSoftFg else colors.muted,
                        )
                    },
                )
            }
        }

        when (state.inspectorTab) {
            InspectorTab.FACTORY -> FactoryInspectorPane(
                state = state,
                onSelectSubTab = onSelectFactorySubTab,
                onSelectRun = onSelectRun,
                onSelectNode = onSelectNode,
                onClearSelectedNode = onClearSelectedNode,
            )
            InspectorTab.GIT -> GitInspectorPane(state = state)
            InspectorTab.FILES -> FilesInspectorPane(state = state)
        }
    }
}

@Composable
private fun FactoryInspectorPane(
    state: GildUiState,
    onSelectSubTab: (FactorySubTab) -> Unit,
    onSelectRun: (String) -> Unit,
    onSelectNode: (String) -> Unit,
    onClearSelectedNode: () -> Unit,
) {
    val colors = GildTheme.colors
    val selectedNode = state.selectedNode

    Column(modifier = Modifier.fillMaxSize()) {
        // Default Factory view is 보드 (board); 선택 노드 (node) is enabled only after explicit node tap.
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .background(colors.chrome)
                .padding(horizontal = 12.dp, vertical = 8.dp),
            horizontalArrangement = Arrangement.spacedBy(8.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            FactorySubTab.entries.forEach { subTab ->
                val enabled = subTab == FactorySubTab.BOARD || selectedNode != null
                val selected = if (subTab == FactorySubTab.NODE) {
                    state.shouldShowNodeDetail
                } else {
                    !state.shouldShowNodeDetail
                }
                FilterChip(
                    selected = selected,
                    onClick = { onSelectSubTab(subTab) },
                    enabled = enabled,
                    label = {
                        Text(
                            text = if (subTab == FactorySubTab.NODE && selectedNode != null) {
                                "${subTab.label} · ${selectedNode.id}"
                            } else {
                                subTab.label
                            },
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                    },
                    colors = FilterChipDefaults.filterChipColors(
                        selectedContainerColor = colors.accentSoft,
                        selectedLabelColor = colors.accentSoftFg,
                        containerColor = colors.raised,
                        labelColor = colors.muted,
                        disabledContainerColor = colors.raised,
                        disabledLabelColor = colors.dim.copy(alpha = 0.55f),
                    ),
                    border = FilterChipDefaults.filterChipBorder(
                        enabled = enabled,
                        selected = selected,
                        borderColor = colors.borderStrong,
                        selectedBorderColor = colors.accent.copy(alpha = 0.5f),
                    ),
                )
            }
        }
        Box(
            modifier = Modifier
                .fillMaxWidth()
                .height(1.dp)
                .background(colors.border),
        )

        if (state.shouldShowNodeDetail && selectedNode != null) {
            NodeDetailPane(
                node = selectedNode,
                onBackToBoard = onClearSelectedNode,
            )
        } else {
            FactoryBoardPane(
                runs = state.dagRuns,
                selectedRun = state.selectedRun,
                onSelectRun = onSelectRun,
                onSelectNode = onSelectNode,
            )
        }
    }
}

@Composable
private fun FactoryBoardPane(
    runs: List<GildDagRun>,
    selectedRun: GildDagRun?,
    onSelectRun: (String) -> Unit,
    onSelectNode: (String) -> Unit,
) {
    val colors = GildTheme.colors
    if (runs.isEmpty() || selectedRun == null) {
        Box(modifier = Modifier.padding(14.dp)) {
            EmptyStatePanel(
                title = "실행 중인 DAG가 없습니다",
                description = "호스트에서 Factory 또는 Canvas DAG 실행이 시작되면 보드에 Wave별 노드가 표시됩니다.",
            )
        }
        return
    }

    val waves = selectedRun.nodes.groupBy { it.wave }.toSortedMap()

    LazyColumn(
        modifier = Modifier.fillMaxSize(),
        contentPadding = PaddingValues(14.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        if (runs.size > 1) {
            item(key = "run-selector") {
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .horizontalScroll(rememberScrollState()),
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    runs.forEach { run ->
                        val active = run.key == selectedRun.key
                        FilterChip(
                            selected = active,
                            onClick = { onSelectRun(run.key) },
                            label = { Text(run.name.ifBlank { run.key }) },
                            colors = FilterChipDefaults.filterChipColors(
                                selectedContainerColor = colors.accentSoft,
                                selectedLabelColor = colors.accentSoftFg,
                                containerColor = colors.raised,
                                labelColor = colors.muted,
                            ),
                        )
                    }
                }
            }
        }

        item(key = "run-summary") {
            Surface(
                modifier = Modifier.fillMaxWidth(),
                shape = RoundedCornerShape(12.dp),
                color = colors.raised,
                border = BorderStroke(1.dp, colors.borderStrong),
            ) {
                Column(
                    modifier = Modifier.padding(14.dp),
                    verticalArrangement = Arrangement.spacedBy(10.dp),
                ) {
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Column(modifier = Modifier.weight(1f)) {
                            Text(
                                text = selectedRun.name.ifBlank { selectedRun.key },
                                style = MaterialTheme.typography.titleSmall,
                                color = colors.fg,
                            )
                            Text(
                                text = listOfNotNull(
                                    selectedRun.kind.takeIf { it.isNotBlank() },
                                    selectedRun.phase.takeIf { it.isNotBlank() },
                                ).joinToString(" · "),
                                style = MaterialTheme.typography.bodySmall,
                                color = colors.dim,
                            )
                        }
                        StatusBadge(status = selectedRun.status)
                    }
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        MetricTile("전체", "${selectedRun.total}", colors.fg, Modifier.weight(1f))
                        MetricTile("실행", "${selectedRun.runningCount}", colors.working, Modifier.weight(1f))
                        MetricTile("완료", "${selectedRun.completedCount}", colors.accent, Modifier.weight(1f))
                        MetricTile("실패", "${selectedRun.failedCount}", colors.error, Modifier.weight(1f))
                    }
                }
            }
        }

        waves.forEach { (wave, nodes) ->
            item(key = "wave-header-$wave") {
                Text(
                    text = "WAVE $wave",
                    style = MaterialTheme.typography.labelSmall,
                    color = colors.dim,
                    modifier = Modifier.padding(top = 4.dp, start = 2.dp),
                )
            }
            items(
                items = nodes,
                key = { node -> "node-${selectedRun.key}-${node.id}" },
            ) { node ->
                DagNodeCard(
                    node = node,
                    onClick = { onSelectNode(node.id) },
                )
            }
        }
    }
}

@Composable
private fun MetricTile(
    label: String,
    value: String,
    valueColor: androidx.compose.ui.graphics.Color,
    modifier: Modifier = Modifier,
) {
    val colors = GildTheme.colors
    Surface(
        modifier = modifier,
        shape = RoundedCornerShape(8.dp),
        color = colors.bg,
        border = BorderStroke(1.dp, colors.border),
    ) {
        Column(
            modifier = Modifier.padding(vertical = 8.dp, horizontal = 6.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
        ) {
            Text(
                text = value,
                style = MaterialTheme.typography.titleSmall,
                color = valueColor,
            )
            Text(
                text = label,
                style = MaterialTheme.typography.labelSmall,
                color = colors.dim,
            )
        }
    }
}

@Composable
private fun DagNodeCard(
    node: GildDagNode,
    onClick: () -> Unit,
) {
    val colors = GildTheme.colors
    Surface(
        modifier = Modifier
            .fillMaxWidth()
            .clickable(onClick = onClick),
        shape = RoundedCornerShape(10.dp),
        color = colors.raised,
        border = BorderStroke(1.dp, colors.border),
    ) {
        Column(
            modifier = Modifier.padding(12.dp),
            verticalArrangement = Arrangement.spacedBy(6.dp),
        ) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                Text(
                    text = node.label.ifBlank { node.id },
                    style = MaterialTheme.typography.bodyMedium,
                    fontWeight = FontWeight.SemiBold,
                    color = colors.fg,
                    modifier = Modifier.weight(1f),
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
                StatusBadge(status = node.status)
            }
            Row(
                horizontalArrangement = Arrangement.spacedBy(10.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text(
                    text = node.id,
                    style = MaterialTheme.typography.labelSmall,
                    color = colors.accentSoftFg,
                )
                if (node.model.isNotBlank()) {
                    Text(
                        text = node.model,
                        style = MaterialTheme.typography.labelSmall,
                        color = colors.muted,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
                node.elapsedSec?.let { sec ->
                    Text(
                        text = String.format(Locale.US, "%.1fs", sec),
                        style = MaterialTheme.typography.labelSmall,
                        color = colors.dim,
                    )
                }
            }
        }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun NodeDetailPane(
    node: GildDagNode,
    onBackToBoard: () -> Unit,
) {
    val colors = GildTheme.colors
    LazyColumn(
        modifier = Modifier.fillMaxSize(),
        contentPadding = PaddingValues(14.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        item(key = "node-header") {
            Surface(
                modifier = Modifier.fillMaxWidth(),
                shape = RoundedCornerShape(12.dp),
                color = colors.raised,
                border = BorderStroke(1.dp, colors.borderStrong),
            ) {
                Column(
                    modifier = Modifier.padding(14.dp),
                    verticalArrangement = Arrangement.spacedBy(10.dp),
                ) {
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Column(modifier = Modifier.weight(1f)) {
                            Text(
                                text = node.label.ifBlank { node.id },
                                style = MaterialTheme.typography.titleMedium,
                                color = colors.fg,
                            )
                            Text(
                                text = "${node.id} · wave ${node.wave}",
                                style = MaterialTheme.typography.labelSmall,
                                color = colors.accentSoftFg,
                            )
                        }
                        StatusBadge(status = node.status)
                    }
                    DetailRow("Mode", node.mode)
                    DetailRow("Route", node.route.ifBlank { "-" })
                    DetailRow("Model", node.model.ifBlank { "-" })
                    DetailRow(
                        "Elapsed",
                        node.elapsedSec?.let { String.format(Locale.US, "%.2fs", it) } ?: "-",
                    )
                    if (node.deps.isNotEmpty()) {
                        Text(
                            text = "Dependencies",
                            style = MaterialTheme.typography.labelSmall,
                            color = colors.dim,
                        )
                        FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                            node.deps.forEach { dep ->
                                Surface(
                                    shape = RoundedCornerShape(6.dp),
                                    color = colors.bg,
                                    border = BorderStroke(1.dp, colors.borderStrong),
                                ) {
                                    Text(
                                        text = dep,
                                        style = MaterialTheme.typography.labelSmall,
                                        color = colors.muted,
                                        modifier = Modifier.padding(horizontal = 8.dp, vertical = 4.dp),
                                    )
                                }
                            }
                        }
                    }
                }
            }
        }

        if (node.error.isNotBlank()) {
            item(key = "node-error") {
                Surface(
                    modifier = Modifier.fillMaxWidth(),
                    shape = RoundedCornerShape(10.dp),
                    color = colors.errorSoft,
                    border = BorderStroke(1.dp, colors.error.copy(alpha = 0.4f)),
                ) {
                    Column(
                        modifier = Modifier.padding(12.dp),
                        verticalArrangement = Arrangement.spacedBy(4.dp),
                    ) {
                        Text(
                            text = "ERROR",
                            style = MaterialTheme.typography.labelSmall,
                            color = colors.errorFg,
                        )
                        Text(
                            text = node.error,
                            style = MaterialTheme.typography.bodySmall.copy(fontFamily = FontFamily.Monospace),
                            color = colors.errorFg,
                        )
                    }
                }
            }
        }

        if (node.preview.isNotBlank()) {
            item(key = "node-preview") {
                Surface(
                    modifier = Modifier.fillMaxWidth(),
                    shape = RoundedCornerShape(10.dp),
                    color = colors.terminalBg,
                    border = BorderStroke(1.dp, colors.borderStrong),
                ) {
                    Column(
                        modifier = Modifier.padding(12.dp),
                        verticalArrangement = Arrangement.spacedBy(6.dp),
                    ) {
                        Text(
                            text = "PREVIEW",
                            style = MaterialTheme.typography.labelSmall,
                            color = colors.accentSoftFg,
                        )
                        Text(
                            text = node.preview,
                            style = MaterialTheme.typography.bodySmall.copy(fontFamily = FontFamily.Monospace),
                            color = colors.terminalFg,
                        )
                    }
                }
            }
        }

        item(key = "node-back") {
            OutlinedButton(
                onClick = onBackToBoard,
                border = BorderStroke(1.dp, colors.borderStrong),
            ) {
                Text("보드로 돌아가기", color = colors.fg)
            }
        }
    }
}

@Composable
private fun DetailRow(label: String, value: String) {
    val colors = GildTheme.colors
    Row(
        modifier = Modifier.fillMaxWidth(),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(
            text = label,
            style = MaterialTheme.typography.labelMedium,
            color = colors.dim,
            modifier = Modifier.width(88.dp),
        )
        Text(
            text = value,
            style = MaterialTheme.typography.bodySmall.copy(fontFamily = FontFamily.Monospace),
            color = colors.fg,
        )
    }
}

@Composable
private fun GitInspectorPane(state: GildUiState) {
    val colors = GildTheme.colors
    val session = state.selectedSession
    Column(
        modifier = Modifier
            .fillMaxSize()
            .padding(14.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        EmptyStatePanel(
            title = "Git 상태",
            description = if (session == null) {
                "세션을 선택하면 해당 워크스페이스 정보를 표시합니다."
            } else {
                "대상 워크스페이스: ${session.cwd.ifBlank { session.workspace.ifBlank { "-" } }}\n호스트 Git diff RPC 엔드포인트가 연결되면 실시간 변경 파일과 diff가 이곳에 표시됩니다."
            },
        )
        if (session != null) {
            Surface(
                modifier = Modifier.fillMaxWidth(),
                shape = RoundedCornerShape(10.dp),
                color = colors.raised,
                border = BorderStroke(1.dp, colors.border),
            ) {
                Column(
                    modifier = Modifier.padding(12.dp),
                    verticalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    DetailRow("Session", session.address)
                    DetailRow("Provider", session.provider)
                    DetailRow("Machine", session.machine ?: "local")
                }
            }
        }
    }
}

@Composable
private fun FilesInspectorPane(state: GildUiState) {
    val colors = GildTheme.colors
    val session = state.selectedSession
    Column(
        modifier = Modifier
            .fillMaxSize()
            .padding(14.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        EmptyStatePanel(
            title = "파일 탐색기",
            description = if (session == null) {
                "세션을 선택하면 작업 디렉토리 경로를 확인합니다."
            } else {
                "작업 경로: ${session.cwd.ifBlank { "미지정" }}\n호스트 파일 트리 RPC가 연결되면 읽기 전용 파일 목록이 이곳에 표시됩니다."
            },
        )
        if (session != null && session.cwd.isNotBlank()) {
            Surface(
                modifier = Modifier.fillMaxWidth(),
                shape = RoundedCornerShape(10.dp),
                color = colors.terminalBg,
                border = BorderStroke(1.dp, colors.borderStrong),
            ) {
                Text(
                    text = session.cwd,
                    style = MaterialTheme.typography.bodySmall.copy(fontFamily = FontFamily.Monospace),
                    color = colors.accentSoftFg,
                    modifier = Modifier.padding(12.dp),
                )
            }
        }
    }
}
