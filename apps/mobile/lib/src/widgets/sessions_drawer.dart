import 'package:flutter/foundation.dart' show ValueListenable;
import 'package:flutter/gestures.dart';
import 'package:flutter/material.dart';
import '../app_controller.dart';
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
import 'session_actions_sheet.dart';

const String kPadSidebarWidthPrefsKey = 'pad_sidebar_width';
const double kPadSidebarDefaultWidth = 272.0;
const double kPadSidebarMinWidth = 180.0;
const double kPadSidebarMaxWidth = 480.0;
const double kPadSidebarAutoHideThreshold = 150.0;
const double kPadSidebarMinCanvasWidth = 320.0;
const double kPadSidebarResizeHandleWidth = 14.0;

double clampPreferredPadSidebarWidth(double width) {
  if (!width.isFinite) return kPadSidebarDefaultWidth;
  return width.clamp(kPadSidebarMinWidth, kPadSidebarMaxWidth);
}

double computeMaxPadSidebarWidth({
  required double screenWidth,
  double rightInspectorWidth = 0.0,
  double minCanvasWidth = kPadSidebarMinCanvasWidth,
}) {
  final available = screenWidth - minCanvasWidth - rightInspectorWidth;
  return available > kPadSidebarMinWidth ? available : kPadSidebarMinWidth;
}

double computeEffectivePadSidebarWidth({
  required double preferredWidth,
  required double screenWidth,
  double rightInspectorWidth = 0.0,
  double minCanvasWidth = kPadSidebarMinCanvasWidth,
}) {
  final preferred = clampPreferredPadSidebarWidth(preferredWidth);
  final maxAllowed = computeMaxPadSidebarWidth(
    screenWidth: screenWidth,
    rightInspectorWidth: rightInspectorWidth,
    minCanvasWidth: minCanvasWidth,
  );
  return preferred < maxAllowed ? preferred : maxAllowed;
}

class PadSidebarResizeHandle extends StatefulWidget {
  const PadSidebarResizeHandle({
    super.key,
    required this.widthNotifier,
    required this.screenWidth,
    required this.rightInspectorWidth,
    required this.onWidthCommitted,
    required this.onAutoHide,
  });

  final ValueNotifier<double> widthNotifier;
  final double screenWidth;
  final double rightInspectorWidth;
  final ValueChanged<double> onWidthCommitted;
  final VoidCallback onAutoHide;

  @override
  State<PadSidebarResizeHandle> createState() => _PadSidebarResizeHandleState();
}

class _PadSidebarResizeHandleState extends State<PadSidebarResizeHandle> {
  bool _hovered = false;
  bool _dragging = false;
  bool _collapseArmed = false;
  double _dragStartPreferred = kPadSidebarDefaultWidth;
  double _dragStartEffective = kPadSidebarDefaultWidth;
  double _dragStartGlobalDx = 0.0;
  double _dragRawWidth = kPadSidebarDefaultWidth;

  double _upperBound() {
    final maxAllowed = computeMaxPadSidebarWidth(
      screenWidth: widget.screenWidth,
      rightInspectorWidth: widget.rightInspectorWidth,
    );
    return maxAllowed < kPadSidebarMaxWidth ? maxAllowed : kPadSidebarMaxWidth;
  }

  void _onDragStart(DragStartDetails details) {
    _dragStartPreferred = clampPreferredPadSidebarWidth(widget.widthNotifier.value);
    _dragStartEffective = computeEffectivePadSidebarWidth(
      preferredWidth: _dragStartPreferred,
      screenWidth: widget.screenWidth,
      rightInspectorWidth: widget.rightInspectorWidth,
    );
    _dragStartGlobalDx = details.globalPosition.dx;
    _dragRawWidth = _dragStartEffective;
    setState(() {
      _dragging = true;
      _collapseArmed = false;
    });
  }

