import 'dart:ui';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import '../app_controller.dart';
import '../models.dart';
import '../teammate_avatars.dart';
import '../theme.dart';
import '../ui_regions.dart';
import '../viewport_layout.dart';
import 'connection_sheet.dart';
import 'dori_avatar_badge.dart';

enum MobileShellTab { direct, inbox, thread, changes, settings }

const List<MobileShellTab> kMobileShellTabOrder = [
  MobileShellTab.direct,
  MobileShellTab.inbox,
  MobileShellTab.thread,
  MobileShellTab.changes,
  MobileShellTab.settings,
];

/// Maps a horizontal drag X position inside [MobileBottomDock] to the hovered tab.
MobileShellTab resolveMobileTabAtDragOffset({
  required double localDx,
  required double dockWidth,
  required bool hasDirect,
}) {
  if (dockWidth <= 0) return hasDirect ? MobileShellTab.direct : MobileShellTab.inbox;
  final frac = (localDx / dockWidth).clamp(0.0, 0.9999);
  final idx = (frac * kMobileShellTabOrder.length).floor().clamp(0, kMobileShellTabOrder.length - 1);
  final tab = kMobileShellTabOrder[idx];
  if (tab == MobileShellTab.direct && !hasDirect) return MobileShellTab.inbox;
  return tab;
}

/// Steps [delta] (+1 = swipe left to next tab, -1 = swipe right to previous tab)
/// along the enabled main navigation bar order.
MobileShellTab? resolveAdjacentMobileTab(
  MobileShellTab current,
  int delta, {
  required bool hasDirect,
}) {
  if (delta == 0) return null;
  final tabs = [for (final t in kMobileShellTabOrder) if (hasDirect || t != MobileShellTab.direct) t];
  final idx = tabs.indexOf(current);
  if (idx < 0) return null;
  final nextIdx = idx + (delta > 0 ? 1 : -1);
  if (nextIdx < 0 || nextIdx >= tabs.length) return null;
  return tabs[nextIdx];
}

class TopbarGithubPill extends StatelessWidget {
  const TopbarGithubPill({super.key, required this.controller});
  final HerdrAppController controller;

  @override
  Widget build(BuildContext context) {
    final p = HerdrPalette.of(context);
    final hasToken = controller.activeProfile.token.isNotEmpty;
    final isLive = !controller.demoMode && hasToken && controller.connectionError == null;
    final isReconnecting = !controller.demoMode && hasToken && controller.connectionError != null && !controller.hasAuthError;
    final dotColor = isLive ? p.green : p.yellow;
    final label = isLive ? 'Live' : (isReconnecting ? '재연결' : 'GitHub');
    return Padding(
      padding: const EdgeInsets.only(right: 8),
      child: Center(
        child: InkWell(
          key: const Key('topbar-github-pill'),
          onTap: () => showConnectionSheet(context, controller),
          borderRadius: BorderRadius.circular(999),
          child: Container(
            padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 5),
            decoration: BoxDecoration(
              color: p.raised.withValues(alpha: 0.78),
              borderRadius: BorderRadius.circular(999),
              border: Border.all(color: p.border),
            ),
            child: Row(
              mainAxisSize: MainAxisSize.min,
              children: [
                Container(width: 6, height: 6, decoration: BoxDecoration(color: dotColor, shape: BoxShape.circle)),
                const SizedBox(width: 6),
                Text(label, style: TextStyle(color: p.fg, fontSize: 11.5, fontWeight: FontWeight.w600)),
              ],
            ),
          ),
        ),
      ),
    );
  }
}

/// Top AppBar segmented `[채팅 | 터미널]` switch matching Desktop `[Chat | Term]`.
class TopChatTerminalToggle extends StatelessWidget {
  const TopChatTerminalToggle({super.key, required this.mode, required this.onChanged, this.compact = false});
  final ChatViewMode mode;
  final ValueChanged<ChatViewMode> onChanged;
  final bool compact;

