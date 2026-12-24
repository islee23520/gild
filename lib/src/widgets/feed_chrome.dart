import 'package:flutter/material.dart';
import '../app_controller.dart';
import '../models.dart';
import '../theme.dart';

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

class LiveWorkingActivityBox extends StatelessWidget {
  const LiveWorkingActivityBox({super.key, required this.controller, required this.session});
  final HerdrAppController controller;
  final TerminalSession session;

  @override
  Widget build(BuildContext context) {
    final p = HerdrPalette.of(context);
    return Container(
      padding: const EdgeInsets.all(10),
      decoration: BoxDecoration(color: p.chrome, borderRadius: BorderRadius.circular(10), border: Border.all(color: p.yellow.withValues(alpha: 0.65))),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              Icon(Icons.bolt_rounded, size: 15, color: p.yellow),
              const SizedBox(width: 6),
              Expanded(child: Text('${session.name} (${session.address}) 작업 진행 중…', style: TextStyle(color: p.yellow, fontSize: 12, fontWeight: FontWeight.w700))),
              TextButton(onPressed: controller.toggleVerbose, child: Text(controller.verbose ? 'VERBOSE ON' : 'VERBOSE OFF', style: TextStyle(color: p.accent, fontSize: 11))),
              OutlinedButton(onPressed: () => controller.sendKeys(const ['esc']), child: Text('Esc 중단', style: TextStyle(color: p.red, fontSize: 11))),
            ],
          ),
          if (controller.verbose && controller.rawScreen.trim().isNotEmpty) ...[
            const SizedBox(height: 6),
            Text(
              controller.rawScreen.split('\n').reversed.take(4).toList().reversed.join('\n'),
              maxLines: 4,
              overflow: TextOverflow.ellipsis,
              style: TextStyle(color: p.muted, fontSize: 11.5, fontFamily: 'monospace'),
            ),
          ],
        ],
      ),
    );
  }
}
