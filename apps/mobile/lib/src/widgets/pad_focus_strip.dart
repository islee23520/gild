import 'package:flutter/gestures.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import '../app_controller.dart';
import '../models.dart';
import '../teammate_avatars.dart';
import '../theme.dart';
import '../ui_regions.dart';
import 'dori_avatar_badge.dart';

/// Shared 1-step-per-gesture wheel-focus stepper matching Desktop `stepFocusByWheel`
/// (28px threshold, 260ms momentum-tail gesture latch, 360ms cooldown).
class WheelFocusStepper {
  double _acc = 0.0;
  int _lastMs = 0;
  int _steppedMs = 0;
  bool _locked = false;
  int _lockedDir = 0;

  int step(double dx, double dy, {int? nowMs}) {
    final now = nowMs ?? DateTime.now().millisecondsSinceEpoch;
    final raw = dy.abs() >= dx.abs() ? dy : dx;
    if (raw == 0) return 0;
    final gap = now - _lastMs;
    final curDir = raw > 0 ? 1 : -1;
    if (_locked) {
      final reversed = _lockedDir != 0 && curDir != _lockedDir && (now - _steppedMs) >= 180;
      final paused = gap >= 260 && (now - _steppedMs) >= 360;
      if (!reversed && !paused) {
        _lastMs = now;
        _acc = 0.0;
        return 0;
      }
      _locked = false;
      _lockedDir = 0;
      _acc = 0.0;
    } else if (gap > 260 || (_acc != 0 && _acc * raw < 0)) {
      _acc = 0.0;
    }
    _lastMs = now;
    _acc += raw;
    if (_acc.abs() < 28.0) return 0;
    final dir = _acc > 0 ? 1 : -1;
    _acc = 0.0;
    _steppedMs = now;
    _locked = true;
    _lockedDir = dir;
    return dir;
  }
}

List<TerminalSession> buildPadScrubTargets(HerdrAppController c) {
  final archived = c.sidebarState.archivedKeys;
  final out = <TerminalSession>[];
  if (c.doriInfo != null) out.add(c.doriInfo!.toSession());
  final live = [
    for (final s in c.rootSessions)
      if (!s.isDori && !archived.contains(s.address) && !archived.contains(cleanSpaceName(s.workspace))) s,
  ];
  if (c.renderedSessionOrder.isEmpty) {
    out.addAll(live);
    return out;
  }
  final byAddr = {for (final s in live) s.address: s};
  final seen = <String>{};
  for (final addr in c.renderedSessionOrder) {
    final hit = byAddr[addr];
    if (hit != null && seen.add(addr)) out.add(hit);
  }
  for (final s in live) {
    if (seen.add(s.address)) out.add(s);
  }
  return out;
}

/// Flush-aligned bottom Focus Scrubber Bar inside the iPad/Desktop-parity sidebar.
/// Supports mouse/trackpad scroll wheel AND horizontal thumb/pointer scrubbing.
class PadSidebarScrubBar extends StatefulWidget {
  const PadSidebarScrubBar({
    super.key,
    required this.controller,
    required this.entries,
    required this.onSelectAddress,
  });

  final HerdrAppController controller;
  final List<TerminalSession> entries;
  final ValueChanged<String> onSelectAddress;

  @override
  State<PadSidebarScrubBar> createState() => _PadSidebarScrubBarState();
}

class _PadSidebarScrubBarState extends State<PadSidebarScrubBar> {
  final WheelFocusStepper _wheel = WheelFocusStepper();
  String? _lastScrubAddr;

  void _stepBy(int delta) {
    final list = widget.entries;
    if (list.length < 2 || delta == 0) return;
    final curIdx = list.indexWhere((s) => s.address == widget.controller.activeAddress);
    final base = curIdx < 0 ? 0 : curIdx;
    final nextIdx = (base + delta).clamp(0, list.length - 1);
    if (nextIdx == base && curIdx >= 0) return;
    HapticFeedback.selectionClick();
    widget.onSelectAddress(list[nextIdx].address);
  }

  void _scrubAt(double localDx, double width) {
    final list = widget.entries;
    if (list.length < 2 || width <= 0) return;
    final frac = (localDx / width).clamp(0.0, 0.9999);
    final idx = (frac * list.length).floor().clamp(0, list.length - 1);
    final addr = list[idx].address;
    if (addr == _lastScrubAddr) return;
    _lastScrubAddr = addr;
    if (addr != widget.controller.activeAddress) {
      HapticFeedback.selectionClick();
      widget.onSelectAddress(addr);
    }
  }

