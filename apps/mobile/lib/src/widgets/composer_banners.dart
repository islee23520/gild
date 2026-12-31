import 'package:flutter/material.dart';
import '../app_controller.dart';
import '../dori_inbox_policy.dart';
import '../models.dart';
import '../theme.dart';
import '../ui_regions.dart';
import 'dori_avatar_badge.dart';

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
      final mode = controller.doriReplyMode;
      final modeLabel = mode == 'external'
          ? '↗ Slack 스레드 직접 회신'
          : (mode == 'fork' ? '⚡ 전용 HC 세션 분기' : '💬 스레드 기반 내부 논의');
      final accent = mode == 'external' ? p.yellow : (mode == 'fork' ? p.green : p.accent);
      Widget modeChip(String id, String label, Color color) {
        final on = mode == id;
        return InkWell(
          key: Key('dori-banner-mode-$id'),
          borderRadius: BorderRadius.circular(6),
          onTap: () => controller.doriThreadKey != null
              ? controller.setDoriThreadIsolation(lockedThread!.key, replyMode: id)
              : controller.setDoriInlineReply(lockedThread!.key, replyMode: id),
          child: Container(
            padding: const EdgeInsets.symmetric(horizontal: 7, vertical: 3),
            decoration: BoxDecoration(
              color: on ? color.withValues(alpha: 0.2) : p.raised,
              borderRadius: BorderRadius.circular(6),
              border: Border.all(color: on ? color : p.border),
            ),
            child: Text(label, style: TextStyle(color: on ? color : p.muted, fontSize: 10.5, fontWeight: FontWeight.w700)),
          ),
        );
      }

      return Padding(
        padding: const EdgeInsets.only(bottom: 6),
        child: ClipRRect(
          borderRadius: BorderRadius.circular(8),
          child: Container(
            padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 6),
            decoration: BoxDecoration(
              color: p.surface,
              border: Border(left: BorderSide(color: accent, width: 2)),
            ),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              mainAxisSize: MainAxisSize.min,
              children: [
                Row(
                  children: [
                    Expanded(
                      child: Text(
                        '$modeLabel · ${lockedThread!.channelName}',
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                        style: TextStyle(color: p.fg, fontSize: 11.5, fontWeight: FontWeight.w600),
                      ),
                    ),
                    IconButton(
                      visualDensity: VisualDensity.compact,
                      constraints: const BoxConstraints(minWidth: 24, minHeight: 24),
                      padding: EdgeInsets.zero,
                      icon: Icon(Icons.close, size: 15, color: p.dim),
                      onPressed: () => controller.doriThreadKey != null
                          ? controller.setDoriThreadIsolation(null)
                          : controller.setDoriInlineReply(null),
                    ),
                  ],
                ),
                const SizedBox(height: 5),
                Wrap(
                  spacing: 5,
                  runSpacing: 4,
                  children: [
                    modeChip('discuss', '논의', p.accent),
                    if (controller.doriReplyPolicy != DoriReplyPolicy.readOnly)
                      modeChip('external', '슬랙 회신', p.yellow),
                    modeChip('fork', 'HC 분기', p.green),
                    if (lockedThread!.linkedLaneAddress.isNotEmpty)
                      InkWell(
                        key: const Key('dori-banner-open-lane'),
                        borderRadius: BorderRadius.circular(6),
                        onTap: () => controller.selectSession(lockedThread!.linkedLaneAddress),
                        child: Container(
                          padding: const EdgeInsets.symmetric(horizontal: 7, vertical: 3),
                          decoration: BoxDecoration(
                            color: p.green.withValues(alpha: 0.14),
                            borderRadius: BorderRadius.circular(6),
                            border: Border.all(color: p.green.withValues(alpha: 0.5)),
                          ),
                          child: Text(
                            '워커 ${lockedThread!.linkedLaneKey.isNotEmpty ? lockedThread!.linkedLaneKey : '열기'}',
                            style: TextStyle(color: p.green, fontSize: 10.5, fontWeight: FontWeight.w700),
                          ),
                        ),
                      ),
                  ],
                ),
              ],
            ),
          ),
        ),
      );
    }

    if (session != null && !session!.isDori) {
      final speakerId = controller.activeGuestSpeakerFor(session!.address);
      if (speakerId.isNotEmpty) {
        final guests = controller.guestsFor(session!.address);
        final isAll = speakerId == '__all__';
        final g = isAll ? null : guests.where((x) => x.id == speakerId).firstOrNull;
        if (isAll || g != null) {
          final color = isAll ? p.yellow : (g!.isDori ? p.green : p.accent);
          final label = isAll
              ? '전체 1회 동시 발언 (메인 + 초대 화자 ${guests.length}명) · 전송 후 메인 복귀'
              : '${g!.label}에게 1회 전달 · 전송 후 자동으로 메인 터미널로 복귀';
          return Padding(
            key: const Key('composer-guest-banner'),
            padding: const EdgeInsets.only(bottom: 6),
            child: ClipRRect(
              borderRadius: BorderRadius.circular(8),
              child: Container(
                padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 6),
                decoration: BoxDecoration(
                  color: color.withValues(alpha: 0.12),
                  border: Border(left: BorderSide(color: color, width: 2.5)),
                ),
                child: Row(
                  children: [
                    Icon(Icons.forum_outlined, size: 13, color: color),
                    const SizedBox(width: 6),
                    Expanded(
                      child: Text(
                        label,
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                        style: TextStyle(color: color, fontSize: 11, fontWeight: FontWeight.w700),
                      ),
                    ),
                    InkWell(
                      key: const Key('composer-guest-reset'),
                      borderRadius: BorderRadius.circular(5),
                      onTap: () => controller.setActiveGuestSpeaker(session!.address, ''),
                      child: Padding(
                        padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 2),
                        child: Text('메인으로', style: TextStyle(color: p.muted, fontSize: 10.5, fontWeight: FontWeight.w700)),
                      ),
                    ),
                  ],
                ),
              ),
            ),
          );
        }
      }
    }

    if (!shouldShowComposerTargetBar(session: session)) {
      return const SizedBox.shrink();
    }

    return Padding(
      key: const Key('composer-target-bar'),
      padding: const EdgeInsets.only(bottom: 6),
      child: ClipRRect(
        borderRadius: BorderRadius.circular(7),
        child: Container(
          padding: const EdgeInsets.symmetric(horizontal: 9, vertical: 5),
          decoration: BoxDecoration(
            color: p.surface,
            border: Border(left: BorderSide(color: p.yellow, width: 2)),
          ),
          child: Row(
            children: [
              Text('To', style: TextStyle(color: p.dim, fontSize: 11, fontWeight: FontWeight.w600)),
              const SizedBox(width: 6),
              if (session?.isDori == true) ...[
                DoriAvatarBadge(controller: controller, size: 16),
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
        ),
      ),
    );
  }
}

class ComposerReviewCommentsBanner extends StatelessWidget {
  const ComposerReviewCommentsBanner({
    super.key,
    required this.controller,
    this.compact = false,
  });

  final HerdrAppController controller;
  final bool compact;

  @override
  Widget build(BuildContext context) {
    return ListenableBuilder(
      listenable: controller.channels.composer,
      builder: (context, _) {
        final comments = controller.currentReviewComments;
        if (comments.isEmpty) return const SizedBox.shrink();
        final p = HerdrPalette.of(context);
        final first = comments.first;
        return Padding(
          key: const Key('composer-review-comments-banner'),
          padding: EdgeInsets.only(bottom: compact ? 4 : 6),
          child: ClipRRect(
            borderRadius: BorderRadius.circular(8),
            child: Container(
              padding: EdgeInsets.symmetric(horizontal: compact ? 8 : 10, vertical: compact ? 5 : 7),
              decoration: BoxDecoration(
                color: p.accent.withValues(alpha: 0.10),
                border: Border(left: BorderSide(color: p.accent, width: 2.5)),
              ),
              child: Row(
                children: [
                  Icon(Icons.rate_review_outlined, size: 13, color: p.accent),
                  const SizedBox(width: 6),
                  Expanded(
                    child: Text(
                      '${comments.length} Comments · 메시지 또는 Proceed 시 첨부',
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: TextStyle(color: p.fg, fontSize: 11, fontWeight: FontWeight.w700),
                    ),
                  ),
                  const SizedBox(width: 6),
                  InkWell(
                    key: const Key('composer-review-proceed'),
                    borderRadius: BorderRadius.circular(6),
                    onTap: () => controller.submitArtifactReview(
                      action: 'approve',
                      artifactName: first.artifactName,
                      artifactPath: first.artifactPath,
                    ),
                    child: Container(
                      padding: const EdgeInsets.symmetric(horizontal: 7, vertical: 3),
                      decoration: BoxDecoration(color: p.accent, borderRadius: BorderRadius.circular(6)),
                      child: const Text('Proceed', style: TextStyle(color: Colors.white, fontSize: 10.5, fontWeight: FontWeight.w700)),
                    ),
                  ),
                  const SizedBox(width: 4),
                  InkWell(
                    key: const Key('composer-review-clear'),
                    borderRadius: BorderRadius.circular(12),
                    onTap: () => controller.clearReviewComments(),
                    child: Padding(
                      padding: const EdgeInsets.all(4),
                      child: Icon(Icons.close_rounded, size: 15, color: p.dim),
                    ),
                  ),
                ],
              ),
            ),
          ),
        );
      },
    );
  }
}

class ComposerQuoteBanner extends StatelessWidget {
  const ComposerQuoteBanner({
    super.key,
    required this.controller,
    this.compact = false,
  });

  final HerdrAppController controller;
  final bool compact;

  @override
  Widget build(BuildContext context) {
    return ListenableBuilder(
      listenable: controller.channels.composer,
      builder: (context, _) {
        final quote = controller.currentQuote;
        if (quote == null) return const SizedBox.shrink();
        final p = HerdrPalette.of(context);
        return Padding(
          key: const Key('composer-quote-banner'),
          padding: EdgeInsets.only(bottom: compact ? 4 : 6),
          child: ClipRRect(
            borderRadius: BorderRadius.circular(8),
            child: Container(
              padding: EdgeInsets.symmetric(horizontal: compact ? 8 : 10, vertical: compact ? 5 : 7),
              decoration: BoxDecoration(
                color: p.surface,
                border: Border(left: BorderSide(color: p.accent, width: 2)),
              ),
              child: Row(
                children: [
                  Expanded(
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      mainAxisSize: MainAxisSize.min,
                      children: [
                        Row(
                          children: [
                            Icon(Icons.reply_rounded, size: 12, color: p.muted),
                            const SizedBox(width: 4),
                            Flexible(
                              child: Text(
                                '${quote.sender}에게 인용 답장',
                                maxLines: 1,
                                overflow: TextOverflow.ellipsis,
                                style: TextStyle(color: p.fg, fontSize: 11, fontWeight: FontWeight.w600),
                              ),
                            ),
                            if (!compact && quote.role.isNotEmpty && quote.role != quote.sender) ...[
                              const SizedBox(width: 4),
                              Flexible(
                                child: Text(
                                  '· ${quote.role}',
                                  maxLines: 1,
                                  overflow: TextOverflow.ellipsis,
                                  style: TextStyle(color: p.dim, fontSize: 10.5),
                                ),
                              ),
                            ],
                          ],
                        ),
                        const SizedBox(height: 1),
                        Text(
                          quote.preview,
                          maxLines: 1,
                          overflow: TextOverflow.ellipsis,
                          style: TextStyle(color: p.dim, fontSize: compact ? 11 : 11.5),
                        ),
                      ],
                    ),
                  ),
                  const SizedBox(width: 4),
                  InkWell(
                    key: const Key('composer-quote-clear'),
                    borderRadius: BorderRadius.circular(12),
                    onTap: () => controller.clearQuoteReply(),
                    child: Padding(
                      padding: const EdgeInsets.all(4),
                      child: Icon(Icons.close_rounded, size: 15, color: p.dim),
                    ),
                  ),
                ],
              ),
            ),
          ),
        );
      },
    );
  }
}
