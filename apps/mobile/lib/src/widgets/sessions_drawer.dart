import 'package:flutter/foundation.dart' show ValueListenable;
import 'package:flutter/gestures.dart';
import 'package:flutter/material.dart';
import '../app_controller.dart';
import '../desktop_platform.dart';
import '../herdr_sidebar_model.dart';
import '../models.dart';
import '../sidebar_state.dart';
import '../teammate_avatars.dart';
import '../theme.dart';
import '../ui_regions.dart';
import 'all_machine_sessions_tab.dart';
import 'connection_sheet.dart';
import 'dori_avatar_badge.dart';
import 'drawer_tiles.dart';
import 'launch_sheet.dart';
import 'machines_status_page.dart';
import 'pad_focus_strip.dart';
import 'pad_panel_resize.dart';
import 'session_actions_sheet.dart';

export 'pad_panel_resize.dart'
    show
        kPadSidebarWidthPrefsKey,
        kPadSidebarDefaultWidth,
        kPadSidebarMinWidth,
        kPadSidebarMaxWidth,
        kPadSidebarAutoHideThreshold,
        kPadSidebarMinCanvasWidth,
        kPadSidebarResizeHandleWidth,
        clampPreferredPadSidebarWidth,
        computeMaxPadSidebarWidth,
        computeEffectivePadSidebarWidth;

class PadSidebarResizeHandle extends StatefulWidget {
  const PadSidebarResizeHandle({
    super.key,
    required this.widthNotifier,
    required this.screenWidth,
    required this.rightInspectorWidth,
    this.rightInspectorOpen = false,
    this.rightWidthNotifier,
    this.priorityNotifier,
    this.draggingCountNotifier,
    required this.onWidthCommitted,
    required this.onAutoHide,
  });

  final ValueNotifier<double> widthNotifier;
  final double screenWidth;
  final double rightInspectorWidth;
  final bool rightInspectorOpen;
  final ValueNotifier<double>? rightWidthNotifier;
  final ValueNotifier<PadResizeSide?>? priorityNotifier;
  final ValueNotifier<int>? draggingCountNotifier;
  final ValueChanged<double> onWidthCommitted;
  final VoidCallback onAutoHide;

  @override
  State<PadSidebarResizeHandle> createState() => _PadSidebarResizeHandleState();
}

class _PadSidebarResizeHandleState extends State<PadSidebarResizeHandle> {
  bool _hovered = false;
  bool _dragging = false;
  bool _collapseArmed = false;
  bool _pointerCancelled = false;
  double _dragStartPreferred = kPadSidebarDefaultWidth;
  double _dragStartEffective = kPadSidebarDefaultWidth;
  double _dragStartGlobalDx = 0.0;
  double _dragRawWidth = kPadSidebarDefaultWidth;
  PadResizeSide? _dragStartPriority;

  void _releaseDraggingRef([ValueNotifier<int>? counter]) {
    final c = counter ?? widget.draggingCountNotifier;
    if (c == null) return;
    final next = c.value - 1;
    c.value = next > 0 ? next : 0;
  }

  @override
  void dispose() {
    if (_dragging) {
      _dragging = false;
      final counter = widget.draggingCountNotifier;
      final priorityNotifier = widget.priorityNotifier;
      final widthNotifier = widget.widthNotifier;
      final restorePreferred = _dragStartPreferred;
      final restorePriority = _dragStartPriority;
      WidgetsBinding.instance.addPostFrameCallback((_) {
        try {
          _releaseDraggingRef(counter);
          priorityNotifier?.value = restorePriority;
          widthNotifier.value = restorePreferred;
        } catch (_) {}
      });
    }
    super.dispose();
  }

  double _currentEffectiveWidth() {
    if (widget.rightWidthNotifier != null) {
      return computeEffectivePadPanelWidths(
        screenWidth: widget.screenWidth,
        leftOpen: true,
        rightOpen: widget.rightInspectorOpen,
        preferredLeft: widget.widthNotifier.value,
        preferredRight: widget.rightWidthNotifier!.value,
        prioritySide: widget.priorityNotifier?.value,
      ).left;
    }
    return computeEffectivePadSidebarWidth(
      preferredWidth: widget.widthNotifier.value,
      screenWidth: widget.screenWidth,
      rightInspectorWidth: widget.rightInspectorWidth,
    );
  }

  double _upperBound() {
    final reservedRight = widget.rightInspectorOpen
        ? (widget.priorityNotifier != null ? kPadInspectorMinWidth : widget.rightInspectorWidth)
        : widget.rightInspectorWidth;
    final maxAllowed = computeMaxPadSidebarWidth(
      screenWidth: widget.screenWidth,
      rightInspectorWidth: reservedRight,
    );
    return maxAllowed < kPadSidebarMaxWidth ? maxAllowed : kPadSidebarMaxWidth;
  }

  void _onDragStart(DragStartDetails details) {
    if (!mounted || _dragging || (widget.draggingCountNotifier?.value ?? 0) > 0) return;
    _pointerCancelled = false;
    _dragStartPreferred = clampPreferredPadSidebarWidth(widget.widthNotifier.value);
    _dragStartEffective = _currentEffectiveWidth();
    _dragStartPriority = widget.priorityNotifier?.value;
    _dragStartGlobalDx = details.globalPosition.dx;
    _dragRawWidth = _dragStartEffective;
    widget.priorityNotifier?.value = PadResizeSide.left;
    if (!_dragging && widget.draggingCountNotifier != null) {
      widget.draggingCountNotifier!.value += 1;
    }
    setState(() {
      _dragging = true;
      _collapseArmed = false;
    });
  }

  void _onDragUpdate(DragUpdateDetails details) {
    if (!_dragging || _pointerCancelled || !mounted) return;
    _dragRawWidth = _dragStartEffective + (details.globalPosition.dx - _dragStartGlobalDx);
    final armed = _dragRawWidth < kPadSidebarAutoHideThreshold;
    if (armed != _collapseArmed) {
      setState(() => _collapseArmed = armed);
    }
    if (armed) {
      widget.widthNotifier.value = kPadSidebarMinWidth;
      return;
    }
    widget.widthNotifier.value = _dragRawWidth.clamp(kPadSidebarMinWidth, _upperBound());
  }

  void _revertCancelledDrag() {
    if (!_dragging || !mounted) return;
    _pointerCancelled = true;
    setState(() {
      _dragging = false;
      _collapseArmed = false;
    });
    _releaseDraggingRef();
    widget.priorityNotifier?.value = _dragStartPriority;
    widget.widthNotifier.value = _dragStartPreferred;
  }

  void _onDragEnd(DragEndDetails details) {
    if (_pointerCancelled) {
      _pointerCancelled = false;
      return;
    }
    if (!_dragging || !mounted) return;
    final shouldHide = _dragRawWidth < kPadSidebarAutoHideThreshold;
    final raw = _dragRawWidth;
    setState(() {
      _dragging = false;
      _collapseArmed = false;
    });
    _releaseDraggingRef();
    if (shouldHide) {
      widget.priorityNotifier?.value = _dragStartPriority;
      widget.widthNotifier.value = _dragStartPreferred;
      widget.onAutoHide();
      return;
    }
    final committed = clampPreferredPadSidebarWidth(raw.clamp(kPadSidebarMinWidth, _upperBound()));
    widget.widthNotifier.value = committed;
    widget.onWidthCommitted(committed);
  }

