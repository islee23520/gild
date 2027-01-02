import 'dart:ui';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import '../app_controller.dart';
import '../models.dart';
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
    final isLocalDirect = !controller.demoMode &&
        controller.activeProfile.isLoopback &&
        controller.connectionError == null &&
        !controller.hasAuthError;
    final isLive = isLocalDirect || (!controller.demoMode && hasToken && controller.connectionError == null);
    final isReconnecting = !controller.demoMode && hasToken && controller.connectionError != null && !controller.hasAuthError;
    final dotColor = isLive ? p.green : p.yellow;
    final label = isLocalDirect ? 'Local' : (isLive ? 'Live' : (isReconnecting ? '재연결' : 'GitHub'));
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
              color: p.isDark ? p.surface : p.raised,
              borderRadius: BorderRadius.circular(999),
              border: Border.all(color: p.hairline),
            ),
            child: Row(
              mainAxisSize: MainAxisSize.min,
              children: [
                Container(width: 6, height: 6, decoration: BoxDecoration(color: dotColor, shape: BoxShape.circle)),
                const SizedBox(width: 6),
                Text(label, style: TextStyle(color: p.muted, fontSize: 11.5, fontWeight: FontWeight.w600)),
              ],
            ),
          ),
        ),
      ),
    );
  }
}

/// Single-button AppBar `[채팅 ↔ 터미널]` toggle matching Desktop's single-button view toggle.
class TopChatTerminalToggle extends StatelessWidget {
  const TopChatTerminalToggle({super.key, required this.mode, required this.onChanged, this.compact = false});
  final ChatViewMode mode;
  final ValueChanged<ChatViewMode> onChanged;
  final bool compact;