  @override
  Widget build(BuildContext context) {
    final p = HerdrPalette.of(context);
    Widget seg(Key key, String label, IconData icon, ChatViewMode target) {
      final active = mode == target;
      return InkWell(
        key: key,
        onTap: () => onChanged(target),
        borderRadius: BorderRadius.circular(7),
        child: AnimatedContainer(
          duration: const Duration(milliseconds: 140),
          padding: EdgeInsets.symmetric(horizontal: compact ? 6 : 8, vertical: compact ? 3 : 4),
          decoration: BoxDecoration(
            color: active ? p.accent.withValues(alpha: 0.22) : Colors.transparent,
            borderRadius: BorderRadius.circular(7),
          ),
          child: Row(
            mainAxisSize: MainAxisSize.min,
            children: [
              Icon(icon, size: compact ? 14 : 13, color: active ? p.fg : p.muted),
              if (!compact) ...[
                const SizedBox(width: 4),
                Text(label, style: TextStyle(color: active ? p.fg : p.muted, fontSize: 11, fontWeight: active ? FontWeight.w700 : FontWeight.w500)),
              ],
            ],
          ),
        ),
      );
    }

    return Container(
      key: const Key('topbar-chat-term-toggle'),
      padding: const EdgeInsets.all(2),
      decoration: BoxDecoration(
        color: p.raised,
        borderRadius: BorderRadius.circular(9),
        border: Border.all(color: p.border),
      ),
      child: Row(
        mainAxisSize: MainAxisSize.min,
        children: [
          seg(const Key('topbar-mode-chat'), '채팅', Icons.chat_bubble_outline_rounded, ChatViewMode.chat),
          seg(const Key('topbar-mode-term'), '터미널', Icons.terminal_rounded, ChatViewMode.terminal),
        ],
      ),
    );
  }
}

/// Calm, single-focus phone AppBar title: project/direct name + subtle machine/id subtitle.
class MobileCompactHeaderTitle extends StatelessWidget {
  const MobileCompactHeaderTitle({
    super.key,
    required this.controller,
    required this.activeTab,
    required this.localMachineLabel,
    this.compact = false,
  });

  final HerdrAppController controller;
  final MobileShellTab activeTab;
  final String localMachineLabel;
  final bool compact;

  @override
  Widget build(BuildContext context) {
    final p = HerdrPalette.of(context);
    final TerminalSession? s = controller.activeSession;
    if (activeTab == MobileShellTab.settings) {
      return Row(
        mainAxisSize: MainAxisSize.min,
        children: [
          DoriAvatarBadge(controller: controller, size: 22),
          const SizedBox(width: 8),
          Text('설정', style: TextStyle(color: p.fg, fontSize: 17, fontWeight: FontWeight.w800, letterSpacing: -0.3)),
        ],
      );
    }
    if (activeTab == MobileShellTab.inbox || s == null) {
      return Row(
        mainAxisSize: MainAxisSize.min,
        children: [
          DoriAvatarBadge(controller: controller, size: 22),
          const SizedBox(width: 8),
          Text('gonow', style: TextStyle(color: p.fg, fontSize: 17, fontWeight: FontWeight.w800, letterSpacing: -0.35)),
        ],
      );
    }
    final tm = s.isDori ? null : teammateForSession(s);
    final space = cleanSpaceName(s.workspace);
    final primary = s.isDori
        ? s.name
        : '${tm!.name} · ${space.isNotEmpty ? '#$space' : (s.effectiveName.isNotEmpty ? s.effectiveName : bareAddress(s.address))}';
    final mach = formatFlatListMachine(s, localLabel: localMachineLabel);
    final shortId = s.isDori ? '' : bareAddress(s.address);
    final subtitle = s.isDori
        ? (controller.doriInfo != null && controller.doriInfo!.hcCount > 0 ? 'Direct · HC ${controller.doriInfo!.hcCount} · $mach' : 'Direct · $mach')
        : (s.effectiveTitle.isNotEmpty ? '${tm!.role} · ${s.effectiveTitle}' : '${tm!.role} · $mach${shortId.isNotEmpty ? ' · $shortId' : ''}');
    return Column(
      key: const Key('mobile-compact-header'),
      crossAxisAlignment: CrossAxisAlignment.start,
      mainAxisSize: MainAxisSize.min,
      children: [
        Row(
          mainAxisSize: MainAxisSize.min,
          children: [
            if (s.isDori)
              DoriAvatarBadge(controller: controller, size: 22, showStatusDot: true)
            else
              TeammateAvatarBadge(teammate: tm!, size: 22, status: s.status ?? 'idle'),
            const SizedBox(width: 7),
            Flexible(
              child: Text(primary, maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(color: p.fg, fontSize: compact ? 13 : 14, fontWeight: FontWeight.w700, height: 1.15)),
            ),
          ],
        ),
        if (!compact)
          Text(subtitle, maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(color: p.muted, fontSize: 10.5, height: 1.2)),
      ],
    );
  }
}