  void _onDragCancel() => _revertCancelledDrag();

  @override
  Widget build(BuildContext context) {
    final p = HerdrPalette.of(context);
    final active = _dragging || _hovered;
    final indicatorColor = _collapseArmed
        ? p.yellow
        : (active ? p.accent.withValues(alpha: _dragging ? 0.9 : 0.55) : Colors.transparent);
    return Semantics(
      label: '사이드바 너비 조절',
      child: MouseRegion(
        cursor: SystemMouseCursors.resizeColumn,
        onEnter: (_) => setState(() => _hovered = true),
        onExit: (_) => setState(() => _hovered = false),
        child: Listener(
          behavior: HitTestBehavior.translucent,
          onPointerCancel: (_) => _revertCancelledDrag(),
          child: GestureDetector(
            key: const Key('pad-sidebar-resize-handle'),
            behavior: HitTestBehavior.translucent,
            dragStartBehavior: DragStartBehavior.down,
            onHorizontalDragStart: _onDragStart,
            onHorizontalDragUpdate: _onDragUpdate,
            onHorizontalDragEnd: _onDragEnd,
            onHorizontalDragCancel: _onDragCancel,
            child: SizedBox(
              width: kPadSidebarResizeHandleWidth,
              child: Center(
                child: AnimatedContainer(
                  duration: const Duration(milliseconds: 110),
                  width: active ? 3.0 : 1.0,
                  decoration: BoxDecoration(
                    color: indicatorColor,
                    borderRadius: BorderRadius.circular(2),
                  ),
                ),
              ),
            ),
          ),
        ),
      ),
    );
  }
}

class SessionsDrawer extends StatefulWidget {
  const SessionsDrawer({
    super.key,
    required this.controller,
    this.isPermanent = false,
    this.width = kPadSidebarDefaultWidth,
    this.widthNotifier,
    this.rightWidthNotifier,
    this.priorityNotifier,
    this.rightInspectorOpen = false,
    this.screenWidth,
    this.rightInspectorWidth = 0.0,
    this.onSessionSelected,
  });

  final HerdrAppController controller;
  final bool isPermanent;
  final double width;
  final ValueListenable<double>? widthNotifier;
  final ValueListenable<double>? rightWidthNotifier;
  final ValueListenable<PadResizeSide?>? priorityNotifier;
  final bool rightInspectorOpen;
  final double? screenWidth;
  final double rightInspectorWidth;
  final ValueChanged<String>? onSessionSelected;

  @override
  State<SessionsDrawer> createState() => _SessionsDrawerState();
}

class _SessionsDrawerState extends State<SessionsDrawer> {
  String _search = '';
  String _drawerTab = 'spaces';
  bool _archivedOpen = false;
  bool _desktopSearchOpen = false;
  final Set<String> _folded = {};
  final WheelFocusStepper _wheel = WheelFocusStepper();

