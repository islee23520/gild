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
          color: p.bg,
          border: Border(top: BorderSide(color: p.hairline)),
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
        padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 2.5),
        decoration: BoxDecoration(
          color: bg ?? Colors.transparent,
          borderRadius: BorderRadius.circular(5),
        ),
        child: Text(label, style: TextStyle(color: fg ?? p.muted, fontSize: 11, fontWeight: FontWeight.w500)),
      );
      return onTap == null ? child : InkWell(onTap: onTap, borderRadius: BorderRadius.circular(5), child: child);
    }

    return Container(
      key: const Key('unified-bottom-statusbar'),
      width: double.infinity,
      padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 5),
      decoration: BoxDecoration(
        color: p.bg,
        border: Border(top: BorderSide(color: p.hairline)),
      ),
      child: SingleChildScrollView(
        scrollDirection: Axis.horizontal,
        child: Row(
          children: [
            pill(provLabel, fg: p.dim),
            if (st != null && st.cleanModel.isNotEmpty) ...[
              const SizedBox(width: 6),
              pill(
                st.cleanModel,
                key: const Key('status-model-pill'),
                fg: p.fg,
                onTap: () => onOpenInspectorTab(InspectorTab.config),
              ),
            ],
            if (st != null && st.cycleMode.isNotEmpty) ...[
              const SizedBox(width: 6),
              pill(
                st.cycleMode,
                fg: p.dim,
                onTap: () => controller.sendKeys(const ['shift-tab']),
              ),
            ],
            const SizedBox(width: 6),
            pill(
              '⚙ 설정',
              key: const Key('status-config-pill'),
              fg: p.dim,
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
              pill('⚡ ULW', fg: p.yellow),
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
              pill(st.memText, fg: p.dim),
            ],
          ],
        ),
      ),
    );
  }
}

Widget _ctxMiniPill(HerdrPalette p, double pct, {bool compact = false}) {
  final clamped = pct.clamp(0.0, 100.0);
  final c = compact ? (clamped >= 85 ? p.red : (clamped >= 65 ? p.yellow : p.muted)) : p.ctxColor(clamped);
  final barW = compact ? 16.0 : 22.0;
  return Padding(
    key: const Key('quota-strip-ctx-pill'),
    padding: EdgeInsets.symmetric(horizontal: compact ? 3 : 5, vertical: compact ? 0 : 2),
    child: Row(
      mainAxisSize: MainAxisSize.min,
      children: [
        Text('Ctx ', style: TextStyle(color: p.dim, fontSize: compact ? 10 : 10.5, fontWeight: FontWeight.w500)),
        Text(
          '${clamped.round()}%',
          style: TextStyle(
            color: c,
            fontSize: compact ? 10 : 10.5,
            fontWeight: FontWeight.w600,
            fontFeatures: const [FontFeature.tabularFigures()],
          ),
        ),
        const SizedBox(width: 4),
        Container(
          width: barW,
          height: compact ? 3.0 : 3.5,
          decoration: BoxDecoration(color: p.hairline, borderRadius: BorderRadius.circular(2)),
          alignment: Alignment.centerLeft,
          child: Container(
            width: (barW * (clamped / 100.0)).clamp(2.0, barW),
            height: compact ? 3.0 : 3.5,
            decoration: BoxDecoration(color: c, borderRadius: BorderRadius.circular(2)),
          ),
        ),
      ],
    ),
  );
}

Widget _quotaPill(HerdrPalette p, dynamic q, {bool compact = false, VoidCallback? onTap}) {
  final pct = q.pct as int;
  final c = compact ? (pct <= 15 ? p.red : (pct <= 35 ? p.yellow : p.muted)) : p.quotaColor(pct);
  final child = Padding(
    padding: EdgeInsets.symmetric(horizontal: compact ? 3 : 5, vertical: compact ? 0 : 2),
    child: Row(
      mainAxisSize: MainAxisSize.min,
      children: [
        Text('${q.label} ', style: TextStyle(color: p.dim, fontSize: compact ? 10 : 10.5, fontWeight: FontWeight.w500)),
        Text(
          '$pct%',
          style: TextStyle(
            color: c,
            fontSize: compact ? 10 : 10.5,
            fontWeight: FontWeight.w600,
            fontFeatures: const [FontFeature.tabularFigures()],
          ),
        ),
        if ((q.reset as String).isNotEmpty) ...[
          const SizedBox(width: 3),
          Text(q.reset as String, style: TextStyle(color: p.dim, fontSize: compact ? 9.5 : 10)),
        ],
      ],
    ),
  );
  return onTap == null ? child : InkWell(onTap: onTap, borderRadius: BorderRadius.circular(4), child: child);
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
      height: 22,
      padding: const EdgeInsets.symmetric(horizontal: 12),
      alignment: Alignment.centerLeft,
      decoration: BoxDecoration(
        color: p.bg,
        border: Border(bottom: BorderSide(color: p.hairline)),
      ),
      child: SingleChildScrollView(
        scrollDirection: Axis.horizontal,
        child: Row(
          children: [
            if (hasModel) ...[
              InkWell(
                key: const Key('quota-strip-model-pill'),
                onTap: () => onOpenInspectorTab(InspectorTab.config),
                borderRadius: BorderRadius.circular(4),
                child: Padding(
                  padding: const EdgeInsets.symmetric(horizontal: 2),
                  child: Row(
                    mainAxisSize: MainAxisSize.min,
                    children: [
                      Container(
                        width: 5,
                        height: 5,
                        decoration: BoxDecoration(color: p.statusColor(session.status), shape: BoxShape.circle),
                      ),
                      const SizedBox(width: 5),
                      Text(st.compactModel, style: TextStyle(color: p.dim, fontSize: 10, fontWeight: FontWeight.w600)),
                    ],
                  ),
                ),
              ),
              const SizedBox(width: 6),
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
