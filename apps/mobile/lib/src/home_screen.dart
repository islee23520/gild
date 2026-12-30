import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'app_controller.dart';
import 'back_nav.dart';
import 'inbox_model.dart';
import 'keyboard_shortcuts.dart';
import 'models.dart';
import 'theme.dart';
import 'ui_regions.dart';
import 'viewport_layout.dart';
import 'voice_call_controller.dart';
import 'widgets/answer_card.dart';
import 'widgets/bottom_status_bar.dart';
import 'widgets/chat_feed_view.dart';
import 'widgets/composer_bar.dart';
import 'widgets/connection_sheet.dart';
import 'widgets/launch_sheet.dart';
import 'widgets/mobile_nav_chrome.dart';
import 'widgets/mobile_settings_view.dart';
import 'widgets/pad_focus_strip.dart';
import 'widgets/right_inspector_drawer.dart';
import 'widgets/session_actions_sheet.dart';
import 'widgets/sessions_drawer.dart';
import 'widgets/setup_onboarding_screen.dart';
import 'widgets/terminal_view.dart';
import 'widgets/thread_inbox_view.dart';
import 'widgets/top_location_chip.dart';
import 'widgets/voice_api_key_sheet.dart';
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
  int _navDirection = 1;
  Axis _sessionSwitchAxis = Axis.horizontal;
  int _sessionSwitchDir = 1;
  double _topBarDragDx = 0.0;
  double _topBarDragDy = 0.0;
  String? _machineFilter;
  String? _lastNonDoriAddress;
  bool _padSidebarOpen = true;
  bool _padInspectorOpen = false;
  bool _padWideInspectorDismissed = true;
  bool _padSidebarWidthTouched = false;
  final ValueNotifier<double> _padSidebarWidth = ValueNotifier<double>(kPadSidebarDefaultWidth);
  bool? _lastPhoneFormFactor;
  ViewportSpec? _lastViewportSpec;
  bool _drawerOpen = false;

  @override
  void initState() {
    super.initState();
    _voiceCall = MobileVoiceCallController(
      widget.controller,
      onApiKeyRequired: _showVoiceKeyGate,
    );
    widget.controller.onRemoteNavigate = _onRemoteNavigate;
    widget.controller.setActiveNavTab(_navTabName(_mobileTab));
    WidgetsBinding.instance.addObserver(this);
    _loadPadSidebarWidth();
  }

  void _openSettingsForVoiceKey() {
    if (!mounted) return;
    if (_lastViewportSpec?.isPad == true) {
      _openPadSettingsSheet(widget.controller);
    } else {
      _handleMobileTabSelect(widget.controller, MobileShellTab.settings);
    }
  }

  void _showVoiceKeyGate() {
    if (!mounted) return;
    showVoiceApiKeyRequiredSheet(
      context,
      onOpenSettings: _openSettingsForVoiceKey,
      onOpenGuide: () => openSetupGuideScreen(context, widget.controller),
    );
  }

  Future<void> _loadPadSidebarWidth() async {
    try {
      final prefs = await SharedPreferences.getInstance();
      final saved = prefs.getDouble(kPadSidebarWidthPrefsKey);
      if (!mounted || _padSidebarWidthTouched || saved == null || !saved.isFinite) return;
      _padSidebarWidth.value = clampPreferredPadSidebarWidth(saved);
    } catch (_) {}
  }

  Future<void> _persistPadSidebarWidth(double width) async {
    _padSidebarWidthTouched = true;
    final clamped = clampPreferredPadSidebarWidth(width);
    _padSidebarWidth.value = clamped;
    try {
      final prefs = await SharedPreferences.getInstance();
      await prefs.setDouble(kPadSidebarWidthPrefsKey, clamped);
    } catch (_) {}
  }

  void _autoHidePadSidebar() {
    _padSidebarWidthTouched = true;
    if (!mounted || !_padSidebarOpen) return;
    setState(() => _padSidebarOpen = false);
  }

  @override
  void dispose() {
    if (widget.controller.onRemoteNavigate == _onRemoteNavigate) widget.controller.onRemoteNavigate = null;
    _padSidebarWidth.dispose();
    _voiceCall.dispose();
    WidgetsBinding.instance.removeObserver(this);
    super.dispose();
  }

  String _navTabName(MobileShellTab tab) => switch (tab) {
    MobileShellTab.inbox => 'home',
    MobileShellTab.direct => 'dori',
    MobileShellTab.settings => 'settings',
    MobileShellTab.thread || MobileShellTab.changes => 'chat',
  };

  static int _tabOrder(MobileShellTab tab) => switch (tab) {
    MobileShellTab.direct => 0,
    MobileShellTab.inbox => 1,
    MobileShellTab.thread => 2,
    MobileShellTab.changes => 3,
    MobileShellTab.settings => 4,
  };

  void _setMobileTabAnimated(MobileShellTab next) {
    if (next == _mobileTab) return;
    final dir = _tabOrder(next) >= _tabOrder(_mobileTab) ? 1 : -1;
    setState(() {
      _navDirection = dir;
      _mobileTab = next;
    });
  }

  void _onRemoteNavigate({required String tab, String? address, ChatViewMode? viewMode, required String notice}) {
    if (!mounted) return;
    final nextShell = switch (tab) {
      'home' => MobileShellTab.inbox,
      'dori' => MobileShellTab.direct,
      'settings' => MobileShellTab.settings,
      _ => MobileShellTab.thread,
    };
    if (address != null && address.isNotEmpty && !address.startsWith('dori://')) _lastNonDoriAddress = address;
    _setMobileTabAnimated(nextShell);
    if (notice.isNotEmpty) {
      ScaffoldMessenger.maybeOf(context)?.showSnackBar(
        SnackBar(content: Text(notice), duration: const Duration(seconds: 3)),
      );
    }
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.resumed) {
      widget.controller.setAppActive(true);
    } else if (state == AppLifecycleState.paused ||
        state == AppLifecycleState.hidden ||
        state == AppLifecycleState.detached) {
      widget.controller.setAppActive(false);
    }
    // Transient `inactive` (e.g. Flip cover<->inner fold/unfold handoff) keeps
    // active SSE and E2EE sessions alive without reconnect drops.
  }

  void _handleDrawerChanged(bool isOpened) {
    if (isOpened) {
      FocusManager.instance.primaryFocus?.unfocus();
      SystemChannels.textInput.invokeMethod('TextInput.hide');
    }
    if (_drawerOpen != isOpened && mounted) {
      setState(() => _drawerOpen = isOpened);
    }
  }

  void _handleDrawerSessionSelected(String addr) {
    final nextTab = addr.startsWith('dori://') ? MobileShellTab.direct : MobileShellTab.thread;
    if (_mobileTab != nextTab) _setMobileTabAnimated(nextTab);
  }

  void _openMobileDrawer() {
    FocusManager.instance.primaryFocus?.unfocus();
    SystemChannels.textInput.invokeMethod('TextInput.hide');
    _scaffoldKey.currentState?.openDrawer();
  }

  void _syncViewportTransition(ViewportSpec vp) {
    final prev = _lastViewportSpec;
    final isPhoneForm = isPhoneFormFactor(Size(vp.width, vp.height));
    final formChanged = _lastPhoneFormFactor != isPhoneForm;
    if (!formChanged && prev != null && prev.sameBucketAs(vp)) return;
    final tierChanged = prev != null && prev.tier != vp.tier;
    final leftPad = prev != null && prev.isPad && !vp.isPad;
    final enteredCover = prev != null && !prev.isCover && vp.isCover;
    _lastViewportSpec = vp;
    _lastPhoneFormFactor = isPhoneForm;
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (!mounted) return;
      if (formChanged) {
        SystemChrome.setPreferredOrientations(preferredOrientationsForSize(Size(vp.width, vp.height))).ignore();
      }
      widget.controller.updateViewportSpec(vp);
      if (tierChanged && (leftPad || enteredCover)) {
        final st = _scaffoldKey.currentState;
        if (st?.isDrawerOpen == true) st?.closeDrawer();
        if (st?.isEndDrawerOpen == true) st?.closeEndDrawer();
        if (_padInspectorOpen && leftPad) setState(() => _padInspectorOpen = false);
      }
    });
  }

  void _focusSessionAnimated(HerdrAppController c, TerminalSession target, {required Axis axis, required int direction}) {
    if (target.address == c.activeAddress) return;
    if (!target.isDori) _lastNonDoriAddress = target.address;
    setState(() {
      _sessionSwitchAxis = axis;
      _sessionSwitchDir = direction >= 0 ? 1 : -1;
    });
    c.selectSession(target.address);
  }

  void _stepSessionFocus(HerdrAppController c, int delta, {required Axis axis, bool wrap = false}) {
    final sessions = resolveSwitchableSessions(
      rootSessions: c.rootSessions,
      machineFilter: _machineFilter,
      archivedKeys: c.sidebarState.archivedKeys,
      renderedOrder: c.renderedSessionOrder,
    );
    final next = resolveAdjacentSession(sessions, c.activeAddress, delta, wrap: wrap);
    if (next == null) return;
    _focusSessionAnimated(c, next, axis: axis, direction: delta >= 0 ? 1 : -1);
  }

  void _selectSessionIndex(HerdrAppController c, int zeroBasedIdx) {
    final sessions = resolveSwitchableSessions(
      rootSessions: c.rootSessions,
      machineFilter: _machineFilter,
      archivedKeys: c.sidebarState.archivedKeys,
      renderedOrder: c.renderedSessionOrder,
    );
    if (zeroBasedIdx < 0 || zeroBasedIdx >= sessions.length) return;
    _focusSessionAnimated(c, sessions[zeroBasedIdx], axis: Axis.horizontal, direction: 1);
  }

  void _stepWorkspaceFocus(HerdrAppController c, int delta) {
    final sessions = resolveSwitchableSessions(
      rootSessions: c.rootSessions,
      machineFilter: _machineFilter,
      archivedKeys: c.sidebarState.archivedKeys,
      renderedOrder: c.renderedSessionOrder,
    );
    final next = resolveNextWorkspaceSession(sessions, c.activeSession, delta);
    if (next == null) return;
    _focusSessionAnimated(c, next, axis: Axis.vertical, direction: delta >= 0 ? 1 : -1);
  }

  void _openInspector(InspectorTab tab, bool isPad, bool isWideDesktop) {
    widget.controller.setInspectorTab(tab);
    widget.controller.refreshSidePanels();
    if (!isPad) {
      _setMobileTabAnimated(MobileShellTab.changes);
    } else if (isWideDesktop) {
      setState(() => _padWideInspectorDismissed = !_padWideInspectorDismissed);
    } else {
      setState(() => _padInspectorOpen = !_padInspectorOpen);
    }
  }

  void _handleMobileTabSelect(HerdrAppController c, MobileShellTab tab) {
    if (tab == MobileShellTab.direct) {
      final doriAddr = c.doriInfo?.address;
      if (doriAddr != null && doriAddr.isNotEmpty) {
        if (c.activeSession != null && !c.activeSession!.isDori) _lastNonDoriAddress = c.activeSession!.address;
        c.selectSession(doriAddr);
        _setMobileTabAnimated(MobileShellTab.direct);
        c.setActiveNavTab('dori');
      }
      return;
    }
    if (tab == MobileShellTab.thread) {
      if (c.activeSession?.isDori == true) {
        final target = _lastNonDoriAddress ?? (c.rootSessions.isNotEmpty ? c.rootSessions.first.address : null);
        if (target != null && target.isNotEmpty) c.selectSession(target);
      }
      _setMobileTabAnimated(MobileShellTab.thread);
      c.setActiveNavTab('chat');
      return;
    }
    if (tab == MobileShellTab.changes) c.refreshSidePanels();
    _setMobileTabAnimated(tab);
    c.setActiveNavTab(_navTabName(tab));
  }

  void _openPadSettingsSheet(HerdrAppController c) {
    showModalBottomSheet<void>(
      context: context,
      isScrollControlled: true,
      useSafeArea: true,
      showDragHandle: true,
      constraints: const BoxConstraints(maxWidth: 560),
      builder: (_) => SizedBox(
        key: const Key('pad-settings-sheet'),
        height: MediaQuery.sizeOf(context).height * 0.78,
        child: MobileSettingsView(controller: c),
      ),
    );
  }

  Widget _buildPadCollapsedInspectorRail(HerdrAppController c, bool isWideDesktop) {
    final p = HerdrPalette.of(context);
    final hasActivity = c.diffFiles.isNotEmpty || c.dagState.activeCount > 0 || (c.inspector?.todos.isNotEmpty ?? false);
    final dotColor = c.blockedAgents.isNotEmpty ? p.yellow : (hasActivity ? p.green : null);
    return Tooltip(
      message: '우측 인스펙터 열기',
      child: Material(
        color: p.chrome,
        child: InkWell(
          key: const Key('pad-collapsed-inspector-rail'),
          onTap: () => _openInspector(c.inspectorTab, true, isWideDesktop),
          child: Container(
            width: 34.0,
            decoration: BoxDecoration(
              border: Border(left: BorderSide(color: p.hairline)),
            ),
            padding: const EdgeInsets.symmetric(vertical: 12),
            child: Column(
              children: [
                Icon(Icons.chevron_left_rounded, size: 15, color: p.dim),
                const SizedBox(height: 10),
                RotatedBox(
                  quarterTurns: 1,
                  child: Text(
                    'INSPECT',
                    style: TextStyle(
                      color: p.dim,
                      fontSize: 10,
                      fontWeight: FontWeight.w600,
                      letterSpacing: 1.4,
                    ),
                  ),
                ),
                if (dotColor != null) ...[
                  const SizedBox(height: 10),
                  Container(
                    width: 6,
                    height: 6,
                    decoration: BoxDecoration(color: dotColor, shape: BoxShape.circle),
                  ),
                ],
                const Spacer(),
                Icon(Icons.view_sidebar_outlined, size: 16, color: p.dim),
              ],
            ),
          ),
        ),
      ),
    );
  }

  Widget _buildPadThreadCanvas(HerdrAppController c, bool isWideDesktop) {
    final ch = c.channels;
    return Column(children: [
      VoiceCallBanner(call: _voiceCall),
      Expanded(
        child: RepaintBoundary(
          child: ValueListenableBuilder<int>(
            valueListenable: ch.chrome,
            builder: (_, _, _) => c.activeViewMode == ChatViewMode.terminal
                ? NativeTerminalView(controller: c)
                : ValueListenableBuilder<int>(valueListenable: ch.feed, builder: (_, _, _) => ChatFeedView(controller: c)),
          ),
        ),
      ),
      ValueListenableBuilder<int>(valueListenable: ch.feed, builder: (_, _, _) => NeedsAnswerCard(controller: c)),
      ValueListenableBuilder<int>(valueListenable: ch.composer, builder: (_, _, _) => c.activeViewMode == ChatViewMode.terminal ? const SizedBox.shrink() : ComposerBar(controller: c, voiceCall: _voiceCall)),
      ValueListenableBuilder<int>(valueListenable: ch.status, builder: (_, _, _) => UnifiedBottomStatusBar(controller: c, onOpenInspectorTab: (tab) => _openInspector(tab, true, isWideDesktop))),
    ]);
  }

  Widget _buildPhoneBody(HerdrAppController c, ViewportSpec vp) {
    final ch = c.channels;
    if (_mobileTab == MobileShellTab.inbox) {
      return ValueListenableBuilder<int>(valueListenable: ch.chrome, builder: (_, _, _) => ThreadInboxView(
        controller: c, isPad: false, machineFilter: _machineFilter,
        onMachineFilterChanged: (m) => setState(() => _machineFilter = m),
        onSelectThread: (s) {
          if (!s.isDori) _lastNonDoriAddress = s.address;
          _setMobileTabAnimated(s.isDori ? MobileShellTab.direct : MobileShellTab.thread);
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

    Widget wrapSessionTransition(Widget child) => AnimatedSwitcher(
      duration: const Duration(milliseconds: 200),
      reverseDuration: const Duration(milliseconds: 160),
      switchInCurve: Curves.easeOutCubic,
      switchOutCurve: Curves.easeInCubic,
      transitionBuilder: (node, anim) {
        final isIncoming = node.key == child.key;
        final shift = isIncoming ? (_sessionSwitchDir * 0.14) : (-_sessionSwitchDir * 0.10);
        final begin = _sessionSwitchAxis == Axis.vertical ? Offset(0, shift) : Offset(shift, 0);
        return FadeTransition(
          opacity: anim,
          child: SlideTransition(position: Tween<Offset>(begin: begin, end: Offset.zero).animate(anim), child: node),
        );
      },
      child: child,
    );

    if (showTerminal) {
      return Column(children: [
        if (!(vp.isCover && vp.keyboardVisible))
          ValueListenableBuilder<int>(
            valueListenable: ch.status,
            builder: (_, _, _) => MobileQuotaStrip(controller: c, onOpenInspectorTab: (tab) => _openInspector(tab, false, false)),
          ),
        Expanded(
          child: wrapSessionTransition(
            RepaintBoundary(
              key: ValueKey('session-term-${c.activeAddress}'),
              child: NativeTerminalView(controller: c, viewport: vp, paused: _drawerOpen),
            ),
          ),
        ),
      ]);
    }
    if (vp.isFlexHalf && vp.hingeBounds != null) {
      return Column(
        key: const Key('flip-flex-half-layout'),
        children: [
          SizedBox(
            height: vp.flexTopHeight,
            child: Column(children: [
              VoiceCallBanner(call: _voiceCall),
              Expanded(
                child: wrapSessionTransition(
                  RepaintBoundary(
                    key: ValueKey('session-flex-${c.activeAddress}'),
                    child: ValueListenableBuilder<int>(valueListenable: ch.feed, builder: (_, _, _) => ChatFeedView(controller: c)),
                  ),
                ),
              ),
            ]),
          ),
          if (vp.flexHingeGap > 0) SizedBox(height: vp.flexHingeGap),
          Expanded(
            child: Column(
              mainAxisAlignment: MainAxisAlignment.end,
              children: [
                Flexible(child: SingleChildScrollView(child: ValueListenableBuilder<int>(valueListenable: ch.feed, builder: (_, _, _) => NeedsAnswerCard(controller: c)))),
                ValueListenableBuilder<int>(valueListenable: ch.composer, builder: (_, _, _) => ComposerBar(controller: c, voiceCall: _voiceCall, viewport: vp)),
              ],
            ),
          ),
        ],
      );
    }
    return Column(children: [
      VoiceCallBanner(call: _voiceCall),
      if (!(vp.isCover && vp.keyboardVisible))
        ValueListenableBuilder<int>(
          valueListenable: ch.status,
          builder: (_, _, _) => MobileQuotaStrip(controller: c, onOpenInspectorTab: (tab) => _openInspector(tab, false, false)),
        ),
      Expanded(
        child: RepaintBoundary(
          child: ValueListenableBuilder<int>(valueListenable: ch.feed, builder: (_, _, _) => ChatFeedView(controller: c)),
        ),
      ),
      if (!(vp.isCover && vp.keyboardVisible))
        ConstrainedBox(
          constraints: BoxConstraints(maxHeight: vp.isCover ? 96 : double.infinity),
          child: SingleChildScrollView(
            child: ValueListenableBuilder<int>(valueListenable: ch.feed, builder: (_, _, _) => NeedsAnswerCard(controller: c)),
          ),
        ),
      ValueListenableBuilder<int>(valueListenable: ch.composer, builder: (_, _, _) => ComposerBar(controller: c, voiceCall: _voiceCall, viewport: vp)),
    ]);
  }

  BackAction _nextBackAction(bool isPad) => resolveInAppBackAction(
    isPad: isPad, drawerOpen: _scaffoldKey.currentState?.isDrawerOpen ?? false, endDrawerOpen: _scaffoldKey.currentState?.isEndDrawerOpen ?? false,
    padInspectorOpen: _padInspectorOpen, mobileTab: _mobileTab, machineFilter: _machineFilter, controller: widget.controller,
  );

  void _runBack(bool isPad) => executeInAppBackAction(
    action: _nextBackAction(isPad), context: context, controller: widget.controller,
    closePadInspector: () => setState(() => _padInspectorOpen = false),
    setMobileTab: _setMobileTabAnimated, clearMachineFilter: () => setState(() => _machineFilter = null),
  );

  @override
  Widget build(BuildContext context) {
    final c = widget.controller, ch = c.channels;
    final vp = ViewportSpec.of(context);
    _syncViewportTransition(vp);
    final isPad = vp.isPad, isWideDesktop = vp.isWideDesktop;
    final showPadInspector = (isWideDesktop && !_padWideInspectorDismissed) || (isPad && !isWideDesktop && _padInspectorOpen);

    final mobileDrawer = isPad
        ? null
        : _MobileSessionsDrawerHost(
            controller: c,
            onSessionSelected: _handleDrawerSessionSelected,
          );
    final padRightInspectorWidth = showPadInspector ? (isWideDesktop ? 336.0 : 300.0) : 34.0;
    final padSidebarHost = (isPad && _padSidebarOpen)
        ? _PadPermanentSidebarHost(
            controller: c,
            widthNotifier: _padSidebarWidth,
            screenWidth: vp.width,
            rightInspectorWidth: padRightInspectorWidth,
          )
        : null;

    return ListenableBuilder(
      listenable: Listenable.merge([ch.feed, ch.inspector, ch.chrome]),
      child: mobileDrawer,
      builder: (context, drawerChild) {
        final canInAppBack = _nextBackAction(isPad) != BackAction.none;
        final session = c.activeSession;
        if (session != null && !session.isDori) _lastNonDoriAddress = session.address;
        final canTerminal = session != null && !session.isDori;
        final hasDirect = c.doriInfo != null;
        final directLabel = (c.doriInfo?.label.trim().isNotEmpty == true) ? c.doriInfo!.label.trim() : '다이렉트';

        final shortcutBindings = buildDesktopParityShortcutBindings(
          onToggleThread: () {
            if (!canTerminal || session.isAgent == false) return;
            c.setViewMode(c.activeViewMode == ChatViewMode.terminal ? ChatViewMode.chat : ChatViewMode.terminal);
          },
          onAgentPrev: () => _stepSessionFocus(c, -1, axis: Axis.vertical, wrap: true),
          onAgentNext: () => _stepSessionFocus(c, 1, axis: Axis.vertical, wrap: true),
          onSpacePrev: () => _stepWorkspaceFocus(c, -1),
          onSpaceNext: () => _stepWorkspaceFocus(c, 1),
          onTabPrev: () => _stepSessionFocus(c, -1, axis: Axis.horizontal, wrap: true),
          onTabNext: () => _stepSessionFocus(c, 1, axis: Axis.horizontal, wrap: true),
          onSelectTabIndex: (idx) => _selectSessionIndex(c, idx),
          onFocusInput: () {
            if (session != null && !session.isDori && !session.isAgent) return;
            if (c.activeViewMode == ChatViewMode.terminal) c.setViewMode(ChatViewMode.chat);
            if (!isPad && _mobileTab != MobileShellTab.thread && _mobileTab != MobileShellTab.direct) {
              _setMobileTabAnimated(MobileShellTab.thread);
            }
            c.requestComposerFocus();
          },
          onResume: () => showLaunchSessionSheet(context, c, initialTab: 'resume'),
          onLatest: () => c.requestScrollToBottom(instant: true),
          onNewChat: () => showLaunchSessionSheet(context, c),
          onToggleVoice: () {
            if (_voiceCall.active) {
              _voiceCall.endCall();
            } else {
              _voiceCall.startCall();
            }
          },
          onToggleSidebar: () {
            if (isPad) {
              setState(() => _padSidebarOpen = !_padSidebarOpen);
            } else {
              final st = _scaffoldKey.currentState;
              if (st?.isDrawerOpen == true) {
                st?.closeDrawer();
              } else {
                _openMobileDrawer();
              }
            }
          },
          onShowHelp: () => showKeyboardShortcutsSheet(context),
        );

        return CallbackShortcuts(
          bindings: shortcutBindings,
          child: Focus(
            autofocus: true,
            child: PopScope(
          canPop: !canInAppBack,
          onPopInvokedWithResult: (didPop, _) { if (!didPop) _runBack(isPad); },
          child: GestureDetector(
            behavior: HitTestBehavior.translucent,
            onTap: () {
              final inTerm = !isPad && _mobileTab == MobileShellTab.thread && canTerminal && c.activeViewMode == ChatViewMode.terminal;
              if (!inTerm && !_drawerOpen) FocusManager.instance.primaryFocus?.unfocus();
            },
            child: Stack(
              children: [
                Scaffold(
              key: _scaffoldKey,
              onDrawerChanged: isPad ? null : _handleDrawerChanged,
              drawer: drawerChild,
              drawerEnableOpenDragGesture: !isPad && !(canTerminal && c.activeViewMode == ChatViewMode.terminal),
              appBar: vp.hideAppBar
                  ? null
                  : PreferredSize(
                      preferredSize: Size.fromHeight(vp.appBarHeight),
                      child: GestureDetector(
                        key: const Key('mobile-topbar-swipe-zone'),
                        behavior: HitTestBehavior.translucent,
                        onHorizontalDragStart: (!isPad && !vp.keyboardVisible) ? (_) => _topBarDragDx = 0.0 : null,
                        onHorizontalDragUpdate: (!isPad && !vp.keyboardVisible) ? (d) => _topBarDragDx += d.delta.dx : null,
                        onHorizontalDragCancel: () => _topBarDragDx = 0.0,
                        onHorizontalDragEnd: (!isPad && !vp.keyboardVisible)
                            ? (d) {
                                final dx = _topBarDragDx;
                                _topBarDragDx = 0.0;
                                final vx = d.primaryVelocity ?? 0.0;
                                final strong = dx.abs() >= 64 || (vx.abs() >= 360 && dx.abs() >= 32);
                                if (!strong) return;
                                final delta = (dx != 0 ? dx : vx) < 0 ? 1 : -1;
                                final next = resolveAdjacentMobileTab(_mobileTab, delta, hasDirect: hasDirect);
                                if (next != null) {
                                  HapticFeedback.selectionClick();
                                  _handleMobileTabSelect(c, next);
                                }
                              }
                            : null,
                        onVerticalDragStart: (!isPad && _mobileTab == MobileShellTab.thread) ? (_) => _topBarDragDy = 0.0 : null,
                        onVerticalDragUpdate: (!isPad && _mobileTab == MobileShellTab.thread) ? (d) => _topBarDragDy += d.delta.dy : null,
                        onVerticalDragCancel: () => _topBarDragDy = 0.0,
                        onVerticalDragEnd: (!isPad && _mobileTab == MobileShellTab.thread)
                            ? (d) {
                                final dy = _topBarDragDy;
                                _topBarDragDy = 0.0;
                                final vy = d.primaryVelocity ?? 0.0;
                                final strong = dy.abs() >= 36 || (vy.abs() >= 280 && dy.abs() >= 18);
                                if (!strong) return;
                                final delta = (dy != 0 ? dy : vy) > 0 ? 1 : -1;
                                HapticFeedback.selectionClick();
                                _stepSessionFocus(c, delta, axis: Axis.vertical, wrap: true);
                              }
                            : null,
                        child: AppBar(
                toolbarHeight: vp.appBarHeight,
                automaticallyImplyLeading: false,
                leading: isPad
                    ? IconButton(
                        key: const Key('pad-toggle-sidebar-btn'),
                        tooltip: _padSidebarOpen ? '사이드바 접기' : '사이드바 펼치기',
                        icon: Icon(_padSidebarOpen ? Icons.menu_open_rounded : Icons.menu_rounded, size: 22),
                        onPressed: () => setState(() => _padSidebarOpen = !_padSidebarOpen),
                      )
                    : IconButton(
                        key: const Key('mobile-open-sidebar-btn'),
                        tooltip: '좌측 사이드바 열기',
                        icon: Icon(Icons.menu_rounded, size: vp.isCompactHeight ? 20 : 22),
                        onPressed: _openMobileDrawer,
                      ),
                titleSpacing: !isPad ? 0 : (vp.isCover ? 10 : 14),
                title: ValueListenableBuilder<int>(
                  valueListenable: ch.chrome,
                  builder: (_, _, _) {
                    final localLabel = resolveLocalMachineLabel(c.machines);
                    if (!isPad) {
                      return InkWell(
                        onTap: () => showConnectionSheet(context, c),
                        borderRadius: BorderRadius.circular(8),
                        child: Padding(padding: const EdgeInsets.symmetric(vertical: 2), child: MobileCompactHeaderTitle(controller: c, activeTab: _mobileTab, localMachineLabel: localLabel, compact: vp.isCompactHeight)),
                      );
                    }
                    if (!_padSidebarOpen) {
                      return PadTopQuickStrip(
                        controller: c,
                        onSelectAddress: (addr) => c.selectSession(addr),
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
                        if (canTerminal) ...[
                          TextButton(
                            key: const Key('pad-header-diff-btn'),
                            style: TextButton.styleFrom(
                              padding: const EdgeInsets.symmetric(horizontal: 8),
                              minimumSize: const Size(0, 32),
                              tapTargetSize: MaterialTapTargetSize.shrinkWrap,
                            ),
                            onPressed: () => _openInspector(InspectorTab.diff, true, isWideDesktop),
                            child: Text(
                              c.diffFiles.isNotEmpty ? 'Diff · ${c.diffFiles.length}' : 'Diff',
                              style: TextStyle(color: Theme.of(context).colorScheme.onSurface.withValues(alpha: 0.72), fontSize: 12, fontWeight: FontWeight.w500),
                            ),
                          ),
                          if (session.isAgent)
                            Padding(
                              padding: const EdgeInsets.only(right: 6),
                              child: Center(child: TopChatTerminalToggle(mode: c.activeViewMode, onChanged: c.setViewMode)),
                            ),
                        ],
                        if (session != null && !session.isDori)
                          IconButton(key: const Key('session-actions-more-btn'), tooltip: '세션 메뉴', onPressed: () => showSessionActionsSheet(context, c, session), icon: const Icon(Icons.more_horiz_rounded)),
                        ValueListenableBuilder<int>(valueListenable: ch.chrome, builder: (_, _, _) => TopbarGithubPill(controller: c)),
                        IconButton(key: const Key('pad-settings-btn'), tooltip: '설정', onPressed: () => _openPadSettingsSheet(c), icon: const Icon(Icons.settings_outlined, size: 20)),
                        IconButton(key: const Key('open-inspector-drawer-btn'), tooltip: showPadInspector ? '우측 패널 닫기' : '우측 패널 열기', onPressed: () => _openInspector(c.inspectorTab, true, isWideDesktop), icon: Icon(showPadInspector ? Icons.view_sidebar_rounded : Icons.view_sidebar_outlined)),
                      ]
                    : [
                        if (_mobileTab == MobileShellTab.thread && canTerminal && session.isAgent)
                          Padding(
                            padding: const EdgeInsets.only(right: 2),
                            child: Center(child: TopChatTerminalToggle(mode: c.activeViewMode, onChanged: c.setViewMode, compact: vp.compactTopToggle)),
                          ),
                        if (_mobileTab == MobileShellTab.thread && canTerminal && !vp.isCover)
                          TextButton(
                            key: const Key('mobile-header-diff-btn'),
                            style: TextButton.styleFrom(
                              padding: const EdgeInsets.symmetric(horizontal: 6),
                              minimumSize: const Size(0, 30),
                              tapTargetSize: MaterialTapTargetSize.shrinkWrap,
                            ),
                            onPressed: () => _openInspector(InspectorTab.diff, false, false),
                            child: Text('Diff', style: TextStyle(color: Theme.of(context).colorScheme.onSurface.withValues(alpha: 0.72), fontSize: 12, fontWeight: FontWeight.w500)),
                          ),
                        if (_mobileTab == MobileShellTab.inbox || _mobileTab == MobileShellTab.settings || session == null)
                          ValueListenableBuilder<int>(valueListenable: ch.chrome, builder: (_, _, _) => TopbarGithubPill(controller: c))
                        else
                          IconButton(key: const Key('session-actions-more-btn'), tooltip: '세션 메뉴', onPressed: () => showSessionActionsSheet(context, c, session), icon: const Icon(Icons.more_horiz_rounded)),
                      ],
                        ),
                      ),
                    ),
              body: SafeArea(
                top: vp.hideAppBar,
                child: isPad
                    ? LayoutBuilder(
                        builder: (context, constraints) {
                          final bodyWidth = constraints.maxWidth.isFinite ? constraints.maxWidth : vp.width;
                          final rightInspectorWidth = showPadInspector ? (isWideDesktop ? 336.0 : 300.0) : 34.0;
                          return Stack(
                            children: [
                              Row(children: [
                                ?padSidebarHost,
                                Expanded(child: _buildPadThreadCanvas(c, isWideDesktop)),
                                if (showPadInspector)
                                  ValueListenableBuilder<int>(
                                    valueListenable: ch.inspector,
                                    builder: (_, _, _) => SizedBox(
                                      width: rightInspectorWidth,
                                      child: RightInspectorDrawer(controller: c, isPermanent: true),
                                    ),
                                  )
                                else
                                  ValueListenableBuilder<int>(
                                    valueListenable: ch.inspector,
                                    builder: (_, _, _) => _buildPadCollapsedInspectorRail(c, isWideDesktop),
                                  ),
                              ]),
                              if (_padSidebarOpen)
                                ValueListenableBuilder<double>(
                                  valueListenable: _padSidebarWidth,
                                  child: PadSidebarResizeHandle(
                                    widthNotifier: _padSidebarWidth,
                                    screenWidth: bodyWidth,
                                    rightInspectorWidth: rightInspectorWidth,
                                    onWidthCommitted: _persistPadSidebarWidth,
                                    onAutoHide: _autoHidePadSidebar,
                                  ),
                                  builder: (context, preferred, handle) {
                                    final effectiveWidth = computeEffectivePadSidebarWidth(
                                      preferredWidth: preferred,
                                      screenWidth: bodyWidth,
                                      rightInspectorWidth: rightInspectorWidth,
                                    );
                                    return Positioned(
                                      left: effectiveWidth - (kPadSidebarResizeHandleWidth / 2),
                                      top: 0,
                                      bottom: 0,
                                      width: kPadSidebarResizeHandleWidth,
                                      child: handle!,
                                    );
                                  },
                                ),
                            ],
                          );
                        },
                      )
                    : IosEdgeBackWrapper(
                        enabled: canInAppBack,
                        onBack: () => _runBack(false),
                        child: Column(
                          key: ValueKey('phone-shell-${vp.tier.name}'),
                          children: [
                          Expanded(
                            child: ClipRect(
                              key: const Key('mobile-nav-swipe-body'),
                              child: AnimatedSwitcher(
                                key: const Key('mobile-page-switcher'),
                                duration: const Duration(milliseconds: 240),
                                reverseDuration: const Duration(milliseconds: 200),
                                switchInCurve: Curves.easeOutCubic,
                                switchOutCurve: Curves.easeInCubic,
                                layoutBuilder: (currentChild, previousChildren) => Stack(
                                  fit: StackFit.expand,
                                  children: [
                                    ...previousChildren,
                                    ?currentChild,
                                  ],
                                ),
                                transitionBuilder: (child, anim) {
                                  final isIncoming = child.key == ValueKey('mobile-page-${_mobileTab.name}');
                                  final beginX = isIncoming ? (_navDirection * 0.24) : (-_navDirection * 0.16);
                                  final slide = Tween<Offset>(begin: Offset(beginX, 0), end: Offset.zero).animate(anim);
                                  final scale = Tween<double>(begin: isIncoming ? 0.965 : 0.985, end: 1.0).animate(anim);
                                  return FadeTransition(
                                    opacity: anim,
                                    child: SlideTransition(
                                      position: slide,
                                      child: ScaleTransition(scale: scale, child: child),
                                    ),
                                  );
                                },
                                child: KeyedSubtree(
                                  key: ValueKey('mobile-page-${_mobileTab.name}'),
                                  child: _buildPhoneBody(c, vp),
                                ),
                              ),
                            ),
                          ),
                          if (!vp.hideBottomDock)
                            ValueListenableBuilder<int>(
                              valueListenable: ch.chrome,
                              builder: (_, _, _) => MobileBottomDock(
                                controller: c,
                                activeTab: _mobileTab,
                                blockedCount: c.blockedAgents.length,
                                hasDirect: hasDirect,
                                directLabel: directLabel,
                                viewport: vp,
                                onSelectTab: (tab) => _handleMobileTabSelect(c, tab),
                                onStepSession: (delta) => _stepSessionFocus(c, delta, axis: Axis.vertical, wrap: true),
                              ),
                            ),
                        ]),
                      ),
              ),
                ),
                VoiceCallFullOverlay(call: _voiceCall),
              ],
            ),
          ),
        ),
          ),
        );
      },
    );
  }
}

/// Isolated host for the tablet permanent left sidebar so streaming chat (`ch.feed`)
/// and inspector (`ch.inspector`) ticks never rebuild `SessionsDrawer`.
class _PadPermanentSidebarHost extends StatelessWidget {
  const _PadPermanentSidebarHost({
    required this.controller,
    required this.widthNotifier,
    required this.screenWidth,
    required this.rightInspectorWidth,
  });

  final HerdrAppController controller;
  final ValueNotifier<double> widthNotifier;
  final double screenWidth;
  final double rightInspectorWidth;

  @override
  Widget build(BuildContext context) {
    return ValueListenableBuilder<int>(
      valueListenable: controller.channels.chrome,
      builder: (_, _, _) => SessionsDrawer(
        controller: controller,
        isPermanent: true,
        widthNotifier: widthNotifier,
        screenWidth: screenWidth,
        rightInspectorWidth: rightInspectorWidth,
      ),
    );
  }
}

/// Isolated host for the phone left drawer so streaming chat (`ch.feed`) and
/// inspector (`ch.inspector`) ticks never rebuild `SessionsDrawer` mid-slide.
class _MobileSessionsDrawerHost extends StatelessWidget {
  const _MobileSessionsDrawerHost({
    required this.controller,
    required this.onSessionSelected,
  });

  final HerdrAppController controller;
  final ValueChanged<String> onSessionSelected;

  @override
  Widget build(BuildContext context) {
    return ValueListenableBuilder<int>(
      valueListenable: controller.channels.chrome,
      builder: (_, _, _) => SessionsDrawer(
        controller: controller,
        isPermanent: false,
        onSessionSelected: onSessionSelected,
      ),
    );
  }
}
