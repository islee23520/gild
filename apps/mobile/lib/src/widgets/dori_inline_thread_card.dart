import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import '../app_controller.dart';
import '../dori_inbox_policy.dart';
import '../models.dart';
import '../theme.dart';
import 'markdown_view.dart';

final RegExp _kDoriPrefixRe = RegExp(
  r'^\[외부메신저 (참고|회신요청|전용세션 분기) \| ([^\]]+)\]\n([\s\S]*)$',
);
final RegExp _kSlackSuffixRe = RegExp(
  r'\n\(위 내용으로 해당 [^\n]+ 회신하고 결과를 다이렉트에도 알려줘\)\s*$',
);
final RegExp _kForkSuffixRe = RegExp(
  r'\n\(위 작업을 [^\n]+ 다이렉트에 보고해줘\)\s*$',
);

({String text, String mode}) cleanMobileInlineReplyText(ChatTurn turn) {
  final raw = turn.text;
  if (turn.role != 'user') return (text: raw, mode: '');
  final m = _kDoriPrefixRe.firstMatch(raw);
  if (m == null) return (text: raw, mode: '');
  final kind = m.group(1) ?? '';
  final body = (m.group(3) ?? '')
      .replaceFirst(_kSlackSuffixRe, '')
      .replaceFirst(_kForkSuffixRe, '')
      .trim();
  final mode = kind == '회신요청'
      ? 'external'
      : (kind == '전용세션 분기' ? 'fork' : 'discuss');
  return (text: body, mode: mode);
}

String _turnThreadKey(ChatTurn t) {
  if (t.threadKey.trim().isNotEmpty) return t.threadKey.trim();
  if (!t.external) return '';
  final src = t.source.trim();
  final ch = t.channel.trim();
  if (src.isEmpty || src == 'direct' || ch.isEmpty) return '';
  final th = t.thread.trim().isEmpty ? 'root' : t.thread.trim();
  return '$src|$ch|$th';
}

int? _parseMs(String raw) {
  final s = raw.trim();
  if (s.isEmpty) return null;
  return DateTime.tryParse(s)?.millisecondsSinceEpoch;
}

class DoriInlineThreadGroup {
  const DoriInlineThreadGroup({
    required this.threadKey,
    required this.source,
    required this.channelName,
    required this.parentText,
    required this.parentAuthor,
    required this.parentAt,
    required this.replies,
    required this.lastAt,
    this.meta,
  });

  final String threadKey, source, channelName, parentText, parentAuthor, parentAt, lastAt;
  final List<ChatTurn> replies;
  final DoriSlackThread? meta;
}

class DirectTimelineEntry {
  const DirectTimelineEntry.turn(this.turn) : inlineThread = null;
  const DirectTimelineEntry.inlineThread(this.inlineThread) : turn = null;

  final ChatTurn? turn;
  final DoriInlineThreadGroup? inlineThread;
  bool get isInlineThread => inlineThread != null;
}

class _Bucket {
  _Bucket(this.key, this.lastOrd);
  final String key;
  final List<ChatTurn> turns = [];
  int? lastMs;
  int lastOrd;
}