/// Apple Liquid Glass floating bottom navigation pill dock: 다이렉트 · 세션 · 채팅 · 도구 · 설정.
/// Supports both tap and horizontal thumb-drag scrubbing across tabs.
class MobileBottomDock extends StatefulWidget {
  const MobileBottomDock({
    super.key,
    required this.controller,
    required this.activeTab,
    required this.blockedCount,
    required this.hasDirect,
    required this.directLabel,
    required this.onSelectTab,
    this.onStepSession,
    this.viewport,
  });

  final HerdrAppController controller;
  final MobileShellTab activeTab;
  final int blockedCount;
  final bool hasDirect;
  final String directLabel;
  final ValueChanged<MobileShellTab> onSelectTab;
  final ValueChanged<int>? onStepSession;
  final ViewportSpec? viewport;

  @override
  State<MobileBottomDock> createState() => _MobileBottomDockState();
}

class _MobileBottomDockState extends State<MobileBottomDock> {
  MobileShellTab? _dragTab;
  double _vertDragDy = 0.0;

  void _scrubTo(double localDx, double dockWidth) {
    final target = resolveMobileTabAtDragOffset(
      localDx: localDx,
      dockWidth: dockWidth,
      hasDirect: widget.hasDirect,
    );
    if (_dragTab != target) {
      setState(() => _dragTab = target);
      if (target != widget.activeTab) {
        HapticFeedback.selectionClick();
        widget.onSelectTab(target);
      }
    }
  }

  void _endScrub() {
    if (_dragTab != null) setState(() => _dragTab = null);
  }

