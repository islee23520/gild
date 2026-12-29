import 'package:flutter/material.dart';
import '../theme.dart';
import 'machines_status_page.dart' show formatTrafficBytes;

String formatDiskMountLabel(Map<String, dynamic> disk) {
  final raw = '${disk['mount'] ?? disk['device'] ?? '/'}'.trim();
  if (raw.isEmpty || raw == '/') return 'OS (/)';
  if (RegExp(r'^[A-Za-z]:\\?$').hasMatch(raw)) return raw.substring(0, 2).toUpperCase();
  if (raw.startsWith('/Volumes/')) return raw.substring('/Volumes/'.length);
  return raw.length > 20 ? '…${raw.substring(raw.length - 19)}' : raw;
}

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
    final cores = (metrics['cores'] as num?)?.toInt() ?? 0;
    final memUsed = (metrics['memUsed'] as num?) ?? 0;
    final memTotal = (metrics['memTotal'] as num?) ?? 0;
    final memCached = (metrics['memCached'] as num?) ?? 0;
    final memPressure = '${metrics['memPressure'] ?? ''}'.trim();
    final swapUsed = (metrics['swapUsed'] as num?) ?? 0;
    final swapTotal = (metrics['swapTotal'] as num?) ?? 0;
    final swapPct = swapTotal > 0 ? ((swapUsed / swapTotal) * 100.0).clamp(0.0, 100.0) : 0.0;
    final diskUsed = (metrics['diskUsed'] as num?) ?? 0;
    final diskTotal = (metrics['diskTotal'] as num?) ?? 0;
    final diskPct = ((metrics['diskPct'] as num?)?.toDouble() ?? 0).clamp(0.0, 100.0);
    final rawDisks = (metrics['disks'] is List ? metrics['disks'] as List : const [])
        .whereType<Map>()
        .map((e) => Map<String, dynamic>.from(e))
        .where((d) => ((d['total'] as num?) ?? 0) > 0)
        .toList();
    final disks = rawDisks.isNotEmpty
        ? rawDisks
        : (diskTotal > 0
            ? [
                {'mount': '/', 'used': diskUsed, 'total': diskTotal, 'usedPct': diskPct}
              ]
            : const <Map<String, dynamic>>[]);

    final uptime = '${metrics['uptime'] ?? ''}'.trim();
    final osLabel = '${metrics['os'] ?? ''}'.trim();
    final cpuModel = '${metrics['cpuModel'] ?? ''}'.trim();
    final model = '${metrics['model'] ?? ''}'.trim();
    final gpus = (metrics['gpu'] is List ? metrics['gpu'] as List : const [])
        .whereType<Map>()
        .map((e) => Map<String, dynamic>.from(e))
        .toList();
    final gpuText = gpus
        .map((g) {
          final nm = '${g['name'] ?? ''}'.replaceAll(RegExp(r'^kHW_|Item$'), '').trim();
          final gc = (g['cores'] as num?)?.toInt() ?? 0;
          final gu = (g['usage'] as num?)?.toDouble() ?? -1;
          if (nm.isEmpty) return '';
          return '$nm${gc > 0 ? ' ${gc}c' : ''}${gu >= 0 ? ' ${gu.round()}%' : ''}';
        })
        .where((s) => s.isNotEmpty)
        .join(' · ');
    final hwLine = [
      if (cpuModel.isNotEmpty) cpuModel else if (model.isNotEmpty) model,
      if (gpuText.isNotEmpty) gpuText,
    ].join(' · ');

    final th = metrics['thermal'] is Map ? Map<String, dynamic>.from(metrics['thermal'] as Map) : const <String, dynamic>{};
    final cpuTemp = (th['cpuTemp'] as num?)?.toDouble() ?? 0.0;
    final batTemp = (th['batTemp'] as num?)?.toDouble() ?? 0.0;
    final fanRpm = (th['fanRpm'] as num?)?.toInt() ?? 0;
    final sysPowerW = (th['sysPowerW'] as num?)?.toDouble() ?? 0.0;

    final loadRaw = metrics['load'] is List ? (metrics['load'] as List) : const [];
    final loadStr = loadRaw.length >= 3
        ? 'load ${loadRaw.take(3).map((e) => ((e as num?)?.toDouble() ?? 0).toStringAsFixed(1)).join(' ')}'
        : '';
    final netRx = (metrics['netRxMbs'] as num?)?.toDouble() ?? 0.0;
    final netTx = (metrics['netTxMbs'] as num?)?.toDouble() ?? 0.0;
    final dRead = (metrics['diskReadMbs'] as num?)?.toDouble() ?? 0.0;
    final dWrite = (metrics['diskWriteMbs'] as num?)?.toDouble() ?? 0.0;
    final batPct = (metrics['batteryPct'] as num?)?.toDouble();
    final batChg = metrics['batteryCharging'] == true;
    final procsCount = (metrics['procs'] as num?)?.toInt() ?? 0;
    final zombies = (metrics['zombies'] as num?)?.toInt() ?? 0;
    final tsIp = '${metrics['tailscaleIp'] ?? ''}'.trim();
    final lanIp = '${metrics['ip'] ?? ''}'.trim();
    final procs = (metrics['topProcs'] is List ? metrics['topProcs'] as List : const [])
        .whereType<Map>()
        .map((e) => Map<String, dynamic>.from(e))
        .take(compact ? 3 : 5)
        .toList();

    final cpuDetail = [
      if (cores > 0) '${cores}c',
      if (cpuTemp > 0) '${cpuTemp.round()}°C',
    ].join(' ');

    final metaBits = <String>[
      if (uptime.isNotEmpty) '가동 $uptime',
      if (loadStr.isNotEmpty) loadStr,
      if (memPressure.isNotEmpty && memPressure != 'normal') '압박 $memPressure',
      if (memCached > 0 && !compact) '캐시 ${formatTrafficBytes(memCached)}',
      if (fanRpm > 0) '팬 ${fanRpm}RPM',
      if (sysPowerW > 0) '${sysPowerW.toStringAsFixed(1)}W',
      if (batPct != null) '배터리 ${batPct.round()}%${batChg ? '⚡' : ''}${batTemp > 0 ? ' ${batTemp.round()}°C' : ''}',
      if (netRx > 0 || netTx > 0) '↓${netRx.toStringAsFixed(2)} ↑${netTx.toStringAsFixed(2)} MB/s',
      if (dRead > 0 || dWrite > 0) 'IO R${dRead.toStringAsFixed(1)}/W${dWrite.toStringAsFixed(1)} MB/s',
      if (procsCount > 0) '프로세스 $procsCount${zombies > 0 ? ' (좀비 $zombies)' : ''}',
      if (tsIp.isNotEmpty) 'TS $tsIp' else if (lanIp.isNotEmpty) 'IP $lanIp',
    ];

    final hColor = _healthColor(p, score);
    final showMultiDiskBox = disks.length > 1 || (swapTotal > 0 && disks.isNotEmpty);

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
          if (hwLine.isNotEmpty) ...[
            const SizedBox(height: 4),
            Text(
              hwLine,
              maxLines: 1,
              overflow: TextOverflow.ellipsis,
              style: TextStyle(color: p.muted, fontSize: 10.5, fontWeight: FontWeight.w600),
            ),
          ],
          const SizedBox(height: 8),
          Row(
            children: [
              Expanded(child: _gauge(p, 'CPU', cpuPct, cpuDetail)),
              const SizedBox(width: 8),
              Expanded(
                child: _gauge(
                  p,
                  'RAM',
                  memPct,
                  memTotal > 0 ? '${formatTrafficBytes(memUsed)}/${formatTrafficBytes(memTotal)}' : '',
                ),
              ),
              if (swapTotal > 0) ...[
                const SizedBox(width: 8),
                Expanded(
                  child: _gauge(
                    p,
                    'SWAP',
                    swapPct,
                    '${formatTrafficBytes(swapUsed)}/${formatTrafficBytes(swapTotal)}',
                  ),
                ),
              ] else if (disks.length == 1) ...[
                const SizedBox(width: 8),
                Expanded(
                  child: _gauge(
                    p,
                    'DISK',
                    ((disks.first['usedPct'] as num?)?.toDouble() ?? diskPct).clamp(0.0, 100.0),
                    '${formatTrafficBytes(disks.first['used'] as num?)}/${formatTrafficBytes(disks.first['total'] as num?)}',
                  ),
                ),
              ],
            ],
          ),
          if (showMultiDiskBox) ...[
            const SizedBox(height: 8),
            Container(
              key: const Key('machine-disks-section'),
              width: double.infinity,
              padding: const EdgeInsets.all(8),
              decoration: BoxDecoration(
                color: p.raised,
                borderRadius: BorderRadius.circular(8),
                border: Border.all(color: p.border),
              ),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text('저장 공간 (${disks.length})', style: TextStyle(color: p.muted, fontSize: 10, fontWeight: FontWeight.w700)),
                  const SizedBox(height: 5),
                  for (final dk in disks) _diskRow(p, dk),
                ],
              ),
            ),
          ],
          if (metaBits.isNotEmpty) ...[
            const SizedBox(height: 6),
            Text(
              metaBits.join(' · '),
              maxLines: 3,
              overflow: TextOverflow.ellipsis,
              style: TextStyle(color: p.dim, fontSize: 10.5, height: 1.35),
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
                      '${proc['name'] ?? ''} ${((proc['cpu'] as num?)?.toDouble() ?? 0).toStringAsFixed(0)}%${((proc['mem'] as num?)?.toDouble() ?? 0) >= 1 ? ' · ${((proc['mem'] as num?)?.toDouble() ?? 0).toStringAsFixed(0)}%M' : ''}',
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

  Widget _diskRow(HerdrPalette p, Map<String, dynamic> dk) {
    final pct = ((dk['usedPct'] as num?)?.toDouble() ?? (dk['used_percent'] as num?)?.toDouble() ?? 0).clamp(0.0, 100.0);
    final tone = _gaugeColor(p, pct);
    final used = dk['used'] as num?;
    final total = dk['total'] as num?;
    final ext = dk['external'] == true;
    final fs = '${dk['fstype'] ?? ''}'.trim().toUpperCase();
    final tag = [if (ext) '외장', if (fs.isNotEmpty) fs].join('·');
    return Padding(
      padding: const EdgeInsets.only(bottom: 5),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              Flexible(
                child: Text(
                  formatDiskMountLabel(dk),
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: TextStyle(color: p.fg, fontSize: 10.5, fontWeight: FontWeight.w700),
                ),
              ),
              if (tag.isNotEmpty) ...[
                const SizedBox(width: 5),
                Container(
                  padding: const EdgeInsets.symmetric(horizontal: 4, vertical: 1),
                  decoration: BoxDecoration(
                    color: p.bg,
                    borderRadius: BorderRadius.circular(4),
                    border: Border.all(color: p.border),
                  ),
                  child: Text(tag, style: TextStyle(color: ext ? p.accent : p.dim, fontSize: 9)),
                ),
              ],
              const Spacer(),
              Text(
                '${formatTrafficBytes(used)} / ${formatTrafficBytes(total)}',
                style: TextStyle(color: p.dim, fontSize: 10),
              ),
              const SizedBox(width: 6),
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
              minHeight: 4,
              backgroundColor: p.hairline,
              valueColor: AlwaysStoppedAnimation<Color>(tone),
            ),
          ),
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
