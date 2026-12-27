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
      return Padding(
        padding: const EdgeInsets.only(bottom: 6),
        child: ClipRRect(
          borderRadius: BorderRadius.circular(8),
          child: Container(
            padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 6),
            decoration: BoxDecoration(
              color: p.surface,
              border: Border(left: BorderSide(color: p.yellow, width: 2)),
            ),
            child: Row(
              children: [
                Expanded(
                  child: Text(
                    '${controller.doriReplyExternal ? '↗ Slack 스레드 직접 회신' : '💬 스레드 기반 내부 대화'} · ${lockedThread!.channelName}',
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: TextStyle(color: p.fg, fontSize: 12, fontWeight: FontWeight.w600),
                  ),
                ),
                TextButton(
                  style: TextButton.styleFrom(
                    foregroundColor: p.muted,
                    padding: const EdgeInsets.symmetric(horizontal: 8),
                    minimumSize: const Size(0, 28),
                    tapTargetSize: MaterialTapTargetSize.shrinkWrap,
                  ),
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
                  icon: Icon(Icons.close, size: 15, color: p.dim),
                  onPressed: () => controller.setDoriThreadIsolation(null),
                ),
              ],
            ),
          ),
        ),
      );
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