  @override
  Widget build(BuildContext context) {
    final list = widget.entries;
    if (list.length < 2) return const SizedBox.shrink();
    final p = HerdrPalette.of(context);
    final activeIdx = list.indexWhere((s) => s.address == widget.controller.activeAddress);
    final shownIdx = activeIdx >= 0 ? activeIdx : 0;

    return Tooltip(
      message: '휠 스크롤 또는 좌우 드래그로 세션 포커스 이동',
      child: Listener(
        onPointerSignal: (event) {
          if (event is PointerScrollEvent) {
            final dir = _wheel.step(event.scrollDelta.dx, event.scrollDelta.dy);
            if (dir != 0) _stepBy(dir);
          }
        },
        child: LayoutBuilder(
          builder: (context, constraints) => GestureDetector(
            key: const Key('pad-sidebar-scrub-bar'),
            behavior: HitTestBehavior.opaque,
            onHorizontalDragStart: (d) {
              _lastScrubAddr = null;
              _scrubAt(d.localPosition.dx, constraints.maxWidth);
            },
            onHorizontalDragUpdate: (d) => _scrubAt(d.localPosition.dx, constraints.maxWidth),
            onHorizontalDragEnd: (_) => _lastScrubAddr = null,
            onHorizontalDragCancel: () => _lastScrubAddr = null,
            child: Container(
              height: 28,
              padding: const EdgeInsets.symmetric(horizontal: 10),
              decoration: BoxDecoration(
                color: p.chrome,
                border: Border(top: BorderSide(color: p.hairline)),
              ),
              child: Row(
                children: [
                  Expanded(
                    child: Row(
                      children: [
                        for (var i = 0; i < list.length && i < 16; i++) ...[
                          if (i > 0) const SizedBox(width: 5),
                          AnimatedContainer(
                            duration: const Duration(milliseconds: 120),
                            width: i == shownIdx ? 16 : 6,
                            height: 6,
                            decoration: BoxDecoration(
                              color: i == shownIdx
                                  ? p.fg
                                  : (list[i].status == 'blocked'
                                      ? p.yellow
                                      : (list[i].status == 'working' ? p.green.withValues(alpha: 0.7) : p.dim.withValues(alpha: 0.45))),
                              borderRadius: BorderRadius.circular(999),
                            ),
                          ),
                        ],
                      ],
                    ),
                  ),
                  const SizedBox(width: 8),
                  Text(
                    '${shownIdx + 1}/${list.length}',
                    style: TextStyle(color: p.dim, fontSize: 10.5, fontWeight: FontWeight.w600, fontFeatures: const [FontFeature.tabularFigures()]),
                  ),
                ],
              ),
            ),
          ),
        ),
      ),
    );
  }
}

/// Top quick session strip shown in the iPad AppBar when the left sidebar is collapsed.
/// Supports pointer wheel scrolling and horizontal tapping to switch focus.
class PadTopQuickStrip extends StatefulWidget {
  const PadTopQuickStrip({
    super.key,
    required this.controller,
    required this.onSelectAddress,
  });

  final HerdrAppController controller;
  final ValueChanged<String> onSelectAddress;

  @override
  State<PadTopQuickStrip> createState() => _PadTopQuickStripState();
}

class _PadTopQuickStripState extends State<PadTopQuickStrip> {
  final WheelFocusStepper _wheel = WheelFocusStepper();

  @override
  Widget build(BuildContext context) {
    final p = HerdrPalette.of(context);
    final c = widget.controller;
    final entries = buildPadScrubTargets(c);
    if (entries.isEmpty) return const SizedBox.shrink();

    void stepBy(int delta) {
      if (entries.length < 2 || delta == 0) return;
      final curIdx = entries.indexWhere((s) => s.address == c.activeAddress);
      final base = curIdx < 0 ? 0 : curIdx;
      final nextIdx = (base + delta).clamp(0, entries.length - 1);
      if (nextIdx == base && curIdx >= 0) return;
      HapticFeedback.selectionClick();
      widget.onSelectAddress(entries[nextIdx].address);
    }

    return Listener(
      key: const Key('pad-top-quick-strip'),
      onPointerSignal: (event) {
        if (event is PointerScrollEvent) {
          final dir = _wheel.step(event.scrollDelta.dx, event.scrollDelta.dy);
          if (dir != 0) stepBy(dir);
        }
      },
      child: SizedBox(
        height: 32,
        child: ListView.separated(
          scrollDirection: Axis.horizontal,
          itemCount: entries.length,
          separatorBuilder: (_, _) => const SizedBox(width: 6),
          itemBuilder: (context, idx) {
            final s = entries[idx];
            final active = c.activeAddress == s.address;
            final space = cleanSpaceName(s.workspace);
            final label = s.isDori ? s.name : (space.isNotEmpty ? space : s.effectiveName);
            final tm = s.isDori ? null : teammateForSession(s);
            return InkWell(
              key: Key('pad-top-chip-${s.address}'),
              onTap: () => widget.onSelectAddress(s.address),
              borderRadius: BorderRadius.circular(7),
              child: Container(
                constraints: const BoxConstraints(maxWidth: 152),
                padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 4),
                decoration: BoxDecoration(
                  color: active ? p.activeSessionFill : Colors.transparent,
                  borderRadius: BorderRadius.circular(7),
                  border: active ? Border.all(color: p.activeSessionBorder) : null,
                ),
                child: Row(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    if (s.isDori)
                      DoriAvatarBadge(controller: c, size: 16)
                    else
                      TeammateAvatarBadge(teammate: tm!, size: 16, showRing: false),
                    const SizedBox(width: 5),
                    Flexible(
                      child: Text(
                        label,
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                        style: TextStyle(color: active || s.isDori ? p.fg : p.dim, fontSize: 11.5, fontWeight: active ? FontWeight.w600 : FontWeight.w500),
                      ),
                    ),
                    if (s.status == 'blocked' || s.status == 'working') ...[
                      const SizedBox(width: 5),
                      Container(
                        width: 6,
                        height: 6,
                        decoration: BoxDecoration(
                          color: s.status == 'blocked' ? p.yellow : p.green,
                          shape: BoxShape.circle,
                        ),
                      ),
                    ],
                  ],
                ),
              ),
            );
          },
        ),
      ),
    );
  }
}