  @override
  Widget build(BuildContext context) {
    final p = HerdrPalette.of(context);
    final isTerm = mode == ChatViewMode.terminal;
    final nextMode = isTerm ? ChatViewMode.chat : ChatViewMode.terminal;
    final nextKey = isTerm ? const Key('topbar-mode-chat') : const Key('topbar-mode-term');
    final nextIcon = isTerm ? Icons.chat_bubble_outline_rounded : Icons.terminal_rounded;
    final nextLabel = isTerm ? '채팅' : '터미널';
    final tip = isTerm ? '채팅 모드로 전환' : '터미널 모드로 전환';

    return Tooltip(
      message: tip,
      child: Container(
        key: const Key('topbar-chat-term-toggle'),
        decoration: BoxDecoration(
          color: p.isDark ? p.surface : p.raised,
          borderRadius: BorderRadius.circular(999),
          border: Border.all(color: p.hairline),
        ),
        child: InkWell(
          key: nextKey,
          onTap: () => onChanged(nextMode),
          borderRadius: BorderRadius.circular(999),
          child: Padding(
            padding: EdgeInsets.symmetric(horizontal: compact ? 8 : 9, vertical: compact ? 5 : 5),
            child: Row(
              mainAxisSize: MainAxisSize.min,
              children: [
                Icon(nextIcon, size: 14, color: p.fg),
                if (!compact) ...[
                  const SizedBox(width: 5),
                  Text(
                    nextLabel,
                    style: TextStyle(
                      color: p.fg,
                      fontSize: 11.5,
                      fontWeight: FontWeight.w600,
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
          Text('Gild', style: TextStyle(color: p.fg, fontSize: 17, fontWeight: FontWeight.w800, letterSpacing: -0.35)),
        ],
      );
    }
    final space = cleanSpaceName(s.workspace);
    final customName = stripSessionLabelPrefix(s.effectiveName);
    final hasCustomName = !s.isDori &&
        customName.isNotEmpty &&
        !isGenericSessionLabel(customName, address: s.address) &&
        customName.toLowerCase() != space.toLowerCase();
    final primary = s.isDori
        ? s.name
        : (hasCustomName
            ? customName
            : (space.isNotEmpty ? '# $space' : (customName.isNotEmpty ? customName : bareAddress(s.address))));
    final mach = formatFlatListMachine(s, localLabel: localMachineLabel);
    final branch = controller.gitState.isRepo ? controller.gitState.branch.trim() : '';
    final spaceTag = hasCustomName && space.isNotEmpty ? '#$space' : '';
    final subtitle = s.isDori
        ? (controller.doriInfo != null && controller.doriInfo!.hcCount > 0 ? 'Direct · HC ${controller.doriInfo!.hcCount} · $mach' : 'Direct · $mach')
        : (branch.isNotEmpty
            ? '${spaceTag.isNotEmpty ? '$spaceTag · ' : ''}$branch / $mach'
            : (spaceTag.isNotEmpty
                ? '$spaceTag / $mach'
                : (s.effectiveTitle.isNotEmpty ? '${s.effectiveTitle} / $mach' : mach)));
    return Column(
      key: const Key('mobile-compact-header'),
      crossAxisAlignment: CrossAxisAlignment.start,
      mainAxisSize: MainAxisSize.min,
      children: [
        Row(
          mainAxisSize: MainAxisSize.min,
          children: [
            if (s.isDori) ...[
              DoriAvatarBadge(controller: controller, size: 20, showStatusDot: true),
              const SizedBox(width: 7),
            ],
            Flexible(
              child: Text(
                primary,
                maxLines: 1,
                overflow: TextOverflow.ellipsis,
                style: TextStyle(
                  color: p.fg,
                  fontSize: compact ? 13.5 : 14.5,
                  fontWeight: FontWeight.w700,
                  letterSpacing: -0.2,
                  height: 1.15,
                ),
              ),
            ),
          ],
        ),
        if (!compact)
          Text(
            subtitle,
            maxLines: 1,
            overflow: TextOverflow.ellipsis,
            style: TextStyle(color: p.dim, fontSize: 11, height: 1.2),
          ),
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
    final isDark = p.isDark;
    final glassFill = isDark ? p.chrome.withValues(alpha: 0.86) : Colors.white.withValues(alpha: 0.88);
    final glassRim = isDark ? Colors.white.withValues(alpha: 0.12) : p.border;
    final activePill = isDark ? p.fg.withValues(alpha: 0.12) : p.raised;
    final dragPill = p.fg.withValues(alpha: isDark ? 0.16 : 0.10);
    final effectiveActive = _dragTab ?? widget.activeTab;

    Widget tabBtn(Key key, MobileShellTab tab, Widget iconWidget, String label, {int badgeCount = 0, bool enabled = true}) {
      final active = effectiveActive == tab;
      final isDraggingHere = _dragTab == tab;
      final color = !enabled ? p.dim.withValues(alpha: 0.4) : (active ? p.fg : p.dim);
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
              borderRadius: BorderRadius.circular(999),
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
                          padding: const EdgeInsets.symmetric(horizontal: 4.5, vertical: 1),
                          decoration: BoxDecoration(color: p.red, borderRadius: BorderRadius.circular(999)),
                          child: Text('$badgeCount', style: const TextStyle(color: Colors.white, fontSize: 9, fontWeight: FontWeight.w800)),
                        ),
                      ),
                  ],
                ),
                if (showLabels) ...[
                  const SizedBox(height: 2),
                  Text(label, maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(color: color, fontSize: 10.5, fontWeight: active ? FontWeight.w600 : FontWeight.w500)),
                ],
              ],
            ),
          ),
        ),
      );
    }

    Icon stdIcon(MobileShellTab tab, IconData off, IconData on, {bool enabled = true}) {
      final active = effectiveActive == tab;
      return Icon(active ? on : off, size: showLabels ? 19 : 18, color: !enabled ? p.dim.withValues(alpha: 0.4) : (active ? p.fg : p.dim));
    }

    return Padding(
      padding: vp.bottomDockOuterPadding,
      child: ClipRRect(
        key: const Key('mobile-bottom-nav'),
        borderRadius: BorderRadius.circular(showLabels ? 28 : 22),
        child: BackdropFilter(
          filter: ImageFilter.blur(sigmaX: 24, sigmaY: 24),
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
                  borderRadius: BorderRadius.circular(showLabels ? 28 : 22),
                  border: Border.all(color: _dragTab != null ? p.fg.withValues(alpha: 0.24) : glassRim, width: 1.0),
                  boxShadow: [BoxShadow(color: Colors.black.withValues(alpha: isDark ? 0.38 : 0.10), blurRadius: 22, offset: const Offset(0, 8))],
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
