import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import '../app_controller.dart';
import '../dori_inbox_policy.dart';
import '../theme.dart';

class DoriThreadsInbox extends StatefulWidget {
  const DoriThreadsInbox({super.key, required this.controller});
  final HerdrAppController controller;

  @override
  State<DoriThreadsInbox> createState() => _DoriThreadsInboxState();
}

class _DoriThreadsInboxState extends State<DoriThreadsInbox> {
  String _sortMode = 'recent'; // 'recent' | 'channel'
  DoriThreadBucket _bucket = DoriThreadBucket.needsYou;

  @override
  Widget build(BuildContext context) {
    final p = HerdrPalette.of(context);
    final c = widget.controller;
    final policy = c.doriReplyPolicy;
    final botLabel = (c.doriInfo?.label.trim().isNotEmpty == true) ? c.doriInfo!.label.trim() : 'Direct Bot';
    final partitioned = partitionDoriThreads(
      c.doriThreads,
      c.turns,
      c.doriInboxState,
      policy: policy,
      botLabel: botLabel,
    );
    final items = _bucket == DoriThreadBucket.done ? partitioned.done : partitioned.needsYou;

    Widget chip(Key key, String label, bool on, Color accent, VoidCallback onTap) => InkWell(
          key: key,
          borderRadius: BorderRadius.circular(6),
          onTap: () {
            HapticFeedback.selectionClick();
            onTap();
          },
          child: Container(
            padding: const EdgeInsets.symmetric(horizontal: 9, vertical: 4),
            decoration: BoxDecoration(
              color: on ? accent.withValues(alpha: 0.18) : p.surface,
              borderRadius: BorderRadius.circular(6),
              border: Border.all(color: on ? accent : p.hairline),
            ),
            child: Text(label, style: TextStyle(color: on ? accent : p.muted, fontSize: 11, fontWeight: FontWeight.w700)),
          ),
        );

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

    Widget buildCard(DoriTriagedThread item, int idx) {
      final th = item.thread;
      final tr = item.triage;
      final count = th.externalCount + th.followupCount;
      final isDone = tr.bucket == DoriThreadBucket.done;
      final hasDraft = !isDone && tr.needsDraft && tr.draftText.isNotEmpty;
      final readOnly = policy == DoriReplyPolicy.readOnly;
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
                  else if (isDone)
                    Container(
                      padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 2),
                      decoration: BoxDecoration(color: p.green.withValues(alpha: 0.14), borderRadius: BorderRadius.circular(5)),
                      child: Text('처리됨', style: TextStyle(color: p.green, fontSize: 10, fontWeight: FontWeight.w700)),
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
              if (hasDraft) ...[
                const SizedBox(height: 8),
                Container(
                  width: double.infinity,
                  padding: const EdgeInsets.all(9),
                  decoration: BoxDecoration(
                    color: p.raised,
                    borderRadius: BorderRadius.circular(8),
                    border: Border.all(color: p.accent.withValues(alpha: 0.4)),
                  ),
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text('제안 초안 (공식 봇 회신 · 1클릭 승인)', style: TextStyle(color: p.accent, fontSize: 10, fontWeight: FontWeight.w700)),
                      const SizedBox(height: 4),
                      Text(tr.draftText, style: TextStyle(color: p.fg, fontSize: 11.5, height: 1.35)),
                      const SizedBox(height: 7),
                      Wrap(
                        spacing: 6,
                        runSpacing: 6,
                        children: [
                          actionChip(Key('dori-inbox-approve-$idx'), '초안 전송', p.accent, () => c.sendOneClickDoriDraft(th, tr.draftText)),
                          actionChip(Key('dori-inbox-edit-$idx'), '수정 후 전송', p.yellow, () => c.editDoriDraftInComposer(th, tr.draftText)),
                          actionChip(Key('dori-inbox-done-$idx'), '완료·무시', p.muted, () => c.markDoriThreadDone(th)),
                        ],
                      ),
                    ],
                  ),
                ),
              ],
              const SizedBox(height: 8),
              Wrap(
                spacing: 6,
                runSpacing: 6,
                children: [
                  actionChip(Key('dori-inbox-open-$idx'), '스레드 열기', p.accent, () => c.setDoriThreadIsolation(th.key, replyMode: 'discuss')),
                  if (!readOnly)
                    actionChip(Key('dori-inbox-ext-$idx'), '슬랙 회신', p.yellow, () => c.setDoriThreadIsolation(th.key, replyMode: 'external')),
                  actionChip(Key('dori-inbox-fork-$idx'), 'HC 분기', p.green, () => c.setDoriThreadIsolation(th.key, replyMode: 'fork')),
                  if (!isDone && !hasDraft)
                    actionChip(Key('dori-inbox-done-$idx'), '완료', p.muted, () => c.markDoriThreadDone(th)),
                  if (isDone)
                    actionChip(Key('dori-inbox-reopen-$idx'), '다시 열기', p.accent, () => c.reopenDoriThread(th.key)),
                  if (th.linkedLaneAddress.isNotEmpty)
                    actionChip(Key('dori-inbox-lane-$idx'), '워커 열기', p.green, () => c.selectSession(th.linkedLaneAddress)),
                ],
              ),
            ],
          ),
        ),
      );
    }

    final grouped = <String, List<DoriTriagedThread>>{};
    if (_sortMode == 'channel') {
      for (final item in items) {
        final key = '${item.thread.channelName} · ${item.thread.source}';
        grouped.putIfAbsent(key, () => <DoriTriagedThread>[]).add(item);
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
                '외부 스레드 인박스 (${partitioned.needsYou.length})',
                style: TextStyle(color: p.fg, fontSize: 13.5, fontWeight: FontWeight.w800),
              ),
            ),
            chip(const Key('dori-inbox-sort-recent'), '최신순', _sortMode == 'recent', p.accent, () => setState(() => _sortMode = 'recent')),
            const SizedBox(width: 6),
            chip(const Key('dori-inbox-sort-channel'), '채널별', _sortMode == 'channel', p.accent, () => setState(() => _sortMode = 'channel')),
          ],
        ),
        const SizedBox(height: 8),
        Wrap(
          spacing: 6,
          runSpacing: 6,
          children: [
            for (final pol in DoriReplyPolicy.values)
              chip(
                Key('dori-policy-${pol.name}'),
                doriReplyPolicyLabel(pol),
                policy == pol,
                p.accent,
                () => c.setDoriReplyPolicy(pol),
              ),
          ],
        ),
        const SizedBox(height: 8),
        Row(
          children: [
            chip(
              const Key('dori-bucket-needs-you'),
              '확인 필요 (${partitioned.needsYou.length})',
              _bucket == DoriThreadBucket.needsYou,
              p.yellow,
              () => setState(() => _bucket = DoriThreadBucket.needsYou),
            ),
            const SizedBox(width: 6),
            chip(
              const Key('dori-bucket-done'),
              '처리됨 (${partitioned.done.length})',
              _bucket == DoriThreadBucket.done,
              p.green,
              () => setState(() => _bucket = DoriThreadBucket.done),
            ),
            const Spacer(),
            if (partitioned.done.isNotEmpty)
              chip(
                const Key('dori-clear-done-btn'),
                '처리 완료 비우기',
                false,
                p.muted,
                () => c.clearDoneDoriThreads(partitioned.done.map((e) => e.thread)),
              ),
          ],
        ),
        const SizedBox(height: 12),
        if (items.isEmpty)
          Container(
            padding: const EdgeInsets.all(16),
            decoration: BoxDecoration(color: p.surface, borderRadius: BorderRadius.circular(10), border: Border.all(color: p.hairline)),
            child: Text(
              _bucket == DoriThreadBucket.done
                  ? '처리 완료된 스레드가 비어 있습니다.'
                  : '확인이 필요한 스레드가 없습니다 (Inbox Zero). 공식 봇 응답 완료·회신 완료 스레드는 자동으로 처리됨으로 분류됩니다.',
              style: TextStyle(color: p.dim, fontSize: 12),
            ),
          )
        else if (_sortMode == 'channel') ...() {
          var globalIdx = 0;
          return [
            for (final entry in grouped.entries) ...[
              Padding(
                padding: const EdgeInsets.only(top: 4, bottom: 6),
                child: Text('${entry.key} (${entry.value.length})', style: TextStyle(color: p.muted, fontSize: 11.5, fontWeight: FontWeight.w700)),
              ),
              for (final item in entry.value) buildCard(item, globalIdx++),
            ],
          ];
        }() else ...[
          for (var i = 0; i < items.length; i++) buildCard(items[i], i),
        ],
      ],
    );
  }
}
