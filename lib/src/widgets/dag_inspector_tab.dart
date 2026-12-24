import 'package:flutter/material.dart';
import '../app_controller.dart';
import '../inspector_models.dart';
import '../theme.dart';
import 'git_graph_painter.dart';

class DagWaveConnectorPainter extends CustomPainter {
  const DagWaveConnectorPainter({required this.waveIdx, required this.edges, required this.palette});
  final int waveIdx;
  final List<DagEdge> edges;
  final HerdrPalette palette;

  @override
  void paint(Canvas canvas, Size size) {
    double colX(int idx, int count) => count <= 1 ? size.width / 2 : (size.width * (idx + 0.5)) / count;
    for (final e in edges.where((x) => x.toWaveIndex == waveIdx)) {
      final x1 = colX(e.fromColIndex, e.fromColCount), x2 = colX(e.toColIndex, e.toColCount);
      final path = Path()..moveTo(x1, 0)..cubicTo(x1, size.height * 0.5, x2, size.height * 0.5, x2, size.height);
      final color = switch (e.status) { 'running' => palette.yellow, 'completed' => palette.green, 'failed' => palette.red, _ => palette.dim };
      final paint = Paint()..color = color..style = PaintingStyle.stroke..strokeCap = StrokeCap.round..strokeWidth = e.status == 'running' ? 2.0 : 1.6;
      e.status == 'pending' ? drawDashedPath(canvas, path, paint) : canvas.drawPath(path, paint);
    }
  }

  @override
  bool shouldRepaint(covariant DagWaveConnectorPainter old) => old.edges != edges || old.waveIdx != waveIdx;
}

class DagInspectorTab extends StatefulWidget {
  const DagInspectorTab({super.key, required this.controller, required this.onCloseDrawer});
  final HerdrAppController controller;
  final VoidCallback onCloseDrawer;

  @override
  State<DagInspectorTab> createState() => _DagInspectorTabState();
}

class _DagInspectorTabState extends State<DagInspectorTab> {
  String _subTab = 'runs', _selectedRun = '', _expandedNode = '';

  ({String icon, String label, Color color}) _statusMeta(HerdrPalette p, String st) => switch (st) {
        'running' => (icon: '●', label: 'RUNNING', color: p.yellow),
        'completed' => (icon: '✓', label: 'DONE', color: p.green),
        'failed' => (icon: '✕', label: 'FAILED', color: p.red),
        'skipped' => (icon: '⊘', label: 'SKIPPED', color: p.dim),
        _ => (icon: '○', label: 'PENDING', color: p.muted),
      };

