import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import '../app_controller.dart';
import '../gateway_rpc.dart';
import '../herdr_sidebar_model.dart';
import '../inbox_model.dart';
import '../models.dart';
import '../teammate_avatars.dart';
import '../theme.dart';
import '../ui_regions.dart';
import 'all_machine_sessions_tab.dart';
import 'agent_radar_strip.dart';
import 'dori_avatar_badge.dart';
import 'inline_github_card.dart';
import 'machines_status_page.dart';
import 'session_actions_sheet.dart';

/// Messenger-style Chatroom Inbox (Needs You -> Pinned -> Active -> Recent).
/// On Phone, preserves normal native scrolling + tap-to-select, and exposes a
/// dedicated right-edge gesture-scroll button zone only when the viewport has
/// enough room (>= 360x360); on compact viewports it hides automatically.
class ThreadInboxView extends StatefulWidget {
  const ThreadInboxView({
    super.key,
    required this.controller,
    required this.isPad,
    this.machineFilter,
    this.onMachineFilterChanged,
    this.onSelectThread,
  });

  final HerdrAppController controller;
  final bool isPad;
  final String? machineFilter;
  final ValueChanged<String?>? onMachineFilterChanged;
  final ValueChanged<TerminalSession>? onSelectThread;

  @override
  State<ThreadInboxView> createState() => _ThreadInboxViewState();
}

class _ThreadInboxViewState extends State<ThreadInboxView> {
  final ScrollController _listScroll = ScrollController();
  final Map<String, GlobalKey> _rowKeys = <String, GlobalKey>{};
  String _inboxTab = 'active';
  String _sessionsSearch = '';
  String? _scrollFocusAddr;
  double _zoneDragAccum = 0.0;

  static const double _kMinGestureZoneWidth = 360.0;
  static const double _kMinGestureZoneHeight = 360.0;

  @override
  void dispose() {
    _listScroll.dispose();
    super.dispose();
  }

  GlobalKey _keyFor(String address) => _rowKeys.putIfAbsent(address, () => GlobalKey());

  void _ensureRowVisible(String address) {
    final ctx = _rowKeys[address]?.currentContext;
    if (ctx == null) return;
    Scrollable.ensureVisible(ctx, duration: const Duration(milliseconds: 180), curve: Curves.easeOutCubic, alignment: 0.35);
  }

