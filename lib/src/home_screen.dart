import 'package:flutter/material.dart';
import 'app_controller.dart';
import 'back_nav.dart';
import 'ui_regions.dart';
import 'voice_call_controller.dart';
import 'widgets/answer_card.dart';
import 'widgets/bottom_status_bar.dart';
import 'widgets/chat_feed_view.dart';
import 'widgets/composer_bar.dart';
import 'widgets/connection_sheet.dart';
import 'widgets/drawer_tiles.dart';
import 'widgets/main_agent_icon_picker.dart';
import 'widgets/mobile_nav_chrome.dart';
import 'widgets/mobile_settings_view.dart';
import 'widgets/pad_machine_rail.dart';
import 'widgets/right_inspector_drawer.dart';
import 'widgets/session_actions_sheet.dart';
import 'widgets/session_context_bars.dart';
import 'widgets/terminal_view.dart';
import 'widgets/thread_inbox_view.dart';
import 'widgets/top_location_chip.dart';
import 'widgets/voice_call_overlay.dart';

class HerdrHomeScreen extends StatefulWidget {
  const HerdrHomeScreen({super.key, required this.controller});
  final HerdrAppController controller;

  @override
  State<HerdrHomeScreen> createState() => _HerdrHomeScreenState();
}

class _HerdrHomeScreenState extends State<HerdrHomeScreen> with WidgetsBindingObserver {
  final GlobalKey<ScaffoldState> _scaffoldKey = GlobalKey<ScaffoldState>();
  late final MobileVoiceCallController _voiceCall;
  MobileShellTab _mobileTab = MobileShellTab.thread;
  String? _machineFilter;
  String? _lastNonDoriAddress;
  bool _padInspectorOpen = false;

  @override
  void initState() {
    super.initState();
    _voiceCall = MobileVoiceCallController(widget.controller);
    WidgetsBinding.instance.addObserver(this);
  }

  @override
  void dispose() {
    _voiceCall.dispose();
    WidgetsBinding.instance.removeObserver(this);
    super.dispose();
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) => widget.controller.setAppActive(state == AppLifecycleState.resumed);

  void _openInspector(InspectorTab tab, bool isPad, bool isWideDesktop) {
    widget.controller.setInspectorTab(tab);
    widget.controller.refreshSidePanels();
    if (!isPad) {
      setState(() => _mobileTab = MobileShellTab.changes);
    } else if (!isWideDesktop) {
      setState(() => _padInspectorOpen = !_padInspectorOpen);
    }
  }

  void _handleMobileTabSelect(HerdrAppController c, MobileShellTab tab) {
    if (tab == MobileShellTab.direct) {
      final doriAddr = c.doriInfo?.address;
      if (doriAddr != null && doriAddr.isNotEmpty) {
        if (c.activeSession != null && !c.activeSession!.isDori) _lastNonDoriAddress = c.activeSession!.address;
        c.setViewMode(ChatViewMode.chat);
        c.selectSession(doriAddr);
        setState(() => _mobileTab = MobileShellTab.direct);
      }
      return;
    }
    if (tab == MobileShellTab.thread) {
      if (c.activeSession?.isDori == true) {
        final target = _lastNonDoriAddress ?? (c.rootSessions.isNotEmpty ? c.rootSessions.first.address : null);
        if (target != null && target.isNotEmpty) c.selectSession(target);
      }
      setState(() => _mobileTab = MobileShellTab.thread);
      return;
    }
    if (tab == MobileShellTab.changes) c.refreshSidePanels();
    setState(() => _mobileTab = tab);
  }

  Widget _buildPadThreadCanvas(HerdrAppController c, bool isWideDesktop) {
    final ch = c.channels;
    return Column(children: [
      ValueListenableBuilder<int>(valueListenable: ch.chrome, builder: (_, _, _) => SessionFeedBar(controller: c)),
      ValueListenableBuilder<int>(valueListenable: ch.status, builder: (_, _, _) {
        final g = resolveSessionGoalBar(session: c.activeSession, inspector: c.inspector);
        return g == null ? const SizedBox.shrink() : SessionGoalBar(summary: g, onOpenTab: (tab) => _openInspector(tab, true, isWideDesktop));
      }),
      VoiceCallBanner(call: _voiceCall),
      Expanded(child: RepaintBoundary(child: ValueListenableBuilder<int>(valueListenable: ch.feed, builder: (_, _, _) => c.activeViewMode == ChatViewMode.terminal ? NativeTerminalView(controller: c) : ChatFeedView(controller: c)))),
      ValueListenableBuilder<int>(valueListenable: ch.feed, builder: (_, _, _) => NeedsAnswerCard(controller: c)),
      ValueListenableBuilder<int>(valueListenable: ch.composer, builder: (_, _, _) => c.activeViewMode == ChatViewMode.terminal ? const SizedBox.shrink() : ComposerBar(controller: c, voiceCall: _voiceCall)),
      ValueListenableBuilder<int>(valueListenable: ch.status, builder: (_, _, _) => UnifiedBottomStatusBar(controller: c, onOpenInspectorTab: (tab) => _openInspector(tab, true, isWideDesktop))),
    ]);
  }

