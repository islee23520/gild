import 'package:flutter/material.dart';
import '../app_controller.dart';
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
        return Container(
          key: const Key('composer-quote-banner'),
          margin: EdgeInsets.only(bottom: compact ? 4 : 6),
          padding: EdgeInsets.symmetric(horizontal: compact ? 8 : 10, vertical: compact ? 4 : 6),
          decoration: BoxDecoration(
            color: p.accent.withValues(alpha: 0.11),
            borderRadius: BorderRadius.circular(10),
            border: Border.all(color: p.accent.withValues(alpha: 0.45)),
          ),
          child: Row(
            children: [
              Container(
                width: 3,
                height: compact ? 22 : 28,
                decoration: BoxDecoration(color: p.accent, borderRadius: BorderRadius.circular(2)),
              ),
              const SizedBox(width: 8),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    Row(
                      children: [
                        Icon(Icons.reply_rounded, size: 12, color: p.accent),
                        const SizedBox(width: 4),
                        Flexible(
                          child: Text(
                            '${quote.sender}에게 인용 답장',
                            maxLines: 1,
                            overflow: TextOverflow.ellipsis,
                            style: TextStyle(color: p.accent, fontSize: 11, fontWeight: FontWeight.w700),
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
                      style: TextStyle(color: p.muted, fontSize: compact ? 11 : 11.5),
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
                  child: Icon(Icons.close_rounded, size: 16, color: p.muted),
                ),
              ),
            ],
          ),
        );
      },
    );
  }
}
