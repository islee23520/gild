import 'package:flutter/material.dart';
import '../app_controller.dart';
import '../teammate_avatars.dart';
import '../theme.dart';
import '../ui_regions.dart';
import 'dori_avatar_badge.dart';
import 'guest_speaker_bar.dart';
import 'main_agent_icon_picker.dart';
import 'session_actions_sheet.dart';

class SessionFeedBar extends StatelessWidget {
  const SessionFeedBar({super.key, required this.controller});
  final HerdrAppController controller;

  @override
  Widget build(BuildContext context) {
    final p = HerdrPalette.of(context);
    final session = controller.activeSession;
    if (session == null) return const SizedBox.shrink();
    final isDori = session.isDori;
    final tm = isDori ? null : teammateForSession(session);
    final shortId = bareAddress(session.address);
    final space = cleanSpaceName(session.workspace);
    final activeThread = isDori && controller.doriThreadKey != null
        ? controller.doriThreads.where((t) => t.key == controller.doriThreadKey).firstOrNull
        : null;
    final doriSubView = activeThread != null
        ? '${activeThread.channelName} · ${activeThread.topic}'
        : (controller.doriSourceFilter == 'all' ? '전체 로그' : '다이렉트');

    return Column(
      mainAxisSize: MainAxisSize.min,
      children: [
        Container(
      key: const Key('session-feed-bar'),
      width: double.infinity,
      padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 6),
      decoration: BoxDecoration(
        color: p.bg,
        border: Border(bottom: BorderSide(color: p.hairline)),
      ),
      child: Row(
        children: [
          if (isDori)
            InkWell(
              onTap: () => showMainAgentIconSheet(context, controller),
              borderRadius: BorderRadius.circular(8),
              child: DoriAvatarBadge(controller: controller, size: 24, showStatusDot: true),
            )
          else
            TeammateAvatarBadge(teammate: tm!, size: 24, status: session.status ?? 'idle'),
          const SizedBox(width: 8),
          Expanded(
            child: Row(
              children: [
                if (session.isSubAgent)
                  Padding(
                    padding: const EdgeInsets.only(right: 4),
                    child: Text('↳', style: TextStyle(color: p.dim, fontSize: 12, fontWeight: FontWeight.w700)),
                  ),
                Flexible(
                  child: Text(
                    isDori
                        ? doriSubView
                        : '${tm!.name} · ${space.isNotEmpty ? '#$space' : session.effectiveName}${session.effectiveTitle.isNotEmpty ? ' — ${session.effectiveTitle}' : ''}',
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: TextStyle(color: p.fg, fontSize: 12.5, fontWeight: FontWeight.w700),
                  ),
                ),
                if (!isDori && shortId.isNotEmpty) ...[
                  const SizedBox(width: 6),
                  Text(
                    shortId,
                    key: const Key('feed-bar-short-id'),
                    style: TextStyle(color: p.muted, fontSize: 11, fontFamily: 'monospace'),
                  ),
                ],
                if (!isDori) ...[
                  const SizedBox(width: 2),
                  InkWell(
                    key: const Key('edit-session-title-btn'),
                    onTap: () => _showEditTitleDialog(context, p, session.address, session.effectiveTitle, session.isCustomTitle),
                    borderRadius: BorderRadius.circular(5),
                    child: Padding(
                      padding: const EdgeInsets.all(3),
                      child: Icon(Icons.edit_outlined, size: 13, color: p.dim),
                    ),
                  ),
                ],
              ],
            ),
          ),
          if (controller.navigableRootAgents.length > 1) ...[
            IconButton(
              tooltip: '이전 루트 에이전트',
              visualDensity: VisualDensity.compact,
              constraints: const BoxConstraints(minWidth: 28, minHeight: 28),
              padding: EdgeInsets.zero,
              onPressed: () => controller.stepRootAgent(-1),
              icon: Icon(Icons.chevron_left_rounded, size: 18, color: p.muted),
            ),
            IconButton(
              tooltip: '다음 루트 에이전트',
              visualDensity: VisualDensity.compact,
              constraints: const BoxConstraints(minWidth: 28, minHeight: 28),
              padding: EdgeInsets.zero,
              onPressed: () => controller.stepRootAgent(1),
              icon: Icon(Icons.chevron_right_rounded, size: 18, color: p.muted),
            ),
          ],
          if (!isDori && session.isAgent) ...[
            const SizedBox(width: 4),
            Container(
              key: const Key('chat-term-segmented-toggle'),
              padding: const EdgeInsets.all(2),
              decoration: BoxDecoration(
                color: p.chrome,
                borderRadius: BorderRadius.circular(8),
                border: Border.all(color: p.hairline),
              ),
              child: Row(
                mainAxisSize: MainAxisSize.min,
                children: [
                  for (final (mode, label) in const [(ChatViewMode.chat, 'Chat'), (ChatViewMode.terminal, 'Term')])
                    InkWell(
                      borderRadius: BorderRadius.circular(6),
                      onTap: () => controller.setViewMode(mode),
                      child: Container(
                        padding: const EdgeInsets.symmetric(horizontal: 9, vertical: 4),
                        decoration: BoxDecoration(
                          color: controller.activeViewMode == mode ? p.segActive : Colors.transparent,
                          borderRadius: BorderRadius.circular(6),
                        ),
                        child: Text(
                          label,
                          style: TextStyle(
                            color: controller.activeViewMode == mode ? p.fg : p.dim,
                            fontSize: 11,
                            fontWeight: controller.activeViewMode == mode ? FontWeight.w600 : FontWeight.w500,
                          ),
                        ),
                      ),
                    ),
                ],
              ),
            ),
            IconButton(
              key: const Key('session-invite-guest-btn'),
              tooltip: '화자 초대 (/invite)',
              visualDensity: VisualDensity.compact,
              constraints: const BoxConstraints(minWidth: 28, minHeight: 28),
              padding: EdgeInsets.zero,
              onPressed: () => showGuestInviteSheet(context, controller),
              icon: Icon(Icons.person_add_alt_1_outlined, size: 17, color: controller.guestsFor(session.address).isNotEmpty ? p.accent : p.muted),
            ),
            IconButton(
              key: const Key('session-actions-more-btn'),
              tooltip: '세션 작업 (아카이브 · 종료 · 탭 닫기)',
              visualDensity: VisualDensity.compact,
              constraints: const BoxConstraints(minWidth: 28, minHeight: 28),
              padding: EdgeInsets.zero,
              onPressed: () => showSessionActionsSheet(context, controller, session),
              icon: Icon(Icons.more_horiz_rounded, size: 18, color: p.muted),
            ),
          ] else if (!isDori && !session.isAgent) ...[
            const SizedBox(width: 4),
            Container(
              key: const Key('terminal-only-badge'),
              padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 4),
              decoration: BoxDecoration(
                color: p.chrome,
                borderRadius: BorderRadius.circular(6),
                border: Border.all(color: p.hairline),
              ),
              child: Text('터미널 전용', style: TextStyle(color: p.muted, fontSize: 10.5, fontWeight: FontWeight.w600)),
            ),
            IconButton(
              key: const Key('session-actions-more-btn'),
              tooltip: '세션 작업 (아카이브 · 종료 · 탭 닫기)',
              visualDensity: VisualDensity.compact,
              constraints: const BoxConstraints(minWidth: 28, minHeight: 28),
              padding: EdgeInsets.zero,
              onPressed: () => showSessionActionsSheet(context, controller, session),
              icon: Icon(Icons.more_horiz_rounded, size: 18, color: p.muted),
            ),
          ],
        ],
      ),
    ),
        if (!isDori && session.isAgent) WorkspaceGuestBar(controller: controller),
      ],
    );
  }

  void _showEditTitleDialog(BuildContext context, HerdrPalette p, String address, String current, bool isCustom) {
    final tc = TextEditingController(text: current);
    showDialog<void>(
      context: context,
      builder: (ctx) => AlertDialog(
        backgroundColor: p.chrome,
        title: Text('세션 타이틀', style: TextStyle(color: p.fg, fontSize: 15, fontWeight: FontWeight.w700)),
        content: TextField(
          controller: tc,
          autofocus: true,
          style: TextStyle(color: p.fg, fontSize: 13.5),
          decoration: InputDecoration(
            hintText: '비워두면 에이전트 자동 타이틀 사용',
            hintStyle: TextStyle(color: p.dim, fontSize: 12.5),
          ),
        ),
        actions: [
          if (isCustom)
            TextButton(
              onPressed: () { Navigator.of(ctx).pop(); controller.setSessionTitle(address, ''); },
              child: Text('자동으로 되돌리기', style: TextStyle(color: p.muted)),
            ),
          TextButton(onPressed: () => Navigator.of(ctx).pop(), child: Text('취소', style: TextStyle(color: p.muted))),
          FilledButton(
            style: FilledButton.styleFrom(backgroundColor: p.fg, foregroundColor: p.bg),
            onPressed: () { Navigator.of(ctx).pop(); controller.setSessionTitle(address, tc.text); },
            child: const Text('저장'),
          ),
        ],
      ),
    );
  }
}

