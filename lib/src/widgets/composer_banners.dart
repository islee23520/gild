import 'package:flutter/material.dart';
import '../app_controller.dart';
import '../models.dart';
import '../theme.dart';
import '../ui_regions.dart';
import 'main_agent_icon_badge.dart';

class ComposerRoutingBanner extends StatelessWidget {
  const ComposerRoutingBanner({
    super.key,
    required this.controller,
    required this.session,
    required this.lockedThread,
  });

  final HerdrAppController controller;
  final TerminalSession? session;
  final DoriSlackThread? lockedThread;

  @override
  Widget build(BuildContext context) {
    final p = HerdrPalette.of(context);
    if (lockedThread != null) {
      return Container(
        margin: const EdgeInsets.only(bottom: 6),
        padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 6),
        decoration: BoxDecoration(
          color: p.raised,
          borderRadius: BorderRadius.circular(8),
          border: Border.all(color: p.accent.withValues(alpha: 0.6)),
        ),
        child: Row(
          children: [
            Expanded(
              child: Text(
                '${controller.doriReplyExternal ? '↗ Slack 스레드 직접 회신' : '💬 스레드 기반 내부 대화'} · ${lockedThread!.channelName}',
                maxLines: 1,
                overflow: TextOverflow.ellipsis,
                style: TextStyle(color: p.accent, fontSize: 12, fontWeight: FontWeight.w600),
              ),
            ),
            TextButton(
              onPressed: () => controller.setDoriThreadIsolation(
                lockedThread!.key,
                replyExternal: !controller.doriReplyExternal,
              ),
              child: Text(
                controller.doriReplyExternal ? '내부모드로' : 'Slack회신으로',
                style: const TextStyle(fontSize: 11.5),
              ),
            ),
            IconButton(
              visualDensity: VisualDensity.compact,
              icon: Icon(Icons.close, size: 16, color: p.muted),
              onPressed: () => controller.setDoriThreadIsolation(null),
            ),
          ],
        ),
      );
    }

    if (!shouldShowComposerTargetBar(session: session)) {
      return const SizedBox.shrink();
    }

    return Container(
      key: const Key('composer-target-bar'),
      margin: const EdgeInsets.only(bottom: 6),
      padding: const EdgeInsets.symmetric(horizontal: 9, vertical: 4),
      decoration: BoxDecoration(
        color: p.raised,
        borderRadius: BorderRadius.circular(7),
        border: Border.all(color: p.border),
      ),
      child: Row(
        children: [
          Text('To', style: TextStyle(color: p.muted, fontSize: 11, fontWeight: FontWeight.w700)),
          const SizedBox(width: 6),
          if (session?.isDori == true) ...[
            MainAgentIconBadge(presetId: controller.mainAgentIcon, size: 15),
            const SizedBox(width: 5),
          ],
          Expanded(
            child: Text(
              session == null
                  ? '활성 세션 없음'
                  : (session!.isDori
                      ? '${session!.name} · 다이렉트 채널'
                      : '${formatSessionSubLabel(session!)} · SUB'),
              maxLines: 1,
              overflow: TextOverflow.ellipsis,
              style: TextStyle(color: p.fg, fontSize: 11.5, fontWeight: FontWeight.w600),
            ),
          ),
        ],
      ),
    );
  }
}
