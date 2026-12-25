import 'package:flutter/material.dart';
import 'app_controller.dart';
import 'ui_regions.dart';
import 'widgets/answer_card.dart';
import 'widgets/bottom_status_bar.dart';
import 'widgets/chat_feed_view.dart';
import 'widgets/composer_bar.dart';
import 'widgets/connection_sheet.dart';
import 'widgets/mobile_nav_chrome.dart';
import 'widgets/pad_machine_rail.dart';
import 'widgets/right_inspector_drawer.dart';
import 'widgets/session_context_bars.dart';
import 'widgets/sessions_drawer.dart';
import 'widgets/terminal_view.dart';
import 'widgets/thread_inbox_view.dart';
import 'widgets/top_location_chip.dart';

class HerdrHomeScreen extends StatefulWidget {
  const HerdrHomeScreen({super.key, required this.controller});
  final HerdrAppController controller;

  @override
  State<HerdrHomeScreen> createState() => _HerdrHomeScreenState();
}

class _HerdrHomeScreenState extends State<HerdrHomeScreen> with WidgetsBindingObserver {
  final GlobalKey<ScaffoldState> _scaffoldKey = GlobalKey<ScaffoldState>();
  MobileShellTab _mobileTab = MobileShellTab.thread;
  String? _machineFilter;
  bool _padInspectorOpen = false;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    super.dispose();
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    widget.controller.setAppActive(state == AppLifecycleState.resumed);
  }

  void _openInspector(InspectorTab tab, bool isPad, bool isWideDesktop) {
    widget.controller.setInspectorTab(tab);
    widget.controller.refreshSidePanels();
    if (!isPad) {
      _scaffoldKey.currentState?.openEndDrawer();
    } else if (!isWideDesktop) {
      setState(() => _padInspectorOpen = !_padInspectorOpen);
    }
  }

  Widget _buildThreadCanvas(HerdrAppController c, bool isPad, bool isWideDesktop) {
    final ch = c.channels;
    return Column(
      children: [
        ValueListenableBuilder<int>(
          valueListenable: ch.chrome,
          builder: (_, _, _) => Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              SessionFeedBar(controller: c),
              if (!isPad && c.navigableRootAgents.length > 1)
                QuickWorkspaceStrip(controller: c, localMachineLabel: resolveLocalMachineLabel(c.machines)),
            ],
          ),
        ),
        ValueListenableBuilder<int>(
          valueListenable: ch.status,
          builder: (_, _, _) {
            final goalSummary = resolveSessionGoalBar(session: c.activeSession, inspector: c.inspector);
            return goalSummary == null
                ? const SizedBox.shrink()
                : SessionGoalBar(summary: goalSummary, onOpenTab: (tab) => _openInspector(tab, isPad, isWideDesktop));
          },
        ),
        Expanded(
          child: RepaintBoundary(
            child: ValueListenableBuilder<int>(
              valueListenable: ch.feed,
              builder: (_, _, _) => c.activeViewMode == ChatViewMode.terminal
                  ? NativeTerminalView(controller: c)
                  : ChatFeedView(controller: c),
            ),
          ),
        ),
        ValueListenableBuilder<int>(
          valueListenable: ch.feed,
          builder: (_, _, _) => NeedsAnswerCard(controller: c),
        ),
        ValueListenableBuilder<int>(
          valueListenable: ch.composer,
          builder: (_, _, _) => ComposerBar(controller: c),
        ),
        ValueListenableBuilder<int>(
          valueListenable: ch.status,
          builder: (_, _, _) => UnifiedBottomStatusBar(
            controller: c,
            onOpenInspectorTab: (tab) => _openInspector(tab, isPad, isWideDesktop),
          ),
        ),
      ],
    );
  }

  @override
  Widget build(BuildContext context) {
    final c = widget.controller;
    final ch = c.channels;
    final width = MediaQuery.of(context).size.width;
    final isPad = width >= 720;
    final isWideDesktop = width >= 1120;
    final showPadInspector = isWideDesktop || (isPad && _padInspectorOpen);

    return Scaffold(
      key: _scaffoldKey,
      drawer: isPad
          ? null
          : ValueListenableBuilder<int>(valueListenable: ch.chrome, builder: (_, _, _) => SessionsDrawer(controller: c)),
      endDrawer: isPad
          ? null
          : ValueListenableBuilder<int>(valueListenable: ch.inspector, builder: (_, _, _) => RightInspectorDrawer(controller: c)),
      appBar: AppBar(
        leading: isPad
            ? null
            : IconButton(
                key: const Key('open-sessions-drawer-btn'),
                icon: const Icon(Icons.menu_rounded),
                onPressed: () => _scaffoldKey.currentState?.openDrawer(),
              ),
        titleSpacing: 4,
        title: ValueListenableBuilder<int>(
          valueListenable: ch.chrome,
          builder: (_, _, _) {
            final loc = resolveTopBarLocation(
              session: c.activeSession,
              doriInfo: c.doriInfo,
              localLabel: resolveLocalMachineLabel(c.machines),
            );
            return InkWell(
              onTap: () => showConnectionSheet(context, c),
              borderRadius: BorderRadius.circular(8),
              child: Padding(padding: const EdgeInsets.symmetric(vertical: 4), child: TopLocationChip(location: loc)),
            );
          },
        ),
        actions: [
          ValueListenableBuilder<int>(
            valueListenable: ch.chrome,
            builder: (_, _, _) => TopbarGithubPill(controller: c),
          ),
          IconButton(
            key: const Key('open-inspector-drawer-btn'),
            tooltip: '우측 인스펙터 (홈 · Git · DAG · 설정)',
            onPressed: () => _openInspector(c.inspectorTab, isPad, isWideDesktop),
            icon: const Icon(Icons.vertical_split_rounded),
          ),
        ],
      ),
      body: SafeArea(
        top: false,
        child: isPad
            ? Row(
                children: [
                  ValueListenableBuilder<int>(
                    valueListenable: ch.chrome,
                    builder: (_, _, _) => PadMachineRail(
                      controller: c,
                      selectedMachine: _machineFilter,
                      onSelectMachine: (m) => setState(() => _machineFilter = m),
                    ),
                  ),
                  ValueListenableBuilder<int>(
                    valueListenable: ch.chrome,
                    builder: (_, _, _) => ThreadInboxView(
                      controller: c,
                      isPad: true,
                      machineFilter: _machineFilter,
                      onMachineFilterChanged: (m) => setState(() => _machineFilter = m),
                    ),
                  ),
                  Expanded(child: _buildThreadCanvas(c, true, isWideDesktop)),
                  if (showPadInspector)
                    ValueListenableBuilder<int>(
                      valueListenable: ch.inspector,
                      builder: (_, _, _) => RightInspectorDrawer(controller: c, isPermanent: true),
                    ),
                ],
              )
            : Column(
                children: [
                  Expanded(
                    child: _mobileTab == MobileShellTab.inbox
                        ? ValueListenableBuilder<int>(
                            valueListenable: ch.chrome,
                            builder: (_, _, _) => ThreadInboxView(
                              controller: c,
                              isPad: false,
                              machineFilter: _machineFilter,
                              onMachineFilterChanged: (m) => setState(() => _machineFilter = m),
                              onSelectThread: (_) => setState(() => _mobileTab = MobileShellTab.thread),
                            ),
                          )
                        : _mobileTab == MobileShellTab.changes
                            ? ValueListenableBuilder<int>(
                                valueListenable: ch.inspector,
                                builder: (_, _, _) => RightInspectorDrawer(controller: c, isPermanent: true),
                              )
                            : _buildThreadCanvas(c, false, false),
                  ),
                  ValueListenableBuilder<int>(
                    valueListenable: ch.chrome,
                    builder: (_, _, _) => MobileBottomDock(
                      activeTab: _mobileTab,
                      blockedCount: c.blockedAgents.length,
                      onSelectTab: (tab) {
                        if (tab == MobileShellTab.changes) c.refreshSidePanels();
                        setState(() => _mobileTab = tab);
                      },
                    ),
                  ),
                ],
              ),
      ),
    );
  }
}
