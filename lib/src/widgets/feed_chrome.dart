import 'package:flutter/material.dart';
import '../app_controller.dart';
import '../models.dart';
import '../theme.dart';
import 'main_agent_icon_badge.dart';

class DoriThreadFilterBar extends StatelessWidget {
  const DoriThreadFilterBar({super.key, required this.controller});
  final HerdrAppController controller;

  @override
  Widget build(BuildContext context) {
    final p = HerdrPalette.of(context);
    return Container(
      width: double.infinity,
      padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 6),
      decoration: BoxDecoration(color: p.chrome, border: Border(bottom: BorderSide(color: p.border))),
      child: SingleChildScrollView(
        scrollDirection: Axis.horizontal,
        child: Row(
          children: [
            ChoiceChip(
              label: const Text('다이렉트 전용', style: TextStyle(fontSize: 11.5)),
              selected: controller.doriThreadKey == null && controller.doriSourceFilter == 'direct',
              onSelected: (_) => controller.setDoriThreadIsolation(null),
            ),
            const SizedBox(width: 6),
            ChoiceChip(
              label: Text('전체 (${controller.turns.length})', style: const TextStyle(fontSize: 11.5)),
              selected: controller.doriThreadKey == null && controller.doriSourceFilter == 'all',
              onSelected: (_) {
                controller.doriThreadKey = null;
                controller.doriSourceFilter = 'all';
                controller.refreshActiveChat();
              },
            ),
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

/// Desktop-identical natural chat typing indicator (`응답하는 중…` with 3-dot bubble).
class LiveWorkingActivityBox extends StatelessWidget {
  const LiveWorkingActivityBox({super.key, required this.controller, required this.session});
  final HerdrAppController controller;
  final TerminalSession session;

  @override
  Widget build(BuildContext context) {
    final p = HerdrPalette.of(context);
    final s = session;
    final who = s.effectiveName.isNotEmpty ? s.effectiveName : (s.isDori ? '어시스턴트' : '에이전트');
    final phase = controller.channels.feed.value % 3;
    return Padding(
      key: const Key('live-typing-bubble'),
      padding: const EdgeInsets.only(top: 2, bottom: 8),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.center,
        children: [
          if (s.isDori) ...[
            MainAgentIconBadge(presetId: controller.mainAgentIcon, size: 20),
            const SizedBox(width: 8),
          ],
          Flexible(
            child: Container(
              padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
              decoration: BoxDecoration(
                color: p.raised,
                borderRadius: BorderRadius.circular(14),
                border: Border.all(color: p.border.withValues(alpha: 0.8)),
              ),
              child: Row(
                mainAxisSize: MainAxisSize.min,
                children: [
                  for (var i = 0; i < 3; i++)
                    AnimatedContainer(
                      duration: const Duration(milliseconds: 240),
                      width: 5,
                      height: 5,
                      margin: EdgeInsets.only(right: i < 2 ? 3.5 : 0),
                      decoration: BoxDecoration(
                        color: p.muted.withValues(alpha: i == phase ? 0.95 : (i == (phase + 1) % 3 ? 0.60 : 0.32)),
                        shape: BoxShape.circle,
                      ),
                    ),
                  const SizedBox(width: 8),
                  Flexible(
                    child: Text(
                      '$who 응답하는 중…',
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: TextStyle(color: p.muted, fontSize: 12, fontWeight: FontWeight.w500),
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
              borderRadius: BorderRadius.circular(6),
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