  Widget _buildPhoneBody(HerdrAppController c) {
    final ch = c.channels;
    if (_mobileTab == MobileShellTab.inbox) {
      return ValueListenableBuilder<int>(valueListenable: ch.chrome, builder: (_, _, _) => ThreadInboxView(
        controller: c, isPad: false, machineFilter: _machineFilter,
        onMachineFilterChanged: (m) => setState(() => _machineFilter = m),
        onSelectThread: (s) {
          if (!s.isDori) _lastNonDoriAddress = s.address;
          c.setViewMode(ChatViewMode.chat);
          setState(() => _mobileTab = s.isDori ? MobileShellTab.direct : MobileShellTab.thread);
        },
      ));
    }
    if (_mobileTab == MobileShellTab.changes) {
      return ValueListenableBuilder<int>(valueListenable: ch.inspector, builder: (_, _, _) => RightInspectorDrawer(controller: c, isPermanent: true));
    }
    if (_mobileTab == MobileShellTab.settings) {
      return ValueListenableBuilder<int>(valueListenable: ch.chrome, builder: (_, _, _) => MobileSettingsView(controller: c));
    }
    final showTerminal = _mobileTab == MobileShellTab.thread && c.activeSession != null && !c.activeSession!.isDori && c.activeViewMode == ChatViewMode.terminal;
    if (showTerminal) {
      return RepaintBoundary(child: ValueListenableBuilder<int>(valueListenable: ch.feed, builder: (_, _, _) => NativeTerminalView(controller: c)));
    }
    return Column(children: [
      VoiceCallBanner(call: _voiceCall),
      Expanded(child: RepaintBoundary(child: ValueListenableBuilder<int>(valueListenable: ch.feed, builder: (_, _, _) => ChatFeedView(controller: c)))),
      ValueListenableBuilder<int>(valueListenable: ch.feed, builder: (_, _, _) => NeedsAnswerCard(controller: c)),
      ValueListenableBuilder<int>(valueListenable: ch.composer, builder: (_, _, _) => ComposerBar(controller: c, voiceCall: _voiceCall)),
    ]);
  }

  BackAction _nextBackAction(bool isPad) => resolveInAppBackAction(
    isPad: isPad, drawerOpen: _scaffoldKey.currentState?.isDrawerOpen ?? false, endDrawerOpen: _scaffoldKey.currentState?.isEndDrawerOpen ?? false,
    padInspectorOpen: _padInspectorOpen, mobileTab: _mobileTab, machineFilter: _machineFilter, controller: widget.controller,
  );

  void _runBack(bool isPad) => executeInAppBackAction(
    action: _nextBackAction(isPad), context: context, controller: widget.controller,
    closePadInspector: () => setState(() => _padInspectorOpen = false),
    setMobileTab: (t) => setState(() => _mobileTab = t), clearMachineFilter: () => setState(() => _machineFilter = null),
  );

