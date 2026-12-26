import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import '../app_controller.dart';
import '../models.dart';
import '../theme.dart';
import '../ui_regions.dart';

/// Compact horizontal scrollable & swipeable session focus strip placed under
/// the mobile AppBar in the Chat/Terminal session screen.
/// - Horizontal scroll lets users browse all sessions and tap to focus.
/// - Vertical drag (up/down) or counter pill horizontal flick steps focus ±1.
class MobileSessionFocusStrip extends StatefulWidget {
  const MobileSessionFocusStrip({
    super.key,
    required this.controller,
    required this.sessions,
    required this.localMachineLabel,
    required this.onSelectSession,
    required this.onStepSession,
    this.compact = false,
  });

  final HerdrAppController controller;
  final List<TerminalSession> sessions;
  final String localMachineLabel;
  final void Function(TerminalSession session, {required Axis axis, required int direction}) onSelectSession;
  final void Function(int delta, {required Axis axis}) onStepSession;
  final bool compact;

  @override
  State<MobileSessionFocusStrip> createState() => _MobileSessionFocusStripState();
}

class _MobileSessionFocusStripState extends State<MobileSessionFocusStrip> {
  final ScrollController _scroll = ScrollController();
  double _vertDragDy = 0.0;
  double _counterDragDx = 0.0;
  String? _lastAutoScrolledAddr;

  @override
  void dispose() {
    _scroll.dispose();
    super.dispose();
  }

  void _ensureActiveVisible() {
    final activeAddr = widget.controller.activeAddress;
    if (activeAddr == null || activeAddr == _lastAutoScrolledAddr) return;
    _lastAutoScrolledAddr = activeAddr;
    final idx = widget.sessions.indexWhere((s) => s.address == activeAddr);
    if (idx < 0 || !_scroll.hasClients) return;
    const approxPillW = 132.0;
    final target = (idx * approxPillW - 48.0).clamp(0.0, _scroll.position.maxScrollExtent);
    _scroll.animateTo(target, duration: const Duration(milliseconds: 220), curve: Curves.easeOutCubic);
  }

