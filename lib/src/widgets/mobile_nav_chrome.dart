import 'dart:ui';
import 'package:flutter/material.dart';
import '../app_controller.dart';
import '../models.dart';
import '../theme.dart';
import '../ui_regions.dart';
import 'connection_sheet.dart';
import 'dori_avatar_badge.dart';

enum MobileShellTab { direct, inbox, thread, changes, settings }

class TopbarGithubPill extends StatelessWidget {
  const TopbarGithubPill({super.key, required this.controller});
  final HerdrAppController controller;

  @override
  Widget build(BuildContext context) {
    final p = HerdrPalette.of(context);
    final isLive = !controller.demoMode && controller.activeProfile.token.isNotEmpty && controller.connectionError == null;
    final dotColor = isLive ? p.green : p.yellow;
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
                Text(isLive ? 'Live' : 'GitHub', style: TextStyle(color: p.fg, fontSize: 11.5, fontWeight: FontWeight.w600)),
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
  const TopChatTerminalToggle({super.key, required this.mode, required this.onChanged});
  final ChatViewMode mode;
  final ValueChanged<ChatViewMode> onChanged;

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
          padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 4),
          decoration: BoxDecoration(
            color: active ? p.accent.withValues(alpha: 0.22) : Colors.transparent,
            borderRadius: BorderRadius.circular(7),
          ),
          child: Row(
            mainAxisSize: MainAxisSize.min,
            children: [
              Icon(icon, size: 13, color: active ? p.fg : p.muted),
              const SizedBox(width: 4),
              Text(label, style: TextStyle(color: active ? p.fg : p.muted, fontSize: 11, fontWeight: active ? FontWeight.w700 : FontWeight.w500)),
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
  });

  final HerdrAppController controller;
  final MobileShellTab activeTab;
  final String localMachineLabel;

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
    final primary = s.isDori ? s.name : (s.effectiveName.isNotEmpty ? s.effectiveName : cleanSpaceName(s.workspace));
    final mach = formatFlatListMachine(s, localLabel: localMachineLabel);
    final shortId = s.isDori ? '' : bareAddress(s.address);
    final subtitle = s.isDori
        ? mach
        : (s.effectiveTitle.isNotEmpty ? '$mach · ${s.effectiveTitle}' : (shortId.isNotEmpty ? '$mach · $shortId' : mach));
    return Column(
      key: const Key('mobile-compact-header'),
      crossAxisAlignment: CrossAxisAlignment.start,
      mainAxisSize: MainAxisSize.min,
      children: [
        Row(
          mainAxisSize: MainAxisSize.min,
          children: [
            if (s.isDori)
              DoriAvatarBadge(controller: controller, size: 17)
            else
              Container(width: 7, height: 7, decoration: BoxDecoration(color: p.statusColor(s.status), shape: BoxShape.circle)),
            const SizedBox(width: 6),
            Flexible(
              child: Text(primary, maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(color: p.fg, fontSize: 14, fontWeight: FontWeight.w700, height: 1.15)),
            ),
          ],
        ),
        Text(subtitle, maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(color: p.muted, fontSize: 10.5, height: 1.2)),
      ],
    );
  }
}

/// Apple Liquid Glass floating bottom navigation pill dock: 다이렉트 · 세션 · 채팅 · 도구.
class MobileBottomDock extends StatelessWidget {
  const MobileBottomDock({
    super.key,
    required this.controller,
    required this.activeTab,
    required this.blockedCount,
    required this.hasDirect,
    required this.directLabel,
    required this.onSelectTab,
  });

  final HerdrAppController controller;
  final MobileShellTab activeTab;
  final int blockedCount;
  final bool hasDirect;
  final String directLabel;
  final ValueChanged<MobileShellTab> onSelectTab;

  @override
  Widget build(BuildContext context) {
    final p = HerdrPalette.of(context);
    final isDark = Theme.of(context).brightness == Brightness.dark;
    final glassFill = (isDark ? const Color(0xFF161820) : const Color(0xFFFDFDFE)).withValues(alpha: isDark ? 0.78 : 0.82);
    final glassRim = (isDark ? Colors.white : Colors.black).withValues(alpha: isDark ? 0.14 : 0.08);
    final activePill = (isDark ? Colors.white : Colors.black).withValues(alpha: isDark ? 0.11 : 0.07);

    Widget tabBtn(Key key, MobileShellTab tab, Widget iconWidget, String label, {int badgeCount = 0, bool enabled = true}) {
      final active = activeTab == tab;
      final color = !enabled ? p.dim.withValues(alpha: 0.4) : (active ? p.fg : p.muted);
      return Expanded(
        child: GestureDetector(
          key: key,
          behavior: HitTestBehavior.opaque,
          onTap: enabled ? () => onSelectTab(tab) : null,
          child: AnimatedContainer(
            duration: const Duration(milliseconds: 180),
            curve: Curves.easeOutCubic,
            height: 48,
            decoration: BoxDecoration(
              color: active ? activePill : Colors.transparent,
              borderRadius: BorderRadius.circular(18),
              border: active ? Border.all(color: glassRim, width: 0.75) : null,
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
                const SizedBox(height: 2),
                Text(label, maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(color: color, fontSize: 10.5, fontWeight: active ? FontWeight.w700 : FontWeight.w500)),
              ],
            ),
          ),
        ),
      );
    }

    Icon stdIcon(MobileShellTab tab, IconData off, IconData on, {bool enabled = true}) {
      final active = activeTab == tab;
      return Icon(active ? on : off, size: 19, color: !enabled ? p.dim.withValues(alpha: 0.4) : (active ? p.accent : p.muted));
    }

    return Padding(
      padding: const EdgeInsets.fromLTRB(12, 4, 12, 8),
      child: ClipRRect(
        key: const Key('mobile-bottom-nav'),
        borderRadius: BorderRadius.circular(24),
        child: BackdropFilter(
          filter: ImageFilter.blur(sigmaX: 20, sigmaY: 20),
          child: Container(
            padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 4),
            decoration: BoxDecoration(
              color: glassFill,
              borderRadius: BorderRadius.circular(24),
              border: Border.all(color: glassRim, width: 0.9),
              boxShadow: [BoxShadow(color: Colors.black.withValues(alpha: isDark ? 0.36 : 0.10), blurRadius: 20, offset: const Offset(0, 6))],
            ),
            child: Row(
              children: [
                tabBtn(const Key('mobile-nav-direct'), MobileShellTab.direct, DoriAvatarBadge(controller: controller, size: 20, showStatusDot: hasDirect), directLabel, enabled: hasDirect),
                tabBtn(const Key('mobile-nav-inbox'), MobileShellTab.inbox, stdIcon(MobileShellTab.inbox, Icons.layers_outlined, Icons.layers_rounded), '세션', badgeCount: blockedCount),
                tabBtn(const Key('mobile-nav-thread'), MobileShellTab.thread, stdIcon(MobileShellTab.thread, Icons.chat_bubble_outline_rounded, Icons.chat_bubble_rounded), '채팅'),
                tabBtn(const Key('mobile-nav-changes'), MobileShellTab.changes, stdIcon(MobileShellTab.changes, Icons.grid_view_outlined, Icons.grid_view_rounded), '도구'),
                tabBtn(const Key('mobile-nav-settings'), MobileShellTab.settings, stdIcon(MobileShellTab.settings, Icons.settings_outlined, Icons.settings_rounded), '설정'),
              ],
            ),
          ),
        ),
      ),
    );
  }
}