  @override
  Widget build(BuildContext context) {
    final c = widget.controller, ch = c.channels;
    final width = MediaQuery.of(context).size.width;
    final isPad = width >= 720, isWideDesktop = width >= 1120;
    final showPadInspector = isWideDesktop || (isPad && _padInspectorOpen);

    return ListenableBuilder(
      listenable: Listenable.merge([ch.feed, ch.inspector, ch.chrome]),
      builder: (context, _) {
        final canInAppBack = _nextBackAction(isPad) != BackAction.none;
        final session = c.activeSession;
        if (session != null && !session.isDori) _lastNonDoriAddress = session.address;
        final canTerminal = session != null && !session.isDori;
        final hasDirect = c.doriInfo != null;
        final directLabel = (c.doriInfo?.label.trim().isNotEmpty == true) ? c.doriInfo!.label.trim() : '다이렉트';

        return PopScope(
          canPop: !canInAppBack,
          onPopInvokedWithResult: (didPop, _) { if (!didPop) _runBack(isPad); },
          child: GestureDetector(
            behavior: HitTestBehavior.translucent,
            onTap: () => FocusManager.instance.primaryFocus?.unfocus(),
            child: Scaffold(
              key: _scaffoldKey,
              appBar: AppBar(
                toolbarHeight: isPad ? 52 : 50,
                automaticallyImplyLeading: false,
                leading: !isPad && _mobileTab != MobileShellTab.inbox && _mobileTab != MobileShellTab.direct && _mobileTab != MobileShellTab.settings
                    ? IconButton(
                        key: const Key('mobile-back-to-inbox-btn'),
                        tooltip: '세션 목록',
                        icon: const Icon(Icons.chevron_left_rounded, size: 26),
                        onPressed: () {
                          if (c.activeViewMode == ChatViewMode.terminal) { c.setViewMode(ChatViewMode.chat); return; }
                          setState(() => _mobileTab = MobileShellTab.inbox);
                        },
                      )
                    : null,
                titleSpacing: !isPad && _mobileTab != MobileShellTab.inbox && _mobileTab != MobileShellTab.direct && _mobileTab != MobileShellTab.settings ? 0 : 14,
                title: ValueListenableBuilder<int>(
                  valueListenable: ch.chrome,
                  builder: (_, _, _) {
                    final localLabel = resolveLocalMachineLabel(c.machines);
                    if (!isPad) {
                      return InkWell(
                        onTap: () => showConnectionSheet(context, c),
                        borderRadius: BorderRadius.circular(8),
                        child: Padding(padding: const EdgeInsets.symmetric(vertical: 4), child: MobileCompactHeaderTitle(controller: c, activeTab: _mobileTab, localMachineLabel: localLabel)),
                      );
                    }
                    final loc = resolveTopBarLocation(session: c.activeSession, doriInfo: c.doriInfo, localLabel: localLabel);
                    return InkWell(
                      onTap: () => showConnectionSheet(context, c),
                      borderRadius: BorderRadius.circular(8),
                      child: Padding(padding: const EdgeInsets.symmetric(vertical: 4), child: TopLocationChip(location: loc, mainAgentIcon: c.mainAgentIcon)),
                    );
                  },
                ),
                actions: isPad
                    ? [
                        ValueListenableBuilder<int>(valueListenable: ch.chrome, builder: (_, _, _) => IconButton(key: const Key('topbar-main-agent-icon-btn'), tooltip: '앱 아이콘 프리셋', onPressed: () => showMainAgentIconSheet(context, c), icon: MainAgentIconBadge(presetId: c.mainAgentIcon, size: 22))),
                        ValueListenableBuilder<int>(valueListenable: ch.chrome, builder: (_, _, _) => TopbarGithubPill(controller: c)),
                        IconButton(key: const Key('open-inspector-drawer-btn'), tooltip: '우측 인스펙터', onPressed: () => _openInspector(c.inspectorTab, true, isWideDesktop), icon: const Icon(Icons.vertical_split_rounded)),
                      ]
                    : [
                        if (_mobileTab == MobileShellTab.thread && canTerminal)
                          Padding(
                            padding: const EdgeInsets.only(right: 2),
                            child: Center(child: TopChatTerminalToggle(mode: c.activeViewMode, onChanged: c.setViewMode)),
                          ),
                        if (_mobileTab == MobileShellTab.inbox || _mobileTab == MobileShellTab.settings || session == null)
                          ValueListenableBuilder<int>(valueListenable: ch.chrome, builder: (_, _, _) => TopbarGithubPill(controller: c))
                        else
                          IconButton(key: const Key('session-actions-more-btn'), tooltip: '세션 메뉴', onPressed: () => showSessionActionsSheet(context, c, session), icon: const Icon(Icons.more_horiz_rounded)),
                      ],
              ),
              body: SafeArea(
                top: false,
                child: isPad
                    ? Row(children: [
                        ValueListenableBuilder<int>(valueListenable: ch.chrome, builder: (_, _, _) => PadMachineRail(controller: c, selectedMachine: _machineFilter, onSelectMachine: (m) => setState(() => _machineFilter = m))),
                        ValueListenableBuilder<int>(valueListenable: ch.chrome, builder: (_, _, _) => ThreadInboxView(controller: c, isPad: true, machineFilter: _machineFilter, onMachineFilterChanged: (m) => setState(() => _machineFilter = m))),
                        Expanded(child: _buildPadThreadCanvas(c, isWideDesktop)),
                        if (showPadInspector)
                          ValueListenableBuilder<int>(valueListenable: ch.inspector, builder: (_, _, _) => SizedBox(width: 340, child: RightInspectorDrawer(controller: c, isPermanent: true))),
                      ])
                    : IosEdgeBackWrapper(
                        enabled: canInAppBack,
                        onBack: () => _runBack(false),
                        child: Column(children: [
                          Expanded(child: _buildPhoneBody(c)),
                          ValueListenableBuilder<int>(
                            valueListenable: ch.chrome,
                            builder: (_, _, _) => c.latestAlert == null
                                ? const SizedBox.shrink()
                                : buildForegroundAlertBanner(
                                    context: context, alert: c.latestAlert!,
                                    onOpen: () {
                                      final a = c.latestAlert!.address;
                                      c.dismissAlert(); c.selectSession(a);
                                      setState(() => _mobileTab = a.startsWith('dori://') ? MobileShellTab.direct : MobileShellTab.thread);
                                    },
                                    onDismiss: c.dismissAlert,
                                  ),
                          ),
                          ValueListenableBuilder<int>(
                            valueListenable: ch.chrome,
                            builder: (_, _, _) => MobileBottomDock(
                              controller: c,
                              activeTab: _mobileTab,
                              blockedCount: c.blockedAgents.length,
                              hasDirect: hasDirect,
                              directLabel: directLabel,
                              onSelectTab: (tab) => _handleMobileTabSelect(c, tab),
                            ),
                          ),
                        ]),
                      ),
              ),
            ),
          ),
        );
      },
    );
  }
}