class SessionGoalBar extends StatelessWidget {
  const SessionGoalBar({super.key, required this.summary, required this.onOpenTab});
  final SessionGoalSummary summary;
  final ValueChanged<InspectorTab> onOpenTab;

  @override
  Widget build(BuildContext context) {
    final p = HerdrPalette.of(context);
    final badgeTone = switch (summary.badgeKind) {
      'goal' => p.accent,
      'swarm' => p.purple,
      'plan' => p.yellow,
      _ => p.dim,
    };
    return Container(
      key: const Key('session-goal-bar'),
      width: double.infinity,
      padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 6),
      decoration: BoxDecoration(
        color: p.surface,
        border: Border(
          left: BorderSide(color: badgeTone, width: 2),
          bottom: BorderSide(color: p.hairline),
        ),
      ),
      child: Row(
        children: [
          Icon(Icons.checklist_rounded, size: 13, color: p.dim),
          const SizedBox(width: 7),
          Expanded(
            child: Text(
              summary.title,
              maxLines: 1,
              overflow: TextOverflow.ellipsis,
              style: TextStyle(color: p.fg, fontSize: 11.5, fontWeight: FontWeight.w500),
            ),
          ),
          if (summary.badge.isNotEmpty) ...[
            const SizedBox(width: 8),
            InkWell(
              onTap: () => onOpenTab(summary.badgeKind == 'swarm' ? InspectorTab.dag : InspectorTab.todos),
              borderRadius: BorderRadius.circular(5),
              child: Padding(
                padding: const EdgeInsets.symmetric(horizontal: 5, vertical: 2),
                child: Text(summary.badge, style: TextStyle(color: badgeTone, fontSize: 10.5, fontWeight: FontWeight.w600)),
              ),
            ),
          ],
          if (summary.subagentCount > 0) ...[
            const SizedBox(width: 6),
            InkWell(
              onTap: () => onOpenTab(InspectorTab.subagents),
              borderRadius: BorderRadius.circular(5),
              child: Padding(
                padding: const EdgeInsets.symmetric(horizontal: 5, vertical: 2),
                child: Text('서브 ${summary.subagentCount}', style: TextStyle(color: p.dim, fontSize: 10.5, fontWeight: FontWeight.w500)),
              ),
            ),
          ],
        ],
      ),
    );
  }
}
