package dev.gild.app.ui

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.layout.width
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.AccountTree
import androidx.compose.material.icons.rounded.ChatBubbleOutline
import androidx.compose.material.icons.rounded.Forum
import androidx.compose.material.icons.rounded.Settings
import androidx.compose.material.icons.rounded.Terminal
import androidx.compose.material3.Icon
import androidx.compose.material3.NavigationBar
import androidx.compose.material3.NavigationBarItem
import androidx.compose.material3.NavigationBarItemDefaults
import androidx.compose.material3.NavigationRail
import androidx.compose.material3.NavigationRailItem
import androidx.compose.material3.NavigationRailItemDefaults
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.getValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import dev.gild.app.data.BiometricAuthenticator
import dev.gild.app.data.UnavailableBiometricAuthenticator
import dev.gild.app.ui.components.GildBrandMark
import dev.gild.app.ui.components.InlineBanner
import dev.gild.app.ui.screens.ChatScreen
import dev.gild.app.ui.screens.InspectorScreen
import dev.gild.app.ui.screens.SettingsScreen
import dev.gild.app.ui.screens.SidebarScreen
import dev.gild.app.ui.screens.TerminalScreen
import dev.gild.app.ui.state.AppDestination
import dev.gild.app.ui.state.GildUiState
import dev.gild.app.ui.theme.GildTheme

private val EXPANDED_BREAKPOINT = 840.dp
private val WIDE_SPLIT_BREAKPOINT = 1180.dp

@Composable
fun GildApp(
    viewModel: GildViewModel,
    biometricAuthenticator: BiometricAuthenticator = UnavailableBiometricAuthenticator,
) {
    val state by viewModel.uiState.collectAsStateWithLifecycle()
    val colors = GildTheme.colors
    val lifecycleOwner = LocalLifecycleOwner.current

    DisposableEffect(lifecycleOwner, viewModel) {
        val observer = LifecycleEventObserver { _, event ->
            if (event == Lifecycle.Event.ON_STOP) {
                viewModel.hideE2eeSecretKey()
            }
        }
        lifecycleOwner.lifecycle.addObserver(observer)
        onDispose { lifecycleOwner.lifecycle.removeObserver(observer) }
    }

    BackHandler(enabled = viewModel.canHandleBack()) {
        viewModel.handleBack()
    }

    BoxWithConstraints(
        modifier = Modifier
            .fillMaxSize()
            .background(colors.bg)
            .safeDrawingPadding(),
    ) {
        val isExpanded = maxWidth >= EXPANDED_BREAKPOINT
        val isWideSplit = maxWidth >= WIDE_SPLIT_BREAKPOINT

        if (isExpanded) {
            ExpandedWorkspace(
                state = state,
                isWideSplit = isWideSplit,
                viewModel = viewModel,
                biometricAuthenticator = biometricAuthenticator,
            )
        } else {
            CompactWorkspace(
                state = state,
                viewModel = viewModel,
                biometricAuthenticator = biometricAuthenticator,
            )
        }
    }
}

