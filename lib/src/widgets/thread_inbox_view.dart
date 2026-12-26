import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import '../app_controller.dart';
import '../inbox_model.dart';
import '../models.dart';
import '../theme.dart';
import '../ui_regions.dart';
import 'dori_avatar_badge.dart';
import 'inline_github_card.dart';
import 'machines_status_page.dart';
import 'session_actions_sheet.dart';

/// Amp-inspired priority Thread Inbox (Needs You -> Working -> Direct & Recent).
/// Used as the full-screen Inbox tab on Phone and the 280px split pane on Pad.
/// On Phone, vertical scroll glides session focus across rows and horizontal
/// card swipe focuses & opens that session immediately.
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
  bool _userScrolling = false;
  String? _scrollFocusAddr;
  double _scrubberDragDx = 0.0;
  double _scrubberDragDy = 0.0;
  double _shortListDragDy = 0.0;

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

  void _scrubInboxFocusAt(List<TerminalSession> ordered, double localDx, double width) {
    if (ordered.length < 2 || width <= 0) return;
    final frac = (localDx / width).clamp(0.0, 0.9999);
    final idx = (frac * ordered.length).floor().clamp(0, ordered.length - 1);
    final target = ordered[idx];
    if (target.address == (_scrollFocusAddr ?? widget.controller.activeAddress)) return;
    HapticFeedback.selectionClick();
    setState(() => _scrollFocusAddr = target.address);
    _ensureRowVisible(target.address);
  }

  String? _findFocusedAddressByScroll(ScrollMetrics metrics, List<TerminalSession> ordered) {
    if (ordered.isEmpty) return null;
    if (ordered.length == 1) return ordered.first.address;
    final max = metrics.maxScrollExtent;
    if (max <= 4.0) return null;
    final progress = (metrics.pixels / max).clamp(0.0, 1.0);
    final idx = (progress * (ordered.length - 1)).round().clamp(0, ordered.length - 1);
    return ordered[idx].address;
  }

  bool _onScrollNotification(ScrollNotification n, List<TerminalSession> ordered) {
    if (widget.isPad || ordered.length < 2) return false;
    if (n is ScrollStartNotification && n.dragDetails != null) {
      _userScrolling = true;
    } else if (n is ScrollUpdateNotification && _userScrolling) {
      final hit = _findFocusedAddressByScroll(n.metrics, ordered);
      if (hit != null && hit != _scrollFocusAddr) {
        HapticFeedback.selectionClick();
        setState(() => _scrollFocusAddr = hit);
      }
    } else if (n is ScrollEndNotification && _userScrolling) {
      _userScrolling = false;
      final hit = _findFocusedAddressByScroll(n.metrics, ordered) ?? _scrollFocusAddr;
      if (hit != null && hit != widget.controller.activeAddress) {
        widget.controller.selectSession(hit);
      }
    }
    return false;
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
      includeDirect: isPad,
    );
    final ordered = groups.ordered;
    if (!isPad) c.recordRenderedSessionOrder([for (final s in ordered) s.address]);
    final liveAddrs = {for (final s in ordered) s.address};
    _rowKeys.removeWhere((k, _) => !liveAddrs.contains(k));

    return Container(
      key: Key(isPad ? 'pad-thread-inbox' : 'mobile-thread-inbox'),
      width: isPad ? 284 : double.infinity,
      decoration: BoxDecoration(
        color: p.chrome,
        border: isPad ? Border(right: BorderSide(color: p.border)) : null,
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Padding(
            padding: const EdgeInsets.fromLTRB(14, 12, 12, 8),
            child: Row(
              children: [
                Text('스레드', style: TextStyle(color: p.fg, fontSize: 16, fontWeight: FontWeight.w800)),
                const SizedBox(width: 8),
                Container(
                  padding: const EdgeInsets.symmetric(horizontal: 7, vertical: 2),
                  decoration: BoxDecoration(color: p.raised, borderRadius: BorderRadius.circular(999)),
                  child: Text('${groups.total}', style: TextStyle(color: p.muted, fontSize: 11, fontWeight: FontWeight.w700)),
                ),
                const Spacer(),
                InkWell(
                  key: const Key('inbox-machines-status-btn'),
                  onTap: () => openMachinesStatusPage(context, c),
                  borderRadius: BorderRadius.circular(9),
                  child: Container(
                    height: 36,
                    padding: EdgeInsets.symmetric(horizontal: isPad ? 8 : 10),
                    decoration: BoxDecoration(color: p.raised, borderRadius: BorderRadius.circular(9), border: Border.all(color: p.border)),
                    child: Row(
                      mainAxisSize: MainAxisSize.min,
                      children: [
                        Icon(Icons.hub_outlined, size: 15, color: p.accent),
                        const SizedBox(width: 4),
                        Text(isPad ? '${c.machines.length}' : '머신 ${c.machines.length}', style: TextStyle(color: p.fg, fontSize: 12, fontWeight: FontWeight.w600)),
                      ],
                    ),
                  ),
                ),
                const SizedBox(width: 6),
                SizedBox(
                  height: 36,
                  child: OutlinedButton.icon(
                    style: OutlinedButton.styleFrom(
                      foregroundColor: p.fg,
                      side: BorderSide(color: p.border),
                      padding: const EdgeInsets.symmetric(horizontal: 10),
                      shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(9)),
                    ),
                    onPressed: () => c.launchSession(machine: machineFilter == '__local__' ? null : machineFilter),
                    icon: const Icon(Icons.add_rounded, size: 16),
                    label: const Text('새 작업', style: TextStyle(fontSize: 12, fontWeight: FontWeight.w600)),
                  ),
                ),
              ],
            ),
          ),
          if (!isPad && c.machines.length > 1 && widget.onMachineFilterChanged != null)
            SizedBox(
              height: 40,
              child: ListView(
                scrollDirection: Axis.horizontal,
                padding: const EdgeInsets.symmetric(horizontal: 12),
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
          Expanded(
            child: GestureDetector(
              behavior: HitTestBehavior.translucent,
              onVerticalDragStart: isPad ? null : (_) => _shortListDragDy = 0.0,
              onVerticalDragUpdate: isPad ? null : (d) => _shortListDragDy += d.delta.dy,
              onVerticalDragCancel: () => _shortListDragDy = 0.0,
              onVerticalDragEnd: isPad
                  ? null
                  : (d) {
                      final dy = _shortListDragDy;
                      _shortListDragDy = 0.0;
                      if (_listScroll.hasClients && _listScroll.position.maxScrollExtent > 4.0) return;
                      final vy = d.primaryVelocity ?? 0.0;
                      if (dy.abs() < 28 && vy.abs() < 240) return;
                      _stepInboxFocus(ordered, (dy != 0 ? dy : vy) < 0 ? 1 : -1);
                    },
              child: NotificationListener<ScrollNotification>(
                onNotification: (n) => _onScrollNotification(n, ordered),
                child: ListView(
                  controller: _listScroll,
                  keyboardDismissBehavior: ScrollViewKeyboardDismissBehavior.onDrag,
                  padding: const EdgeInsets.only(bottom: 12),
                  children: [
                    InlineGithubCard(controller: c, compact: isPad),
                    if (groups.needsYou.isNotEmpty) ...[
                      _sectionHeader(p, '응답 필요 (${groups.needsYou.length})', p.yellow),
                      for (final s in groups.needsYou) _threadRow(context, p, s, localLabel, p.yellow),
                    ],
                    if (groups.pinned.isNotEmpty) ...[
                      _sectionHeader(p, '고정됨 (${groups.pinned.length})', p.yellow),
                      for (final s in groups.pinned) _threadRow(context, p, s, localLabel, p.statusColor(s.status)),
                    ],
                    if (groups.working.isNotEmpty) ...[
                      _sectionHeader(p, '실행 중 (${groups.working.length})', p.accent),
                      for (final s in groups.working) _threadRow(context, p, s, localLabel, p.accent),
                    ],
                    if (groups.recent.isNotEmpty) ...[
                      _sectionHeader(p, isPad ? '다이렉트 · 최근 (${groups.recent.length})' : '최근 (${groups.recent.length})', p.dim),
                      for (final s in groups.recent) _threadRow(context, p, s, localLabel, s.isDori ? p.fg : p.dim),
                    ],
                    if (groups.total == 0)
                      Padding(
                        padding: const EdgeInsets.all(24),
                        child: Center(child: Text('표시할 스레드가 없습니다', style: TextStyle(color: p.dim, fontSize: 13))),
                      ),
                  ],
                ),
              ),
            ),
          ),
          if (!isPad && ordered.length >= 2) _buildFocusScrubber(p, c, ordered),
        ],
      ),
    );
  }

  Widget _buildFocusScrubber(HerdrPalette p, HerdrAppController c, List<TerminalSession> ordered) {
    final activeAddr = _scrollFocusAddr ?? c.activeAddress;
    final rawIdx = ordered.indexWhere((s) => s.address == activeAddr);
    final idx = rawIdx >= 0 ? rawIdx : 0;
    final focused = ordered[idx];
    final space = cleanSpaceName(focused.workspace);
    final label = space.isNotEmpty ? '#$space' : focused.effectiveName;

    return LayoutBuilder(
      builder: (context, constraints) => GestureDetector(
        key: const Key('inbox-focus-scrubber'),
        behavior: HitTestBehavior.opaque,
        onHorizontalDragStart: (d) {
          _scrubberDragDx = 0.0;
          _scrubInboxFocusAt(ordered, d.localPosition.dx, constraints.maxWidth);
        },
        onHorizontalDragUpdate: (d) {
          _scrubberDragDx += d.delta.dx;
          _scrubInboxFocusAt(ordered, d.localPosition.dx, constraints.maxWidth);
        },
        onHorizontalDragEnd: (d) {
          final dx = _scrubberDragDx;
          _scrubberDragDx = 0.0;
          if (_scrollFocusAddr != null && _scrollFocusAddr != c.activeAddress) {
            c.selectSession(_scrollFocusAddr!);
          } else if (dx.abs() >= 24) {
            _stepInboxFocus(ordered, dx < 0 ? 1 : -1);
          }
        },
        onVerticalDragStart: (_) => _scrubberDragDy = 0.0,
        onVerticalDragUpdate: (d) => _scrubberDragDy += d.delta.dy,
        onVerticalDragCancel: () => _scrubberDragDy = 0.0,
        onVerticalDragEnd: (d) {
          final dy = _scrubberDragDy;
          _scrubberDragDy = 0.0;
          final vy = d.primaryVelocity ?? 0.0;
          if (dy.abs() < 20 && vy.abs() < 200) return;
          _stepInboxFocus(ordered, (dy != 0 ? dy : vy) < 0 ? 1 : -1);
        },
        child: Container(
          margin: const EdgeInsets.fromLTRB(10, 4, 10, 4),
          padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 6),
          decoration: BoxDecoration(
            color: p.raised,
            borderRadius: BorderRadius.circular(12),
            border: Border.all(color: p.accent.withValues(alpha: 0.45)),
          ),
          child: Row(
            children: [
              InkWell(
                key: const Key('inbox-focus-prev-btn'),
                borderRadius: BorderRadius.circular(8),
                onTap: () => _stepInboxFocus(ordered, -1),
                child: Padding(padding: const EdgeInsets.all(4), child: Icon(Icons.chevron_left_rounded, size: 18, color: p.muted)),
              ),
              Expanded(
                child: InkWell(
                  borderRadius: BorderRadius.circular(8),
                  onTap: () {
                    c.selectSession(focused.address);
                    widget.onSelectThread?.call(focused);
                  },
                  child: Padding(
                    padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 2),
                    child: Row(
                      children: [
                        Container(
                          padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 2),
                          decoration: BoxDecoration(color: p.accent.withValues(alpha: 0.16), borderRadius: BorderRadius.circular(6)),
                          child: Text('${idx + 1}/${ordered.length}', style: TextStyle(color: p.accent, fontSize: 10.5, fontWeight: FontWeight.w800, fontFamily: 'monospace')),
                        ),
                        const SizedBox(width: 7),
                        Expanded(
                          child: Text(
                            '$label · 좌우/상하 드래그 이동',
                            maxLines: 1,
                            overflow: TextOverflow.ellipsis,
                            style: TextStyle(color: p.fg, fontSize: 11.5, fontWeight: FontWeight.w700),
                          ),
                        ),
                      ],
                    ),
                  ),
                ),
              ),
              if (!focused.isDori)
                InkWell(
                  key: const Key('inbox-focus-pin-btn'),
                  borderRadius: BorderRadius.circular(8),
                  onTap: () {
                    HapticFeedback.selectionClick();
                    c.togglePinSession(focused);
                  },
                  child: Padding(
                    padding: const EdgeInsets.all(4),
                    child: Icon(focused.isPinned ? Icons.push_pin_rounded : Icons.push_pin_outlined, size: 16, color: focused.isPinned ? p.yellow : p.muted),
                  ),
                ),
              InkWell(
                key: const Key('inbox-focus-next-btn'),
                borderRadius: BorderRadius.circular(8),
                onTap: () => _stepInboxFocus(ordered, 1),
                child: Padding(padding: const EdgeInsets.all(4), child: Icon(Icons.chevron_right_rounded, size: 18, color: p.muted)),
              ),
            ],
          ),
        ),
      ),
    );
  }

  Widget _filterChip(HerdrPalette p, String label, bool selected, VoidCallback onTap) => Padding(
        padding: const EdgeInsets.only(right: 6, bottom: 4),
        child: ChoiceChip(
          label: Text(label, style: TextStyle(fontSize: 12, fontWeight: FontWeight.w600, color: selected ? p.bg : p.muted)),
          selected: selected,
          selectedColor: p.fg,
          backgroundColor: p.raised,
          side: BorderSide(color: selected ? p.fg : p.border),
          onSelected: (_) => onTap(),
          visualDensity: VisualDensity.compact,
        ),
      );

  Widget _sectionHeader(HerdrPalette p, String title, Color tone) => Padding(
        padding: const EdgeInsets.fromLTRB(16, 12, 16, 4),
        child: Text(title, style: TextStyle(color: tone, fontSize: 11.5, fontWeight: FontWeight.w700)),
      );

  Widget _threadRow(BuildContext context, HerdrPalette p, TerminalSession s, String localLabel, Color dotColor) {
    final c = widget.controller;
    final focusedAddr = _scrollFocusAddr ?? c.activeAddress;
    final active = focusedAddr == s.address;
    final machineLabel = formatFlatListMachine(s, localLabel: localLabel);
    final space = cleanSpaceName(s.workspace);
    final headline = s.isDori ? s.name : (space.isNotEmpty ? '#$space' : s.effectiveName);
    final titleBit = !s.isDori && s.effectiveTitle.isNotEmpty ? '${s.effectiveTitle} · ' : '';
    final subtitle = s.isDori
        ? (c.doriInfo != null && c.doriInfo!.hcCount > 0 ? '직접 메시지 · HC ${c.doriInfo!.hcCount} · $machineLabel' : '직접 메시지 · $machineLabel')
        : '$titleBit${s.effectiveName} · $machineLabel';

    double rowDragDx = 0.0;
    return Padding(
      key: _keyFor(s.address),
      padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 2),
      child: GestureDetector(
        behavior: HitTestBehavior.translucent,
        onHorizontalDragStart: widget.isPad ? null : (_) => rowDragDx = 0.0,
        onHorizontalDragUpdate: widget.isPad ? null : (d) => rowDragDx += d.delta.dx,
        onHorizontalDragEnd: widget.isPad
            ? null
            : (d) {
                final vx = d.primaryVelocity ?? 0.0;
                if (rowDragDx.abs() < 44 && vx.abs() < 260) return;
                final isRight = (rowDragDx != 0 ? rowDragDx : vx) > 0;
                HapticFeedback.selectionClick();
                if (isRight && !s.isDori) {
                  c.togglePinSession(s);
                  return;
                }
                c.selectSession(s.address);
                widget.onSelectThread?.call(s);
              },
        child: Material(
          color: active ? p.raised : Colors.transparent,
          borderRadius: BorderRadius.circular(12),
          child: InkWell(
            key: ValueKey('inbox-thread-${s.address}'),
            borderRadius: BorderRadius.circular(12),
            onTap: () {
              c.selectSession(s.address);
              widget.onSelectThread?.call(s);
            },
            onLongPress: s.isDori ? null : () => showSessionActionsSheet(context, c, s),
            child: AnimatedContainer(
              duration: const Duration(milliseconds: 140),
              constraints: const BoxConstraints(minHeight: 58),
              padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 10),
              decoration: BoxDecoration(
                borderRadius: BorderRadius.circular(12),
                border: Border.all(color: active ? p.accent.withValues(alpha: 0.7) : Colors.transparent, width: active ? 1.1 : 1.0),
              ),
              child: Row(
                children: [
                  if (s.isDori)
                    DoriAvatarBadge(controller: c, size: 22)
                  else
                    Container(width: 9, height: 9, decoration: BoxDecoration(color: dotColor, shape: BoxShape.circle)),
                  const SizedBox(width: 10),
                  Expanded(
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Text(headline, maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(color: p.fg, fontSize: 13.5, fontWeight: FontWeight.w700)),
                        const SizedBox(height: 3),
                        Text(subtitle, maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(color: p.muted, fontSize: 12)),
                      ],
                    ),
                  ),
                  if (s.status == 'blocked')
                    Container(
                      padding: const EdgeInsets.symmetric(horizontal: 7, vertical: 3),
                      decoration: BoxDecoration(color: p.accent.withValues(alpha: 0.16), borderRadius: BorderRadius.circular(6)),
                      child: Text('승인', style: TextStyle(color: p.accent, fontSize: 11, fontWeight: FontWeight.w700)),
                    )
                  else
                    Text(bareAddress(s.address), style: TextStyle(color: p.dim, fontSize: 11, fontFamily: 'monospace')),
                  if (!s.isDori) ...[
                    const SizedBox(width: 2),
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
                        size: 15,
                        color: s.isPinned ? p.yellow : p.dim,
                      ),
                    ),
                    ConfirmCloseButton(
                      key: ValueKey('inbox-close-${s.address}'),
                      onConfirm: () => c.closeSession(s.address, mode: 'tab'),
                      tooltip: '탭 닫기 (2회 탭 확인)',
                    ),
                  ],
                ],
              ),
            ),
          ),
        ),
      ),
    );
  }
}
