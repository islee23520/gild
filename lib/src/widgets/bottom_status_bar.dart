import 'package:flutter/material.dart';
import '../app_controller.dart';
import '../theme.dart';

class UnifiedBottomStatusBar extends StatelessWidget {
  const UnifiedBottomStatusBar({
    super.key,
    required this.controller,
    required this.onOpenInspectorTab,
  });

  final HerdrAppController controller;
  final ValueChanged<InspectorTab> onOpenInspectorTab;

  @override
  Widget build(BuildContext context) {
    final p = HerdrPalette.of(context);
    final session = controller.activeSession;
    if (session == null || session.isDori) return const SizedBox.shrink();

    final st = controller.inspector;
    if (st == null && !session.isAgent) {
      return Container(
        width: double.infinity,
        padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 6),
        decoration: BoxDecoration(
          color: p.chrome,
          border: Border(top: BorderSide(color: p.border)),
        ),
        child: Text(
          '${session.name} · ${session.address} · ${session.workspace}',
          maxLines: 1,
          overflow: TextOverflow.ellipsis,
          style: TextStyle(color: p.dim, fontSize: 11, fontFamily: 'monospace'),
        ),
      );
    }

    final provLabel = switch (st?.provider ?? session.provider) {
      'agy' => 'AGY native',
      'codex' => 'Codex',
      'omo' => 'OmO',
      _ => session.provider.toUpperCase(),
    };

    Widget pill(String label, {Color? fg, Color? bg, VoidCallback? onTap, Key? key}) {
      final child = Container(
        key: key,
        padding: const EdgeInsets.symmetric(horizontal: 7, vertical: 3),
        decoration: BoxDecoration(
          color: bg ?? p.raised,
          borderRadius: BorderRadius.circular(5),
          border: Border.all(color: p.border.withValues(alpha: 0.8)),
        ),
        child: Text(label, style: TextStyle(color: fg ?? p.fg, fontSize: 11, fontWeight: FontWeight.w600)),
      );
      return onTap == null ? child : InkWell(onTap: onTap, borderRadius: BorderRadius.circular(5), child: child);
    }

    return Container(
      key: const Key('unified-bottom-statusbar'),
      width: double.infinity,
      padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 6),
      decoration: BoxDecoration(
        color: p.chrome,
        border: Border(top: BorderSide(color: p.border)),
      ),
      child: SingleChildScrollView(
        scrollDirection: Axis.horizontal,
        child: Row(
          children: [
            pill(provLabel, fg: p.accent, bg: p.accent.withValues(alpha: 0.14)),
            if (st != null && st.model.isNotEmpty) ...[
              const SizedBox(width: 6),
              pill(
                st.model,
                key: const Key('status-model-pill'),
                onTap: () => onOpenInspectorTab(InspectorTab.config),
              ),
            ],
            if (st != null && st.cycleMode.isNotEmpty) ...[
              const SizedBox(width: 6),
              pill(
                st.cycleMode,
                fg: p.muted,
                onTap: () => controller.sendKeys(const ['shift-tab']),
              ),
            ],
            const SizedBox(width: 6),
            pill(
              '⚙ 설정',
              key: const Key('status-config-pill'),
              fg: p.accent,
              onTap: () => onOpenInspectorTab(InspectorTab.config),
            ),
            if (st?.ctxPct != null) ...[
              const SizedBox(width: 6),
              pill(
                'Ctx ${st!.ctxPct!.toStringAsFixed(1)}%',
                fg: p.ctxColor(st.ctxPct!),
                bg: p.ctxColor(st.ctxPct!).withValues(alpha: 0.15),
              ),
            ],
            if (st != null)
              for (final q in st.quotas.take(4)) ...[
                const SizedBox(width: 6),
                pill(
                  '${q.label} ${q.pct}%${q.reset.isNotEmpty ? ' ${q.reset}' : ''}',
                  fg: p.quotaColor(q.pct),
                ),
              ],
            if (st != null && (st.ulwArmed || st.keywords.any((k) => k.toUpperCase().contains('ULW')))) ...[
              const SizedBox(width: 6),
              pill('⚡ ULW', fg: p.yellow, bg: p.yellow.withValues(alpha: 0.16)),
            ],
            if (st != null && st.goalText.isNotEmpty) ...[
              const SizedBox(width: 6),
              pill(st.goalText, fg: p.accent, onTap: () => onOpenInspectorTab(InspectorTab.todos)),
            ],
            if (st != null && st.planText.isNotEmpty) ...[
              const SizedBox(width: 6),
              pill(st.planText, fg: p.muted, onTap: () => onOpenInspectorTab(InspectorTab.todos)),
            ],
            if (controller.dagState.activeCount > 0) ...[
              const SizedBox(width: 6),
              pill(
                'dag ${controller.dagState.activeCount}',
                key: const Key('status-dag-pill'),
                fg: p.accent,
                onTap: () => onOpenInspectorTab(InspectorTab.dag),
              ),
            ],
            if (st != null && st.swarmSummary.isNotEmpty) ...[
              const SizedBox(width: 6),
              pill(st.swarmSummary, fg: p.purple, onTap: () => onOpenInspectorTab(InspectorTab.swarm)),
            ],
            if (st != null && st.memText.isNotEmpty) ...[
              const SizedBox(width: 6),
              pill(st.memText, fg: p.muted),
            ],
            if (st != null && st.activeTodoPreview.isNotEmpty) ...[
              const SizedBox(width: 8),
              Text(
                '▸ ${st.activeTodoPreview}',
                style: TextStyle(color: p.muted, fontSize: 11.5),
              ),
            ],
          ],
        ),
      ),
    );
  }
}