  @override
  Widget build(BuildContext context) {
    final p = HerdrPalette.of(context);
    final vp = widget.viewport ?? ViewportSpec.of(context);
    final showLabels = vp.showBottomDockLabels;
    final dockHeight = vp.bottomDockHeight;
    final isDark = Theme.of(context).brightness == Brightness.dark;
    final glassFill = (isDark ? const Color(0xFF161820) : const Color(0xFFFDFDFE)).withValues(alpha: isDark ? 0.78 : 0.82);
    final glassRim = (isDark ? Colors.white : Colors.black).withValues(alpha: isDark ? 0.14 : 0.08);
    final activePill = (isDark ? Colors.white : Colors.black).withValues(alpha: isDark ? 0.11 : 0.07);
    final dragPill = p.accent.withValues(alpha: isDark ? 0.22 : 0.14);
    final effectiveActive = _dragTab ?? widget.activeTab;

    Widget tabBtn(Key key, MobileShellTab tab, Widget iconWidget, String label, {int badgeCount = 0, bool enabled = true}) {
      final active = effectiveActive == tab;
      final isDraggingHere = _dragTab == tab;
      final color = !enabled ? p.dim.withValues(alpha: 0.4) : (active ? p.fg : p.muted);
      return Expanded(
        child: GestureDetector(
          key: key,
          behavior: HitTestBehavior.opaque,
          onTap: enabled ? () => widget.onSelectTab(tab) : null,
          child: AnimatedContainer(
            duration: const Duration(milliseconds: 140),
            curve: Curves.easeOutCubic,
            height: dockHeight,
            decoration: BoxDecoration(
              color: isDraggingHere ? dragPill : (active ? activePill : Colors.transparent),
              borderRadius: BorderRadius.circular(showLabels ? 18 : 14),
              border: active ? Border.all(color: isDraggingHere ? p.accent.withValues(alpha: 0.5) : glassRim, width: isDraggingHere ? 1.1 : 0.75) : null,
            ),
            child: Column(
              mainAxisAlignment: MainAxisAlignment.center,
              children: [
                Stack(
                  clipBehavior: Clip.none,
                  children: [
                    iconWidget,
                    if (badgeCount > 0)
                      Positioned(
                        right: -9,
                        top: -4,
                        child: Container(
                          padding: const EdgeInsets.symmetric(horizontal: 4, vertical: 1),
                          decoration: BoxDecoration(color: p.accent, borderRadius: BorderRadius.circular(999)),
                          child: Text('$badgeCount', style: const TextStyle(color: Colors.white, fontSize: 9, fontWeight: FontWeight.w800)),
                        ),
                      ),
                  ],
                ),
                if (showLabels) ...[
                  const SizedBox(height: 2),
                  Text(label, maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(color: color, fontSize: 10.5, fontWeight: active ? FontWeight.w700 : FontWeight.w500)),
                ],
              ],
            ),
          ),
        ),
      );
    }

    Icon stdIcon(MobileShellTab tab, IconData off, IconData on, {bool enabled = true}) {
      final active = effectiveActive == tab;
      return Icon(active ? on : off, size: showLabels ? 19 : 18, color: !enabled ? p.dim.withValues(alpha: 0.4) : (active ? p.accent : p.muted));
    }

    return Padding(
      padding: vp.bottomDockOuterPadding,
      child: ClipRRect(
        key: const Key('mobile-bottom-nav'),
        borderRadius: BorderRadius.circular(showLabels ? 24 : 18),
        child: BackdropFilter(
          filter: ImageFilter.blur(sigmaX: 20, sigmaY: 20),
          child: LayoutBuilder(
            builder: (context, constraints) => GestureDetector(
              behavior: HitTestBehavior.translucent,
              onHorizontalDragStart: vp.keyboardVisible ? null : (d) => _scrubTo(d.localPosition.dx, constraints.maxWidth),
              onHorizontalDragUpdate: vp.keyboardVisible ? null : (d) => _scrubTo(d.localPosition.dx, constraints.maxWidth),
              onHorizontalDragEnd: vp.keyboardVisible ? null : (_) => _endScrub(),
              onHorizontalDragCancel: _endScrub,
              onVerticalDragStart: widget.onStepSession == null ? null : (_) => _vertDragDy = 0.0,
              onVerticalDragUpdate: widget.onStepSession == null ? null : (d) => _vertDragDy += d.delta.dy,
              onVerticalDragCancel: () => _vertDragDy = 0.0,
              onVerticalDragEnd: widget.onStepSession == null
                  ? null
                  : (d) {
                      final dy = _vertDragDy;
                      _vertDragDy = 0.0;
                      final vy = d.primaryVelocity ?? 0.0;
                      final strong = dy.abs() >= 30 || (vy.abs() >= 240 && dy.abs() >= 14);
                      if (!strong) return;
                      final delta = (dy != 0 ? dy : vy) > 0 ? 1 : -1;
                      HapticFeedback.selectionClick();
                      widget.onStepSession!(delta);
                    },
              child: Container(
                padding: EdgeInsets.symmetric(horizontal: showLabels ? 6 : 4, vertical: showLabels ? 4 : 3),
                decoration: BoxDecoration(
                  color: glassFill,
                  borderRadius: BorderRadius.circular(showLabels ? 24 : 18),
                  border: Border.all(color: _dragTab != null ? p.accent.withValues(alpha: 0.45) : glassRim, width: 0.9),
                  boxShadow: [BoxShadow(color: Colors.black.withValues(alpha: isDark ? 0.36 : 0.10), blurRadius: 20, offset: const Offset(0, 6))],
                ),
                child: Row(
                  children: [
                    tabBtn(const Key('mobile-nav-direct'), MobileShellTab.direct, DoriAvatarBadge(controller: widget.controller, size: 20, showStatusDot: widget.hasDirect), widget.directLabel, enabled: widget.hasDirect),
                    tabBtn(const Key('mobile-nav-inbox'), MobileShellTab.inbox, stdIcon(MobileShellTab.inbox, Icons.layers_outlined, Icons.layers_rounded), '세션', badgeCount: widget.blockedCount),
                    tabBtn(const Key('mobile-nav-thread'), MobileShellTab.thread, stdIcon(MobileShellTab.thread, Icons.chat_bubble_outline_rounded, Icons.chat_bubble_rounded), '채팅'),
                    tabBtn(const Key('mobile-nav-changes'), MobileShellTab.changes, stdIcon(MobileShellTab.changes, Icons.grid_view_outlined, Icons.grid_view_rounded), '도구'),
                    tabBtn(const Key('mobile-nav-settings'), MobileShellTab.settings, stdIcon(MobileShellTab.settings, Icons.settings_outlined, Icons.settings_rounded), '설정'),
                  ],
                ),
              ),
            ),
          ),
        ),
      ),
    );
  }
}