@Composable
private fun ExpandedWorkspace(
    state: GildUiState,
    isWideSplit: Boolean,
    viewModel: GildViewModel,
    biometricAuthenticator: BiometricAuthenticator,
) {
    val colors = GildTheme.colors
    val railDestinations = listOf(
        AppDestination.CHAT,
        AppDestination.INSPECTOR,
        AppDestination.TERMINAL,
        AppDestination.SETTINGS,
    )
    val activeRailDest = if (state.destination == AppDestination.SIDEBAR) {
        AppDestination.CHAT
    } else {
        state.destination
    }

    Row(modifier = Modifier.fillMaxSize()) {
        NavigationRail(
            containerColor = colors.bg,
            contentColor = colors.fg,
            header = {
                Box(modifier = Modifier.padding(vertical = 10.dp)) {
                    GildBrandMark(size = 30.dp)
                }
            },
        ) {
            railDestinations.forEach { dest ->
                NavigationRailItem(
                    selected = activeRailDest == dest,
                    onClick = { viewModel.selectDestination(dest) },
                    icon = { Icon(dest.icon(), contentDescription = dest.label) },
                    label = { Text(dest.label) },
                    colors = NavigationRailItemDefaults.colors(
                        selectedIconColor = colors.accent,
                        selectedTextColor = colors.accentSoftFg,
                        indicatorColor = colors.accentSoft,
                        unselectedIconColor = colors.dim,
                        unselectedTextColor = colors.dim,
                    ),
                )
            }
        }

        VerticalDividerLine()

        SidebarScreen(
            state = state,
            onSelectSession = { viewModel.selectSession(it, navigateToChat = true) },
            onSelectDirectBot = { viewModel.selectDirectBot(navigateToChat = true) },
            onOpenSettings = { viewModel.selectDestination(AppDestination.SETTINGS) },
            onRefresh = viewModel::refreshAll,
            modifier = Modifier
                .width(280.dp)
                .fillMaxHeight(),
        )

        VerticalDividerLine()

        Column(modifier = Modifier.weight(1f).fillMaxHeight()) {
            BannerStack(state = state, viewModel = viewModel)
            when (activeRailDest) {
                AppDestination.CHAT, AppDestination.SIDEBAR -> {
                    if (isWideSplit) {
                        Row(modifier = Modifier.weight(1f).fillMaxWidth()) {
                            ChatScreen(
                                state = state,
                                onDraftChange = viewModel::updateComposerDraft,
                                onSend = viewModel::sendMessage,
                                onOpenTerminal = { viewModel.selectDestination(AppDestination.TERMINAL) },
                                onOpenInspector = { viewModel.selectDestination(AppDestination.INSPECTOR) },
                                modifier = Modifier.weight(1f).fillMaxHeight(),
                            )
                            VerticalDividerLine()
                            InspectorScreen(
                                state = state,
                                onSelectTab = viewModel::selectInspectorTab,
                                onSelectFactorySubTab = viewModel::selectFactorySubTab,
                                onSelectRun = viewModel::selectDagRun,
                                onSelectNode = viewModel::selectDagNode,
                                onClearSelectedNode = viewModel::clearSelectedNode,
                                modifier = Modifier.width(380.dp).fillMaxHeight(),
                            )
                        }
                    } else {
                        ChatScreen(
                            state = state,
                            onDraftChange = viewModel::updateComposerDraft,
                            onSend = viewModel::sendMessage,
                            onOpenTerminal = { viewModel.selectDestination(AppDestination.TERMINAL) },
                            onOpenInspector = { viewModel.selectDestination(AppDestination.INSPECTOR) },
                            modifier = Modifier.weight(1f).fillMaxWidth(),
                        )
                    }
                }
                AppDestination.INSPECTOR -> InspectorScreen(
                    state = state,
                    onSelectTab = viewModel::selectInspectorTab,
                    onSelectFactorySubTab = viewModel::selectFactorySubTab,
                    onSelectRun = viewModel::selectDagRun,
                    onSelectNode = viewModel::selectDagNode,
                    onClearSelectedNode = viewModel::clearSelectedNode,
                    modifier = Modifier.weight(1f).fillMaxWidth(),
                )
                AppDestination.TERMINAL -> TerminalScreen(
                    state = state,
                    onTerminalCommandDraftChange = viewModel::updateTerminalCommandDraft,
                    onSendKey = viewModel::sendTerminalKey,
                    onSendCommand = viewModel::sendTerminalCommand,
                    modifier = Modifier.weight(1f).fillMaxWidth(),
                )
                AppDestination.SETTINGS -> SettingsScreen(
                    state = state,
                    biometricAuthenticator = biometricAuthenticator,
                    onSaveServer = viewModel::saveServerSettings,
                    onGenerateKeypair = viewModel::generateE2eeKeypair,
                    onRevealE2eeSecretKey = {
                        viewModel.requestRevealE2eeSecretKey(biometricAuthenticator)
                    },
                    onHideE2eeSecretKey = viewModel::hideE2eeSecretKey,
                    onToggleBiometricHotl = { enabled ->
                        viewModel.setBiometricHotlEnabled(enabled, biometricAuthenticator)
                    },
                    onDirectBotUriChange = viewModel::updateDirectBotUriInput,
                    onParseDirectBotUri = viewModel::parseDirectBotUri,
                    modifier = Modifier.weight(1f).fillMaxWidth(),
                )
            }
        }
    }
}