  @override
  Widget build(BuildContext context) {
    final p = HerdrPalette.of(context);
    final c = widget.controller;
    final q = _search.trim().toLowerCase();
    final archivedKeys = c.sidebarState.archivedKeys;
    final allRoots = c.rootSessions;
    final roots = allRoots.where((t) {
      if (q.isEmpty) return true;
      return t.effectiveName.toLowerCase().contains(q) ||
          t.name.toLowerCase().contains(q) ||
          t.workspace.toLowerCase().contains(q) ||
          t.address.toLowerCase().contains(q) ||
          (t.machine ?? '').toLowerCase().contains(q);
    }).toList();
    final visibleRoots = roots.where((t) => !isSessionArchived(t, archivedKeys)).toList();
    final doneRoots = visibleRoots.where((t) => t.status == 'idle' || t.status == 'done' || t.status == null).toList();
    final localLabel = resolveLocalMachineLabel(c.machines);

    final spaceMachines = buildMobileSpacesModel(
      machines: c.machines,
      sessions: visibleRoots,
      localLabel: localLabel,
      activeAddress: c.activeAddress,
    );
    final unifiedWorkspaces = buildUnifiedMobileWorkspaces(
      spaceMachines: spaceMachines,
      activeAddress: c.activeAddress,
    );
    final totalSpaces = unifiedWorkspaces.length;
    final visibleAgents = visibleRoots.where((s) => !s.isDori && s.isAgent).toList();
    final priorityAgents = visibleAgents.where((s) => s.status == 'blocked' || s.status == 'working' || s.status == 'done').toList();
    final idleAgents = visibleAgents.where((s) => s.status != 'blocked' && s.status != 'working' && s.status != 'done').toList();
    final visibleOrder = <String>[];
    final seenOrder = <String>{};
    void pushOrder(String addr) {
      if (addr.isNotEmpty && seenOrder.add(addr)) visibleOrder.add(addr);
    }
    for (final m in spaceMachines) {
      for (final sp in m.spaces) {
        pushOrder(sp.primarySession.address);
        for (final s in sp.sessions) {
          pushOrder(s.address);
        }
      }
    }
    if (visibleOrder.isNotEmpty) c.recordRenderedSessionOrder(visibleOrder);
    final blockedRoots = visibleAgents.where((s) => s.status == 'blocked').toList();
    final scrubTargets = widget.isPermanent ? buildPadScrubTargets(c) : const <TerminalSession>[];

    void pick(String addr) {
      c.selectSession(addr);
      widget.onSessionSelected?.call(addr);
      if (!widget.isPermanent && Navigator.of(context).canPop()) Navigator.of(context).pop();
    }

    void stepWheel(PointerSignalEvent event) {
      if (event is! PointerScrollEvent || scrubTargets.length < 2) return;
      final dir = _wheel.step(event.scrollDelta.dx, event.scrollDelta.dy);
      if (dir == 0) return;
      final curIdx = scrubTargets.indexWhere((s) => s.address == c.activeAddress);
      final base = curIdx < 0 ? 0 : curIdx;
      final nextIdx = (base + dir).clamp(0, scrubTargets.length - 1);
      if (nextIdx != base || curIdx < 0) pick(scrubTargets[nextIdx].address);
    }

    Widget buildContent(double drawerWidth) {
      final compact = drawerWidth < 210;
      final tightFooter = drawerWidth < 215;

      final segTabsBar = Listener(
        onPointerSignal: stepWheel,
        child: Container(
          margin: const EdgeInsets.only(bottom: 6),
          padding: const EdgeInsets.all(2),
          decoration: BoxDecoration(
            color: p.surface,
            borderRadius: BorderRadius.circular(999),
            border: Border.all(color: p.hairline),
          ),
          child: Row(
            children: [
              Expanded(
                child: _drawerSegTab(
                  p,
                  key: const Key('drawer-tab-spaces'),
                  label: 'Spaces',
                  count: totalSpaces,
                  active: _drawerTab == 'spaces',
                  onTap: () => setState(() => _drawerTab = 'spaces'),
                ),
              ),
              const SizedBox(width: 2),
              Expanded(
                child: _drawerSegTab(
                  p,
                  key: const Key('drawer-tab-priority'),
                  label: 'Builders',
                  count: priorityAgents.isNotEmpty ? priorityAgents.length : null,
                  alertCount: blockedRoots.length,
                  active: _drawerTab == 'priority',
                  onTap: () => setState(() => _drawerTab = 'priority'),
                ),
              ),
              const SizedBox(width: 2),
              Expanded(
                child: _drawerSegTab(
                  p,
                  key: const Key('drawer-tab-sessions'),
                  label: 'Sessions',
                  count: c.fleetSessionHistory.isNotEmpty ? c.fleetSessionHistory.length : null,
                  active: _drawerTab == 'sessions',
                  onTap: () {
                    setState(() => _drawerTab = 'sessions');
                    c.loadAllMachineSessionHistory();
                  },
                ),
              ),
            ],
          ),
        ),
      );

      Widget buildDesktopQuickNav() {
        final activeBg = p.isDark ? p.fg.withValues(alpha: 0.11) : p.bg;
        Widget navRow({
          required Key key,
          required IconData icon,
          required String label,
          bool active = false,
          int? count,
          int alertCount = 0,
          required VoidCallback onTap,
        }) {
          return Padding(
            padding: const EdgeInsets.only(bottom: 1),
            child: InkWell(
              key: key,
              onTap: onTap,
              borderRadius: BorderRadius.circular(10),
              child: Container(
                height: 30,
                padding: const EdgeInsets.symmetric(horizontal: 10),
                decoration: BoxDecoration(
                  color: active ? activeBg : Colors.transparent,
                  borderRadius: BorderRadius.circular(10),
                ),
                child: Row(
                  children: [
                    Icon(icon, size: 15, color: active ? p.fg : p.muted),
                    const SizedBox(width: 9),
                    Expanded(
                      child: Text(
                        label,
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                        style: TextStyle(
                          color: active ? p.fg : p.muted,
                          fontSize: 12.2,
                          fontWeight: active ? FontWeight.w600 : FontWeight.w500,
                        ),
                      ),
                    ),
                    if (alertCount > 0) ...[
                      Container(width: 5.5, height: 5.5, decoration: BoxDecoration(color: p.red, shape: BoxShape.circle)),
                      const SizedBox(width: 3),
                      Text('$alertCount', style: TextStyle(color: p.red, fontSize: 10.5, fontWeight: FontWeight.w700)),
                    ] else if (count != null)
                      Text('$count', style: TextStyle(color: active ? p.muted : p.dim, fontSize: 11, fontWeight: FontWeight.w500)),
                  ],
                ),
              ),
            ),
          );
        }

        return Listener(
          onPointerSignal: stepWheel,
          child: Padding(
            padding: const EdgeInsets.only(bottom: 6),
            child: Column(
              mainAxisSize: MainAxisSize.min,
              children: [
                navRow(
                  key: const Key('drawer-desktop-search-toggle'),
                  icon: Icons.search_rounded,
                  label: 'Search',
                  active: _desktopSearchOpen || _search.isNotEmpty,
                  onTap: () => setState(() {
                    _desktopSearchOpen = !_desktopSearchOpen;
                    if (!_desktopSearchOpen) _search = '';
                  }),
                ),
                navRow(
                  key: const Key('drawer-tab-spaces'),
                  icon: Icons.folder_outlined,
                  label: 'Spaces',
                  active: _drawerTab == 'spaces',
                  count: totalSpaces,
                  onTap: () => setState(() => _drawerTab = 'spaces'),
                ),
                navRow(
                  key: const Key('drawer-tab-priority'),
                  icon: Icons.smart_toy_outlined,
                  label: 'Builders',
                  active: _drawerTab == 'priority',
                  count: priorityAgents.isNotEmpty ? priorityAgents.length : null,
                  alertCount: blockedRoots.length,
                  onTap: () => setState(() => _drawerTab = 'priority'),
                ),
                navRow(
                  key: const Key('drawer-tab-sessions'),
                  icon: Icons.chat_bubble_outline_rounded,
                  label: 'Sessions',
                  active: _drawerTab == 'sessions',
                  count: c.fleetSessionHistory.isNotEmpty ? c.fleetSessionHistory.length : null,
                  onTap: () {
                    setState(() => _drawerTab = 'sessions');
                    c.loadAllMachineSessionHistory();
                  },
                ),
                navRow(
                  key: const Key('drawer-desktop-resume-btn'),
                  icon: Icons.history_rounded,
                  label: 'Resume',
                  onTap: () => showLaunchSessionSheet(context, c, initialTab: 'resume'),
                ),
              ],
            ),
          ),
        );
      }

      final topHeaderBuilders = <WidgetBuilder>[];
      if (isDesktopHost) {
        topHeaderBuilders.add((_) => KeyedSubtree(key: const ValueKey('drawer-item-segtabs'), child: buildDesktopQuickNav()));
      }
      if (c.doriInfo != null) {
        topHeaderBuilders.add((_) => Padding(
              key: const ValueKey('drawer-item-dori'),
              padding: const EdgeInsets.only(bottom: 8),
              child: _buildDoriRow(p, c, compact, () => pick(c.doriInfo!.address)),
            ));
      }
      if (blockedRoots.isNotEmpty) {
        topHeaderBuilders.add((_) => _buildNeedsYouHeader(p, blockedRoots.length));
        for (var i = 0; i < blockedRoots.length; i++) {
          final s = blockedRoots[i];
          final isLast = i == blockedRoots.length - 1;
          topHeaderBuilders.add((_) => Padding(
                key: ValueKey('drawer-item-needs-${s.address}'),
                padding: EdgeInsets.only(bottom: isLast ? 8 : 0),
                child: _buildNeedsYouRow(p, c, s, compact, () => pick(s.address)),
              ));
        }
      }
      if (!isDesktopHost) {
        topHeaderBuilders.add((_) => KeyedSubtree(key: const ValueKey('drawer-item-segtabs'), child: segTabsBar));
      }

      Widget buildListArea() {
        if (_drawerTab == 'sessions') {
          final otherArchived = c.sidebarState.archived.where((e) => !e.key.startsWith('fleet:')).toList();
          final otherArchivedFooter = otherArchived.isEmpty
              ? null
              : Column(
                  crossAxisAlignment: CrossAxisAlignment.stretch,
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    InkWell(
                      key: const Key('drawer-other-archived-toggle'),
                      onTap: () => setState(() => _archivedOpen = !_archivedOpen),
                      borderRadius: BorderRadius.circular(6),
                      child: Padding(
                        padding: const EdgeInsets.fromLTRB(6, 10, 6, 4),
                        child: Row(children: [
                          Icon(_archivedOpen ? Icons.expand_more : Icons.chevron_right, size: 15, color: p.dim),
                          const SizedBox(width: 4),
                          Text(
                            '보관된 스페이스 (${otherArchived.length})',
                            style: TextStyle(color: p.dim, fontSize: 10.5, fontWeight: FontWeight.w800),
                          ),
                        ]),
                      ),
                    ),
                    if (_archivedOpen)
                      for (final e in otherArchived.reversed)
                        ListTile(
                          dense: true,
                          visualDensity: VisualDensity.compact,
                          contentPadding: const EdgeInsets.symmetric(horizontal: 8),
                          leading: Icon(Icons.archive_outlined, size: 14, color: p.dim),
                          title: Text(e.branch.isNotEmpty ? e.branch : e.label, maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(color: p.dim, fontSize: 11.5)),
                          trailing: IconButton(tooltip: '복원', icon: Icon(Icons.restore_rounded, size: 15, color: p.muted), onPressed: () => c.unarchiveSidebarKey(e.key)),
                        ),
                  ],
                );
          return AllMachineSessionsTab(
            controller: c,
            query: _search,
            compact: true,
            shrinkWrap: false,
            veryNarrow: compact,
            padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 6),
            leadingHeaderBuilders: topHeaderBuilders,
            trailingFooter: otherArchivedFooter,
            onSessionOpened: (_) {
              if (!widget.isPermanent && Navigator.of(context).canPop()) Navigator.of(context).pop();
            },
          );
        }

        final itemBuilders = <WidgetBuilder>[...topHeaderBuilders];

        if (_drawerTab == 'spaces') {
          itemBuilders.add((_) => _sectionRow(
                p,
                title: '스페이스',
                count: totalSpaces,
                trailing: doneRoots.isNotEmpty
                    ? InkWell(
                        onTap: () => c.archiveCompletedSessions(doneRoots),
                        borderRadius: BorderRadius.circular(5),
                        child: Padding(
                          padding: const EdgeInsets.symmetric(horizontal: 5, vertical: 2),
                          child: Text('완료 정리', style: TextStyle(color: p.muted, fontSize: 10.5)),
                        ),
                      )
                    : null,
              ));
          if (unifiedWorkspaces.isEmpty) {
            itemBuilders.add((_) => Padding(
                  padding: const EdgeInsets.only(left: 8, bottom: 8),
                  child: Text('열린 스페이스 없음', style: TextStyle(color: p.dim, fontSize: 11.5)),
                ));
          } else {
            for (final ws in unifiedWorkspaces) {
              _appendSpaceRowBuilders(itemBuilders, p, c, ws, compact, () => pick(ws.primarySession.address), pick);
            }
          }
        } else {
          final blockedPri = priorityAgents.where((s) => s.status == 'blocked').toList();
          final workingPri = priorityAgents.where((s) => s.status == 'working').toList();
          final donePri = priorityAgents.where((s) => s.status == 'done').toList();
          final priorityGroups = <(String, String, Color, List<TerminalSession>)>[
            if (blockedPri.isNotEmpty) ('blocked', '승인 대기', p.yellow, blockedPri),
            if (workingPri.isNotEmpty) ('working', '작업 중', p.green, workingPri),
            if (donePri.isNotEmpty) ('done', '완료', p.accent, donePri),
          ];
          itemBuilders.add((_) => _sectionRow(
                p,
                title: '우선순위 에이전트',
                count: priorityAgents.length,
                needsCount: blockedRoots.length,
              ));
          if (priorityGroups.isEmpty) {
            itemBuilders.add((_) => Padding(
                  padding: const EdgeInsets.fromLTRB(8, 6, 8, 8),
                  child: Text('지금 확인이 필요한 우선순위 에이전트가 없습니다.', style: TextStyle(color: p.dim, fontSize: 11.5)),
                ));
          } else {
            for (final (gId, gLabel, gColor, gItems) in priorityGroups) {
              final gKey = 'priority:$gId';
              final folded = _folded.contains(gKey);
              itemBuilders.add((_) => InkWell(
                    key: Key('drawer-priority-grp-$gId'),
                    onTap: () => setState(() {
                      if (!_folded.remove(gKey)) _folded.add(gKey);
                    }),
                    borderRadius: BorderRadius.circular(6),
                    child: Padding(
                      padding: const EdgeInsets.fromLTRB(6, 6, 6, 3),
                      child: Row(children: [
                        Icon(folded ? Icons.chevron_right : Icons.expand_more, size: 14, color: p.dim),
                        const SizedBox(width: 4),
                        Text(gLabel, style: TextStyle(color: gColor, fontSize: 10.5, fontWeight: FontWeight.w700)),
                        const SizedBox(width: 5),
                        Text('${gItems.length}', style: TextStyle(color: p.dim, fontSize: 10)),
                      ]),
                    ),
                  ));
              if (!folded) {
                for (final s in gItems) {
                  itemBuilders.add((_) => _buildPriorityAgentRow(p, c, s, compact, () => pick(s.address)));
                }
              }
            }
          }
          if (idleAgents.isNotEmpty) {
            itemBuilders.add((_) => InkWell(
                  key: const Key('drawer-priority-idle-toggle'),
                  onTap: () => setState(() {
                    if (!_folded.remove('priority:idle')) _folded.add('priority:idle');
                  }),
                  borderRadius: BorderRadius.circular(6),
                  child: Padding(
                    padding: const EdgeInsets.fromLTRB(6, 10, 6, 4),
                    child: Row(children: [
                      Icon(_folded.contains('priority:idle') ? Icons.expand_more : Icons.chevron_right, size: 15, color: p.dim),
                      const SizedBox(width: 4),
                      Text('대기 중 (${idleAgents.length})', style: TextStyle(color: p.dim, fontSize: 10.5, fontWeight: FontWeight.w700)),
                    ]),
                  ),
                ));
            if (_folded.contains('priority:idle')) {
              for (final s in idleAgents) {
                itemBuilders.add((_) => _buildPriorityAgentRow(p, c, s, compact, () => pick(s.address)));
              }
            }
          }
        }

        return ListView.builder(
          padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 6),
          keyboardDismissBehavior: ScrollViewKeyboardDismissBehavior.onDrag,
          itemCount: itemBuilders.length,
          itemBuilder: (ctx, idx) => itemBuilders[idx](ctx),
        );
      }

      final quotas = c.inspector?.quotas ?? const [];
      return SafeArea(
        child: Column(
          children: [
            Padding(
              padding: const EdgeInsets.fromLTRB(12, 6, 10, 4),
              child: Row(
                children: [
                  Expanded(
                    child: InkWell(
                      onTap: () => showConnectionSheet(context, c),
                      borderRadius: BorderRadius.circular(12),
                      child: Padding(
                        padding: const EdgeInsets.symmetric(horizontal: 2, vertical: 2),
                        child: Row(
                          children: [
                            if (!compact) ...[
                              SizedBox(
                                width: 42,
                                height: 24,
                                child: Stack(
                                  children: [
                                    for (var i = 0; i < 3; i++)
                                      Positioned(
                                        left: i * 9.5,
                                        child: Container(
                                          padding: const EdgeInsets.all(1),
                                          decoration: BoxDecoration(color: p.chrome, shape: BoxShape.circle),
                                          child: TeammateAvatarBadge(
                                            teammate: i < visibleAgents.length
                                                ? teammateForSession(visibleAgents[i])
                                                : teammateForKey('factory-sb-$i'),
                                            size: 20,
                                            showRing: false,
                                          ),
                                        ),
                                      ),
                                  ],
                                ),
                              ),
                              const SizedBox(width: 7),
                            ],
                            Expanded(
                              child: Column(
                                crossAxisAlignment: CrossAxisAlignment.start,
                                mainAxisSize: MainAxisSize.min,
                                children: [
                                  Text(
                                    c.demoMode ? 'Gild Demo' : 'Gild Factory',
                                    maxLines: 1,
                                    overflow: TextOverflow.ellipsis,
                                    style: TextStyle(color: p.fg, fontSize: 13.5, fontWeight: FontWeight.w800, letterSpacing: -0.25),
                                  ),
                                  Text(
                                    '${visibleAgents.length} builders · ${c.machines.length} hosts',
                                    maxLines: 1,
                                    overflow: TextOverflow.ellipsis,
                                    style: TextStyle(color: p.dim, fontSize: 10, fontWeight: FontWeight.w500),
                                  ),
                                ],
                              ),
                            ),
                          ],
                        ),
                      ),
                    ),
                  ),
                  IconButton(
                    tooltip: '새 에이전트 실행',
                    style: IconButton.styleFrom(
                      minimumSize: const Size(30, 30),
                      padding: EdgeInsets.zero,
                      backgroundColor: p.fg.withValues(alpha: 0.08),
                      shape: const CircleBorder(),
                      tapTargetSize: MaterialTapTargetSize.shrinkWrap,
                    ),
                    onPressed: () => showLaunchSessionSheet(context, c),
                    icon: Icon(Icons.add_rounded, size: 17, color: p.fg),
                  ),
                ],
              ),
            ),
            if (!isDesktopHost || _desktopSearchOpen || _search.isNotEmpty)
              Padding(
                padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 2),
                child: TextField(
                  autofocus: isDesktopHost && _desktopSearchOpen,
                  onChanged: (v) => setState(() => _search = v),
                  style: TextStyle(color: p.fg, fontSize: 12.5),
                  decoration: InputDecoration(
                    hintText: 'Search workspaces & builders…',
                    hintStyle: TextStyle(color: p.dim, fontSize: 12),
                    prefixIcon: Icon(Icons.search_rounded, size: 16, color: p.dim),
                    isDense: true,
                    filled: true,
                    fillColor: p.surface,
                    contentPadding: const EdgeInsets.symmetric(horizontal: 12, vertical: 6),
                    enabledBorder: OutlineInputBorder(borderRadius: BorderRadius.circular(999), borderSide: BorderSide(color: p.hairline)),
                    focusedBorder: OutlineInputBorder(borderRadius: BorderRadius.circular(999), borderSide: BorderSide(color: p.dim)),
                    border: OutlineInputBorder(borderRadius: BorderRadius.circular(999), borderSide: BorderSide(color: p.hairline)),
                  ),
                ),
              ),
            Expanded(child: buildListArea()),
            if (quotas.isNotEmpty && isDesktopHost)
              Container(
                padding: const EdgeInsets.fromLTRB(12, 8, 12, 6),
                decoration: BoxDecoration(border: Border(top: BorderSide(color: p.hairline.withValues(alpha: 0.6)))),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    Text('ACCOUNTS', style: TextStyle(color: p.dim, fontSize: 9.5, fontWeight: FontWeight.w700, letterSpacing: 0.4)),
                    const SizedBox(height: 5),
                    for (final q in quotas.take(4))
                      Padding(
                        padding: const EdgeInsets.only(bottom: 4),
                        child: Row(
                          children: [
                            Expanded(
                              child: Text(q.label, maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(color: p.fg, fontSize: 11, fontWeight: FontWeight.w500)),
                            ),
                            ClipRRect(
                              borderRadius: BorderRadius.circular(99),
                              child: Container(
                                width: 38,
                                height: 3.5,
                                color: p.fg.withValues(alpha: 0.1),
                                alignment: Alignment.centerLeft,
                                child: Container(
                                  width: (38 * (q.pct.clamp(0, 100) / 100)).clamp(3.0, 38.0),
                                  height: 3.5,
                                  color: p.quotaColor(q.pct),
                                ),
                              ),
                            ),
                            const SizedBox(width: 6),
                            SizedBox(
                              width: 30,
                              child: Text('${q.pct}%', textAlign: TextAlign.right, style: TextStyle(color: p.quotaColor(q.pct), fontSize: 10, fontWeight: FontWeight.w700)),
                            ),
                          ],
                        ),
                      ),
                  ],
                ),
              ),
            Listener(
              onPointerSignal: stepWheel,
              child: buildDrawerFooter(
                p,
                c,
                tight: tightFooter,
                rootSessions: allRoots,
                onTap: () => openMachinesStatusPage(context, c),
              ),
            ),
          ],
        ),
      );
    }

    if (!widget.isPermanent) {
      return Drawer(
        width: 305,
        child: RepaintBoundary(child: buildContent(305.0)),
      );
    }
    Widget wrapPermanent(double effectiveWidth) => Container(
          key: const Key('pad-sessions-sidebar'),
          width: effectiveWidth,
          decoration: BoxDecoration(color: p.chrome, border: Border(right: BorderSide(color: p.hairline))),
          child: buildContent(effectiveWidth),
        );
    final notifier = widget.widthNotifier;
    if (notifier == null) {
      return wrapPermanent(clampPreferredPadSidebarWidth(widget.width));
    }
    final rightNotifier = widget.rightWidthNotifier;
    final priorityNotifier = widget.priorityNotifier;
    final listenable = (rightNotifier != null || priorityNotifier != null)
        ? Listenable.merge([notifier, ?rightNotifier, ?priorityNotifier])
        : notifier;
    final builtByBucket = <int, Widget>{};
    return ListenableBuilder(
      listenable: listenable,
      builder: (context, _) {
        final screenW = widget.screenWidth ?? MediaQuery.sizeOf(context).width;
        final double effectiveWidth;
        if (rightNotifier != null) {
          effectiveWidth = computeEffectivePadPanelWidths(
            screenWidth: screenW,
            leftOpen: true,
            rightOpen: widget.rightInspectorOpen,
            preferredLeft: notifier.value,
            preferredRight: rightNotifier.value,
            prioritySide: priorityNotifier?.value,
          ).left;
        } else {
          effectiveWidth = computeEffectivePadSidebarWidth(
            preferredWidth: notifier.value,
            screenWidth: screenW,
            rightInspectorWidth: widget.rightInspectorWidth,
          );
        }
        final bucket = (effectiveWidth < 210 ? 2 : 0) + (effectiveWidth < 215 ? 1 : 0);
        final content = builtByBucket.putIfAbsent(bucket, () => buildContent(effectiveWidth));
        return Container(
          key: const Key('pad-sessions-sidebar'),
          width: effectiveWidth,
          decoration: BoxDecoration(color: p.chrome, border: Border(right: BorderSide(color: p.hairline))),
          child: content,
        );
      },
    );
  }

  Widget _drawerSegTab(
    HerdrPalette p, {
    required Key key,
    required String label,
    int? count,
    int alertCount = 0,
    required bool active,
    required VoidCallback onTap,
  }) =>
      InkWell(
        key: key,
        onTap: onTap,
        borderRadius: BorderRadius.circular(999),
        child: Container(
          height: 28,
          padding: const EdgeInsets.symmetric(horizontal: 6),
          alignment: Alignment.center,
          decoration: BoxDecoration(
            color: active ? p.segActive : Colors.transparent,
            borderRadius: BorderRadius.circular(999),
          ),
          child: FittedBox(
            fit: BoxFit.scaleDown,
            child: Row(
              mainAxisAlignment: MainAxisAlignment.center,
              children: [
                Text(label, style: TextStyle(color: active ? p.fg : p.dim, fontSize: 11.5, fontWeight: active ? FontWeight.w600 : FontWeight.w500)),
                if (count != null) ...[
                  const SizedBox(width: 4),
                  Text('$count', style: TextStyle(color: active ? p.muted : p.dim, fontSize: 10.5, fontWeight: FontWeight.w500)),
                ],
                if (alertCount > 0) ...[
                  const SizedBox(width: 5),
                  Container(
                    padding: const EdgeInsets.symmetric(horizontal: 4.5, vertical: 0.5),
                    decoration: BoxDecoration(color: p.red, borderRadius: BorderRadius.circular(999)),
                    child: Text('$alertCount', style: const TextStyle(color: Colors.white, fontSize: 9.5, fontWeight: FontWeight.w700)),
                  ),
                ],
              ],
            ),
          ),
        ),
      );

  Widget _buildNeedsYouHeader(HerdrPalette p, int count) {
    return Padding(
      key: const Key('drawer-needs-you-section'),
      padding: const EdgeInsets.fromLTRB(6, 2, 4, 4),
      child: Row(
        children: [
          Expanded(
            child: Text(
              'NEEDS YOU',
              maxLines: 1,
              overflow: TextOverflow.ellipsis,
              style: TextStyle(
                color: p.dim,
                fontSize: 10.5,
                fontWeight: FontWeight.w700,
                letterSpacing: 0.6,
              ),
            ),
          ),
          Container(
            key: const Key('drawer-needs-you-badge'),
            padding: const EdgeInsets.symmetric(horizontal: 5.5, vertical: 1),
            decoration: BoxDecoration(color: p.red, borderRadius: BorderRadius.circular(999)),
            child: Text(
              '$count',
              style: const TextStyle(color: Colors.white, fontSize: 10, fontWeight: FontWeight.w700),
            ),
          ),
        ],
      ),
    );
  }

  Widget _buildNeedsYouRow(
    HerdrPalette p,
    HerdrAppController c,
    TerminalSession s,
    bool compact,
    VoidCallback onTap,
  ) {
    final selected = c.activeAddress == s.address;
    final ws = cleanSpaceName(s.workspace);
    final detail = resolveMobileAgentDetail(s);
    final title = s.effectiveTitle.trim().isNotEmpty ? s.effectiveTitle.trim() : '승인 대기';
    final sub = detail.isNotEmpty && detail != title ? detail : (ws.isNotEmpty ? '#$ws' : s.effectiveName);
    return InkWell(
      key: Key('drawer-needs-you-${s.address}'),
      onTap: onTap,
      borderRadius: BorderRadius.circular(8),
      child: Container(
        margin: const EdgeInsets.symmetric(vertical: 1),
        padding: EdgeInsets.symmetric(horizontal: compact ? 6 : 8, vertical: 6),
        decoration: BoxDecoration(
          color: selected ? p.tonalWash : Colors.transparent,
          borderRadius: BorderRadius.circular(8),
        ),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          mainAxisSize: MainAxisSize.min,
          children: [
            Row(
              children: [
                Container(
                  width: 6,
                  height: 6,
                  decoration: BoxDecoration(color: p.yellow, shape: BoxShape.circle),
                ),
                const SizedBox(width: 7),
                Expanded(
                  child: Text(
                    title,
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: TextStyle(color: p.fg, fontSize: 12, fontWeight: FontWeight.w600),
                  ),
                ),
                if (!compact && ws.isNotEmpty) ...[
                  const SizedBox(width: 6),
                  Flexible(
                    flex: 0,
                    child: Text(
                      '#$ws',
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: TextStyle(color: p.dim, fontSize: 10.5, fontWeight: FontWeight.w500),
                    ),
                  ),
                ],
              ],
            ),
            if (sub.isNotEmpty) ...[
              const SizedBox(height: 2),
              Padding(
                padding: const EdgeInsets.only(left: 13),
                child: Text(
                  sub,
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: TextStyle(color: p.dim, fontSize: 11),
                ),
              ),
            ],
          ],
        ),
      ),
    );
  }

  Widget _buildDoriRow(HerdrPalette p, HerdrAppController c, bool compact, VoidCallback onTap) {
    final dori = c.doriInfo!;
    final selected = c.activeAddress == dori.address;
    final trailingText = compact
        ? (dori.hcCount > 0 ? '${dori.hcCount}' : 'Hub')
        : (dori.hcCount > 0 ? 'Hub · ${dori.hcCount}' : 'Hub');
    return InkWell(
      onTap: onTap,
      borderRadius: BorderRadius.circular(8),
      child: Container(
        padding: EdgeInsets.symmetric(horizontal: compact ? 6 : 8, vertical: 7),
        decoration: BoxDecoration(
          color: selected ? p.tonalWash : Colors.transparent,
          borderRadius: BorderRadius.circular(8),
        ),
        child: Row(
          children: [
            DoriAvatarBadge(controller: c, size: 22, showStatusDot: true),
            SizedBox(width: compact ? 6 : 9),
            Expanded(
              child: Text(
                dori.label,
                maxLines: 1,
                overflow: TextOverflow.ellipsis,
                style: TextStyle(color: p.fg, fontSize: 13, fontWeight: FontWeight.w600),
              ),
            ),
            const SizedBox(width: 6),
            Text(
              trailingText,
              maxLines: 1,
              style: TextStyle(color: p.dim, fontSize: 11, fontWeight: FontWeight.w500),
            ),
          ],
        ),
      ),
    );
  }

  Widget _sectionRow(HerdrPalette p, {required String title, required int count, int needsCount = 0, Widget? trailing}) => Padding(
        padding: const EdgeInsets.fromLTRB(6, 2, 4, 4),
        child: Row(
          children: [
            Flexible(child: Text(title, maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(color: p.dim, fontSize: 11.5, fontWeight: FontWeight.w700))),
            const SizedBox(width: 5),
            Text('$count', style: TextStyle(color: p.dim.withValues(alpha: 0.8), fontSize: 11)),
            if (needsCount > 0) ...[
              const SizedBox(width: 6),
              Text('$needsCount needs', style: TextStyle(color: p.yellow, fontSize: 10.5, fontWeight: FontWeight.w700)),
            ],
            const Spacer(),
            ?trailing,
          ],
        ),
      );

  Widget _wrapTreeChild(HerdrPalette p, Widget child, {Key? key, bool isLast = false}) => Container(
        key: key,
        margin: EdgeInsets.only(left: 16, right: 2, bottom: isLast ? 2 : 0),
        padding: const EdgeInsets.only(left: 8),
        decoration: BoxDecoration(border: Border(left: BorderSide(color: p.hairline))),
        child: child,
      );

  void _appendSpaceRowBuilders(
    List<WidgetBuilder> out,
    HerdrPalette p,
    HerdrAppController c,
    UnifiedMobileWorkspace sp,
    bool compact,
    VoidCallback onTap,
    void Function(String addr) onPick,
  ) {
    final selected = sp.allSessions.any((s) => s.address == c.activeAddress);
    final shellCount = sp.auxShells.length;
    final isShellOnly = sp.isShellOnly;
    final hasTreeChildren = sp.agentSessions.isNotEmpty || sp.auxShells.length >= 2;
    final treeKey = 'sp:${sp.key}';
    final defaultExpanded = selected || sp.agentSessions.length >= 2;
    final toggled = _folded.contains(treeKey);
    final treeExpanded = hasTreeChildren && (defaultExpanded ? !toggled : toggled);
    final auxKey = 'sp-aux:${sp.key}';
    final auxOpen = _folded.contains(auxKey);
    final dotColor = (isShellOnly || treeExpanded)
        ? null
        : (sp.hasBlocked
            ? p.yellow
            : (sp.hasWorking || sp.agentSessions.any((s) => s.status == 'done') ? p.green : null));

    final auxLabel = treeExpanded
        ? ''
        : (compact
            ? (shellCount > 0 ? '$shellCount' : (sp.agentSessions.length > 1 ? '${sp.agentSessions.length}' : ''))
            : (isShellOnly ? '셸 $shellCount' : (sp.groupMachine.isEmpty && sp.agentSessions.length > 1 ? '${sp.agentSessions.length}' : '')));

    out.add((_) => InkWell(
          key: Key('drawer-space-${sp.name}'),
          onTap: onTap,
          onLongPress: () => showSessionActionsSheet(context, c, sp.primarySession),
          borderRadius: BorderRadius.circular(8),
          child: Container(
            margin: const EdgeInsets.symmetric(vertical: 1),
            padding: EdgeInsets.symmetric(horizontal: compact ? 6 : 8, vertical: 6.5),
            decoration: BoxDecoration(
              color: selected && !treeExpanded ? p.activeSessionFill : (selected ? p.tonalWash.withValues(alpha: 0.55) : Colors.transparent),
              borderRadius: BorderRadius.circular(8),
              border: selected && !treeExpanded ? Border.all(color: p.activeSessionBorder) : null,
            ),
            child: Row(
              children: [
                if (hasTreeChildren)
                  InkWell(
                    key: Key('drawer-space-fold-${sp.name}'),
                    onTap: () => setState(() {
                      if (!_folded.remove(treeKey)) _folded.add(treeKey);
                    }),
                    borderRadius: BorderRadius.circular(4),
                    child: Padding(
                      padding: const EdgeInsets.only(right: 2),
                      child: Icon(treeExpanded ? Icons.expand_more : Icons.chevron_right, size: 13, color: p.dim),
                    ),
                  ),
                SizedBox(
                  width: 15,
                  child: Text(
                    isShellOnly ? '>_' : '#',
                    textAlign: TextAlign.center,
                    style: TextStyle(
                      color: selected ? p.muted : p.dim,
                      fontSize: isShellOnly ? 10.5 : 13,
                      fontFamily: isShellOnly ? 'monospace' : null,
                      fontWeight: FontWeight.w600,
                    ),
                  ),
                ),
                SizedBox(width: compact ? 4 : 6),
                Expanded(
                  child: Text(
                    sp.name,
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: TextStyle(
                      color: selected ? p.fg : (isShellOnly ? p.muted : p.fg.withValues(alpha: 0.92)),
                      fontSize: 12.5,
                      fontWeight: selected ? FontWeight.w600 : FontWeight.w500,
                    ),
                  ),
                ),
                if (sp.groupMachine.isNotEmpty && !compact) ...[
                  const SizedBox(width: 5),
                  ConstrainedBox(
                    constraints: const BoxConstraints(maxWidth: 68),
                    child: Text(
                      sp.groupMachine,
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: TextStyle(color: p.dim, fontSize: 9.5, fontWeight: FontWeight.w500),
                    ),
                  ),
                ],
                if (auxLabel.isNotEmpty) ...[
                  SizedBox(width: compact ? 4 : 6),
                  Text(auxLabel, maxLines: 1, style: TextStyle(color: p.dim, fontSize: 10.5, fontWeight: FontWeight.w500)),
                ],
                if (dotColor != null) ...[
                  SizedBox(width: compact ? 4 : 6),
                  Container(width: 6, height: 6, decoration: BoxDecoration(color: dotColor, shape: BoxShape.circle)),
                ],
                const SizedBox(width: 2),
                Tooltip(
                  message: '${sp.name}에서 새 세션 열기',
                  child: InkWell(
                    onTap: () => showLaunchSessionSheet(context, c, initialMachine: sp.primaryMachine, hasInitialMachine: true, initialCwd: sp.cwd, initialWorkspace: sp.name),
                    borderRadius: BorderRadius.circular(4),
                    child: Padding(padding: const EdgeInsets.all(2), child: Icon(Icons.add_rounded, size: 14, color: p.dim)),
                  ),
                ),
                if (!compact) ...[
                  const SizedBox(width: 1),
                  Tooltip(
                    message: '세션 작업 (아카이브 · 닫기)',
                    child: InkWell(
                      key: Key('drawer-space-more-${sp.name}'),
                      onTap: () => showSessionActionsSheet(context, c, sp.primarySession),
                      borderRadius: BorderRadius.circular(4),
                      child: Padding(padding: const EdgeInsets.all(2), child: Icon(Icons.more_horiz_rounded, size: 14, color: p.dim)),
                    ),
                  ),
                ],
              ],
            ),
          ),
        ));

    if (!treeExpanded) return;

    final hasAuxToggle = sp.auxShells.isNotEmpty && sp.agentSessions.isNotEmpty;
    for (var i = 0; i < sp.agentSessions.length; i++) {
      final s = sp.agentSessions[i];
      final isLast = !hasAuxToggle && i == sp.agentSessions.length - 1;
      out.add((_) => _wrapTreeChild(
            p,
            _buildSpaceSessionRow(p, c, s, compact, () => onPick(s.address), showMachine: sp.perRowMachine),
            key: ValueKey('drawer-tree-agent-${sp.key}-${s.address}'),
            isLast: isLast,
          ));
    }
    if (sp.auxShells.isNotEmpty && sp.agentSessions.isEmpty) {
      for (var i = 0; i < sp.auxShells.length; i++) {
        final s = sp.auxShells[i];
        out.add((_) => _wrapTreeChild(
              p,
              _buildSpaceSessionRow(p, c, s, compact, () => onPick(s.address), showMachine: sp.perRowMachine),
              key: ValueKey('drawer-tree-shell-${sp.key}-${s.address}'),
              isLast: i == sp.auxShells.length - 1,
            ));
      }
    }
    if (hasAuxToggle) {
      out.add((_) => _wrapTreeChild(
            p,
            InkWell(
              key: Key('drawer-space-aux-${sp.name}'),
              onTap: () => setState(() {
                if (!_folded.remove(auxKey)) _folded.add(auxKey);
              }),
              borderRadius: BorderRadius.circular(6),
              child: Padding(
                padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 4),
                child: Row(
                  children: [
                    Icon(auxOpen ? Icons.expand_more : Icons.chevron_right, size: 12, color: p.dim),
                    const SizedBox(width: 4),
                    Text('>_', style: TextStyle(color: p.dim, fontSize: 9.5, fontFamily: 'monospace')),
                    const SizedBox(width: 5),
                    Expanded(
                      child: Text(
                        '보조 셸 ${sp.auxShells.length}${sp.auxMachineHint.isNotEmpty ? ' · ${sp.auxMachineHint}' : ''}',
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                        style: TextStyle(color: p.dim, fontSize: 10.5),
                      ),
                    ),
                  ],
                ),
              ),
            ),
            key: ValueKey('drawer-tree-aux-hdr-${sp.key}'),
            isLast: !auxOpen,
          ));
      if (auxOpen) {
        for (var i = 0; i < sp.auxShells.length; i++) {
          final s = sp.auxShells[i];
          out.add((_) => _wrapTreeChild(
                p,
                _buildSpaceSessionRow(p, c, s, compact, () => onPick(s.address), showMachine: true),
                key: ValueKey('drawer-tree-aux-${sp.key}-${s.address}'),
                isLast: i == sp.auxShells.length - 1,
              ));
        }
      }
    }
  }

  Widget _buildPriorityAgentRow(
    HerdrPalette p,
    HerdrAppController c,
    TerminalSession s,
    bool compact,
    VoidCallback onTap,
  ) {
    final active = c.activeAddress == s.address;
    final ws = cleanSpaceName(s.workspace);
    final detail = resolveMobileAgentDetail(s);
    final isGenericDetail = RegExp(r'^(?:agy|antigravity|claude(?:-code)?|codex|omo|agent|session)$', caseSensitive: false).hasMatch(detail.trim());
    final hasCustomDetail = detail.isNotEmpty && !isGenericDetail && detail.toLowerCase() != ws.toLowerCase();
    final primaryTitle = hasCustomDetail ? detail : (ws.isNotEmpty ? '#$ws' : (detail.isNotEmpty ? detail : s.effectiveName));
    final machLabel = shortMobileMachineLabel(s.machine);
    final metaParts = <String>[
      if (hasCustomDetail && ws.isNotEmpty) '#$ws',
      if (!hasCustomDetail && detail.isNotEmpty && detail.toLowerCase() != ws.toLowerCase() && detail != primaryTitle) detail,
      if (machLabel.isNotEmpty) machLabel,
    ];
    final metaLine = metaParts.join(' · ');

    return InkWell(
      key: Key('drawer-priority-sess-${s.address}'),
      onTap: onTap,
      onLongPress: () => showSessionActionsSheet(context, c, s),
      borderRadius: BorderRadius.circular(8),
      child: Container(
        margin: const EdgeInsets.symmetric(vertical: 1),
        padding: EdgeInsets.symmetric(horizontal: compact ? 7 : 9, vertical: metaLine.isNotEmpty ? 6 : 6.5),
        decoration: BoxDecoration(
          color: active ? p.activeSessionFill : Colors.transparent,
          borderRadius: BorderRadius.circular(8),
        ),
        child: Row(
          children: [
            if (isDesktopHost)
              SizedBox(
                width: 22,
                height: 22,
                child: Stack(
                  clipBehavior: Clip.none,
                  children: [
                    TeammateAvatarBadge(
                      teammate: teammateForSession(s),
                      size: 22,
                      showRing: false,
                    ),
                    Positioned(
                      right: -1,
                      bottom: -1,
                      child: Container(
                        width: 7,
                        height: 7,
                        decoration: BoxDecoration(
                          color: p.statusColor(s.status),
                          shape: BoxShape.circle,
                          border: Border.all(color: p.chrome, width: 1.2),
                        ),
                      ),
                    ),
                  ],
                ),
              )
            else
              Container(width: 6, height: 6, decoration: BoxDecoration(color: p.statusColor(s.status), shape: BoxShape.circle)),
            const SizedBox(width: 8),
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                mainAxisSize: MainAxisSize.min,
                children: [
                  Text(
                    primaryTitle,
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: TextStyle(
                      color: active ? p.fg : p.fg.withValues(alpha: 0.9),
                      fontSize: 12.5,
                      fontWeight: active ? FontWeight.w700 : FontWeight.w500,
                    ),
                  ),
                  if (metaLine.isNotEmpty) ...[
                    const SizedBox(height: 1.5),
                    Text(
                      metaLine,
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: TextStyle(color: p.dim, fontSize: 10.5),
                    ),
                  ],
                ],
              ),
            ),
            if (!compact)
              ConfirmCloseButton(
                key: Key('drawer-priority-close-${s.address}'),
                onConfirm: () => c.closeSession(s.address, mode: 'tab'),
                tooltip: '탭 닫기',
                confirmLabel: '닫기?',
              ),
          ],
        ),
      ),
    );
  }

  Widget _buildSpaceSessionRow(
    HerdrPalette p,
    HerdrAppController c,
    TerminalSession s,
    bool compact,
    VoidCallback onTap, {
    bool showMachine = false,
  }) {
    final active = c.activeAddress == s.address;
    final isShell = !s.isAgent;
    final label = isShell ? (s.effectiveName.isNotEmpty ? s.effectiveName : bareAddress(s.address)) : resolveMobileAgentDetail(s);
    final machLabel = showMachine ? shortMobileMachineLabel(s.machine) : '';
    return InkWell(
      key: Key('drawer-space-sess-${s.address}'),
      onTap: onTap,
      onLongPress: () => showSessionActionsSheet(context, c, s),
      borderRadius: BorderRadius.circular(8),
      child: Container(
        margin: const EdgeInsets.symmetric(vertical: 1),
        padding: EdgeInsets.symmetric(horizontal: compact ? 6 : 8, vertical: 6),
        decoration: BoxDecoration(
          color: active ? p.activeSessionFill : Colors.transparent,
          borderRadius: BorderRadius.circular(8),
        ),
        child: Row(
          children: [
            if (isShell)
              Text('>_', style: TextStyle(color: active ? p.fg : p.dim, fontSize: 10, fontFamily: 'monospace', fontWeight: FontWeight.w600))
            else if (isDesktopHost)
              SizedBox(
                width: 20,
                height: 20,
                child: Stack(
                  clipBehavior: Clip.none,
                  children: [
                    TeammateAvatarBadge(
                      teammate: teammateForSession(s),
                      size: 20,
                      showRing: false,
                    ),
                    Positioned(
                      right: -1,
                      bottom: -1,
                      child: Container(
                        width: 6.5,
                        height: 6.5,
                        decoration: BoxDecoration(
                          color: p.statusColor(s.status),
                          shape: BoxShape.circle,
                          border: Border.all(color: p.chrome, width: 1.2),
                        ),
                      ),
                    ),
                  ],
                ),
              )
            else
              Container(width: 6, height: 6, decoration: BoxDecoration(color: p.statusColor(s.status), shape: BoxShape.circle)),
            const SizedBox(width: 8),
            Expanded(
              child: Text(
                label,
                maxLines: 1,
                overflow: TextOverflow.ellipsis,
                style: TextStyle(
                  color: active ? p.fg : (isShell ? p.muted : p.fg.withValues(alpha: 0.88)),
                  fontSize: 12,
                  fontWeight: active ? FontWeight.w700 : FontWeight.w500,
                ),
              ),
            ),
            if (!compact && machLabel.isNotEmpty) ...[
              const SizedBox(width: 4),
              Text(machLabel, style: TextStyle(color: p.dim, fontSize: 10)),
            ],
            if (!compact)
              ConfirmCloseButton(
                key: Key('drawer-space-close-${s.address}'),
                onConfirm: () => c.closeSession(s.address, mode: 'tab'),
                tooltip: '탭 닫기',
                confirmLabel: '닫기?',
              ),
          ],
        ),
      ),
    );
  }
}
