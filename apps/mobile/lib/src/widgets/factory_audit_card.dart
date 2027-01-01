import 'package:flutter/material.dart';
import '../theme.dart';

const List<(String id, String label)> _kStations = [
  ('find', 'Find'),
  ('build', 'Build'),
  ('check', 'Check'),
  ('ship', 'Ship'),
];

/// OpenFactory plain-file spec & 9-row conformance audit card.
/// Expects the JSON payload returned by Relay `GET /api/factory/audit`.
class FactoryAuditCard extends StatefulWidget {
  const FactoryAuditCard({super.key, required this.loadAudit});

  final Future<Map<String, dynamic>> Function() loadAudit;

  @override
  State<FactoryAuditCard> createState() => _FactoryAuditCardState();
}

class _FactoryAuditCardState extends State<FactoryAuditCard> {
  bool _loading = false;
  String? _error;
  Map<String, dynamic>? _report;

  @override
  void initState() {
    super.initState();
    _refresh();
  }

  Future<void> _refresh() async {
    if (_loading) return;
    setState(() {
      _loading = true;
      _error = null;
    });
    try {
      final res = await widget.loadAudit();
      if (!mounted) return;
      if (res['ok'] == false) {
        setState(() {
          _report = null;
          _error = '${res['error'] ?? '감사 결과를 불러오지 못했습니다.'}';
          _loading = false;
        });
        return;
      }
      setState(() {
        _report = res;
        _error = null;
        _loading = false;
      });
    } catch (err) {
      if (!mounted) return;
      setState(() {
        _error = '$err';
        _loading = false;
      });
    }
  }

  List<Map<String, dynamic>> _extractRows() {
    final raw = _report?['rows'];
    if (raw is! List) return const [];
    return raw.whereType<Map>().map((e) => Map<String, dynamic>.from(e)).toList();
  }

  List<Map<String, dynamic>> _extractWorkflows() {
    final factory = _report?['factory'];
    if (factory is! Map) return const [];
    final raw = factory['workflows'];
    if (raw is! List) return const [];
    return raw.whereType<Map>().map((e) => Map<String, dynamic>.from(e)).toList();
  }

  Map<String, dynamic>? _extractDeliveryPace() {
    final raw = _report?['deliveryPace'];
    if (raw is! Map) return null;
    return Map<String, dynamic>.from(raw);
  }

  int _intVal(dynamic v) => v is num ? v.toInt() : int.tryParse('${v ?? ''}') ?? 0;

  (IconData icon, Color color, String label) _statusVisual(HerdrPalette p, String status) {
    switch (status) {
      case 'pass':
        return (Icons.check_circle_rounded, p.green, '통과');
      case 'warn':
        return (Icons.warning_amber_rounded, p.yellow, '주의');
      case 'ask':
        return (Icons.help_outline_rounded, p.yellow, '확인');
      case 'problem':
        return (Icons.error_rounded, p.red, '문제');
      default:
        return (Icons.radio_button_unchecked_rounded, p.muted, '미설정');
    }
  }

  String _formatEvidence(dynamic rawEvidence) {
    if (rawEvidence is String) return rawEvidence.trim();
    if (rawEvidence is Map) {
      final file = '${rawEvidence['file'] ?? ''}'.trim();
      final reason = '${rawEvidence['reason'] ?? ''}'.trim();
      if (file.isNotEmpty && reason.isNotEmpty) return '$file · $reason';
      if (reason.isNotEmpty) return reason;
      return file;
    }
    return '';
  }

