import 'package:flutter/material.dart';
import '../theme.dart';
import 'machines_status_page.dart' show formatTrafficBytes;

class MachineMetricsBlock extends StatelessWidget {
  const MachineMetricsBlock({
    super.key,
    required this.metrics,
    this.compact = false,
  });

  final Map<String, dynamic> metrics;
  final bool compact;

  Color _gaugeColor(HerdrPalette p, double pct) {
    if (pct >= 85) return p.red;
    if (pct >= 70) return p.yellow;
    return p.accent;
  }

  Color _healthColor(HerdrPalette p, int score) {
    if (score >= 80) return p.green;
    if (score >= 60) return p.yellow;
    return p.red;
  }

  @override
  Widget build(BuildContext context) {
    final p = HerdrPalette.of(context);
    final source = '${metrics['source'] ?? 'native'}';
    final isMo = source == 'mo';
    final score = (metrics['healthScore'] as num?)?.round() ?? 0;
    final healthMsg = '${metrics['healthMsg'] ?? ''}'.split(':').first.trim();
    final cpuPct = ((metrics['cpuPct'] as num?)?.toDouble() ?? 0).clamp(0.0, 100.0);
    final memPct = ((metrics['memPct'] as num?)?.toDouble() ?? 0).clamp(0.0, 100.0);
    final diskPct = ((metrics['diskPct'] as num?)?.toDouble() ?? 0).clamp(0.0, 100.0);
    final cores = (metrics['cores'] as num?)?.toInt() ?? 0;
    final memUsed = (metrics['memUsed'] as num?) ?? 0;
    final memTotal = (metrics['memTotal'] as num?) ?? 0;
    final swapUsed = (metrics['swapUsed'] as num?) ?? 0;
    final diskUsed = (metrics['diskUsed'] as num?) ?? 0;
    final diskTotal = (metrics['diskTotal'] as num?) ?? 0;
    final uptime = '${metrics['uptime'] ?? ''}'.trim();
    final osLabel = '${metrics['os'] ?? ''}'.trim();
    final loadRaw = metrics['load'] is List ? (metrics['load'] as List) : const [];
    final loadStr = loadRaw.length >= 3
        ? 'load ${loadRaw.take(3).map((e) => ((e as num?)?.toDouble() ?? 0).toStringAsFixed(1)).join(' ')}'
        : '';
    final netRx = (metrics['netRxMbs'] as num?)?.toDouble() ?? 0.0;
    final netTx = (metrics['netTxMbs'] as num?)?.toDouble() ?? 0.0;
    final batPct = (metrics['batteryPct'] as num?)?.toDouble();
    final batChg = metrics['batteryCharging'] == true;
    final procs = (metrics['topProcs'] is List ? metrics['topProcs'] as List : const [])
        .whereType<Map>()
        .map((e) => Map<String, dynamic>.from(e))
        .take(compact ? 2 : 3)
        .toList();

    final metaBits = <String>[
      if (uptime.isNotEmpty) '가동 $uptime',
      if (loadStr.isNotEmpty) loadStr,
      if (swapUsed > 0) 'swap ${formatTrafficBytes(swapUsed)}',
      if (netRx > 0 || netTx > 0) '↓${netRx.toStringAsFixed(2)} ↑${netTx.toStringAsFixed(2)} MB/s',
      if (batPct != null) '배터리 ${batPct.round()}%${batChg ? '⚡' : ''}',
    ];

    final hColor = _healthColor(p, score);
    return Container(
      key: const Key('machine-metrics-block'),
      width: double.infinity,
      padding: EdgeInsets.all(compact ? 9 : 10),
      decoration: BoxDecoration(
        color: p.bg,
        borderRadius: BorderRadius.circular(10),
        border: Border.all(color: p.border),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              Container(
                padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 2),
                decoration: BoxDecoration(
                  color: (isMo ? p.accent : p.muted).withValues(alpha: 0.14),
                  borderRadius: BorderRadius.circular(5),
                ),
                child: Text(
                  isMo ? 'mo status' : 'system',
                  style: TextStyle(color: isMo ? p.accent : p.muted, fontSize: 10, fontWeight: FontWeight.w700),
                ),
              ),
              if (score > 0) ...[
                const SizedBox(width: 6),
                Container(
                  padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 2),
                  decoration: BoxDecoration(
                    color: hColor.withValues(alpha: 0.14),
                    borderRadius: BorderRadius.circular(999),
                  ),
                  child: Text(
                    healthMsg.isNotEmpty ? '$score · $healthMsg' : 'Health $score',
                    style: TextStyle(color: hColor, fontSize: 10, fontWeight: FontWeight.w700),
                  ),
                ),
              ],
              if (osLabel.isNotEmpty) ...[
                const SizedBox(width: 6),
                Expanded(
                  child: Text(
                    osLabel,
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    textAlign: TextAlign.right,
                    style: TextStyle(color: p.dim, fontSize: 10),
                  ),
                ),
              ],
            ],
          ),
          const SizedBox(height: 8),
          Row(
            children: [
              Expanded(child: _gauge(p, 'CPU', cpuPct, cores > 0 ? '${cores}c' : '')),
              const SizedBox(width: 8),
              Expanded(
                child: _gauge(
                  p,
                  'RAM',
                  memPct,
                  memTotal > 0 ? '${formatTrafficBytes(memUsed)}/${formatTrafficBytes(memTotal)}' : '',
                ),
              ),
              const SizedBox(width: 8),
              Expanded(
                child: _gauge(
                  p,
                  'DISK',
                  diskPct,
                  diskTotal > 0 ? '${formatTrafficBytes(diskUsed)}/${formatTrafficBytes(diskTotal)}' : '',
                ),
              ),
            ],
          ),
          if (metaBits.isNotEmpty) ...[
            const SizedBox(height: 6),
            Text(
              metaBits.join(' · '),
              maxLines: 1,
              overflow: TextOverflow.ellipsis,
              style: TextStyle(color: p.dim, fontSize: 10.5),
            ),
          ],
          if (procs.isNotEmpty) ...[
            const SizedBox(height: 6),
            Wrap(
              spacing: 5,
              runSpacing: 4,
              children: [
                for (final proc in procs)
                  Container(
                    padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 2),
                    decoration: BoxDecoration(
                      color: p.raised,
                      borderRadius: BorderRadius.circular(5),
                      border: Border.all(color: p.border),
                    ),
                    child: Text(
                      '${proc['name'] ?? ''} ${((proc['cpu'] as num?)?.toDouble() ?? 0).toStringAsFixed(0)}%',
                      style: TextStyle(color: p.muted, fontSize: 10, fontFamily: 'monospace'),
                    ),
                  ),
              ],
            ),
          ],
        ],
      ),
    );
  }

  Widget _gauge(HerdrPalette p, String label, double pct, String detail) {
    final tone = _gaugeColor(p, pct);
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Row(
          children: [
            Text(label, style: TextStyle(color: p.muted, fontSize: 10, fontWeight: FontWeight.w700)),
            const Spacer(),
            Text(
              '${pct.round()}%',
              style: TextStyle(
                color: tone,
                fontSize: 10,
                fontWeight: FontWeight.w700,
                fontFeatures: const [FontFeature.tabularFigures()],
              ),
            ),
          ],
        ),
        const SizedBox(height: 3),
        ClipRRect(
          borderRadius: BorderRadius.circular(999),
          child: LinearProgressIndicator(
            value: (pct / 100.0).clamp(0.0, 1.0),
            minHeight: 4.5,
            backgroundColor: p.hairline,
            valueColor: AlwaysStoppedAnimation<Color>(tone),
          ),
        ),
        if (detail.isNotEmpty) ...[
          const SizedBox(height: 2),
          Text(detail, maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(color: p.dim, fontSize: 9.5)),
        ],
      ],
    );
  }
}