  void _onDragUpdate(DragUpdateDetails details) {
    if (!_dragging) return;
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

  void _onDragEnd(DragEndDetails details) {
    if (!_dragging) return;
    final shouldHide = _dragRawWidth < kPadSidebarAutoHideThreshold;
    final raw = _dragRawWidth;
    setState(() {
      _dragging = false;
      _collapseArmed = false;
    });
    if (shouldHide) {
      widget.widthNotifier.value = _dragStartPreferred;
      widget.onAutoHide();
      return;
    }
    final committed = clampPreferredPadSidebarWidth(raw.clamp(kPadSidebarMinWidth, _upperBound()));
    widget.widthNotifier.value = committed;
    widget.onWidthCommitted(committed);
  }

  void _onDragCancel() {
    if (!_dragging) return;
    setState(() {
      _dragging = false;
      _collapseArmed = false;
    });
    widget.widthNotifier.value = _dragStartPreferred;
  }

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
    this.screenWidth,
    this.rightInspectorWidth = 0.0,
  });

  final HerdrAppController controller;
  final bool isPermanent;
  final double width;
  final ValueListenable<double>? widthNotifier;
  final double? screenWidth;
  final double rightInspectorWidth;

  @override
  State<SessionsDrawer> createState() => _SessionsDrawerState();
}

class _SessionsDrawerState extends State<SessionsDrawer> {
  String _search = '';
  String _drawerTab = 'spaces';
  bool _archivedOpen = false;
  final Set<String> _folded = {};
  final Set<String> _expandedSubs = {};
  final WheelFocusStepper _wheel = WheelFocusStepper();

  Widget _statusGlyph(HerdrPalette p, String? status, {bool compactBlocked = false}) {
    final st = (status ?? 'idle').toLowerCase();
    if (st == 'working') {
      return Container(
        width: 6,
        height: 6,
        margin: const EdgeInsets.symmetric(horizontal: 2),
        decoration: BoxDecoration(color: p.green, shape: BoxShape.circle),
      );
    }
    if (st == 'blocked') {
      return Container(
        width: 6,
        height: 6,
        margin: const EdgeInsets.symmetric(horizontal: 2),
        decoration: BoxDecoration(color: p.yellow, shape: BoxShape.circle),
      );
    }
    if (st == 'done') {
      return Container(
        width: 6,
        height: 6,
        margin: const EdgeInsets.symmetric(horizontal: 2),
        decoration: BoxDecoration(color: p.green.withValues(alpha: 0.72), shape: BoxShape.circle),
      );
    }
    return Container(
      width: 6,
      height: 6,
      margin: const EdgeInsets.symmetric(horizontal: 2),
      decoration: BoxDecoration(color: p.dim.withValues(alpha: 0.4), shape: BoxShape.circle),
    );
  }

