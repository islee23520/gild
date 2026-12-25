import 'package:flutter/material.dart';
import '../app_controller.dart';
import '../theme.dart';
import 'connection_sheet.dart';

enum MobileShellTab { inbox, thread, changes }

class TopbarGithubPill extends StatelessWidget {
  const TopbarGithubPill({super.key, required this.controller});
  final HerdrAppController controller;

  @override
  Widget build(BuildContext context) {
    final p = HerdrPalette.of(context);
    final isLive = !controller.demoMode && controller.activeProfile.token.isNotEmpty && controller.connectionError == null;
    final dotColor = isLive ? p.green : p.yellow;
    return Padding(
      padding: const EdgeInsets.only(right: 4),
      child: Center(
        child: InkWell(
          key: const Key('topbar-github-pill'),
          onTap: () => showConnectionSheet(context, controller),
          borderRadius: BorderRadius.circular(8),
          child: Container(
            padding: const EdgeInsets.symmetric(horizontal: 9, vertical: 5),
            decoration: BoxDecoration(
              color: p.raised,
              borderRadius: BorderRadius.circular(8),
              border: Border.all(color: p.border),
            ),
            child: Row(
              mainAxisSize: MainAxisSize.min,
              children: [
                Container(width: 6, height: 6, decoration: BoxDecoration(color: dotColor, shape: BoxShape.circle)),
                const SizedBox(width: 6),
                Text(isLive ? 'Live' : 'GitHub', style: TextStyle(color: p.fg, fontSize: 11.5, fontWeight: FontWeight.w500)),
              ],
            ),
          ),
        ),
      ),
    );
  }
}

class MobileBottomDock extends StatelessWidget {
  const MobileBottomDock({
    super.key,
    required this.activeTab,
    required this.blockedCount,
    required this.onSelectTab,
  });

  final MobileShellTab activeTab;
  final int blockedCount;
  final ValueChanged<MobileShellTab> onSelectTab;

  @override
  Widget build(BuildContext context) {
    final p = HerdrPalette.of(context);
    Widget tabBtn(Key key, MobileShellTab tab, IconData icon, String label, {int badgeCount = 0}) {
      final active = activeTab == tab;
      return Expanded(
        child: Material(
          color: active ? p.raised : Colors.transparent,
          borderRadius: BorderRadius.circular(12),
          child: InkWell(
            key: key,
            borderRadius: BorderRadius.circular(12),
            onTap: () => onSelectTab(tab),
            child: SizedBox(
              height: 48,
              child: Row(
                mainAxisAlignment: MainAxisAlignment.center,
                children: [
                  Icon(icon, size: 17, color: active ? p.accent : p.muted),
                  const SizedBox(width: 5),
                  Text(label, style: TextStyle(color: active ? p.fg : p.muted, fontSize: 12.5, fontWeight: FontWeight.w700)),
                  if (badgeCount > 0) ...[
                    const SizedBox(width: 4),
                    Container(
                      padding: const EdgeInsets.symmetric(horizontal: 5, vertical: 1),
                      decoration: BoxDecoration(color: p.accent, borderRadius: BorderRadius.circular(999)),
                      child: Text('$badgeCount', style: const TextStyle(color: Colors.white, fontSize: 10, fontWeight: FontWeight.w800)),
                    ),
                  ],
                ],
              ),
            ),
          ),
        ),
      );
    }

    return Container(
      key: const Key('mobile-bottom-nav'),
      decoration: BoxDecoration(color: p.chrome, border: Border(top: BorderSide(color: p.border))),
      padding: const EdgeInsets.fromLTRB(10, 4, 10, 6),
      child: Row(
        children: [
          tabBtn(const Key('mobile-nav-inbox'), MobileShellTab.inbox, Icons.inbox_rounded, '인박스', badgeCount: blockedCount),
          const SizedBox(width: 6),
          tabBtn(const Key('mobile-nav-thread'), MobileShellTab.thread, Icons.chat_bubble_outline_rounded, '스레드'),
          const SizedBox(width: 6),
          tabBtn(const Key('mobile-nav-changes'), MobileShellTab.changes, Icons.difference_outlined, '변경점'),
        ],
      ),
    );
  }
}