List<DirectTimelineEntry> buildDirectTimelineEntries(
  List<ChatTurn> turns,
  List<DoriSlackThread> threads,
) {
  final metaByKey = <String, DoriSlackThread>{for (final th in threads) th.key: th};
  final buckets = <String, _Bucket>{};
  final sortable = <({DirectTimelineEntry entry, int? ms, int ord})>[];

  for (var i = 0; i < turns.length; i++) {
    final tn = turns[i];
    final key = _turnThreadKey(tn);
    if (key.isEmpty) {
      sortable.add((entry: DirectTimelineEntry.turn(tn), ms: _parseMs(tn.at), ord: i));
      continue;
    }
    final b = buckets.putIfAbsent(key, () => _Bucket(key, i));
    b.turns.add(tn);
    final ms = _parseMs(tn.at);
    if (ms != null && (b.lastMs == null || ms >= b.lastMs!)) b.lastMs = ms;
    b.lastOrd = i;
  }

  for (final b in buckets.values) {
    final meta = metaByKey[b.key];
    final first = b.turns.first;
    final rootHint = first.threadRootText.trim();
    final firstClean = cleanMobileInlineReplyText(first).text.trim();
    final hasDistinctRoot = rootHint.isNotEmpty && rootHint != firstClean;
    final parentText = hasDistinctRoot ? rootHint : firstClean;
    final parentAuthor = hasDistinctRoot
        ? (meta?.rootAuthor.isNotEmpty == true ? meta!.rootAuthor : (first.sender.isNotEmpty ? first.sender : 'Slack'))
        : (first.role == 'agent'
            ? (first.model.isNotEmpty ? first.model : 'Direct Bot')
            : (first.sender.isNotEmpty ? first.sender : (first.external ? 'Slack' : '나')));
    final parentAt = hasDistinctRoot ? (first.threadTime.isNotEmpty ? first.threadTime : first.at) : first.at;
    final replies = hasDistinctRoot ? List<ChatTurn>.from(b.turns) : b.turns.skip(1).toList();
    final lastAt = b.turns.last.at;
    final chName = (meta?.channelName.isNotEmpty == true)
        ? meta!.channelName
        : (first.channelName.isNotEmpty ? first.channelName : first.channel);
    final source = (meta?.source.isNotEmpty == true) ? meta!.source : first.source;

    sortable.add((
      ms: b.lastMs,
      ord: b.lastOrd,
      entry: DirectTimelineEntry.inlineThread(
        DoriInlineThreadGroup(
          threadKey: b.key,
          source: source,
          channelName: chName,
          parentText: parentText,
          parentAuthor: parentAuthor,
          parentAt: parentAt,
          replies: replies,
          lastAt: lastAt,
          meta: meta,
        ),
      ),
    ));
  }

  sortable.sort((a, b) {
    if (a.ms != null && b.ms != null && a.ms != b.ms) return a.ms!.compareTo(b.ms!);
    return a.ord.compareTo(b.ord);
  });
  return sortable.map((e) => e.entry).toList();
}

String _shortHhmm(String raw) {
  final s = raw.trim();
  if (s.isEmpty) return '';
  final dt = DateTime.tryParse(s);
  if (dt == null) return s.length <= 8 ? s : '';
  final loc = dt.toLocal();
  return '${loc.hour.toString().padLeft(2, '0')}:${loc.minute.toString().padLeft(2, '0')}';
}

class DoriInlineThreadCard extends StatelessWidget {
  const DoriInlineThreadCard({
    super.key,
    required this.controller,
    required this.group,
    required this.index,
    required this.expanded,
    required this.onToggleExpanded,
    required this.onStartReply,
  });

  final HerdrAppController controller;
  final DoriInlineThreadGroup group;
  final int index;
  final bool expanded;
  final VoidCallback onToggleExpanded;
  final void Function(String mode) onStartReply;

  @override
  Widget build(BuildContext context) {
    final p = HerdrPalette.of(context);
    final c = controller;
    final meta = group.meta;
    final botName = (c.doriInfo?.label.trim().isNotEmpty == true) ? c.doriInfo!.label.trim() : 'Direct Bot';
    final isReplyLocked = c.doriInlineReplyKey == group.threadKey;
    final parentTime = _shortHhmm(group.parentAt);
    final lastTime = _shortHhmm(group.lastAt);
    final lastReply = group.replies.isNotEmpty ? group.replies.last : null;

    String previewLine(ChatTurn r) {
      final cleaned = cleanMobileInlineReplyText(r).text.replaceAll(RegExp(r'\s+'), ' ').trim();
      final who = r.role == 'agent'
          ? botName
          : (r.external ? '@${r.sender.isNotEmpty ? r.sender : 'Slack'}' : '나');
      return cleaned.isEmpty ? who : '$who: $cleaned';
    }

    Widget actionPill(Key key, String label, Color color, VoidCallback onTap, {bool active = false}) {
      return InkWell(
        key: key,
        borderRadius: BorderRadius.circular(6),
        onTap: () {
          HapticFeedback.selectionClick();
          onTap();
        },
        child: Container(
          padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 4),
          decoration: BoxDecoration(
            color: active ? color.withValues(alpha: 0.22) : p.raised,
            borderRadius: BorderRadius.circular(6),
            border: Border.all(color: active ? color : p.hairline),
          ),
          child: Text(
            label,
            style: TextStyle(color: active ? color : p.muted, fontSize: 10.5, fontWeight: FontWeight.w700),
          ),
        ),
      );
    }