@Composable
private fun CompactWorkspace(
    state: GildUiState,
    viewModel: GildViewModel,
    biometricAuthenticator: BiometricAuthenticator,
) {
    val colors = GildTheme.colors
    Scaffold(
        containerColor = colors.bg,
        bottomBar = {
            NavigationBar(
                containerColor = colors.chrome,
                contentColor = colors.fg,
            ) {
                AppDestination.entries.forEach { dest ->
                    NavigationBarItem(
                        selected = state.destination == dest,
                        onClick = { viewModel.selectDestination(dest) },
                        icon = { Icon(dest.icon(), contentDescription = dest.label) },
                        label = { Text(dest.label) },
                        colors = NavigationBarItemDefaults.colors(
                            selectedIconColor = colors.accent,
                            selectedTextColor = colors.accentSoftFg,
                            indicatorColor = colors.accentSoft,
                            unselectedIconColor = colors.dim,
                            unselectedTextColor = colors.dim,
                        ),
                    )
                }
            }
        },
    ) { innerPadding ->
        Column(
            modifier = Modifier
                .fillMaxSize()
                .padding(innerPadding),
        ) {
            BannerStack(state = state, viewModel = viewModel)
            Box(modifier = Modifier.weight(1f).fillMaxWidth()) {
                when (state.destination) {
                    AppDestination.SIDEBAR -> SidebarScreen(
                        state = state,
                        onSelectSession = { viewModel.selectSession(it, navigateToChat = true) },
                        onSelectDirectBot = { viewModel.selectDirectBot(navigateToChat = true) },
                        onOpenSettings = { viewModel.selectDestination(AppDestination.SETTINGS) },
                        onRefresh = viewModel::refreshAll,
                    )
                    AppDestination.CHAT -> ChatScreen(
                        state = state,
                        onDraftChange = viewModel::updateComposerDraft,
                        onSend = viewModel::sendMessage,
                        onOpenTerminal = { viewModel.selectDestination(AppDestination.TERMINAL) },
                        onOpenInspector = { viewModel.selectDestination(AppDestination.INSPECTOR) },
                    )
                    AppDestination.INSPECTOR -> InspectorScreen(
                        state = state,
                        onSelectTab = viewModel::selectInspectorTab,
                        onSelectFactorySubTab = viewModel::selectFactorySubTab,
                        onSelectRun = viewModel::selectDagRun,
                        onSelectNode = viewModel::selectDagNode,
                        onClearSelectedNode = viewModel::clearSelectedNode,
                    )
                    AppDestination.TERMINAL -> TerminalScreen(
                        state = state,
                        onTerminalCommandDraftChange = viewModel::updateTerminalCommandDraft,
                        onSendKey = viewModel::sendTerminalKey,
                        onSendCommand = viewModel::sendTerminalCommand,
                    )
                    AppDestination.SETTINGS -> SettingsScreen(
                        state = state,
                        biometricAuthenticator = biometricAuthenticator,
                        onSaveServer = viewModel::saveServerSettings,
                        onGenerateKeypair = viewModel::generateE2eeKeypair,
                        onRevealE2eeSecretKey = {
                            viewModel.requestRevealE2eeSecretKey(biometricAuthenticator)
                        },
                        onHideE2eeSecretKey = viewModel::hideE2eeSecretKey,
                        onToggleBiometricHotl = { enabled ->
                            viewModel.setBiometricHotlEnabled(enabled, biometricAuthenticator)
                        },
                        onDirectBotUriChange = viewModel::updateDirectBotUriInput,
                        onParseDirectBotUri = viewModel::parseDirectBotUri,
                    )
                }
            }
        }
    }
}

@Composable
private fun BannerStack(
    state: GildUiState,
    viewModel: GildViewModel,
) {
    state.errorMessage?.let { msg ->
        InlineBanner(
            message = msg,
            isError = true,
            onDismiss = viewModel::dismissError,
            modifier = Modifier.padding(horizontal = 12.dp, vertical = 6.dp),
        )
    }
    state.statusMessage?.let { msg ->
        InlineBanner(
            message = msg,
            isError = false,
            onDismiss = viewModel::dismissStatus,
            modifier = Modifier.padding(horizontal = 12.dp, vertical = 6.dp),
        )
    }
}

@Composable
private fun VerticalDividerLine() {
    Box(
        modifier = Modifier
            .width(1.dp)
            .fillMaxHeight()
            .background(GildTheme.colors.border),
    )
}

private fun AppDestination.icon(): ImageVector = when (this) {
    AppDestination.SIDEBAR -> Icons.Rounded.Forum
    AppDestination.CHAT -> Icons.Rounded.ChatBubbleOutline
    AppDestination.INSPECTOR -> Icons.Rounded.AccountTree
    AppDestination.TERMINAL -> Icons.Rounded.Terminal
    AppDestination.SETTINGS -> Icons.Rounded.Settings
}