  @override
  Widget build(BuildContext context) {
    final p = HerdrPalette.of(context);
    final rows = _extractRows();
    final workflows = _extractWorkflows();
    final pace = _extractDeliveryPace();

    final summaryRaw = _report?['summary'];
    final summary = summaryRaw is Map ? Map<String, dynamic>.from(summaryRaw) : const <String, dynamic>{};
    final passCount = summary.containsKey('pass')
        ? _intVal(summary['pass'])
        : rows.where((r) => r['status'] == 'pass').length;
    final totalCount = summary.containsKey('total')
        ? _intVal(summary['total'])
        : (rows.isNotEmpty ? rows.length : 9);
    final problemCount = summary.containsKey('problem')
        ? _intVal(summary['problem'])
        : rows.where((r) => r['status'] == 'problem').length;
    final repoName = '${_report?['repoName'] ?? ''}'.trim();

    final scoreColor = problemCount > 0
        ? p.red
        : (passCount == totalCount && totalCount > 0 ? p.green : (passCount > 0 ? p.yellow : p.muted));

    return Container(
      key: const Key('factory-audit-card'),
      padding: const EdgeInsets.all(12),
      decoration: BoxDecoration(
        color: p.raised,
        borderRadius: BorderRadius.circular(12),
        border: Border.all(color: p.border),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              Icon(Icons.precision_manufacturing_outlined, size: 17, color: p.accent),
              const SizedBox(width: 7),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(
                      'Gild Repo Health',
                      style: TextStyle(color: p.fg, fontSize: 12.5, fontWeight: FontWeight.w700),
                    ),
                    if (repoName.isNotEmpty)
                      Text(
                        repoName,
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                        style: TextStyle(color: p.dim, fontSize: 10.5, fontFamily: 'monospace'),
                      ),
                  ],
                ),
              ),
              Container(
                padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 3),
                decoration: BoxDecoration(
                  color: scoreColor.withValues(alpha: 0.14),
                  borderRadius: BorderRadius.circular(999),
                  border: Border.all(color: scoreColor.withValues(alpha: 0.45)),
                ),
                child: Text(
                  '$passCount/$totalCount',
                  style: TextStyle(color: scoreColor, fontSize: 11, fontWeight: FontWeight.w700),
                ),
              ),
              const SizedBox(width: 4),
              IconButton(
                key: const Key('factory-audit-refresh-btn'),
                visualDensity: VisualDensity.compact,
                padding: const EdgeInsets.all(4),
                constraints: const BoxConstraints(minWidth: 28, minHeight: 28),
                tooltip: 'Gild 저장소 헬스 새로고침',
                onPressed: _loading ? null : _refresh,
                icon: _loading
                    ? SizedBox(
                        width: 14,
                        height: 14,
                        child: CircularProgressIndicator(strokeWidth: 2, color: p.accent),
                      )
                    : Icon(Icons.refresh_rounded, size: 17, color: p.muted),
              ),
            ],
          ),
          if (_error != null) ...[
            const SizedBox(height: 8),
            Text(_error!, style: TextStyle(color: p.red, fontSize: 11.5)),
          ],
          if (_report != null && _report?['remoteUnavailable'] == true) ...[
            const SizedBox(height: 8),
            Text(
              '원격 머신(${_report?['machine'] ?? 'remote'}) 세션은 로컬 릴레이 파일시스템에서 직접 스캔할 수 없습니다.',
              style: TextStyle(color: p.muted, fontSize: 11.5, height: 1.35),
            ),
          ] else if (_report != null) ...[
            const SizedBox(height: 10),
            _buildStationStrip(p, rows, passCount, totalCount),
            if (workflows.isNotEmpty) ...[
              const SizedBox(height: 10),
              _buildWorkflowPills(p, workflows),
            ],
            const SizedBox(height: 10),
            for (var i = 0; i < rows.length; i++) ...[
              _buildAuditRow(p, rows[i]),
              if (i < rows.length - 1) Divider(height: 1, color: p.hairline),
            ],
            if (pace != null) ...[
              const SizedBox(height: 10),
              _buildDeliveryPaceBar(p, pace),
            ],
          ] else if (!_loading && _error == null) ...[
            const SizedBox(height: 8),
            Text(
              '감사 데이터를 불러올 수 없습니다. 새로고침을 눌러 다시 시도하세요.',
              style: TextStyle(color: p.dim, fontSize: 11.5),
            ),
          ],
        ],
      ),
    );
  }

  Widget _buildStationStrip(
    HerdrPalette p,
    List<Map<String, dynamic>> rows,
    int passCount,
    int totalCount,
  ) {
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 8),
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
              Expanded(
                child: Text(
                  'Find · Build · Check · Ship',
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: TextStyle(color: p.muted, fontSize: 10.5, fontWeight: FontWeight.w700),
                ),
              ),
              const SizedBox(width: 6),
              Text(
                '통과 $passCount/$totalCount',
                style: TextStyle(color: p.fg, fontSize: 10.5, fontWeight: FontWeight.w700),
              ),
            ],
          ),
          const SizedBox(height: 6),
          Wrap(
            spacing: 6,
            runSpacing: 6,
            children: [
              for (final st in _kStations)
                _buildStationChip(p, rows, st.$1, st.$2),
            ],
          ),
        ],
      ),
    );
  }

  Widget _buildStationChip(
    HerdrPalette p,
    List<Map<String, dynamic>> rows,
    String stationId,
    String label,
  ) {
    final stationRows = rows.where((r) => '${r['station'] ?? ''}' == stationId).toList();
    final pass = stationRows.where((r) => r['status'] == 'pass').length;
    final hasProblem = stationRows.any((r) => r['status'] == 'problem');
    final total = stationRows.length;
    final color = hasProblem
        ? p.red
        : (total > 0 && pass == total ? p.green : (pass > 0 ? p.yellow : p.muted));

    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 4),
      decoration: BoxDecoration(
        color: color.withValues(alpha: 0.10),
        borderRadius: BorderRadius.circular(7),
        border: Border.all(color: color.withValues(alpha: 0.35)),
      ),
      child: Row(
        mainAxisSize: MainAxisSize.min,
        mainAxisAlignment: MainAxisAlignment.center,
        children: [
          Flexible(
            child: Text(
              label,
              maxLines: 1,
              overflow: TextOverflow.ellipsis,
              style: TextStyle(color: p.fg, fontSize: 10.5, fontWeight: FontWeight.w600),
            ),
          ),
          const SizedBox(width: 4),
          Text(
            '$pass/$total',
            style: TextStyle(color: color, fontSize: 10, fontWeight: FontWeight.w700),
          ),
        ],
      ),
    );
  }

  Widget _buildAuditRow(HerdrPalette p, Map<String, dynamic> row) {
    final status = '${row['status'] ?? 'missing'}';
    final title = '${row['title'] ?? row['id'] ?? ''}'.trim();
    final station = '${row['station'] ?? ''}'.trim().toUpperCase();
    final evidence = _formatEvidence(row['evidence']);
    final (icon, color, statusLabel) = _statusVisual(p, status);

    return Padding(
      padding: const EdgeInsets.symmetric(vertical: 7),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Padding(
            padding: const EdgeInsets.only(top: 1),
            child: Icon(icon, size: 15, color: color),
          ),
          const SizedBox(width: 8),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Row(
                  children: [
                    Expanded(
                      child: Text(
                        title,
                        style: TextStyle(color: p.fg, fontSize: 12, fontWeight: FontWeight.w600),
                      ),
                    ),
                    if (station.isNotEmpty) ...[
                      const SizedBox(width: 6),
                      Text(
                        station,
                        style: TextStyle(color: p.dim, fontSize: 9.5, fontWeight: FontWeight.w600),
                      ),
                    ],
                    const SizedBox(width: 6),
                    Container(
                      padding: const EdgeInsets.symmetric(horizontal: 5, vertical: 1),
                      decoration: BoxDecoration(
                        color: color.withValues(alpha: 0.13),
                        borderRadius: BorderRadius.circular(999),
                      ),
                      child: Text(
                        statusLabel,
                        style: TextStyle(color: color, fontSize: 9.5, fontWeight: FontWeight.w700),
                      ),
                    ),
                  ],
                ),
                if (evidence.isNotEmpty) ...[
                  const SizedBox(height: 2),
                  Text(
                    evidence,
                    maxLines: 2,
                    overflow: TextOverflow.ellipsis,
                    style: TextStyle(color: p.muted, fontSize: 10.5, height: 1.3),
                  ),
                ],
              ],
            ),
          ),
        ],
      ),
    );
  }

  Widget _buildWorkflowPills(HerdrPalette p, List<Map<String, dynamic>> workflows) {
    return Wrap(
      spacing: 6,
      runSpacing: 6,
      children: [
        for (final wf in workflows)
          _buildWorkflowPill(p, wf),
      ],
    );
  }

  Widget _buildWorkflowPill(HerdrPalette p, Map<String, dynamic> wf) {
    final name = '${wf['name'] ?? 'workflow'}'.trim();
    final rawSteps = wf['steps'];
    final stepNames = rawSteps is List
        ? rawSteps
            .whereType<Map>()
            .map((s) => '${s['name'] ?? ''}'.trim())
            .where((s) => s.isNotEmpty)
            .toList()
        : const <String>[];
    final suffix = stepNames.isNotEmpty ? ' · ${stepNames.join(' → ')}' : '';

    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 4),
      decoration: BoxDecoration(
        color: p.accent.withValues(alpha: 0.11),
        borderRadius: BorderRadius.circular(999),
        border: Border.all(color: p.accent.withValues(alpha: 0.35)),
      ),
      child: Row(
        mainAxisSize: MainAxisSize.min,
        children: [
          Icon(Icons.account_tree_outlined, size: 12, color: p.accent),
          const SizedBox(width: 5),
          Flexible(
            child: Text(
              'factory/$name$suffix',
              maxLines: 1,
              overflow: TextOverflow.ellipsis,
              style: TextStyle(color: p.fg, fontSize: 10.5, fontWeight: FontWeight.w600),
            ),
          ),
        ],
      ),
    );
  }

  Widget _buildDeliveryPaceBar(HerdrPalette p, Map<String, dynamic> pace) {
    final available = pace['available'] == true;
    final thisWeekRaw = pace['thisWeek'];
    final lastWeekRaw = pace['lastWeek'];
    final thisWeek = thisWeekRaw is Map ? Map<String, dynamic>.from(thisWeekRaw) : const <String, dynamic>{};
    final lastWeek = lastWeekRaw is Map ? Map<String, dynamic>.from(lastWeekRaw) : const <String, dynamic>{};

    final thisCount = _intVal(thisWeek['shipped']);
    final lastCount = _intVal(lastWeek['shipped']);

    final rawDays = pace['days'];
    final days = rawDays is List
        ? rawDays.map<Map<String, dynamic>>((d) {
            if (d is Map) return Map<String, dynamic>.from(d);
            if (d is num) return {'shipped': d.toInt(), 'repairs': 0};
            return const {'shipped': 0, 'repairs': 0};
          }).toList()
        : const <Map<String, dynamic>>[];

    var maxDay = 1;
    for (final d in days) {
      final t = _intVal(d['shipped']) + _intVal(d['repairs']);
      if (t > maxDay) maxDay = t;
    }

    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 8),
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
              Icon(Icons.bar_chart_rounded, size: 14, color: p.muted),
              const SizedBox(width: 5),
              Expanded(
                child: Text(
                  '14일 릴리즈 페이스',
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: TextStyle(color: p.muted, fontSize: 10.5, fontWeight: FontWeight.w700),
                ),
              ),
              const SizedBox(width: 6),
              Flexible(
                child: Text(
                  available ? '이번 주 $thisCount건 · 지난 주 $lastCount건' : 'Git 이력 없음',
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  textAlign: TextAlign.end,
                  style: TextStyle(color: available ? p.fg : p.dim, fontSize: 10.5, fontWeight: FontWeight.w600),
                ),
              ),
            ],
          ),
          if (days.isNotEmpty) ...[
            const SizedBox(height: 8),
            SizedBox(
              height: 24,
              child: Row(
                crossAxisAlignment: CrossAxisAlignment.end,
                children: [
                  for (var i = 0; i < days.length; i++) ...[
                    if (i > 0) const SizedBox(width: 3),
                    Expanded(
                      child: _buildDayMiniBar(p, days[i], maxDay, available),
                    ),
                  ],
                ],
              ),
            ),
          ],
        ],
      ),
    );
  }

  Widget _buildDayMiniBar(HerdrPalette p, Map<String, dynamic> day, int maxDay, bool available) {
    final shipped = _intVal(day['shipped']);
    final repairs = _intVal(day['repairs']);
    final total = shipped + repairs;
    final date = '${day['date'] ?? ''}'.trim();

    if (!available || total == 0) {
      return Tooltip(
        message: date.isNotEmpty ? '$date · 0건' : '0건',
        child: Container(
          height: 3,
          decoration: BoxDecoration(
            color: p.border,
            borderRadius: BorderRadius.circular(2),
          ),
        ),
      );
    }

    final barHeight = (4.0 + (20.0 * (total / maxDay))).clamp(4.0, 24.0);
    final barColor = repairs > shipped ? p.yellow : p.green;

    return Tooltip(
      message: date.isNotEmpty
          ? '$date · 배포 $shipped · 수리 $repairs'
          : '배포 $shipped · 수리 $repairs',
      child: Container(
        height: barHeight,
        decoration: BoxDecoration(
          color: barColor.withValues(alpha: 0.85),
          borderRadius: BorderRadius.circular(2),
        ),
      ),
    );
  }
}