  @override
  Widget build(BuildContext context) {
    final p = HerdrPalette.of(context);
    final c = widget.controller;
    final q = _search.trim().toLowerCase();
    final archivedKeys = c.sidebarState.archivedKeys;
    final roots = c.rootSessions.where((t) {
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
    final totalSpaces = spaceMachines.fold<int>(0, (acc, m) => acc + m.spaces.length);
    final visibleAgents = visibleRoots.where((s) => !s.isDori && s.isAgent).toList();
    final agentGroups = buildMobileAgentsModel(sessions: visibleRoots, stableOrder: true);
    final visibleOrder = <String>[];
    final seenOrder = <String>{};
    void pushOrder(String addr) {
      if (addr.isNotEmpty && seenOrder.add(addr)) visibleOrder.add(addr);
    }
    if (_drawerTab == 'agents') {
      for (final g in agentGroups) {
        for (final s in g.items) {
          pushOrder(s.address);
        }
      }
    } else {
      for (final m in spaceMachines) {
        for (final sp in m.spaces) {
          pushOrder(sp.primarySession.address);
          for (final s in sp.sessions) {
            pushOrder(s.address);
          }
        }
      }
    }
    if (visibleOrder.isNotEmpty) c.recordRenderedSessionOrder(visibleOrder);
    final blockedRoots = visibleAgents.where((s) => s.status == 'blocked').toList();
    final needsCount = blockedRoots.length;
    final scrubTargets = buildPadScrubTargets(c);

    void pick(String addr) {
      c.selectSession(addr);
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

    final content = SafeArea(
      child: Column(
        children: [
          Padding(
            padding: const EdgeInsets.fromLTRB(12, 10, 10, 6),
            child: Row(
              children: [
                Expanded(
                  child: InkWell(
                    onTap: () => showConnectionSheet(context, c),
                    borderRadius: BorderRadius.circular(8),
                    child: Padding(
                      padding: const EdgeInsets.symmetric(horizontal: 4, vertical: 6),
                      child: Row(
                        children: [
                          Container(width: 6, height: 6, decoration: BoxDecoration(color: c.demoMode ? p.yellow : p.green, shape: BoxShape.circle)),
                          const SizedBox(width: 8),
                          Expanded(
                            child: Text(
                              c.demoMode ? '데모 모드 · 게이트웨이 연결' : c.activeProfile.name,
                              maxLines: 1,
                              overflow: TextOverflow.ellipsis,
                              style: TextStyle(color: p.fg, fontSize: 13, fontWeight: FontWeight.w700, letterSpacing: -0.15),
                            ),
                          ),
                        ],
                      ),
                    ),
                  ),
                ),
                IconButton(
                  tooltip: '머신 · 메시 연결 상태',
                  style: IconButton.styleFrom(
                    minimumSize: const Size(32, 32),
                    padding: EdgeInsets.zero,
                    tapTargetSize: MaterialTapTargetSize.shrinkWrap,
                  ),
                  onPressed: () => openMachinesStatusPage(context, c),
                  icon: Icon(Icons.hub_outlined, size: 17, color: p.dim),
                ),
                IconButton(
                  tooltip: '새 에이전트 실행',
                  style: IconButton.styleFrom(
                    minimumSize: const Size(32, 32),
                    padding: EdgeInsets.zero,
                    tapTargetSize: MaterialTapTargetSize.shrinkWrap,
                  ),
                  onPressed: () => showLaunchSessionSheet(context, c),
                  icon: Icon(Icons.edit_square, size: 17, color: p.muted),
                ),
              ],
            ),
          ),
          Padding(
            padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 4),
            child: TextField(
              onChanged: (v) => setState(() => _search = v),
              style: TextStyle(color: p.fg, fontSize: 12.5),
              decoration: InputDecoration(
                hintText: '스페이스 · 에이전트 검색...',
                hintStyle: TextStyle(color: p.dim, fontSize: 12),
                prefixIcon: Icon(Icons.search_rounded, size: 16, color: p.dim),
                isDense: true,
                filled: true,
                fillColor: p.surface,
                enabledBorder: OutlineInputBorder(borderRadius: BorderRadius.circular(8), borderSide: BorderSide(color: p.hairline)),
                focusedBorder: OutlineInputBorder(borderRadius: BorderRadius.circular(8), borderSide: BorderSide(color: p.dim)),
                border: OutlineInputBorder(borderRadius: BorderRadius.circular(8), borderSide: BorderSide(color: p.hairline)),
              ),
            ),
          ),
          Expanded(
            child: ListView(
              padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 6),
              children: [
                if (c.doriInfo != null) ...[
                  _buildDoriRow(p, c, () => pick(c.doriInfo!.address)),
                  const SizedBox(height: 8),
                ],
                if (blockedRoots.isNotEmpty) ...[
                  _buildNeedsYouSection(p, c, blockedRoots, pick),
                  const SizedBox(height: 8),
                ],
                Listener(
                  onPointerSignal: stepWheel,
                  child: Container(
                    margin: const EdgeInsets.only(bottom: 8),
                    padding: const EdgeInsets.all(2),
                    decoration: BoxDecoration(
                      color: p.surface,
                      borderRadius: BorderRadius.circular(8),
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
                            key: const Key('drawer-tab-agents'),
                            label: 'Agents',
                            count: visibleAgents.length,
                            alertCount: needsCount,
                            active: _drawerTab == 'agents',
                            onTap: () => setState(() => _drawerTab = 'agents'),
                          ),
                        ),
                        const SizedBox(width: 2),
                        Expanded(
                          child: _drawerSegTab(
                            p,
                            key: const Key('drawer-tab-sessions'),
                            label: '세션',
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
                ),
                if (_drawerTab == 'spaces') ...[
                  _sectionRow(
                    p,
                    title: '머신별 스페이스',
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
                  ),
                  if (spaceMachines.isEmpty)
                    Padding(padding: const EdgeInsets.only(left: 8, bottom: 8), child: Text('열린 스페이스 없음', style: TextStyle(color: p.dim, fontSize: 11.5)))
                  else
                    for (final mg in spaceMachines) ...[
                      if (spaceMachines.length > 1) _buildMachineHeader(p, c, mg),
                      if (!_folded.contains('m:${mg.id}'))
                        for (final sp in mg.spaces) _buildSpaceRow(p, c, sp, () => pick(sp.primarySession.address)),
                    ],
                ] else if (_drawerTab == 'agents') ...[
                  _sectionRow(
                    p,
                    title: '실행 중인 에이전트',
                    count: visibleAgents.length,
                    needsCount: needsCount,
                  ),
                  if (agentGroups.isEmpty)
                    Padding(padding: const EdgeInsets.only(left: 8, bottom: 8), child: Text('실행 중인 에이전트 없음', style: TextStyle(color: p.dim, fontSize: 11.5)))
                  else
                    for (final grp in agentGroups) ...[
                      _buildAgentGroupHeader(p, grp),
                      if (!_folded.contains('ag:${grp.id}'))
                        for (final s in grp.items) ...[
                          _buildAgentRow(p, c, s, () => pick(s.address)),
                          if (s.children.isNotEmpty && _expandedSubs.contains(s.address))
                            for (final sub in s.children) _buildSubAgentRow(p, c, sub, () => pick(sub.address)),
                        ],
                    ],
                ] else ...[
                  AllMachineSessionsTab(
                    controller: c,
                    query: _search,
                    compact: true,
                    shrinkWrap: true,
                    onSessionOpened: (_) {
                      if (!widget.isPermanent && Navigator.of(context).canPop()) Navigator.of(context).pop();
                    },
                  ),
                  if (c.sidebarState.archived.any((e) => !e.key.startsWith('fleet:'))) ...[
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
                            '보관된 스페이스 (${c.sidebarState.archived.where((e) => !e.key.startsWith('fleet:')).length})',
                            style: TextStyle(color: p.dim, fontSize: 10.5, fontWeight: FontWeight.w800),
                          ),
                        ]),
                      ),
                    ),
                    if (_archivedOpen)
                      for (final e in c.sidebarState.archived.reversed.where((e) => !e.key.startsWith('fleet:')))
                        ListTile(
                          dense: true,
                          visualDensity: VisualDensity.compact,
                          contentPadding: const EdgeInsets.symmetric(horizontal: 8),
                          leading: Icon(Icons.archive_outlined, size: 14, color: p.dim),
                          title: Text(e.branch.isNotEmpty ? e.branch : e.label, maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(color: p.dim, fontSize: 11.5)),
                          trailing: IconButton(tooltip: '복원', icon: Icon(Icons.restore_rounded, size: 15, color: p.muted), onPressed: () => c.unarchiveSidebarKey(e.key)),
                        ),
                  ],
                ],
              ],
            ),
          ),
          PadSidebarScrubBar(controller: c, entries: scrubTargets, onSelectAddress: pick),
          Listener(
            onPointerSignal: stepWheel,
            child: buildDrawerFooter(p, c, onTap: () => openMachinesStatusPage(context, c)),
          ),
        ],
      ),
    );

    if (!widget.isPermanent) return Drawer(width: 305, child: content);
    Widget wrapPermanent(double effectiveWidth, Widget? child) => Container(
          key: const Key('pad-sessions-sidebar'),
          width: effectiveWidth,
          decoration: BoxDecoration(color: p.chrome, border: Border(right: BorderSide(color: p.hairline))),
          child: child,
        );
    final notifier = widget.widthNotifier;
    if (notifier == null) {
      return wrapPermanent(clampPreferredPadSidebarWidth(widget.width), content);
    }
    return ValueListenableBuilder<double>(
      valueListenable: notifier,
      child: content,
      builder: (context, preferred, child) {
        final effectiveWidth = computeEffectivePadSidebarWidth(
          preferredWidth: preferred,
          screenWidth: widget.screenWidth ?? MediaQuery.sizeOf(context).width,
          rightInspectorWidth: widget.rightInspectorWidth,
        );
        return wrapPermanent(effectiveWidth, child);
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
        borderRadius: BorderRadius.circular(7),
        child: Container(
          height: 28,
          padding: const EdgeInsets.symmetric(horizontal: 4),
          alignment: Alignment.center,
          decoration: BoxDecoration(
            color: active ? p.segActive : Colors.transparent,
            borderRadius: BorderRadius.circular(6),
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

  Widget _buildNeedsYouSection(
    HerdrPalette p,
    HerdrAppController c,
    List<TerminalSession> blocked,
    void Function(String addr) onPick,
  ) {
    return Column(
      key: const Key('drawer-needs-you-section'),
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Padding(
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
                  '${blocked.length}',
                  style: const TextStyle(color: Colors.white, fontSize: 10, fontWeight: FontWeight.w700),
                ),
              ),
            ],
          ),
        ),
        for (final s in blocked) _buildNeedsYouRow(p, c, s, () => onPick(s.address)),
      ],
    );
  }

  Widget _buildNeedsYouRow(
    HerdrPalette p,
    HerdrAppController c,
    TerminalSession s,
    VoidCallback onTap,
  ) {
    final selected = c.activeAddress == s.address;
    final ws = cleanSpaceName(s.workspace);
    final detail = resolveMobileAgentDetail(s);
    final title = s.effectiveTitle.trim().isNotEmpty ? s.effectiveTitle.trim() : '승인 대기';
    final sub = detail.isNotEmpty && detail != title ? detail : (ws.isNotEmpty ? '#$ws' : s.effectiveName);
    return LayoutBuilder(
      builder: (context, constraints) {
        final compact = constraints.maxWidth < 205;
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
      },
    );
  }

  Widget _buildDoriRow(HerdrPalette p, HerdrAppController c, VoidCallback onTap) {
    final dori = c.doriInfo!;
    final selected = c.activeAddress == dori.address;
    return LayoutBuilder(
      builder: (context, constraints) {
        final compact = constraints.maxWidth < 205;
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
      },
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

  Widget _buildMachineHeader(HerdrPalette p, HerdrAppController c, HerdrMachineSpaces mg) {
    final key = 'm:${mg.id}';
    final folded = _folded.contains(key);
    return InkWell(
      onTap: () => setState(() { if (folded) { _folded.remove(key); } else { _folded.add(key); } }),
      borderRadius: BorderRadius.circular(6),
      child: Padding(
        padding: const EdgeInsets.fromLTRB(6, 4, 4, 2),
        child: Row(
          children: [
            Icon(mg.machine == null ? Icons.computer_rounded : Icons.dns_rounded, size: 12, color: p.dim),
            const SizedBox(width: 6),
            Expanded(child: Text(mg.label, maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(color: p.dim, fontSize: 11, fontWeight: FontWeight.w600))),
            InkWell(
              onTap: () => showLaunchSessionSheet(context, c, initialMachine: mg.machine, hasInitialMachine: true),
              borderRadius: BorderRadius.circular(4),
              child: Padding(padding: const EdgeInsets.all(2), child: Icon(Icons.add_rounded, size: 14, color: p.dim)),
            ),
            const SizedBox(width: 4),
            Container(width: 6, height: 6, decoration: BoxDecoration(color: mg.connected ? p.green : p.dim, shape: BoxShape.circle)),
            const SizedBox(width: 3),
            Icon(folded ? Icons.chevron_right : Icons.expand_more, size: 13, color: p.dim),
          ],
        ),
      ),
    );
  }

  Widget _buildSpaceRow(HerdrPalette p, HerdrAppController c, HerdrSpaceEntry sp, VoidCallback onTap) {
    final selected = sp.sessions.any((s) => s.address == c.activeAddress);
    final shellCount = sp.sessions.where((s) => !s.isAgent).length;
    final isShellOnly = sp.isShellOnly && shellCount > 0;
    final hasChildShell = sp.sessions.any((s) => !s.isAgent && ((s.parent ?? '').trim().isNotEmpty || s.isSubAgent));
    final dotColor = isShellOnly
        ? null
        : (sp.hasBlocked
            ? p.yellow
            : (sp.hasWorking || sp.sessions.any((s) => s.isAgent && s.status == 'done') ? p.green : null));

    return LayoutBuilder(
      builder: (context, constraints) {
        final compact = constraints.maxWidth < 210;
        final auxLabel = compact
            ? (shellCount > 0 ? '$shellCount' : (sp.sessions.length > 1 ? '${sp.sessions.length}' : ''))
            : (isShellOnly
                ? (hasChildShell ? '보조 셸 $shellCount' : '셸 $shellCount')
                : (shellCount > 0 ? '보조 셸 $shellCount' : (sp.sessions.length > 1 ? '${sp.sessions.length}' : '')));
        return InkWell(
          key: Key('drawer-space-${sp.name}'),
          onTap: onTap,
          onLongPress: () => showSessionActionsSheet(context, c, sp.primarySession),
          borderRadius: BorderRadius.circular(8),
          child: Container(
            margin: const EdgeInsets.symmetric(vertical: 1),
            padding: EdgeInsets.symmetric(horizontal: compact ? 6 : 8, vertical: 6.5),
            decoration: BoxDecoration(
              color: selected ? p.tonalWash : Colors.transparent,
              borderRadius: BorderRadius.circular(8),
            ),
            child: Row(
              children: [
                SizedBox(
                  width: 16,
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
                SizedBox(width: compact ? 5 : 7),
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
                if (auxLabel.isNotEmpty) ...[
                  SizedBox(width: compact ? 4 : 6),
                  Text(
                    auxLabel,
                    maxLines: 1,
                    style: TextStyle(color: p.dim, fontSize: 10.5, fontWeight: FontWeight.w500),
                  ),
                ],
                if (dotColor != null) ...[
                  SizedBox(width: compact ? 4 : 6),
                  Container(width: 6, height: 6, decoration: BoxDecoration(color: dotColor, shape: BoxShape.circle)),
                ],
                const SizedBox(width: 2),
                Tooltip(
                  message: '${sp.name}에서 새 세션 열기',
                  child: InkWell(
                    onTap: () => showLaunchSessionSheet(context, c, initialMachine: sp.machine, hasInitialMachine: true, initialCwd: sp.cwd, initialWorkspace: sp.name),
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
        );
      },
    );
  }

  Widget _buildAgentGroupHeader(HerdrPalette p, HerdrAgentGroup grp) {
    final key = 'ag:${grp.id}';
    final folded = _folded.contains(key);
    final color = switch (grp.status) {
      'blocked' => p.yellow,
      'working' => p.accent,
      'done' => p.green,
      _ => p.dim,
    };
    return InkWell(
      onTap: () => setState(() { if (folded) { _folded.remove(key); } else { _folded.add(key); } }),
      borderRadius: BorderRadius.circular(6),
      child: Padding(
        padding: const EdgeInsets.fromLTRB(6, 5, 4, 2),
        child: Row(
          children: [
            Text(grp.label, style: TextStyle(color: color, fontSize: 11, fontWeight: FontWeight.w700)),
            const SizedBox(width: 5),
            Text('${grp.items.length}', style: TextStyle(color: p.dim, fontSize: 10.5)),
            const Spacer(),
            if (folded) Icon(Icons.chevron_right, size: 13, color: p.dim),
          ],
        ),
      ),
    );
  }

  Widget _buildAgentRow(HerdrPalette p, HerdrAppController c, TerminalSession s, VoidCallback onTap) {
    final selected = c.activeAddress == s.address;
    final ws = cleanSpaceName(s.workspace);
    final detail = resolveMobileAgentDetail(s);
    final primary = ws.isNotEmpty ? ws : detail;
    final secondary = ws.isNotEmpty && detail.toLowerCase() != ws.toLowerCase() ? '· $detail' : '';
    final tm = teammateForSession(s);
    final remote = isRemoteSession(s);
    final subsOpen = _expandedSubs.contains(s.address);
    return LayoutBuilder(
      builder: (context, constraints) {
        final compact = constraints.maxWidth < 210;
        return InkWell(
          key: Key('drawer-agent-${s.address}'),
          onTap: onTap,
          onLongPress: () => showSessionActionsSheet(context, c, s),
          borderRadius: BorderRadius.circular(8),
          child: Container(
            margin: const EdgeInsets.symmetric(vertical: 1),
            padding: EdgeInsets.symmetric(horizontal: compact ? 6 : 8, vertical: 6),
            decoration: BoxDecoration(color: selected ? p.tonalWash : Colors.transparent, borderRadius: BorderRadius.circular(8)),
            child: Row(
              children: [
                TeammateAvatarBadge(teammate: tm, size: 19, showRing: false),
                SizedBox(width: compact ? 6 : 8),
                Expanded(
                  child: Text.rich(
                    TextSpan(
                      children: [
                        TextSpan(
                          text: primary,
                          style: TextStyle(
                            color: (s.status == 'idle' && !selected) ? p.muted : p.fg,
                            fontSize: 12,
                            fontWeight: selected ? FontWeight.w700 : FontWeight.w500,
                          ),
                        ),
                        if (!compact && secondary.isNotEmpty)
                          TextSpan(
                            text: ' $secondary',
                            style: TextStyle(color: p.dim, fontSize: 11),
                          ),
                      ],
                    ),
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                  ),
                ),
                if (!compact && remote && (s.machine ?? '').isNotEmpty) ...[
                  const SizedBox(width: 4),
                  ConstrainedBox(
                    constraints: const BoxConstraints(maxWidth: 44),
                    child: Text(s.machine!, maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(color: p.dim, fontSize: 9.5)),
                  ),
                ],
                if (s.children.isNotEmpty) ...[
                  const SizedBox(width: 3),
                  InkWell(
                    key: Key('drawer-sub-fold-${s.address}'),
                    onTap: () => setState(() {
                      if (subsOpen) {
                        _expandedSubs.remove(s.address);
                      } else {
                        _expandedSubs.add(s.address);
                      }
                    }),
                    borderRadius: BorderRadius.circular(4),
                    child: Padding(
                      padding: const EdgeInsets.symmetric(horizontal: 2, vertical: 1),
                      child: Row(
                        mainAxisSize: MainAxisSize.min,
                        children: [
                          Icon(subsOpen ? Icons.expand_more : Icons.chevron_right, size: 12, color: p.dim),
                          if (!subsOpen) Text('${s.children.length}', style: TextStyle(color: p.dim, fontSize: 10)),
                        ],
                      ),
                    ),
                  ),
                ],
                const SizedBox(width: 3),
                _statusGlyph(p, s.status, compactBlocked: true),
                const SizedBox(width: 2),
                if (compact)
                  Tooltip(
                    message: '세션 작업',
                    child: InkWell(
                      key: Key('drawer-more-${s.address}'),
                      borderRadius: BorderRadius.circular(4),
                      onTap: () => showSessionActionsSheet(context, c, s),
                      child: Padding(
                        padding: const EdgeInsets.all(2),
                        child: Icon(Icons.more_horiz_rounded, size: 14, color: p.dim),
                      ),
                    ),
                  )
                else ...[
                  Tooltip(
                    message: s.isPinned ? '고정 해제' : '상단에 고정',
                    child: InkWell(
                      key: Key('drawer-pin-${s.address}'),
                      borderRadius: BorderRadius.circular(4),
                      onTap: () => c.togglePinSession(s),
                      child: Padding(
                        padding: const EdgeInsets.all(2),
                        child: Icon(s.isPinned ? Icons.push_pin_rounded : Icons.push_pin_outlined, size: 13.5, color: s.isPinned ? p.accent : p.dim),
                      ),
                    ),
                  ),
                  if (s.status != 'blocked')
                    Tooltip(
                      message: '아카이브',
                      child: InkWell(
                        key: Key('drawer-archive-${s.address}'),
                        borderRadius: BorderRadius.circular(4),
                        onTap: () => c.toggleArchiveSession(s),
                        child: Padding(
                          padding: const EdgeInsets.all(3),
                          child: Icon(Icons.visibility_off_outlined, size: 13, color: p.dim),
                        ),
                      ),
                    ),
                  ConfirmCloseButton(
                    key: Key('drawer-close-${s.address}'),
                    onConfirm: () => c.closeSession(s.address, mode: 'tab'),
                    tooltip: '탭 닫기',
                    confirmLabel: '닫기?',
                  ),
                ],
              ],
            ),
          ),
        );
      },
    );
  }

  Widget _buildSubAgentRow(HerdrPalette p, HerdrAppController c, TerminalSession sub, VoidCallback onTap) {
    final selected = c.activeAddress == sub.address;
    return LayoutBuilder(
      builder: (context, constraints) {
        final compact = constraints.maxWidth < 210;
        return InkWell(
          onTap: onTap,
          onLongPress: () => showSessionActionsSheet(context, c, sub),
          borderRadius: BorderRadius.circular(6),
          child: Container(
            margin: EdgeInsets.only(left: compact ? 14 : 24, top: 1, bottom: 1),
            padding: EdgeInsets.symmetric(horizontal: compact ? 6 : 8, vertical: 4),
            decoration: BoxDecoration(color: selected ? p.tonalWash : Colors.transparent, borderRadius: BorderRadius.circular(6)),
            child: Row(
              children: [
                Text('└ ', style: TextStyle(color: p.dim, fontSize: 11)),
                Expanded(child: Text(sub.effectiveName, maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(color: selected ? p.fg : p.muted, fontSize: 11.5))),
                const SizedBox(width: 4),
                _statusGlyph(p, sub.status, compactBlocked: true),
                if (compact)
                  InkWell(
                    key: Key('drawer-more-${sub.address}'),
                    borderRadius: BorderRadius.circular(4),
                    onTap: () => showSessionActionsSheet(context, c, sub),
                    child: Padding(
                      padding: const EdgeInsets.all(2),
                      child: Icon(Icons.more_horiz_rounded, size: 13, color: p.dim),
                    ),
                  )
                else
                  ConfirmCloseButton(
                    key: Key('drawer-close-${sub.address}'),
                    onConfirm: () => c.closeSession(sub.address, mode: 'kill'),
                    tooltip: '서브에이전트 종료',
                    confirmLabel: '종료?',
                  ),
              ],
            ),
          ),
        );
      },
    );
  }
}
