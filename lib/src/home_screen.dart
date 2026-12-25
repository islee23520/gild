import 'package:flutter/material.dart';
import 'app_controller.dart';
import 'theme.dart';
import 'ui_regions.dart';
import 'widgets/answer_card.dart';
import 'widgets/bottom_status_bar.dart';
import 'widgets/chat_feed_view.dart';
import 'widgets/composer_bar.dart';
import 'widgets/connection_sheet.dart';
import 'widgets/right_inspector_drawer.dart';
import 'widgets/session_context_bars.dart';
import 'widgets/sessions_drawer.dart';
import 'widgets/terminal_view.dart';
import 'widgets/top_location_chip.dart';

class HerdrHomeScreen extends StatefulWidget {
  const HerdrHomeScreen({super.key, required this.controller});
  final HerdrAppController controller;

  @override
  State<HerdrHomeScreen> createState() => _HerdrHomeScreenState();
}

class _HerdrHomeScreenState extends State<HerdrHomeScreen> with WidgetsBindingObserver {
  final GlobalKey<ScaffoldState> _scaffoldKey = GlobalKey<ScaffoldState>();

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

  void _openInspector(InspectorTab tab, bool wide) {
    widget.controller.setInspectorTab(tab);
    widget.controller.refreshSidePanels();
    if (!wide) _scaffoldKey.currentState?.openEndDrawer();
  }

  @override
  Widget build(BuildContext context) {
    final p = HerdrPalette.of(context);
    final c = widget.controller;
    final ch = c.channels;
    final wide = MediaQuery.of(context).size.width >= 960;

    return Scaffold(
      key: _scaffoldKey,
      drawer: wide
          ? null
          : ValueListenableBuilder<int>(valueListenable: ch.chrome, builder: (_, _, _) => SessionsDrawer(controller: c)),
      endDrawer: wide
          ? null
          : ValueListenableBuilder<int>(valueListenable: ch.inspector, builder: (_, _, _) => RightInspectorDrawer(controller: c)),
      appBar: AppBar(
        leading: wide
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
            builder: (_, _, _) => c.demoMode
                ? Padding(
                    padding: const EdgeInsets.only(right: 2),
                    child: Center(
                      child: InkWell(
                        onTap: () => showConnectionSheet(context, c),
                        borderRadius: BorderRadius.circular(5),
                        child: Container(
                          padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 3),
                          decoration: BoxDecoration(
                            color: p.yellow.withValues(alpha: 0.16),
                            borderRadius: BorderRadius.circular(5),
                            border: Border.all(color: p.yellow.withValues(alpha: 0.45)),
                          ),
                          child: Text('DEMO', style: TextStyle(color: p.yellow, fontSize: 10, fontWeight: FontWeight.w700)),
                        ),
                      ),
                    ),
                  )
                : const SizedBox.shrink(),
          ),
          IconButton(
            key: const Key('open-inspector-drawer-btn'),
            tooltip: '우측 인스펙터 (홈 · Git · 설정)',
            onPressed: () => _openInspector(c.inspectorTab, wide),
            icon: const Icon(Icons.vertical_split_rounded),
          ),
        ],
      ),
      body: SafeArea(
        top: false,
        child: Row(
          children: [
            if (wide)
              ValueListenableBuilder<int>(
                valueListenable: ch.chrome,
                builder: (_, _, _) => SessionsDrawer(controller: c, isPermanent: true),
              ),
            Expanded(
              child: Column(
                children: [
                  ValueListenableBuilder<int>(
                    valueListenable: ch.chrome,
                    builder: (_, _, _) => Column(
                      mainAxisSize: MainAxisSize.min,
                      children: [
                        SessionFeedBar(controller: c),
                        if (!wide && c.navigableRootAgents.length > 1)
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
                          : SessionGoalBar(summary: goalSummary, onOpenTab: (tab) => _openInspector(tab, wide));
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
                      onOpenInspectorTab: (tab) => _openInspector(tab, wide),
                    ),
                  ),
                ],
              ),
            ),
            if (wide)
              ValueListenableBuilder<int>(
                valueListenable: ch.inspector,
                builder: (_, _, _) => RightInspectorDrawer(controller: c, isPermanent: true),
              ),
          ],
        ),
      ),
    );
  }
}
