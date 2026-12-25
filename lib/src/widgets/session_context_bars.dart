import 'package:flutter/material.dart';
import '../app_controller.dart';
import '../theme.dart';
import '../ui_regions.dart';

class SessionFeedBar extends StatelessWidget {
  const SessionFeedBar({super.key, required this.controller});
  final HerdrAppController controller;

  @override
  Widget build(BuildContext context) {
    final p = HerdrPalette.of(context);
    final session = controller.activeSession;
    if (session == null) return const SizedBox.shrink();
    final isDori = session.isDori;
    final shortId = bareAddress(session.address);
    final activeThread = isDori && controller.doriThreadKey != null
        ? controller.doriThreads.where((t) => t.key == controller.doriThreadKey).firstOrNull
        : null;
    final doriSubView = activeThread != null
        ? '${activeThread.channelName} · ${activeThread.topic}'
        : (controller.doriSourceFilter == 'all' ? '전체 로그' : '다이렉트');

    return Container(
      key: const Key('session-feed-bar'),
      width: double.infinity,
      padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 5),
      decoration: BoxDecoration(
        color: p.chrome,
        border: Border(bottom: BorderSide(color: p.border)),
      ),
      child: Row(
        children: [
          Container(
            width: 8,
            height: 8,
            decoration: BoxDecoration(
              color: isDori ? p.purple : p.statusColor(session.status),
              shape: BoxShape.circle,
            ),
          ),
          const SizedBox(width: 6),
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
                    isDori ? doriSubView : session.name,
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
          if (!isDori) ...[
            const SizedBox(width: 4),
            SegmentedButton<ChatViewMode>(
              key: const Key('chat-term-segmented-toggle'),
              showSelectedIcon: false,
              style: const ButtonStyle(
                visualDensity: VisualDensity.compact,
                tapTargetSize: MaterialTapTargetSize.shrinkWrap,
              ),
              segments: const [
                ButtonSegment(value: ChatViewMode.chat, label: Text('Chat', style: TextStyle(fontSize: 11))),
                ButtonSegment(value: ChatViewMode.terminal, label: Text('Term', style: TextStyle(fontSize: 11))),
              ],
              selected: {controller.activeViewMode},
              onSelectionChanged: (s) => controller.setViewMode(s.first),
            ),
          ],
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
      _ => p.muted,
    };
    return Container(
      key: const Key('session-goal-bar'),
      width: double.infinity,
      padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 5),
      decoration: BoxDecoration(
        color: p.raised.withValues(alpha: 0.72),
        border: Border(bottom: BorderSide(color: p.border.withValues(alpha: 0.75))),
      ),
      child: Row(
        children: [
          Icon(Icons.checklist_rounded, size: 13, color: p.accent),
          const SizedBox(width: 6),
          Expanded(
            child: Text(
              summary.title,
              maxLines: 1,
              overflow: TextOverflow.ellipsis,
              style: TextStyle(color: p.fg, fontSize: 11.5, fontWeight: FontWeight.w500),
            ),
          ),
          if (summary.badge.isNotEmpty) ...[
            const SizedBox(width: 6),
            InkWell(
              onTap: () => onOpenTab(summary.badgeKind == 'swarm' ? InspectorTab.dag : InspectorTab.todos),
              borderRadius: BorderRadius.circular(4),
              child: Container(
                padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 2),
                decoration: BoxDecoration(
                  color: badgeTone.withValues(alpha: 0.16),
                  borderRadius: BorderRadius.circular(4),
                  border: Border.all(color: badgeTone.withValues(alpha: 0.4)),
                ),
                child: Text(summary.badge, style: TextStyle(color: badgeTone, fontSize: 10, fontWeight: FontWeight.w700)),
              ),
            ),
          ],
          if (summary.subagentCount > 0) ...[
            const SizedBox(width: 5),
            InkWell(
              onTap: () => onOpenTab(InspectorTab.subagents),
              borderRadius: BorderRadius.circular(4),
              child: Container(
                padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 2),
                decoration: BoxDecoration(color: p.bg, borderRadius: BorderRadius.circular(4), border: Border.all(color: p.border)),
                child: Text('서브 ${summary.subagentCount}', style: TextStyle(color: p.muted, fontSize: 10, fontWeight: FontWeight.w600)),
              ),
            ),
          ],
        ],
      ),
    );
  }
}
