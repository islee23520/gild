import 'package:flutter/material.dart';
import '../app_controller.dart';
import '../theme.dart';
import 'main_agent_icon_picker.dart';

class DoriSlackHubView extends StatelessWidget {
  const DoriSlackHubView({super.key, required this.controller, required this.onCloseDrawer});
  final HerdrAppController controller;
  final VoidCallback onCloseDrawer;

  @override
  Widget build(BuildContext context) {
    final p = HerdrPalette.of(context);
    final threads = controller.doriThreads;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Container(
          width: double.infinity,
          padding: const EdgeInsets.all(12),
          decoration: BoxDecoration(border: Border(bottom: BorderSide(color: p.border))),
          child: Row(
            children: [
              MainAgentIconBadge(presetId: controller.mainAgentIcon, size: 18),
              const SizedBox(width: 8),
              Expanded(
                child: Text(
                  'Slack & 외부 메신저 허브 (${threads.length})',
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: TextStyle(color: p.fg, fontSize: 14, fontWeight: FontWeight.w700),
                ),
              ),
            ],
          ),
        ),
        Expanded(
          child: ListView(
            padding: const EdgeInsets.all(12),
            children: [
              MainAgentIconPickerSection(controller: controller),
              const SizedBox(height: 10),
              for (final th in threads)
                Container(
                  margin: const EdgeInsets.only(bottom: 10),
                  padding: const EdgeInsets.all(11),
                  decoration: BoxDecoration(color: p.raised, borderRadius: BorderRadius.circular(10), border: Border.all(color: p.border)),
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text('${th.channelName} · ${th.threadTime}', style: TextStyle(color: p.purple, fontSize: 12, fontWeight: FontWeight.w700)),
                      const SizedBox(height: 4),
                      Text(th.topic, style: TextStyle(color: p.fg, fontSize: 13, fontWeight: FontWeight.w600)),
                      if (th.participants.isNotEmpty) ...[
                        const SizedBox(height: 3),
                        Text('참여자: ${th.participants.join(', ')}', style: TextStyle(color: p.muted, fontSize: 11.5)),
                      ],
                      const SizedBox(height: 8),
                      Wrap(
                        spacing: 6,
                        children: [
                          FilledButton.tonal(
                            onPressed: () {
                              controller.setDoriThreadIsolation(th.key, replyExternal: true);
                              onCloseDrawer();
                            },
                            child: const Text('↗ Slack 회신', style: TextStyle(fontSize: 11.5)),
                          ),
                          OutlinedButton(
                            onPressed: () {
                              controller.setDoriThreadIsolation(th.key, replyExternal: false);
                              onCloseDrawer();
                            },
                            child: const Text('💬 내부 대화', style: TextStyle(fontSize: 11.5)),
                          ),
                        ],
                      ),
                    ],
                  ),
                ),
            ],
          ),
        ),
      ],
    );
  }
}