    return Center(
      child: ConstrainedBox(
        constraints: const BoxConstraints(maxWidth: 800),
        child: Container(
          key: ValueKey('dori-inline-thread-$index'),
          margin: const EdgeInsets.only(bottom: 16),
          padding: const EdgeInsets.all(12),
          decoration: BoxDecoration(
            color: p.surface,
            borderRadius: BorderRadius.circular(12),
            border: Border.all(color: isReplyLocked ? p.accent : p.border),
          ),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Row(
                children: [
                  Container(
                    padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 2),
                    decoration: BoxDecoration(
                      color: p.accent.withValues(alpha: 0.16),
                      borderRadius: BorderRadius.circular(5),
                    ),
                    child: Text(group.source, style: TextStyle(color: p.accent, fontSize: 10, fontWeight: FontWeight.w700)),
                  ),
                  if (group.channelName.isNotEmpty) ...[
                    const SizedBox(width: 6),
                    Flexible(
                      child: Text(
                        group.channelName,
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                        style: TextStyle(color: p.muted, fontSize: 11, fontWeight: FontWeight.w600),
                      ),
                    ),
                  ],
                  if (group.parentAuthor.isNotEmpty) ...[
                    const SizedBox(width: 6),
                    Text(group.parentAuthor, style: TextStyle(color: p.fg, fontSize: 11, fontWeight: FontWeight.w700)),
                  ],
                  const Spacer(),
                  if (meta?.hasLinkedLane == true)
                    Container(
                      margin: const EdgeInsets.only(right: 6),
                      padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 2),
                      decoration: BoxDecoration(
                        color: p.green.withValues(alpha: 0.16),
                        borderRadius: BorderRadius.circular(5),
                      ),
                      child: Text('HC · ${meta!.linkedLaneKey}', style: TextStyle(color: p.green, fontSize: 9.5, fontWeight: FontWeight.w700)),
                    ),
                  if (parentTime.isNotEmpty)
                    Text(parentTime, style: TextStyle(color: p.dim, fontSize: 10.5)),
                ],
              ),
              if (group.parentText.isNotEmpty) ...[
                const SizedBox(height: 8),
                MarkdownBlockView(text: group.parentText),
              ],
              if (group.replies.isNotEmpty) ...[
                const SizedBox(height: 8),
                InkWell(
                  key: ValueKey('dori-inline-toggle-$index'),
                  borderRadius: BorderRadius.circular(8),
                  onTap: () {
                    HapticFeedback.selectionClick();
                    onToggleExpanded();
                  },
                  child: Container(
                    width: double.infinity,
                    padding: const EdgeInsets.symmetric(horizontal: 9, vertical: 6.5),
                    decoration: BoxDecoration(
                      color: expanded ? p.accent.withValues(alpha: 0.11) : p.quietWash,
                      borderRadius: BorderRadius.circular(8),
                      border: Border.all(color: expanded ? p.accent.withValues(alpha: 0.45) : p.hairline),
                    ),
                    child: Row(
                      children: [
                        Icon(Icons.forum_outlined, size: 13.5, color: p.accent),
                        const SizedBox(width: 6),
                        Text(
                          '댓글 ${group.replies.length}개',
                          style: TextStyle(color: p.accent, fontSize: 11.5, fontWeight: FontWeight.w700),
                        ),
                        if (!expanded && lastReply != null) ...[
                          const SizedBox(width: 8),
                          Expanded(
                            child: Text(
                              previewLine(lastReply),
                              maxLines: 1,
                              overflow: TextOverflow.ellipsis,
                              style: TextStyle(color: p.muted, fontSize: 11),
                            ),
                          ),
                        ] else
                          const Spacer(),
                        if (lastTime.isNotEmpty) ...[
                          const SizedBox(width: 6),
                          Text(lastTime, style: TextStyle(color: p.dim, fontSize: 10)),
                        ],
                        const SizedBox(width: 4),
                        Icon(
                          expanded ? Icons.keyboard_arrow_up_rounded : Icons.keyboard_arrow_down_rounded,
                          size: 16,
                          color: p.muted,
                        ),
                      ],
                    ),
                  ),
                ),
              ],
              if (expanded && group.replies.isNotEmpty) ...[
                const SizedBox(height: 8),
                Container(
                  margin: const EdgeInsets.only(left: 5),
                  padding: const EdgeInsets.only(left: 10),
                  decoration: BoxDecoration(
                    border: Border(left: BorderSide(color: p.accent.withValues(alpha: 0.45), width: 2)),
                  ),
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      for (var ri = 0; ri < group.replies.length; ri++) ...[
                        _buildChildReply(p, group.replies[ri], ri, botName),
                        if (ri + 1 < group.replies.length) const SizedBox(height: 6),
                      ],
                    ],
                  ),
                ),
              ],
              const SizedBox(height: 8),
              Wrap(
                spacing: 6,
                runSpacing: 6,
                children: [
                  actionPill(
                    ValueKey('dori-inline-reply-discuss-$index'),
                    '댓글 달기',
                    p.accent,
                    () => onStartReply('discuss'),
                    active: isReplyLocked && c.doriReplyMode == 'discuss',
                  ),
                  if (c.doriReplyPolicy != DoriReplyPolicy.readOnly)
                    actionPill(
                      ValueKey('dori-inline-reply-ext-$index'),
                      '슬랙 회신',
                      p.yellow,
                      () => onStartReply('external'),
                      active: isReplyLocked && c.doriReplyMode == 'external',
                    ),
                  actionPill(
                    ValueKey('dori-inline-reply-fork-$index'),
                    'HC 분기',
                    p.green,
                    () => onStartReply('fork'),
                    active: isReplyLocked && c.doriReplyMode == 'fork',
                  ),
                  actionPill(
                    ValueKey('dori-inline-open-full-$index'),
                    '스레드만 보기',
                    p.muted,
                    () => c.setDoriThreadIsolation(group.threadKey, replyMode: c.doriReplyMode),
                  ),
                  if (meta != null && meta.linkedLaneAddress.isNotEmpty)
                    actionPill(
                      ValueKey('dori-inline-open-lane-$index'),
                      '워커 ${meta.linkedLaneKey.isNotEmpty ? meta.linkedLaneKey : '열기'}',
                      p.green,
                      () => c.selectSession(meta.linkedLaneAddress),
                    ),
                ],
              ),
            ],
          ),
        ),
      ),
    );
  }

  Widget _buildChildReply(HerdrPalette p, ChatTurn reply, int ri, String botName) {
    final cleaned = cleanMobileInlineReplyText(reply);
    final isAgent = reply.role == 'agent';
    final isUserDirect = !isAgent && !reply.external;
    final who = isAgent
        ? botName
        : (isUserDirect ? '나' : '@${reply.sender.isNotEmpty ? reply.sender : 'Slack'}');
    final modeTag = cleaned.mode == 'external'
        ? '슬랙 회신'
        : (cleaned.mode == 'fork' ? 'HC 분기' : (cleaned.mode == 'discuss' ? '논의' : ''));
    final hhmm = _shortHhmm(reply.at);
    return Container(
      key: ValueKey('dori-inline-reply-$index-$ri'),
      width: double.infinity,
      padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 7),
      decoration: BoxDecoration(
        color: isUserDirect ? p.accent.withValues(alpha: 0.08) : p.quietWash,
        borderRadius: BorderRadius.circular(8),
        border: Border.all(color: isUserDirect ? p.accent.withValues(alpha: 0.35) : p.hairline),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              Text(
                who,
                style: TextStyle(
                  color: isAgent ? p.accent : (isUserDirect ? p.fg : p.muted),
                  fontSize: 11,
                  fontWeight: FontWeight.w700,
                ),
              ),
              if (modeTag.isNotEmpty) ...[
                const SizedBox(width: 6),
                Container(
                  padding: const EdgeInsets.symmetric(horizontal: 5, vertical: 1),
                  decoration: BoxDecoration(
                    color: (cleaned.mode == 'external' ? p.yellow : p.accent).withValues(alpha: 0.16),
                    borderRadius: BorderRadius.circular(4),
                  ),
                  child: Text(
                    modeTag,
                    style: TextStyle(
                      color: cleaned.mode == 'external' ? p.yellow : p.accent,
                      fontSize: 9.5,
                      fontWeight: FontWeight.w700,
                    ),
                  ),
                ),
              ],
              const Spacer(),
              if (hhmm.isNotEmpty) Text(hhmm, style: TextStyle(color: p.dim, fontSize: 10)),
            ],
          ),
          if (cleaned.text.isNotEmpty) ...[
            const SizedBox(height: 4),
            MarkdownBlockView(text: cleaned.text),
          ],
        ],
      ),
    );
  }
}
