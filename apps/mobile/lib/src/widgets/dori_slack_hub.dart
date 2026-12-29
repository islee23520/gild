import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import '../app_controller.dart';
import '../dori_inbox_policy.dart';
import '../theme.dart';
import 'browser_panel.dart';
import 'dori_avatar_badge.dart';
import 'dori_threads_inbox.dart';
import 'main_agent_icon_picker.dart';

class DoriSlackHubView extends StatefulWidget {
  const DoriSlackHubView({super.key, required this.controller, required this.onCloseDrawer});
  final HerdrAppController controller;
  final VoidCallback onCloseDrawer;

  @override
  State<DoriSlackHubView> createState() => _DoriSlackHubViewState();
}

class _DoriSlackHubViewState extends State<DoriSlackHubView> {
  int _subTab = 0; // 0 = 허브, 1 = 스레드, 2 = HC 세션
  double _dragDx = 0.0;

  @override
  Widget build(BuildContext context) {
    final p = HerdrPalette.of(context);
    final controller = widget.controller;
    final threads = controller.doriThreads;
    final hcSessions = controller.doriHcSessions;
    final doriName = (controller.doriInfo?.label.trim().isNotEmpty == true) ? controller.doriInfo!.label.trim() : 'Direct Bot';
    final partitioned = partitionDoriThreads(
      threads,
      controller.turns,
      controller.doriInboxState,
      policy: controller.doriReplyPolicy,
      botLabel: doriName,
    );

    Widget tabPill(int idx, String label) {
      final on = _subTab == idx;
      return InkWell(
        key: Key('dori-hub-tab-$idx'),
        borderRadius: BorderRadius.circular(8),
        onTap: () => setState(() => _subTab = idx),
        child: Container(
          padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 5),
          decoration: BoxDecoration(
            color: on ? p.green.withValues(alpha: 0.18) : p.raised,
            borderRadius: BorderRadius.circular(8),
            border: Border.all(color: on ? p.green : p.border),
          ),
          child: Text(label, style: TextStyle(color: on ? p.green : p.muted, fontSize: 11.5, fontWeight: FontWeight.w700)),
        ),
      );
    }

    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Container(
          width: double.infinity,
          padding: const EdgeInsets.all(12),
          decoration: BoxDecoration(border: Border(bottom: BorderSide(color: p.border))),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Row(
                children: [
                  DoriAvatarBadge(controller: controller, size: 24, showStatusDot: true),
                  const SizedBox(width: 8),
                  Expanded(
                    child: Text(
                      '$doriName 다이렉트 허브',
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: TextStyle(color: p.fg, fontSize: 14, fontWeight: FontWeight.w800),
                    ),
                  ),
                ],
              ),
              const SizedBox(height: 8),
              SingleChildScrollView(
                scrollDirection: Axis.horizontal,
                child: Row(
                  children: [
                    tabPill(0, '허브'),
                    const SizedBox(width: 6),
                    tabPill(1, '스레드 (${partitioned.needsYou.length})'),
                    const SizedBox(width: 6),
                    tabPill(2, 'HC 세션 (${hcSessions.length})'),
                    const SizedBox(width: 6),
                    tabPill(3, '브라우저'),
                  ],
                ),
              ),
            ],
          ),
        ),
        Expanded(
          child: GestureDetector(
            behavior: HitTestBehavior.translucent,
            onHorizontalDragStart: (_) => _dragDx = 0.0,
            onHorizontalDragUpdate: (d) => _dragDx += d.delta.dx,
            onHorizontalDragCancel: () => _dragDx = 0.0,
            onHorizontalDragEnd: (d) {
              final dx = _dragDx;
              _dragDx = 0.0;
              final vx = d.primaryVelocity ?? 0.0;
              if (dx.abs() < 48 && vx.abs() < 300) return;
              final step = (dx != 0 ? dx : vx) < 0 ? 1 : -1;
              final next = (_subTab + step).clamp(0, 3);
              if (next != _subTab) {
                HapticFeedback.selectionClick();
                setState(() => _subTab = next);
              }
            },
            child: _subTab == 3
                ? BrowserInspectorPanel(controller: controller, forceGlobal: true)
                : (_subTab == 2
                ? ListView(
                    padding: const EdgeInsets.all(12),
                    children: [
                      if (hcSessions.isEmpty)
                        Padding(
                          padding: const EdgeInsets.all(16),
                          child: Text('현재 활성화된 다이렉트 HC 세션이 없습니다.', style: TextStyle(color: p.dim, fontSize: 12.5)),
                        ),
                      for (final hs in hcSessions)
                        InkWell(
                          borderRadius: BorderRadius.circular(10),
                          onTap: () {
                            controller.selectSession(hs.address);
                            widget.onCloseDrawer();
                          },
                          child: Container(
                            margin: const EdgeInsets.only(bottom: 8),
                            padding: const EdgeInsets.all(10),
                            decoration: BoxDecoration(color: p.raised, borderRadius: BorderRadius.circular(10), border: Border.all(color: p.border)),
                            child: Row(
                              children: [
                                Container(width: 8, height: 8, decoration: BoxDecoration(color: p.statusColor(hs.status), shape: BoxShape.circle)),
                                const SizedBox(width: 8),
                                Expanded(
                                  child: Column(
                                    crossAxisAlignment: CrossAxisAlignment.start,
                                    children: [
                                      Text(hs.effectiveName, maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(color: p.fg, fontSize: 12.5, fontWeight: FontWeight.w700)),
                                      Text('${hs.address} · ${hs.provider}', maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(color: p.muted, fontSize: 11)),
                                    ],
                                  ),
                                ),
                              ],
                            ),
                          ),
                        ),
                    ],
                  )
                : _subTab == 1
                    ? DoriThreadsInbox(controller: controller)
                    : ListView(
                        padding: const EdgeInsets.all(12),
                        children: [
                          MainAgentIconPickerSection(controller: controller),
                          const SizedBox(height: 10),
                          Container(
                            padding: const EdgeInsets.all(12),
                            decoration: BoxDecoration(
                              color: p.raised,
                              borderRadius: BorderRadius.circular(10),
                              border: Border.all(color: p.border),
                            ),
                            child: Column(
                              crossAxisAlignment: CrossAxisAlignment.start,
                              children: [
                                Text('$doriName 멀티 세션 허브', style: TextStyle(color: p.fg, fontSize: 13, fontWeight: FontWeight.w700)),
                                const SizedBox(height: 4),
                                Text(
                                  '외부 스레드 세션 ${threads.length}개 · 활성 HC 세션 ${hcSessions.length}개 · 스레드별 논의·슬랙 회신·전용 HC 세션 분기를 지원합니다.',
                                  style: TextStyle(color: p.muted, fontSize: 11.5),
                                ),
                              ],
                            ),
                          ),
                        ],
                      )),
          ),
        ),
      ],
    );
  }
}