  @override
  Widget build(BuildContext context) {
    final sessions = widget.sessions;
    if (sessions.length < 2) return const SizedBox.shrink();
    final p = HerdrPalette.of(context);
    final activeAddr = widget.controller.activeAddress;
    final activeIdx = sessions.indexWhere((s) => s.address == activeAddr);
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (mounted) _ensureActiveVisible();
    });

    final stripH = widget.compact ? 30.0 : 36.0;
    final counterLabel = activeIdx >= 0 ? '${activeIdx + 1}/${sessions.length}' : '1/${sessions.length}';

    return GestureDetector(
      key: const Key('mobile-session-focus-strip'),
      behavior: HitTestBehavior.translucent,
      onVerticalDragStart: (_) => _vertDragDy = 0.0,
      onVerticalDragUpdate: (d) => _vertDragDy += d.delta.dy,
      onVerticalDragCancel: () => _vertDragDy = 0.0,
      onVerticalDragEnd: (d) {
        final dy = _vertDragDy;
        _vertDragDy = 0.0;
        final vy = d.primaryVelocity ?? 0.0;
        final strong = dy.abs() >= 28 || (vy.abs() >= 240 && dy.abs() >= 14);
        if (!strong) return;
        final delta = (dy != 0 ? dy : vy) > 0 ? 1 : -1;
        HapticFeedback.selectionClick();
        widget.onStepSession(delta, axis: Axis.vertical);
      },
      child: Container(
        height: stripH,
        width: double.infinity,
        decoration: BoxDecoration(
          color: p.chrome,
          border: Border(top: BorderSide(color: p.border), bottom: BorderSide(color: p.border)),
        ),
        child: Row(
          children: [
            Expanded(
              child: ListView.separated(
                key: const Key('mobile-session-focus-scroll'),
                controller: _scroll,
                scrollDirection: Axis.horizontal,
                padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 4),
                itemCount: sessions.length,
                separatorBuilder: (_, _) => const SizedBox(width: 6),
                itemBuilder: (context, idx) {
                  final s = sessions[idx];
                  final active = s.address == activeAddr;
                  final space = cleanSpaceName(s.workspace);
                  final label = space.isNotEmpty
                      ? '#$space'
                      : (s.effectiveName.isNotEmpty ? s.effectiveName : bareAddress(s.address));
                  final isRemote = s.machine != null && s.machine!.isNotEmpty;
                  return GestureDetector(
                    key: ValueKey('session-focus-pill-${s.address}'),
                    onTap: () {
                      if (active) return;
                      HapticFeedback.selectionClick();
                      final dir = activeIdx >= 0 && idx < activeIdx ? -1 : 1;
                      widget.onSelectSession(s, axis: Axis.horizontal, direction: dir);
                    },
                    onLongPress: s.isDori
                        ? null
                        : () {
                            HapticFeedback.mediumImpact();
                            widget.controller.togglePinSession(s);
                          },
                    child: AnimatedContainer(
                      duration: const Duration(milliseconds: 140),
                      padding: EdgeInsets.symmetric(horizontal: widget.compact ? 8 : 10),
                      decoration: BoxDecoration(
                        color: active ? p.accent.withValues(alpha: 0.18) : p.raised,
                        borderRadius: BorderRadius.circular(999),
                        border: Border.all(color: active ? p.accent : p.border, width: active ? 1.1 : 0.8),
                      ),
                      child: Row(
                        mainAxisSize: MainAxisSize.min,
                        children: [
                          if (s.isPinned) ...[
                            Icon(Icons.push_pin_rounded, size: 10, color: p.yellow),
                            const SizedBox(width: 3),
                          ],
                          Container(
                            width: 6,
                            height: 6,
                            decoration: BoxDecoration(color: p.statusColor(s.status), shape: BoxShape.circle),
                          ),
                          const SizedBox(width: 5),
                          ConstrainedBox(
                            constraints: BoxConstraints(maxWidth: widget.compact ? 92 : 124),
                            child: Text(
                              label,
                              maxLines: 1,
                              overflow: TextOverflow.ellipsis,
                              style: TextStyle(
                                color: active ? p.fg : p.muted,
                                fontSize: widget.compact ? 10.5 : 11.5,
                                fontWeight: active ? FontWeight.w700 : FontWeight.w500,
                              ),
                            ),
                          ),
                          if (isRemote && !widget.compact) ...[
                            const SizedBox(width: 4),
                            Text(
                              s.machine!,
                              maxLines: 1,
                              overflow: TextOverflow.ellipsis,
                              style: TextStyle(color: active ? p.accent : p.dim, fontSize: 9.5, fontWeight: FontWeight.w600),
                            ),
                          ],
                        ],
                      ),
                    ),
                  );
                },
              ),
            ),
            GestureDetector(
              key: const Key('session-focus-counter'),
              behavior: HitTestBehavior.opaque,
              onTap: () {
                HapticFeedback.selectionClick();
                widget.onStepSession(1, axis: Axis.horizontal);
              },
              onHorizontalDragStart: (_) => _counterDragDx = 0.0,
              onHorizontalDragUpdate: (d) => _counterDragDx += d.delta.dx,
              onHorizontalDragCancel: () => _counterDragDx = 0.0,
              onHorizontalDragEnd: (d) {
                final dx = _counterDragDx;
                _counterDragDx = 0.0;
                final vx = d.primaryVelocity ?? 0.0;
                if (dx.abs() < 18 && vx.abs() < 180) return;
                final delta = (dx != 0 ? dx : vx) < 0 ? 1 : -1;
                HapticFeedback.selectionClick();
                widget.onStepSession(delta, axis: Axis.horizontal);
              },
              child: Container(
                margin: const EdgeInsets.only(right: 8, left: 4),
                padding: const EdgeInsets.symmetric(horizontal: 7, vertical: 3),
                decoration: BoxDecoration(
                  color: p.raised,
                  borderRadius: BorderRadius.circular(999),
                  border: Border.all(color: p.border),
                ),
                child: Row(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    Icon(Icons.unfold_more_rounded, size: 12, color: p.muted),
                    const SizedBox(width: 2),
                    Text(
                      counterLabel,
                      style: TextStyle(color: p.muted, fontSize: 10, fontWeight: FontWeight.w700, fontFamily: 'monospace'),
                    ),
                  ],
                ),
              ),
            ),
          ],
        ),
      ),
    );
  }
}