  @override
  Widget build(BuildContext context) {
    final p = HerdrPalette.of(context), dag = widget.controller.dagState;
    final runs = dag.runs, lib = dag.library;
    final curRun = runs.where((r) => '${r['key']}' == _selectedRun).firstOrNull ?? dag.primaryRun;
    final waveGraph = curRun != null ? layoutDagWaves(asListVal(curRun['nodes'])) : (waves: const <DagWave>[], edges: const <DagEdge>[]);

    return Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
      Padding(
        padding: const EdgeInsets.fromLTRB(12, 8, 12, 6),
        child: Wrap(spacing: 6, runSpacing: 6, crossAxisAlignment: WrapCrossAlignment.center, children: [
          ChoiceChip(label: Text('실행 그래프 (${runs.length})', style: const TextStyle(fontSize: 11.5)), selected: _subTab == 'runs', onSelected: (_) => setState(() => _subTab = 'runs')),
          ChoiceChip(label: Text('라이브러리 (${lib.length})', style: const TextStyle(fontSize: 11.5)), selected: _subTab == 'library', onSelected: (_) => setState(() => _subTab = 'library')),
          ActionChip(
            label: const Text('⚡ 새 DAG', style: TextStyle(fontSize: 11)),
            onPressed: () { widget.controller.quoteIntoComposer('mass-ulw DAG 워크플로로 병렬 실행해줘:'); widget.onCloseDrawer(); },
          ),
          IconButton(visualDensity: VisualDensity.compact, tooltip: '새로고침', onPressed: widget.controller.refreshSidePanels, icon: const Icon(Icons.refresh_rounded, size: 17)),
        ]),
      ),
      Expanded(
        child: ListView(padding: const EdgeInsets.fromLTRB(12, 4, 12, 14), children: [
          if (_subTab == 'runs' && runs.length > 1)
            Padding(
              padding: const EdgeInsets.only(bottom: 8),
              child: Wrap(spacing: 5, runSpacing: 5, children: [
                for (final r in runs)
                  ChoiceChip(
                    label: Text('${r['status'] == 'running' ? '● ' : ''}${r['name'] ?? r['key']}', style: const TextStyle(fontSize: 11)),
                    selected: '${curRun?['key']}' == '${r['key']}',
                    onSelected: (_) => setState(() => _selectedRun = '${r['key']}'),
                  ),
              ]),
            ),
          if (_subTab == 'runs' && curRun == null)
            Container(
              padding: const EdgeInsets.all(12),
              decoration: BoxDecoration(color: p.raised, borderRadius: BorderRadius.circular(8), border: Border.all(color: p.border)),
              child: Text('활성 또는 최근 기록된 Swarm × DAG 워크플로가 없습니다.', style: TextStyle(color: p.muted, fontSize: 12)),
            ),
          if (_subTab == 'runs' && curRun != null) ...[
            _buildRunHeader(p, curRun),
            for (var wIdx = 0; wIdx < waveGraph.waves.length; wIdx++) ...[
              wIdx > 0
                  ? SizedBox(height: 24, width: double.infinity, child: CustomPaint(key: ValueKey('dag-wave-connector-$wIdx'), painter: DagWaveConnectorPainter(waveIdx: wIdx, edges: waveGraph.edges, palette: p)))
                  : const SizedBox(height: 8),
              _buildWaveSection(p, '${curRun['key']}', waveGraph.waves[wIdx]),
            ],
          ],
          if (_subTab == 'library') ...[
            if (lib.isEmpty) Text('.omo/dags/library 에 저장된 워크플로 템플릿이 없습니다.', style: TextStyle(color: p.dim, fontSize: 12)),
            for (final item in lib)
              Container(
                margin: const EdgeInsets.only(bottom: 8),
                padding: const EdgeInsets.all(10),
                decoration: BoxDecoration(color: p.raised, borderRadius: BorderRadius.circular(8), border: Border.all(color: p.border)),
                child: Row(children: [
                  Expanded(
                    child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                      Text('${item['name'] ?? ''}', style: TextStyle(color: p.fg, fontSize: 12.5, fontWeight: FontWeight.w700)),
                      if ('${item['description'] ?? ''}'.isNotEmpty) Text('${item['description']}', style: TextStyle(color: p.muted, fontSize: 11)),
                    ]),
                  ),
                  TextButton(
                    onPressed: () { widget.controller.quoteIntoComposer('agy-omo dag로 ${item['name']} 워크플로 실행해줘'); widget.onCloseDrawer(); },
                    child: const Text('▶ 실행 인용', style: TextStyle(fontSize: 11)),
                  ),
                ]),
              ),
          ],
        ]),
      ),
    ]);
  }

  Widget _buildRunHeader(HerdrPalette p, Map<String, dynamic> run) {
    final counts = asMapVal(run['counts']);
    final failed = asIntVal(counts['failed']), running = asIntVal(counts['running']), done = asIntVal(counts['completed']);
    return Container(
      padding: const EdgeInsets.all(10),
      decoration: BoxDecoration(color: p.raised, borderRadius: BorderRadius.circular(8), border: Border.all(color: p.border)),
      child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
        Row(children: [
          _chip('SWARM × DAG', p.accent),
          const SizedBox(width: 6),
          Expanded(child: Text('${run['name'] ?? run['key']}', maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(color: p.fg, fontSize: 12.5, fontWeight: FontWeight.w700))),
          if (failed > 0)
            InkWell(
              key: const Key('dag-invalidate-failed-btn'),
              onTap: () => widget.controller.invalidateDagRun('${run['key']}'),
              child: Padding(padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 2), child: Text('↻ 실패 캐시 초기화', style: TextStyle(color: p.accent, fontSize: 10.5, fontWeight: FontWeight.w700))),
            ),
        ]),
        const SizedBox(height: 5),
        Wrap(spacing: 8, children: [
          Text('완료 $done/${asIntVal(run['total'])}', style: TextStyle(color: p.green, fontSize: 11, fontWeight: FontWeight.w600)),
          if (running > 0) Text('● 실행 중 $running', style: TextStyle(color: p.yellow, fontSize: 11, fontWeight: FontWeight.w600)),
          if (failed > 0) Text('✕ 실패 $failed', style: TextStyle(color: p.red, fontSize: 11, fontWeight: FontWeight.w600)),
        ]),
      ]),
    );
  }

  Widget _buildWaveSection(HerdrPalette p, String runKey, DagWave wave) => Container(
        padding: const EdgeInsets.all(9),
        decoration: BoxDecoration(color: p.chrome, borderRadius: BorderRadius.circular(8), border: Border.all(color: p.border)),
        child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          Row(children: [
            _chip('WAVE ${wave.waveNum}', wave.nodes.any((n) => n['status'] == 'running') ? p.yellow : p.accent),
            const SizedBox(width: 6),
            Text(wave.nodes.length > 1 ? '병렬 노드 ${wave.nodes.length}개' : '단일 스테이지 노드', style: TextStyle(color: p.muted, fontSize: 10.5)),
          ]),
          const SizedBox(height: 6),
          for (final n in wave.nodes) _buildNodeCard(p, runKey, n),
        ]),
      );

  Widget _buildNodeCard(HerdrPalette p, String runKey, Map<String, dynamic> n) {
    final nid = '${n['id'] ?? ''}', st = '${n['status'] ?? 'pending'}', meta = _statusMeta(p, st);
    final open = _expandedNode == '$runKey:$nid';
    final detail = '${n['error'] ?? ''}'.isNotEmpty ? '${n['error']}' : '${n['preview'] ?? ''}';
    final deps = (n['deps'] is List) ? (n['deps'] as List).map((e) => '$e').toList() : const <String>[];
    return InkWell(
      onTap: () => setState(() => _expandedNode = open ? '' : '$runKey:$nid'),
      child: Container(
        margin: const EdgeInsets.only(bottom: 6),
        padding: const EdgeInsets.all(8),
        decoration: BoxDecoration(color: p.raised, borderRadius: BorderRadius.circular(7), border: Border.all(color: p.border)),
        child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          Row(children: [
            Text('${meta.icon} ${meta.label}', style: TextStyle(color: meta.color, fontSize: 10.5, fontWeight: FontWeight.w700)),
            const SizedBox(width: 6),
            Expanded(child: Text(nid, maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(color: p.fg, fontSize: 12, fontWeight: FontWeight.w700))),
            if (n['elapsedSec'] != null) Text('${n['elapsedSec']}s', style: TextStyle(color: p.muted, fontSize: 10, fontFamily: 'monospace')),
            const SizedBox(width: 6),
            InkWell(
              onTap: () { widget.controller.quoteIntoComposer('[DAG $runKey / $nid] ${detail.isNotEmpty ? detail : meta.label}'); widget.onCloseDrawer(); },
              child: Text('↩ 인용', style: TextStyle(color: p.accent, fontSize: 10.5, fontWeight: FontWeight.w700)),
            ),
          ]),
          const SizedBox(height: 4),
          Wrap(spacing: 5, runSpacing: 4, children: [
            if ('${n['route'] ?? ''}'.isNotEmpty) _chip('${n['route']}', p.muted),
            if ('${n['model'] ?? ''}'.isNotEmpty) _chip('${n['model']}', p.fg),
            if ('${n['laneAddress'] ?? ''}'.isNotEmpty) _chip('hc:${n['laneAddress']}', p.accent),
            if ('${n['channel'] ?? ''}'.isNotEmpty) _chip('#${n['channel']}', p.purple),
            if (n['cached'] == true) _chip('⚡ 캐시', p.green),
            if (deps.isNotEmpty) Text('← ${deps.join(', ')}', style: TextStyle(color: p.dim, fontSize: 10)),
          ]),
          if ((st == 'failed' || open) && detail.isNotEmpty)
            Padding(padding: const EdgeInsets.only(top: 5), child: Text(detail, maxLines: 4, overflow: TextOverflow.ellipsis, style: TextStyle(color: st == 'failed' ? p.red : p.muted, fontSize: 11))),
        ]),
      ),
    );
  }

  Widget _chip(String text, Color color) => Container(
        padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 1.5),
        decoration: BoxDecoration(color: color.withValues(alpha: 0.14), borderRadius: BorderRadius.circular(4), border: Border.all(color: color.withValues(alpha: 0.4))),
        child: Text(text, style: TextStyle(color: color, fontSize: 9.5, fontWeight: FontWeight.w700)),
      );
}
