import 'package:flutter/material.dart';
import '../app_controller.dart';
import '../models.dart';
import '../teammate_avatars.dart';
import '../theme.dart';
import 'dori_avatar_badge.dart';

class DoriThreadFilterBar extends StatelessWidget {
  const DoriThreadFilterBar({super.key, required this.controller});
  final HerdrAppController controller;

  @override
  Widget build(BuildContext context) {
    final p = HerdrPalette.of(context);
    final hcCount = controller.doriInfo?.hcCount ?? controller.doriHcSessions.length;
    final slackCount = controller.doriThreads.length;
    return Container(
      key: const Key('dori-thread-filter-bar'),
      width: double.infinity,
      padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 6),
      decoration: BoxDecoration(color: p.chrome, border: Border(bottom: BorderSide(color: p.border))),
      child: SingleChildScrollView(
        scrollDirection: Axis.horizontal,
        child: Row(
          children: [
            ChoiceChip(
              label: const Text('다이렉트', style: TextStyle(fontSize: 11.5, fontWeight: FontWeight.w600)),
              selected: controller.doriThreadKey == null && controller.doriSourceFilter == 'direct',
              onSelected: (_) => controller.setDoriThreadIsolation(null),
            ),
            const SizedBox(width: 6),
            ChoiceChip(
              label: Text('전체 (${controller.turns.length})', style: const TextStyle(fontSize: 11.5, fontWeight: FontWeight.w600)),
              selected: controller.doriThreadKey == null && controller.doriSourceFilter == 'all',
              onSelected: (_) {
                controller.doriThreadKey = null;
                controller.doriSourceFilter = 'all';
                controller.refreshActiveChat();
              },
            ),
            if (slackCount > 0) ...[
              const SizedBox(width: 6),
              ChoiceChip(
                label: Text('Slack $slackCount', style: const TextStyle(fontSize: 11.5, fontWeight: FontWeight.w600)),
                selected: controller.doriThreadKey == null && controller.doriSourceFilter == 'slack',
                onSelected: (_) {
                  controller.doriThreadKey = null;
                  controller.doriSourceFilter = 'slack';
                  controller.channels.onDoriThread();
                },
              ),
            ],
            if (hcCount > 0) ...[
              const SizedBox(width: 6),
              Container(
                padding: const EdgeInsets.symmetric(horizontal: 9, vertical: 6),
                decoration: BoxDecoration(
                  color: p.green.withValues(alpha: 0.14),
                  borderRadius: BorderRadius.circular(999),
                  border: Border.all(color: p.green.withValues(alpha: 0.45)),
                ),
                child: Text('HC $hcCount', style: TextStyle(color: p.green, fontSize: 11, fontWeight: FontWeight.w700)),
              ),
            ],
            for (final th in controller.doriThreads) ...[
              const SizedBox(width: 6),
              ChoiceChip(
                label: Text('${th.channelName} · ${th.topic}', style: const TextStyle(fontSize: 11.5)),
                selected: controller.doriThreadKey == th.key,
                onSelected: (_) => controller.setDoriThreadIsolation(th.key, replyExternal: true),
              ),
            ],
          ],
        ),
      ),
    );
  }
}

/// Messenger-style animated 3-dot typing bubble using real GoNow avatar for Direct Bot
/// and the assigned Julian Opie teammate portrait for all other agent sessions.
class LiveWorkingActivityBox extends StatelessWidget {
  const LiveWorkingActivityBox({super.key, required this.controller, required this.session});
  final HerdrAppController controller;
  final TerminalSession session;

  @override
  Widget build(BuildContext context) {
    final p = HerdrPalette.of(context);
    final s = session;
    final tm = s.isDori ? null : teammateForSession(s);
    final who = s.isDori
        ? (s.effectiveName.isNotEmpty ? s.effectiveName : 'Direct Bot')
        : (tm != null ? tm.name : (s.effectiveName.isNotEmpty ? s.effectiveName : '에이전트'));
    final phase = controller.channels.feed.value % 3;
    final accent = s.isDori ? p.green : (tm?.accentColor ?? p.accent);
    return Padding(
      key: const Key('live-typing-bubble'),
      padding: const EdgeInsets.only(top: 4, bottom: 10),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.center,
        children: [
          if (s.isDori)
            DoriAvatarBadge(controller: controller, size: 28, showStatusDot: true)
          else
            TeammateAvatarBadge(teammate: tm!, size: 28, status: 'working'),
          const SizedBox(width: 8),
          Flexible(
            child: Container(
              padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
              decoration: BoxDecoration(
                color: p.raised,
                borderRadius: const BorderRadius.only(
                  topLeft: Radius.circular(6),
                  topRight: Radius.circular(16),
                  bottomLeft: Radius.circular(16),
                  bottomRight: Radius.circular(16),
                ),
                border: Border.all(color: accent.withValues(alpha: 0.42)),
              ),
              child: Row(
                mainAxisSize: MainAxisSize.min,
                children: [
                  for (var i = 0; i < 3; i++)
                    AnimatedContainer(
                      duration: const Duration(milliseconds: 240),
                      width: 6,
                      height: 6,
                      margin: EdgeInsets.only(right: i < 2 ? 4 : 0),
                      decoration: BoxDecoration(
                        color: accent.withValues(alpha: i == phase ? 0.96 : (i == (phase + 1) % 3 ? 0.58 : 0.28)),
                        shape: BoxShape.circle,
                      ),
                    ),
                  const SizedBox(width: 8),
                  Flexible(
                    child: Text(
                      '$who 입력 중…',
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: TextStyle(color: p.muted, fontSize: 12, fontWeight: FontWeight.w600),
                    ),
                  ),
                ],
              ),
            ),
          ),
          if (!s.isDori && s.address.isNotEmpty) ...[
            const SizedBox(width: 6),
            InkWell(
              key: const Key('live-typing-stop-btn'),
              onTap: () => controller.sendKeys(const ['esc']),
              borderRadius: BorderRadius.circular(8),
              child: Padding(
                padding: const EdgeInsets.symmetric(horizontal: 7, vertical: 5),
                child: Row(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    Icon(Icons.stop_rounded, size: 12, color: p.dim),
                    const SizedBox(width: 2),
                    Text('중단', style: TextStyle(color: p.dim, fontSize: 11, fontWeight: FontWeight.w600)),
                  ],
                ),
              ),
            ),
          ],
        ],
      ),
    );
  }
}
