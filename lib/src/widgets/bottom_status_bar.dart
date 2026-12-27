import 'package:flutter/material.dart';
import '../app_controller.dart';
import '../theme.dart';
import '../ui_regions.dart';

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
          formatGenericStatusBarText(session),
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
            if (st != null && st.cleanModel.isNotEmpty) ...[
              const SizedBox(width: 6),
              pill(
                st.cleanModel,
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
              _ctxMiniPill(p, st!.ctxPct!),
            ],
            if (st != null)
              for (final q in st.visibleQuotas.take(5)) ...[
                const SizedBox(width: 6),
                _quotaPill(p, q, onTap: () => onOpenInspectorTab(InspectorTab.overview)),
              ],
            if (st != null && (st.ulwArmed || st.keywords.any((k) => k.toUpperCase().contains('ULW')))) ...[
              const SizedBox(width: 6),
              pill('⚡ ULW', fg: p.yellow, bg: p.yellow.withValues(alpha: 0.16)),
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
              pill(st.swarmSummary, fg: p.purple, onTap: () => onOpenInspectorTab(InspectorTab.dag)),
            ],
            if (st != null && st.memText.isNotEmpty) ...[
              const SizedBox(width: 6),
              pill(st.memText, fg: p.muted),
            ],
          ],
        ),
      ),
    );
  }
}

Widget _ctxMiniPill(HerdrPalette p, double pct, {bool compact = false}) {
  final clamped = pct.clamp(0.0, 100.0);
  final c = p.ctxColor(clamped);
  final barW = compact ? 18.0 : 22.0;
  return Container(
    key: const Key('quota-strip-ctx-pill'),
    padding: EdgeInsets.symmetric(horizontal: compact ? 6 : 7, vertical: compact ? 2.5 : 3),
    decoration: BoxDecoration(
      color: c.withValues(alpha: 0.15),
      borderRadius: BorderRadius.circular(6),
      border: Border.all(color: c.withValues(alpha: 0.35)),
    ),
    child: Row(
      mainAxisSize: MainAxisSize.min,
      children: [
        Text('Ctx ', style: TextStyle(color: p.muted, fontSize: compact ? 10 : 10.5, fontWeight: FontWeight.w500)),
        Text('${clamped.round()}%', style: TextStyle(color: c, fontSize: compact ? 10 : 10.5, fontWeight: FontWeight.w700)),
        const SizedBox(width: 4),
        Container(
          width: barW,
          height: 4,
          decoration: BoxDecoration(color: p.border.withValues(alpha: 0.7), borderRadius: BorderRadius.circular(2)),
          alignment: Alignment.centerLeft,
          child: Container(
            width: (barW * (clamped / 100.0)).clamp(2.0, barW),
            height: 4,
            decoration: BoxDecoration(color: c, borderRadius: BorderRadius.circular(2)),
          ),
        ),
      ],
    ),
  );
}

Widget _quotaPill(HerdrPalette p, dynamic q, {bool compact = false, VoidCallback? onTap}) {
  final c = p.quotaColor(q.pct as int);
  final child = Container(
    padding: EdgeInsets.symmetric(horizontal: compact ? 6 : 7, vertical: compact ? 2.5 : 3),
    decoration: BoxDecoration(
      color: p.raised,
      borderRadius: BorderRadius.circular(6),
      border: Border.all(color: p.border.withValues(alpha: 0.8)),
    ),
    child: Row(
      mainAxisSize: MainAxisSize.min,
      children: [
        Text('${q.label} ', style: TextStyle(color: p.muted, fontSize: compact ? 10 : 10.5, fontWeight: FontWeight.w500)),
        Text('${q.pct}%', style: TextStyle(color: c, fontSize: compact ? 10 : 10.5, fontWeight: FontWeight.w700)),
        if ((q.reset as String).isNotEmpty) ...[
          const SizedBox(width: 3),
          Text(q.reset as String, style: TextStyle(color: p.dim, fontSize: compact ? 9.5 : 10)),
        ],
      ],
    ),
  );
  return onTap == null ? child : InkWell(onTap: onTap, borderRadius: BorderRadius.circular(6), child: child);
}

class MobileQuotaStrip extends StatelessWidget {
  const MobileQuotaStrip({
    super.key,
    required this.controller,
    required this.onOpenInspectorTab,
  });

  final HerdrAppController controller;
  final ValueChanged<InspectorTab> onOpenInspectorTab;

  @override
  Widget build(BuildContext context) {
    final session = controller.activeSession;
    final st = controller.inspector;
    if (session == null || session.isDori || st == null) return const SizedBox.shrink();
    final quotas = st.visibleQuotas;
    final hasModel = st.compactModel.isNotEmpty;
    final hasCtx = st.ctxPct != null;
    if (!hasModel && !hasCtx && quotas.isEmpty) return const SizedBox.shrink();
    final p = HerdrPalette.of(context);
    return Container(
      key: const Key('mobile-quota-strip'),
      width: double.infinity,
      padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 4),
      decoration: BoxDecoration(
        color: p.chrome.withValues(alpha: 0.94),
        border: Border(bottom: BorderSide(color: p.border.withValues(alpha: 0.75))),
      ),
      child: SingleChildScrollView(
        scrollDirection: Axis.horizontal,
        child: Row(
          children: [
            if (hasModel) ...[
              InkWell(
                key: const Key('quota-strip-model-pill'),
                onTap: () => onOpenInspectorTab(InspectorTab.config),
                borderRadius: BorderRadius.circular(6),
                child: Container(
                  padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 2.5),
                  decoration: BoxDecoration(
                    color: p.raised,
                    borderRadius: BorderRadius.circular(6),
                    border: Border.all(color: p.border.withValues(alpha: 0.8)),
                  ),
                  child: Row(
                    mainAxisSize: MainAxisSize.min,
                    children: [
                      Container(
                        width: 6,
                        height: 6,
                        decoration: BoxDecoration(color: p.statusColor(session.status), shape: BoxShape.circle),
                      ),
                      const SizedBox(width: 4),
                      Text(st.compactModel, style: TextStyle(color: p.fg, fontSize: 10, fontWeight: FontWeight.w700)),
                    ],
                  ),
                ),
              ),
              const SizedBox(width: 5),
            ],
            if (hasCtx) ...[
              _ctxMiniPill(p, st.ctxPct!, compact: true),
              const SizedBox(width: 5),
            ],
            for (final q in quotas.take(5)) ...[
              _quotaPill(p, q, compact: true, onTap: () => onOpenInspectorTab(InspectorTab.overview)),
              const SizedBox(width: 5),
            ],
          ],
        ),
      ),
    );
  }
}