  void _stepInboxFocus(List<TerminalSession> ordered, int delta) {
    if (ordered.length < 2) return;
    final curAddr = _scrollFocusAddr ?? widget.controller.activeAddress;
    final curIdx = ordered.indexWhere((s) => s.address == curAddr);
    final nextIdx = curIdx < 0 ? 0 : (curIdx + delta + ordered.length) % ordered.length;
    final next = ordered[nextIdx];
    HapticFeedback.selectionClick();
    setState(() => _scrollFocusAddr = next.address);
    widget.controller.selectSession(next.address);
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (mounted) _ensureRowVisible(next.address);
    });
  }

  Widget _buildGestureScrollZone(HerdrPalette p, List<TerminalSession> ordered) {
    final curAddr = _scrollFocusAddr ?? widget.controller.activeAddress;
    final curIdx = ordered.indexWhere((s) => s.address == curAddr);
    final posLabel = '${curIdx < 0 ? 1 : curIdx + 1}/${ordered.length}';
    void consumeDrag(double delta) {
      _zoneDragAccum += delta;
      const stepPx = 26.0;
      if (_zoneDragAccum.abs() >= stepPx) {
        final steps = (_zoneDragAccum / stepPx).truncate();
        _zoneDragAccum -= steps * stepPx;
        if (steps != 0) _stepInboxFocus(ordered, steps > 0 ? 1 : -1);
      }
    }

    return Positioned(
      left: 56,
      right: 56,
      bottom: 12,
      child: Center(
        child: GestureDetector(
          key: const Key('mobile-inbox-gesture-scroll-zone'),
          behavior: HitTestBehavior.opaque,
          onHorizontalDragStart: (_) => _zoneDragAccum = 0.0,
          onHorizontalDragUpdate: (d) => consumeDrag(d.delta.dx),
          onHorizontalDragCancel: () => _zoneDragAccum = 0.0,
          onHorizontalDragEnd: (_) => _zoneDragAccum = 0.0,
          onVerticalDragStart: (_) => _zoneDragAccum = 0.0,
          onVerticalDragUpdate: (d) => consumeDrag(d.delta.dy),
          onVerticalDragCancel: () => _zoneDragAccum = 0.0,
          onVerticalDragEnd: (_) => _zoneDragAccum = 0.0,
          child: Container(
            height: 36,
            padding: const EdgeInsets.symmetric(horizontal: 6),
            decoration: BoxDecoration(
              color: p.surface.withValues(alpha: 0.94),
              borderRadius: BorderRadius.circular(999),
              border: Border.all(color: p.hairline),
              boxShadow: [BoxShadow(color: Colors.black.withValues(alpha: p.isDark ? 0.24 : 0.08), blurRadius: 10, offset: const Offset(0, 3))],
            ),
            child: Row(
              mainAxisSize: MainAxisSize.min,
              children: [
                InkWell(
                  key: const Key('mobile-inbox-gesture-up'),
                  onTap: () => _stepInboxFocus(ordered, -1),
                  borderRadius: BorderRadius.circular(999),
                  child: Padding(
                    padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 6),
                    child: Icon(Icons.chevron_left_rounded, size: 18, color: p.fg),
                  ),
                ),
                Padding(
                  padding: const EdgeInsets.symmetric(horizontal: 4),
                  child: Row(
                    mainAxisSize: MainAxisSize.min,
                    children: [
                      Icon(Icons.swap_horiz_rounded, size: 14, color: p.muted),
                      const SizedBox(width: 5),
                      Text(
                        posLabel,
                        style: TextStyle(color: p.fg, fontSize: 11.5, fontWeight: FontWeight.w600, fontFamily: 'monospace'),
                      ),
                    ],
                  ),
                ),
                InkWell(
                  key: const Key('mobile-inbox-gesture-down'),
                  onTap: () => _stepInboxFocus(ordered, 1),
                  borderRadius: BorderRadius.circular(999),
                  child: Padding(
                    padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 6),
                    child: Icon(Icons.chevron_right_rounded, size: 18, color: p.fg),
                  ),
                ),
              ],
            ),
          ),
        ),
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final p = HerdrPalette.of(context);
    final c = widget.controller;
    final isPad = widget.isPad;
    final machineFilter = widget.machineFilter;
    final localLabel = resolveLocalMachineLabel(c.machines);
    final groups = groupPriorityThreads(
      rootSessions: c.rootSessions,
      doriInfo: c.doriInfo,
      machineFilter: machineFilter,
      archivedKeys: c.sidebarState.archivedKeys,
      includeDirect: false,
    );
    final padDirectSession = isPad && c.doriInfo != null ? c.doriInfo!.toSession() : null;
    final ordered = [?padDirectSession, ...groups.ordered];
    if (!isPad) c.recordRenderedSessionOrder([for (final s in ordered) s.address]);
    final liveAddrs = {for (final s in ordered) s.address};
    _rowKeys.removeWhere((k, _) => !liveAddrs.contains(k));

    return Container(
      key: Key(isPad ? 'pad-thread-inbox' : 'mobile-thread-inbox'),
      width: isPad ? 284 : double.infinity,
      decoration: BoxDecoration(
        color: isPad ? p.chrome : p.bg,
        border: isPad ? Border(right: BorderSide(color: p.hairline)) : null,
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Padding(
            padding: const EdgeInsets.fromLTRB(14, 10, 12, 6),
            child: Row(
              children: [
                SizedBox(
                  width: 46,
                  height: 26,
                  child: Stack(
                    children: [
                      for (var i = 0; i < 3; i++)
                        Positioned(
                          left: i * 11.0,
                          child: Container(
                            padding: const EdgeInsets.all(1.5),
                            decoration: BoxDecoration(color: isPad ? p.chrome : p.bg, shape: BoxShape.circle),
                            child: TeammateAvatarBadge(
                              teammate: i < ordered.length && !ordered[i].isDori
                                  ? teammateForSession(ordered[i])
                                  : teammateForKey('factory-hero-$i'),
                              size: 22,
                              showRing: false,
                            ),
                          ),
                        ),
                    ],
                  ),
                ),
                const SizedBox(width: 7),
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    mainAxisSize: MainAxisSize.min,
                    children: [
                      Text('Gild Factory', maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(color: p.fg, fontSize: isPad ? 14.5 : 16, fontWeight: FontWeight.w800, letterSpacing: -0.3)),
                      Text(
                        '${groups.agentTotal} builders · ${c.machines.length} hosts',
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                        style: TextStyle(color: p.dim, fontSize: 10.5, fontWeight: FontWeight.w500, fontFeatures: const [FontFeature.tabularFigures()]),
                      ),
                    ],
                  ),
                ),
                InkWell(
                  key: const Key('inbox-machines-status-btn'),
                  onTap: () => openMachinesStatusPage(context, c),
                  borderRadius: BorderRadius.circular(999),
                  child: Padding(
                    padding: EdgeInsets.symmetric(horizontal: isPad ? 7 : 9, vertical: 6),
                    child: Row(
                      mainAxisSize: MainAxisSize.min,
                      children: [
                        Icon(Icons.hub_outlined, size: 15, color: p.muted),
                        const SizedBox(width: 4),
                        Text(isPad ? '${c.machines.length}' : '머신 ${c.machines.length}', style: TextStyle(color: p.muted, fontSize: 11.5, fontWeight: FontWeight.w600)),
                      ],
                    ),
                  ),
                ),
                const SizedBox(width: 4),
                InkWell(
                  onTap: () => c.launchSession(machine: machineFilter == '__local__' ? null : machineFilter),
                  borderRadius: BorderRadius.circular(999),
                  child: Container(
                    height: 30,
                    padding: const EdgeInsets.symmetric(horizontal: 11),
                    decoration: BoxDecoration(
                      color: p.tonalWash,
                      borderRadius: BorderRadius.circular(999),
                    ),
                    child: Row(
                      mainAxisSize: MainAxisSize.min,
                      children: [
                        Icon(Icons.add_rounded, size: 15, color: p.fg),
                        const SizedBox(width: 3),
                        Text('새 방', style: TextStyle(color: p.fg, fontSize: 12, fontWeight: FontWeight.w600)),
                      ],
                    ),
                  ),
                ),
              ],
            ),
          ),
          if (!isPad && (c.inspector?.quotas.isNotEmpty ?? false))
            SizedBox(
              height: 30,
              child: ListView(
                scrollDirection: Axis.horizontal,
                padding: const EdgeInsets.fromLTRB(12, 2, 12, 4),
                children: [
                  for (final q in c.inspector!.quotas.take(4))
                    Padding(
                      padding: const EdgeInsets.only(right: 6),
                      child: Container(
                        padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 3),
                        decoration: BoxDecoration(
                          color: p.raised,
                          borderRadius: BorderRadius.circular(999),
                          border: Border.all(color: p.hairline),
                        ),
                        child: Row(
                          mainAxisSize: MainAxisSize.min,
                          children: [
                            Text(q.label, style: TextStyle(color: p.fg, fontSize: 10.5, fontWeight: FontWeight.w600)),
                            const SizedBox(width: 6),
                            ClipRRect(
                              borderRadius: BorderRadius.circular(99),
                              child: Container(
                                width: 26,
                                height: 3.5,
                                color: p.fg.withValues(alpha: 0.12),
                                alignment: Alignment.centerLeft,
                                child: Container(
                                  width: (26 * (q.pct.clamp(0, 100) / 100)).clamp(3.0, 26.0),
                                  height: 3.5,
                                  color: p.quotaColor(q.pct),
                                ),
                              ),
                            ),
                            const SizedBox(width: 5),
                            Text('${q.pct}%', style: TextStyle(color: p.quotaColor(q.pct), fontSize: 10, fontWeight: FontWeight.w700, fontFeatures: const [FontFeature.tabularFigures()])),
                          ],
                        ),
                      ),
                    ),
                ],
              ),
            ),
          if (!isPad)
            Padding(
              padding: const EdgeInsets.fromLTRB(12, 4, 12, 6),
              child: Container(
                padding: const EdgeInsets.all(3),
                decoration: BoxDecoration(
                  color: p.raised,
                  borderRadius: BorderRadius.circular(999),
                ),
                child: Row(
                  children: [
                    Expanded(
                      child: _inboxSegTab(
                        p,
                        key: const Key('inbox-tab-active'),
                        label: '활성',
                        count: groups.total,
                        active: _inboxTab == 'active',
                        onTap: () {
                          HapticFeedback.selectionClick();
                          setState(() => _inboxTab = 'active');
                        },
                      ),
                    ),
                    Expanded(
                      child: _inboxSegTab(
                        p,
                        key: const Key('inbox-tab-sessions'),
                        label: '전체 세션',
                        count: c.fleetSessionHistory.isNotEmpty ? c.fleetSessionHistory.length : null,
                        active: _inboxTab == 'sessions',
                        onTap: () {
                          HapticFeedback.selectionClick();
                          setState(() => _inboxTab = 'sessions');
                          c.loadAllMachineSessionHistory();
                        },
                      ),
                    ),
                    Expanded(
                      child: _inboxSegTab(
                        p,
                        key: const Key('inbox-tab-archived'),
                        label: '아카이브',
                        count: c.sidebarState.archived.isNotEmpty ? c.sidebarState.archived.length : null,
                        active: _inboxTab == 'archived',
                        onTap: () {
                          HapticFeedback.selectionClick();
                          setState(() => _inboxTab = 'archived');
                        },
                      ),
                    ),
                  ],
                ),
              ),
            ),
          if (!isPad && _inboxTab != 'archived' && c.machines.length > 1 && widget.onMachineFilterChanged != null)
            SizedBox(
              height: 34,
              child: ListView(
                scrollDirection: Axis.horizontal,
                padding: const EdgeInsets.fromLTRB(12, 6, 12, 0),
                children: [
                  _filterChip(p, '전체', machineFilter == null, () => widget.onMachineFilterChanged!(null)),
                  for (final m in c.machines)
                    _filterChip(
                      p,
                      m.name ?? m.hostName ?? localLabel,
                      machineFilter == (m.name ?? '__local__'),
                      () => widget.onMachineFilterChanged!(m.name ?? '__local__'),
                    ),
                ],
              ),
            ),
          if (!isPad && _inboxTab == 'sessions')
            Expanded(
              child: Column(
                children: [
                  Padding(
                    padding: const EdgeInsets.fromLTRB(12, 2, 12, 4),
                    child: TextField(
                      key: const Key('inbox-sessions-search'),
                      onChanged: (v) => setState(() => _sessionsSearch = v),
                      style: TextStyle(color: p.fg, fontSize: 12.5),
                      decoration: InputDecoration(
                        hintText: '전체 머신 세션 · 프로젝트 검색…',
                        hintStyle: TextStyle(color: p.dim, fontSize: 12),
                        prefixIcon: Icon(Icons.search_rounded, size: 16, color: p.dim),
                        isDense: true,
                        filled: true,
                        fillColor: p.surface,
                        contentPadding: const EdgeInsets.symmetric(horizontal: 14, vertical: 8),
                        enabledBorder: OutlineInputBorder(borderRadius: BorderRadius.circular(999), borderSide: BorderSide(color: p.hairline)),
                        focusedBorder: OutlineInputBorder(borderRadius: BorderRadius.circular(999), borderSide: BorderSide(color: p.dim)),
                      ),
                    ),
                  ),
                  Expanded(
                    child: AllMachineSessionsTab(
                      controller: c,
                      query: _sessionsSearch,
                      machineFilter: machineFilter,
                      onSessionOpened: (addr) {
                        final sess = c.activeSession ?? locateSessionByAddress(addr, c.doriInfo, c.terminals);
                        if (sess != null) widget.onSelectThread?.call(sess);
                      },
                    ),
                  ),
                ],
              ),
            )
          else if (!isPad && _inboxTab == 'archived')
            Expanded(
              child: ValueListenableBuilder<int>(
                valueListenable: c.channels.chrome,
                builder: (_, _, _) => _buildArchivedView(p, c),
              ),
            )
          else
            Expanded(
              child: LayoutBuilder(
                builder: (context, constraints) {
                  final showGestureZone = !isPad &&
                      ordered.length >= 2 &&
                      constraints.maxWidth >= _kMinGestureZoneWidth &&
                      constraints.maxHeight >= _kMinGestureZoneHeight;
                  return Stack(
                    children: [
                      ListView(
                        controller: _listScroll,
                        keyboardDismissBehavior: ScrollViewKeyboardDismissBehavior.onDrag,
                        padding: EdgeInsets.only(bottom: showGestureZone ? 70 : 16),
                        children: [
                          InlineGithubCard(controller: c, compact: isPad),
                          if (groups.needsYou.isNotEmpty)
                            AgentRadarStrip(
                              sessions: ordered,
                              lastActivityByAddr: c.sessionLastActivityAt,
                              onSelectSession: (s) {
                                c.selectSession(s.address);
                                widget.onSelectThread?.call(s);
                              },
                              onHandoff: (from, provider, machine) async {
                                try {
                                  final res = await c.handoffSession(
                                    from: from,
                                    targetProvider: provider,
                                    targetMachine: machine,
                                  );
                                  if (!context.mounted) return;
                                  if (res['ok'] != true) {
                                    final err = '${res['error'] ?? '핸드오프에 실패했습니다.'}';
                                    ScaffoldMessenger.of(context).showSnackBar(
                                      SnackBar(content: Text(err)),
                                    );
                                  } else if (res['promptSent'] != true) {
                                    final pErr = '${res['promptError'] ?? ''}'.trim();
                                    ScaffoldMessenger.of(context).showSnackBar(
                                      SnackBar(
                                        content: Text(
                                          '새 세션을 열었지만 핸드오프 프롬프트 전달에 실패했습니다${pErr.isNotEmpty ? ': $pErr' : ''}',
                                        ),
                                      ),
                                    );
                                  }
                                } catch (err) {
                                  if (!context.mounted) return;
                                  ScaffoldMessenger.of(context).showSnackBar(
                                    SnackBar(content: Text('핸드오프 오류: $err')),
                                  );
                                }
                              },
                            ),
                          if (padDirectSession != null) ...[
                            _sectionHeader(p, 'DIRECT BOT', p.green),
                            _threadRow(context, p, padDirectSession, localLabel),
                          ],
                          if (groups.needsYou.isNotEmpty) ...[
                            _sectionHeader(p, '응답 필요 (${groups.needsYou.length})', p.yellow),
                            for (final s in groups.needsYou) _threadRow(context, p, s, localLabel),
                          ],
                          if (groups.pinned.isNotEmpty) ...[
                            _sectionHeader(p, '고정됨 (${groups.pinned.length})', p.yellow),
                            for (final s in groups.pinned) _threadRow(context, p, s, localLabel),
                          ],
                          if (groups.working.isNotEmpty) ...[
                            _sectionHeader(p, '입력 중 (${groups.working.length})', p.accent),
                            for (final s in groups.working) _threadRow(context, p, s, localLabel),
                          ],
                          if (groups.recent.isNotEmpty) ...[
                            _sectionHeader(p, '최근 (${groups.recent.length})', p.dim),
                            for (final s in groups.recent) _threadRow(context, p, s, localLabel),
                          ],
                          if (groups.terminals.isNotEmpty) ...[
                            _sectionHeader(p, '터미널 (${groups.terminals.length})', p.dim),
                            for (final s in groups.terminals) _threadRow(context, p, s, localLabel),
                          ],
                          if (groups.total == 0)
                            Padding(
                              padding: const EdgeInsets.all(24),
                              child: Center(child: Text('표시할 채팅방이 없습니다', style: TextStyle(color: p.dim, fontSize: 13))),
                            ),
                        ],
                      ),
                      if (showGestureZone) _buildGestureScrollZone(p, ordered),
                    ],
                  );
                },
              ),
            ),
        ],
      ),
    );
  }

  Widget _inboxSegTab(
    HerdrPalette p, {
    required Key key,
    required String label,
    int? count,
    required bool active,
    required VoidCallback onTap,
  }) =>
      InkWell(
        key: key,
        onTap: onTap,
        borderRadius: BorderRadius.circular(999),
        child: Container(
          height: 30,
          padding: const EdgeInsets.symmetric(horizontal: 8),
          alignment: Alignment.center,
          decoration: BoxDecoration(
            color: active ? (p.isDark ? p.hover : p.bg) : Colors.transparent,
            borderRadius: BorderRadius.circular(999),
            boxShadow: active && !p.isDark
                ? [BoxShadow(color: Colors.black.withValues(alpha: 0.06), blurRadius: 6, offset: const Offset(0, 1))]
                : null,
          ),
          child: FittedBox(
            fit: BoxFit.scaleDown,
            child: Row(
              mainAxisAlignment: MainAxisAlignment.center,
              children: [
                Text(
                  label,
                  style: TextStyle(
                    color: active ? p.fg : p.dim,
                    fontSize: 12.5,
                    fontWeight: active ? FontWeight.w700 : FontWeight.w500,
                  ),
                ),
                if (count != null) ...[
                  const SizedBox(width: 4),
                  Text(
                    '$count',
                    style: TextStyle(
                      color: active ? p.muted : p.dim.withValues(alpha: 0.75),
                      fontSize: 11,
                      fontWeight: FontWeight.w600,
                      fontFeatures: const [FontFeature.tabularFigures()],
                    ),
                  ),
                ],
              ],
            ),
          ),
        ),
      );

  Widget _buildArchivedView(HerdrPalette p, HerdrAppController c) {
    final archivedKeys = c.sidebarState.archivedKeys;
    final doneRoots = c.rootSessions
        .where((t) => !isSessionArchived(t, archivedKeys) && (t.status == 'idle' || t.status == 'done' || t.status == null))
        .toList();
    final entries = c.sidebarState.archived.reversed.toList();

    return Column(
      key: const Key('inbox-archived-view'),
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Padding(
          padding: const EdgeInsets.fromLTRB(12, 2, 12, 8),
          child: InkWell(
            key: const Key('inbox-archive-completed-btn'),
            onTap: doneRoots.isEmpty
                ? null
                : () {
                    HapticFeedback.selectionClick();
                    c.archiveCompletedSessions(doneRoots);
                  },
            borderRadius: BorderRadius.circular(14),
            child: Container(
              padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 9),
              decoration: BoxDecoration(
                color: p.surface,
                borderRadius: BorderRadius.circular(14),
                border: Border.all(color: p.hairline),
              ),
              child: Row(
                children: [
                  Icon(Icons.cleaning_services_outlined, size: 15, color: doneRoots.isNotEmpty ? p.fg : p.dim),
                  const SizedBox(width: 8),
                  Expanded(
                    child: Text(
                      doneRoots.isNotEmpty ? '완료 세션 일괄 아카이브 (${doneRoots.length})' : '완료 세션 일괄 아카이브',
                      style: TextStyle(
                        color: doneRoots.isNotEmpty ? p.fg : p.dim,
                        fontSize: 12.5,
                        fontWeight: FontWeight.w600,
                      ),
                    ),
                  ),
                  Icon(Icons.archive_outlined, size: 15, color: doneRoots.isNotEmpty ? p.muted : p.dim),
                ],
              ),
            ),
          ),
        ),
        Expanded(
          child: entries.isEmpty
              ? Center(
                  child: Padding(
                    padding: const EdgeInsets.all(24),
                    child: Text('아카이브된 세션이 없습니다', style: TextStyle(color: p.dim, fontSize: 13)),
                  ),
                )
              : ListView.separated(
                  padding: const EdgeInsets.fromLTRB(10, 0, 10, 16),
                  itemCount: entries.length,
                  separatorBuilder: (_, _) => Divider(height: 1, color: p.hairline),
                  itemBuilder: (_, idx) {
                    final e = entries[idx];
                    final title = e.branch.isNotEmpty ? e.branch : e.label;
                    return ListTile(
                      dense: true,
                      contentPadding: const EdgeInsets.symmetric(horizontal: 8, vertical: 2),
                      leading: Icon(Icons.archive_outlined, size: 17, color: p.dim),
                      title: Text(
                        title,
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                        style: TextStyle(color: p.fg, fontSize: 13, fontWeight: FontWeight.w600),
                      ),
                      subtitle: e.folder.isNotEmpty
                          ? Text(
                              e.folder,
                              maxLines: 1,
                              overflow: TextOverflow.ellipsis,
                              style: TextStyle(color: p.dim, fontSize: 11),
                            )
                          : null,
                      trailing: InkWell(
                        key: ValueKey('inbox-unarchive-${e.key}'),
                        onTap: () {
                          HapticFeedback.selectionClick();
                          c.unarchiveSidebarKey(e.key);
                        },
                        borderRadius: BorderRadius.circular(999),
                        child: Container(
                          padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 5),
                          decoration: BoxDecoration(
                            color: p.tonalWash,
                            borderRadius: BorderRadius.circular(999),
                            border: Border.all(color: p.hairline),
                          ),
                          child: Text('복원', style: TextStyle(color: p.fg, fontSize: 11.5, fontWeight: FontWeight.w600)),
                        ),
                      ),
                    );
                  },
                ),
        ),
      ],
    );
  }

  Widget _filterChip(HerdrPalette p, String label, bool selected, VoidCallback onTap) => Padding(
        padding: const EdgeInsets.only(right: 6),
        child: InkWell(
          onTap: onTap,
          borderRadius: BorderRadius.circular(999),
          child: Container(
            padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 4),
            alignment: Alignment.center,
            decoration: BoxDecoration(
              color: selected ? p.tonalWash : Colors.transparent,
              borderRadius: BorderRadius.circular(999),
            ),
            child: Text(
              label,
              style: TextStyle(fontSize: 12, fontWeight: selected ? FontWeight.w600 : FontWeight.w500, color: selected ? p.fg : p.dim),
            ),
          ),
        ),
      );

  Widget _sectionHeader(HerdrPalette p, String title, Color tone) {
    final showDot = tone == p.yellow || tone == p.accent;
    return Padding(
      padding: const EdgeInsets.fromLTRB(16, 14, 16, 6),
      child: Row(
        children: [
          if (showDot) ...[
            Container(width: 6, height: 6, decoration: BoxDecoration(color: tone, shape: BoxShape.circle)),
            const SizedBox(width: 6),
          ],
          Text(title, style: TextStyle(color: p.dim, fontSize: 11, fontWeight: FontWeight.w600, letterSpacing: 0.2)),
        ],
      ),
    );
  }

  Widget _threadRow(BuildContext context, HerdrPalette p, TerminalSession s, String localLabel) {
    final c = widget.controller;
    final focusedAddr = _scrollFocusAddr ?? c.activeAddress;
    final active = focusedAddr == s.address;
    final machineLabel = formatFlatListMachine(s, localLabel: localLabel);
    final space = cleanSpaceName(s.workspace);
    final isTerminal = !s.isDori && !s.isAgent;
    final tm = (s.isDori || isTerminal) ? null : teammateForSession(s);
    final progName = s.effectiveName.trim();
    final headline = s.isDori
        ? s.name
        : (isTerminal
            ? (space.isNotEmpty ? space : (progName.isNotEmpty ? progName : '터미널'))
            : formatMobileSessionHeadline(s));
    final titleBit = !s.isDori && !isTerminal && s.effectiveTitle.isNotEmpty ? '${s.effectiveTitle} · ' : '';
    final termProgBit = isTerminal && progName.isNotEmpty && progName.toLowerCase() != space.toLowerCase() ? '$progName · ' : '';
    final provBit = (tm != null && !widget.isPad && s.provider.isNotEmpty && s.provider != 'generic') ? '${s.provider.toUpperCase()} · ' : '';
    final subtitle = s.isDori
        ? (c.doriInfo != null && c.doriInfo!.hcCount > 0 ? 'Direct · HC ${c.doriInfo!.hcCount} · $machineLabel' : 'Direct · $machineLabel')
        : (isTerminal ? '터미널 · $termProgBit$machineLabel' : '$provBit$titleBit$machineLabel');

    return Padding(
      key: _keyFor(s.address),
      padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 2.5),
      child: Material(
        color: active ? p.activeSessionFill : Colors.transparent,
        borderRadius: BorderRadius.circular(14),
        child: InkWell(
          key: ValueKey('inbox-thread-${s.address}'),
          borderRadius: BorderRadius.circular(14),
              onTap: () {
                c.selectSession(s.address);
                widget.onSelectThread?.call(s);
              },
              onLongPress: s.isDori ? null : () => showSessionActionsSheet(context, c, s),
              child: Container(
                constraints: const BoxConstraints(minHeight: 62),
                padding: const EdgeInsets.symmetric(horizontal: 11, vertical: 10),
                child: Row(
                  children: [
                    if (s.isDori)
                      DoriAvatarBadge(controller: c, size: 36, showStatusDot: true)
                    else if (isTerminal)
                      Container(
                        key: ValueKey('inbox-terminal-badge-${s.address}'),
                        width: 36,
                        height: 36,
                        alignment: Alignment.center,
                        decoration: BoxDecoration(
                          color: p.surface,
                          borderRadius: BorderRadius.circular(11),
                        ),
                        child: Icon(Icons.terminal_rounded, size: 17, color: p.muted),
                      )
                    else
                      TeammateAvatarBadge(teammate: tm!, size: 36, status: s.status ?? 'idle'),
                    const SizedBox(width: 12),
                    Expanded(
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Text(
                            headline,
                            maxLines: 1,
                            overflow: TextOverflow.ellipsis,
                            style: TextStyle(
                              color: p.fg,
                              fontSize: 14.5,
                              letterSpacing: -0.2,
                              fontWeight: active ? FontWeight.w700 : FontWeight.w600,
                            ),
                          ),
                          const SizedBox(height: 2),
                          Text(
                            subtitle,
                            maxLines: 1,
                            overflow: TextOverflow.ellipsis,
                            style: TextStyle(color: p.dim, fontSize: 12),
                          ),
                        ],
                      ),
                    ),
                    if (!isTerminal && s.status == 'blocked') ...[
                      const SizedBox(width: 8),
                      Container(width: 6, height: 6, decoration: BoxDecoration(color: p.yellow, shape: BoxShape.circle)),
                      const SizedBox(width: 5),
                      Text('승인', style: TextStyle(color: p.yellow, fontSize: 11.5, fontWeight: FontWeight.w600)),
                    ] else if (!isTerminal && !s.isDori && s.status == 'working') ...[
                      const SizedBox(width: 8),
                      Text('작업 중', style: TextStyle(color: p.accent, fontSize: 11, fontWeight: FontWeight.w600)),
                    ] else if (!isTerminal && !s.isDori && s.status == 'done') ...[
                      const SizedBox(width: 8),
                      Text('완료', style: TextStyle(color: p.dim, fontSize: 11, fontWeight: FontWeight.w500)),
                    ],
                    if (!s.isDori) ...[
                      const SizedBox(width: 4),
                      IconButton(
                        key: ValueKey('inbox-pin-${s.address}'),
                        padding: EdgeInsets.zero,
                        constraints: const BoxConstraints(minWidth: 28, minHeight: 28),
                        tooltip: s.isPinned ? '고정 해제' : '상단에 고정',
                        onPressed: () {
                          HapticFeedback.selectionClick();
                          c.togglePinSession(s);
                        },
                        icon: Icon(
                          s.isPinned ? Icons.push_pin_rounded : Icons.push_pin_outlined,
                          size: 14.5,
                          color: s.isPinned ? p.fg : p.dim.withValues(alpha: 0.30),
                        ),
                      ),
                    ],
                  ],
                ),
              ),
            ),
          ),
        );
  }
}
