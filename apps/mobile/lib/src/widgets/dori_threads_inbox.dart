import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import '../app_controller.dart';
import '../models.dart';
import '../theme.dart';

class DoriThreadsInbox extends StatefulWidget {
  const DoriThreadsInbox({super.key, required this.controller});
  final HerdrAppController controller;

  @override
  State<DoriThreadsInbox> createState() => _DoriThreadsInboxState();
}

class _DoriThreadsInboxState extends State<DoriThreadsInbox> {
  String _sortMode = 'recent'; // 'recent' | 'channel'

  @override
  Widget build(BuildContext context) {
    final p = HerdrPalette.of(context);
    final c = widget.controller;
    final threads = c.doriThreads;

    Widget sortChip(String id, String label) {
      final on = _sortMode == id;
      return InkWell(
        key: Key('dori-inbox-sort-$id'),
        borderRadius: BorderRadius.circular(6),
        onTap: () {
          HapticFeedback.selectionClick();
          setState(() => _sortMode = id);
        },
        child: Container(
          padding: const EdgeInsets.symmetric(horizontal: 9, vertical: 4),
          decoration: BoxDecoration(
            color: on ? p.accent.withValues(alpha: 0.18) : p.surface,
            borderRadius: BorderRadius.circular(6),
            border: Border.all(color: on ? p.accent : p.hairline),
          ),
          child: Text(label, style: TextStyle(color: on ? p.accent : p.muted, fontSize: 11, fontWeight: FontWeight.w700)),
        ),
      );
    }

    Widget actionChip(Key key, String label, Color color, VoidCallback onTap) => InkWell(
          key: key,
          borderRadius: BorderRadius.circular(6),
          onTap: onTap,
          child: Container(
            padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 4),
            decoration: BoxDecoration(
              color: color.withValues(alpha: 0.14),
              borderRadius: BorderRadius.circular(6),
              border: Border.all(color: color.withValues(alpha: 0.45)),
            ),
            child: Text(label, style: TextStyle(color: color, fontSize: 11, fontWeight: FontWeight.w700)),
          ),
        );

    Widget buildCard(DoriSlackThread th, int idx) {
      final count = th.externalCount + th.followupCount;
      return InkWell(
        key: Key('dori-inbox-card-$idx'),
        borderRadius: BorderRadius.circular(10),
        onTap: () => c.setDoriThreadIsolation(th.key, replyMode: c.doriReplyMode),
        child: Container(
          margin: const EdgeInsets.only(bottom: 10),
          padding: const EdgeInsets.all(12),
          decoration: BoxDecoration(
            color: p.surface,
            borderRadius: BorderRadius.circular(10),
            border: Border.all(color: p.hairline),
          ),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Row(
                children: [
                  Text('${idx + 1}.', style: TextStyle(color: p.dim, fontSize: 11, fontWeight: FontWeight.w700)),
                  const SizedBox(width: 6),
                  Text(th.source, style: TextStyle(color: p.accent, fontSize: 10.5, fontWeight: FontWeight.w700)),
                  const SizedBox(width: 6),
                  Expanded(
                    child: Text(
                      th.channelName,
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: TextStyle(color: p.muted, fontSize: 11, fontWeight: FontWeight.w600),
                    ),
                  ),
                  if (th.hasLinkedLane)
                    Container(
                      padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 2),
                      decoration: BoxDecoration(color: p.green.withValues(alpha: 0.16), borderRadius: BorderRadius.circular(5)),
                      child: Text('HC · ${th.linkedLaneKey}', style: TextStyle(color: p.green, fontSize: 10, fontWeight: FontWeight.w700)),
                    )
                  else if (count > 0)
                    Text('$count건', style: TextStyle(color: p.dim, fontSize: 10.5, fontWeight: FontWeight.w600)),
                ],
              ),
              const SizedBox(height: 6),
              Text(
                th.topic.isNotEmpty ? th.topic : th.channelName,
                maxLines: 2,
                overflow: TextOverflow.ellipsis,
                style: TextStyle(color: p.fg, fontSize: 13, fontWeight: FontWeight.w700),
              ),
              if (th.lastPreview.isNotEmpty && th.lastPreview != th.topic) ...[
                const SizedBox(height: 3),
                Text(th.lastPreview, maxLines: 2, overflow: TextOverflow.ellipsis, style: TextStyle(color: p.dim, fontSize: 11.5)),
              ],
              const SizedBox(height: 8),
              Wrap(
                spacing: 6,
                runSpacing: 6,
                children: [
                  actionChip(Key('dori-inbox-open-$idx'), '스레드 열기', p.accent, () => c.setDoriThreadIsolation(th.key, replyMode: 'discuss')),
                  actionChip(Key('dori-inbox-ext-$idx'), '슬랙 회신', p.yellow, () => c.setDoriThreadIsolation(th.key, replyMode: 'external')),
                  actionChip(Key('dori-inbox-fork-$idx'), 'HC 분기', p.green, () => c.setDoriThreadIsolation(th.key, replyMode: 'fork')),
                  if (th.linkedLaneAddress.isNotEmpty)
                    actionChip(Key('dori-inbox-lane-$idx'), '워커 열기', p.green, () => c.selectSession(th.linkedLaneAddress)),
                ],
              ),
            ],
          ),
        ),
      );
    }

    final grouped = <String, List<DoriSlackThread>>{};
    if (_sortMode == 'channel') {
      for (final th in threads) {
        final key = '${th.channelName} · ${th.source}';
        grouped.putIfAbsent(key, () => <DoriSlackThread>[]).add(th);
      }
    }

    return ListView(
      key: const Key('dori-threads-inbox'),
      padding: const EdgeInsets.fromLTRB(14, 12, 14, 24),
      children: [
        Row(
          children: [
            Expanded(
              child: Text(
                '외부 스레드 세션 (${threads.length})',
                style: TextStyle(color: p.fg, fontSize: 13.5, fontWeight: FontWeight.w800),
              ),
            ),
            sortChip('recent', '최신순'),
            const SizedBox(width: 6),
            sortChip('channel', '채널별'),
          ],
        ),
        const SizedBox(height: 12),
        if (threads.isEmpty)
          Container(
            padding: const EdgeInsets.all(16),
            decoration: BoxDecoration(color: p.surface, borderRadius: BorderRadius.circular(10), border: Border.all(color: p.hairline)),
            child: Text('정리된 외부 스레드 세션이 아직 없습니다. Slack 등 외부 채널에서 메시지가 들어오면 시간순·채널별로 자동 정리됩니다.', style: TextStyle(color: p.dim, fontSize: 12)),
          )
        else if (_sortMode == 'channel') ...[
          for (final entry in grouped.entries) ...[
            Padding(
              padding: const EdgeInsets.only(top: 4, bottom: 6),
              child: Text('${entry.key} (${entry.value.length})', style: TextStyle(color: p.muted, fontSize: 11.5, fontWeight: FontWeight.w700)),
            ),
            for (var i = 0; i < entry.value.length; i++) buildCard(entry.value[i], i),
          ],
        ] else ...[
          for (var i = 0; i < threads.length; i++) buildCard(threads[i], i),
        ],
      ],
    );
  }
}
