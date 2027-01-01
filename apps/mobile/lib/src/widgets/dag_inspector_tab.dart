import 'package:flutter/material.dart';
import '../app_controller.dart';
import '../inspector_models.dart';
import '../theme.dart';
import 'canvas_studio_screen.dart';
import 'git_graph_painter.dart';
import 'noodle_pipeline_view.dart';

class DagWaveConnectorPainter extends CustomPainter {
  const DagWaveConnectorPainter({required this.waveIdx, required this.edges, required this.palette});
  final int waveIdx;
  final List<DagEdge> edges;
  final HerdrPalette palette;

  @override
  void paint(Canvas canvas, Size size) {
    double colX(int idx, int count) => count <= 1 ? size.width / 2 : (size.width * (idx + 0.5)) / count;
    final curveEndY = size.height - 5, tipY = size.height - 1;
    for (final e in edges.where((x) => x.toWaveIndex == waveIdx)) {
      final x1 = colX(e.fromColIndex, e.fromColCount), x2 = colX(e.toColIndex, e.toColCount);
      final path = Path()..moveTo(x1, 0)..cubicTo(x1, curveEndY * 0.55, x2, curveEndY * 0.45, x2, curveEndY);
      final color = switch (e.status) { 'running' => palette.yellow, 'completed' => palette.green, 'failed' => palette.red, _ => palette.dim };
      final paint = Paint()..color = color..style = PaintingStyle.stroke..strokeCap = StrokeCap.round..strokeWidth = e.status == 'running' ? 2.0 : 1.6;
      e.status == 'pending' ? drawDashedPath(canvas, path, paint) : canvas.drawPath(path, paint);
      final arrow = Path()..moveTo(x2 - 4, tipY - 5)..lineTo(x2, tipY)..lineTo(x2 + 4, tipY - 5);
      canvas.drawPath(arrow, Paint()..color = color..style = PaintingStyle.stroke..strokeCap = StrokeCap.round..strokeWidth = 1.6);
    }
  }

  @override
  bool shouldRepaint(covariant DagWaveConnectorPainter old) => old.edges != edges || old.waveIdx != waveIdx;
}

class DagInspectorTab extends StatefulWidget {
  const DagInspectorTab({
    super.key,
    required this.controller,
    required this.onCloseDrawer,
    this.loadAudit,
  });
  final HerdrAppController controller;
  final VoidCallback onCloseDrawer;
  final Future<Map<String, dynamic>> Function()? loadAudit;
  @override
  State<DagInspectorTab> createState() => _DagInspectorTabState();
}

class _DagInspectorTabState extends State<DagInspectorTab> {
  String _subTab = 'runs', _selectedRun = '', _selectedNode = '';
  bool _autoFollow = true;
  bool _showCompleted = false;
  List<Map<String, dynamic>> _factoryRuns = const [];

  @override
  void initState() {
    super.initState();
    _loadFactoryWorkflows();
  }

  Future<void> _loadFactoryWorkflows() async {
    try {
      final audit = await (widget.loadAudit ?? widget.controller.fetchFactoryAudit)();
      if (!mounted) return;
      final projected = projectFactoryWorkflowRuns(audit);
      if (projected.isNotEmpty || _factoryRuns.isNotEmpty) {
        setState(() => _factoryRuns = projected);
      }
    } catch (_) {
      // Optional factory workflow projection should never interrupt live DAG state.
    }
  }

  void _syncAuditWorkflows(Map<String, dynamic> audit) {
    final projected = projectFactoryWorkflowRuns(audit);
    if (!mounted) return;
    setState(() => _factoryRuns = projected);
  }

  void _openWorkflowInGraph(Map<String, dynamic> run) {
    final key = '${run['key'] ?? ''}';
    if (key.isEmpty) return;
    setState(() {
      if (run['source'] == 'factory' && !_factoryRuns.any((r) => '${r['key']}' == key)) {
        _factoryRuns = [..._factoryRuns, run];
      }
      _autoFollow = false;
      if (run['status'] != 'running' && run['status'] != 'paused') {
        _showCompleted = true;
      }
      _selectedRun = key;
      _selectedNode = '';
      _subTab = 'runs';
    });
  }

  bool _isAwaitingApproval(Map<String, dynamic> item) =>
      '${item['status'] ?? ''}' == 'paused' &&
      '${item['pauseReason'] ?? ''}' == 'awaiting_approval';

  bool _runAwaitingApproval(Map<String, dynamic> run) =>
      _isAwaitingApproval(run) ||
      ('${run['status'] ?? ''}' == 'paused' &&
          asListVal(run['nodes']).any(_isAwaitingApproval));

  ({String icon, String label, Color color}) _statusMeta(
    HerdrPalette p,
    String st, {
    String pauseReason = '',
  }) {
    if (st == 'paused' && pauseReason == 'awaiting_approval') {
      return (icon: '❚❚', label: '승인 대기', color: p.yellow);
    }
    return switch (st) {
      'running' => (icon: '●', label: 'RUNNING', color: p.yellow),
      'completed' => (icon: '✓', label: 'DONE', color: p.green),
      'failed' => (icon: '✕', label: 'FAILED', color: p.red),
      'paused' => (icon: '❚❚', label: 'PAUSED', color: p.yellow),
      'skipped' => (icon: '⊘', label: 'SKIPPED', color: p.dim),
      _ => (icon: '○', label: 'PENDING', color: p.muted),
    };
  }

  @override
  Widget build(BuildContext context) {
    final p = HerdrPalette.of(context), dag = widget.controller.dagState;
    final liveRuns = dag.runs, lib = dag.library;
    final liveKeys = liveRuns.map((r) => '${r['key']}').toSet();
    final factoryRuns = _factoryRuns.where((r) => !liveKeys.contains('${r['key']}')).toList();
    final runs = [...liveRuns, ...factoryRuns];
    final activeRuns = runs.where((r) => r['status'] == 'running' || r['status'] == 'paused').toList();
    final completedRuns = runs.where((r) => r['status'] != 'running' && r['status'] != 'paused').toList();
    final fallbackRun = dag.primaryRun ?? (runs.isNotEmpty ? runs.first : null);
    final curRun = _autoFollow
        ? fallbackRun
        : (runs.where((r) => '${r['key']}' == _selectedRun).firstOrNull ?? fallbackRun);
    final nodes = curRun != null ? asListVal(curRun['nodes']) : const <Map<String, dynamic>>[];
    final waveGraph = curRun != null ? layoutDagWaves(nodes) : (waves: const <DagWave>[], edges: const <DagEdge>[]);
    final swarmMembers = widget.controller.inspector?.swarmMembers ?? const <Map<String, dynamic>>[];
    final boardTail = curRun != null ? asListVal(curRun['boardTail']) : const <Map<String, dynamic>>[];
    final runKey = '${curRun?['key'] ?? ''}';
    final hintNode = _autoFollow && '${dag.latestFocusHint?['target_key'] ?? ''}' == runKey
        ? '${dag.latestFocusHint?['target_node'] ?? ''}'
        : '';
    final selId = (!_autoFollow && _selectedNode.startsWith('$runKey:'))
        ? _selectedNode.substring('$runKey:'.length)
        : (hintNode.isNotEmpty && nodes.any((n) => '${n['id']}' == hintNode)
            ? hintNode
            : (nodes.where((n) => n['status'] == 'paused' || n['status'] == 'running' || n['status'] == 'failed').firstOrNull?['id'] ?? nodes.firstOrNull?['id'] ?? '').toString());
    final selNode = nodes.where((n) => '${n['id']}' == selId).firstOrNull;

    Widget segTab(String id, String label, {Key? key}) {
      final on = _subTab == id;
      return InkWell(
        key: key,
        onTap: () => setState(() => _subTab = id),
        borderRadius: BorderRadius.circular(6),
        child: Container(
          padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 6),
          decoration: BoxDecoration(
            border: Border(bottom: BorderSide(color: on ? p.accent : Colors.transparent, width: 2)),
          ),
          child: Text(
            label,
            style: TextStyle(color: on ? p.fg : p.dim, fontSize: 11.5, fontWeight: on ? FontWeight.w700 : FontWeight.w500),
          ),
        ),
      );
    }

    return Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
      Container(
        padding: const EdgeInsets.fromLTRB(10, 4, 6, 0),
        decoration: BoxDecoration(border: Border(bottom: BorderSide(color: p.hairline))),
        child: Row(children: [
          Expanded(
            child: SingleChildScrollView(
              scrollDirection: Axis.horizontal,
              child: Row(children: [
                segTab('runs', runs.isNotEmpty ? '그래프 ${runs.length}' : '그래프'),
                segTab('pipeline', '파이프라인', key: const Key('dag-subtab-pipeline')),
                segTab('board', (boardTail.length + swarmMembers.length) > 0 ? '보드 ${boardTail.length + swarmMembers.length}' : '보드'),
                segTab('library', lib.isNotEmpty ? '라이브러리 ${lib.length}' : '라이브러리'),
              ]),
            ),
          ),
          const SizedBox(width: 4),
          InkWell(
            key: const Key('dag-open-canvas'),
            onTap: () => Navigator.of(context).push(CanvasStudioScreen.route(widget.controller)),
            borderRadius: BorderRadius.circular(6),
            child: Container(
              padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 4),
              decoration: BoxDecoration(
                color: p.accent.withValues(alpha: 0.12),
                borderRadius: BorderRadius.circular(6),
                border: Border.all(color: p.accent.withValues(alpha: 0.35)),
              ),
              child: Row(mainAxisSize: MainAxisSize.min, children: [
                Icon(Icons.open_in_full_rounded, size: 11, color: p.accent),
                const SizedBox(width: 4),
                Text('캔버스', style: TextStyle(color: p.accent, fontSize: 11, fontWeight: FontWeight.w700)),
              ]),
            ),
          ),
          IconButton(visualDensity: VisualDensity.compact, tooltip: '새로고침', onPressed: () { widget.controller.refreshSidePanels(); _loadFactoryWorkflows(); }, icon: Icon(Icons.refresh_rounded, size: 16, color: p.muted)),
        ]),
      ),
      Expanded(
        child: _subTab == 'pipeline'
            ? NoodlePipelineView(
                controller: widget.controller,
                loadAudit: widget.loadAudit,
                onSelectWorkflowGraph: _openWorkflowInGraph,
                onAuditLoaded: _syncAuditWorkflows,
                onQuoteCommand: (cmd) {
                  widget.controller.quoteIntoComposer(cmd);
                  widget.onCloseDrawer();
                },
              )
            : ListView(padding: const EdgeInsets.fromLTRB(12, 4, 12, 14), children: [
          if (_subTab == 'runs' && !_autoFollow && activeRuns.isNotEmpty)
            Padding(
              padding: const EdgeInsets.only(bottom: 8),
              child: ActionChip(
                key: const Key('dag-mobile-follow-rearm'),
                avatar: Icon(Icons.my_location_rounded, size: 14, color: p.accent),
                label: Text('● 활성 실행 추적 (${activeRuns.first['name'] ?? activeRuns.first['key']})', style: TextStyle(color: p.fg, fontSize: 11, fontWeight: FontWeight.w600)),
                onPressed: () => setState(() { _autoFollow = true; _selectedRun = ''; _selectedNode = ''; }),
              ),
            ),
          if (_subTab == 'runs' && runs.length > 1)
            Padding(
              padding: const EdgeInsets.only(bottom: 8),
              child: Wrap(spacing: 5, runSpacing: 5, children: [
                for (final r in activeRuns)
                  ChoiceChip(label: Text('● ${r['name'] ?? r['key']}', style: const TextStyle(fontSize: 10.5)), selected: runKey == '${r['key']}', onSelected: (_) => setState(() { _autoFollow = false; _selectedRun = '${r['key']}'; })),
                if (completedRuns.isNotEmpty && activeRuns.isNotEmpty)
                  ActionChip(label: Text('완료 ${completedRuns.length} [${_showCompleted ? '−' : '+'}]', style: const TextStyle(fontSize: 10.5)), onPressed: () => setState(() => _showCompleted = !_showCompleted)),
                if (_showCompleted || activeRuns.isEmpty)
                  for (final r in completedRuns)
                    ChoiceChip(label: Text('${r['name'] ?? r['key']}', style: const TextStyle(fontSize: 10.5)), selected: runKey == '${r['key']}', onSelected: (_) => setState(() { _autoFollow = false; _selectedRun = '${r['key']}'; })),
              ]),
            ),
          if (_subTab == 'runs' && curRun == null)
            _box(p, child: Text('활성 또는 최근 기록된 Swarm × DAG 워크플로가 없습니다.', style: TextStyle(color: p.muted, fontSize: 12))),
          if (_subTab == 'runs' && curRun != null) ...[
            _buildRunHeader(p, curRun),
            const SizedBox(height: 8),
            Container(
              padding: const EdgeInsets.all(8),
              decoration: BoxDecoration(color: p.chrome, borderRadius: BorderRadius.circular(8), border: Border.all(color: p.border)),
              child: LayoutBuilder(
                builder: (context, constraints) {
                  const minNodeWidth = 96.0;
                  const gap = 6.0;
                  var maxCols = 1;
                  for (final w in waveGraph.waves) {
                    if (w.nodes.length > maxCols) maxCols = w.nodes.length;
                  }
                  final minGraphW = maxCols * minNodeWidth + (maxCols > 1 ? (maxCols - 1) * gap : 0.0);
                  final availW = constraints.maxWidth.isFinite ? constraints.maxWidth : minGraphW;
                  final graphW = minGraphW > availW ? minGraphW : availW;
                  final graphCol = SizedBox(
                    width: graphW,
                    child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
                      for (var wIdx = 0; wIdx < waveGraph.waves.length; wIdx++) ...[
                        if (wIdx > 0) SizedBox(height: 26, width: graphW, child: CustomPaint(key: ValueKey('dag-wave-connector-$wIdx'), painter: DagWaveConnectorPainter(waveIdx: wIdx, edges: waveGraph.edges, palette: p))),
                        _buildHorizontalWaveRow(p, runKey, waveGraph.waves[wIdx], selId),
                      ],
                    ]),
                  );
                  return graphW > availW
                      ? SingleChildScrollView(scrollDirection: Axis.horizontal, child: graphCol)
                      : graphCol;
                },
              ),
            ),
            if (selNode != null) ...[const SizedBox(height: 8), _buildSelectedDetails(p, runKey, selNode)],
          ],
          if (_subTab == 'board') ..._buildBoardAndMembers(p, swarmMembers, boardTail),
          if (_subTab == 'library') ...[
            if (lib.isEmpty) Text('.omo/dags/library 에 저장된 워크플로 템플릿이 없습니다.', style: TextStyle(color: p.dim, fontSize: 12)),
            for (final item in lib)
              _box(p, margin: const EdgeInsets.only(bottom: 8), child: Row(children: [
                Expanded(child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                  Text('${item['name'] ?? ''}', style: TextStyle(color: p.fg, fontSize: 12.5, fontWeight: FontWeight.w700)),
                  if ('${item['description'] ?? ''}'.isNotEmpty) Text('${item['description']}', style: TextStyle(color: p.muted, fontSize: 11)),
                ])),
                TextButton(onPressed: () { widget.controller.quoteIntoComposer('gild dag로 ${item['name']} 워크플로 실행해줘'); widget.onCloseDrawer(); }, child: const Text('▶ 실행 인용', style: TextStyle(fontSize: 11))),
              ])),
          ],
        ]),
      ),
    ]);
  }

  Widget _buildRunHeader(HerdrPalette p, Map<String, dynamic> run) {
    final counts = asMapVal(run['counts']);
    final failed = asIntVal(counts['failed']), running = asIntVal(counts['running']), done = asIntVal(counts['completed']);
    final awaitingApproval = _runAwaitingApproval(run);
    final runKey = '${run['key'] ?? ''}';
    final act = run['status'] == 'running' ? asMapVal(run['activity']) : const <String, dynamic>{};
    final actLabel = ['${act['phase'] ?? ''}'.trim(), '${act['tool'] ?? ''}'.trim()].where((s) => s.isNotEmpty).join(' · ');
    final total = asIntVal(run['total']) > 0 ? asIntVal(run['total']) : 1;
    const cells = 10;
    final doneCells = ((done / total) * cells).round().clamp(0, cells);
    final runCells = running > 0 ? ((running / total) * cells).round().clamp(1, cells - doneCells) : 0;
    return _box(p, borderColor: awaitingApproval ? p.yellow.withValues(alpha: 0.55) : (running > 0 ? p.accent.withValues(alpha: 0.55) : p.hairline), child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
      Wrap(spacing: 6, runSpacing: 4, crossAxisAlignment: WrapCrossAlignment.center, children: [
        _chip(run['source'] == 'factory' ? 'FACTORY WORKFLOW' : 'SWARM × DAG', run['source'] == 'factory' ? p.purple : p.accent),
        if (awaitingApproval)
          KeyedSubtree(
            key: const Key('dag-run-awaiting-approval-badge'),
            child: _chip('승인 대기', p.yellow),
          ),
        if (actLabel.isNotEmpty) _chip(actLabel, p.yellow),
        Text('${run['name'] ?? run['key']}', maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(color: p.fg, fontSize: 12, fontWeight: FontWeight.w700)),
        if (failed > 0)
          InkWell(key: const Key('dag-invalidate-failed-btn'), onTap: () => widget.controller.invalidateDagRun(runKey), child: Padding(padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 2), child: Text('↻ 실패 캐시 초기화', style: TextStyle(color: p.accent, fontSize: 10.5, fontWeight: FontWeight.w700)))),
      ]),
      const SizedBox(height: 6),
      Wrap(spacing: 8, runSpacing: 4, crossAxisAlignment: WrapCrossAlignment.center, children: [
        Row(mainAxisSize: MainAxisSize.min, children: [
          for (var i = 0; i < cells; i++)
            Container(
              width: 7,
              height: 5,
              margin: const EdgeInsets.only(right: 2),
              decoration: BoxDecoration(
                color: i < doneCells ? p.green : (i < doneCells + runCells ? p.yellow : p.fg.withValues(alpha: 0.12)),
                borderRadius: BorderRadius.circular(2),
              ),
            ),
        ]),
        Text('완료 $done/${asIntVal(run['total'])}', style: TextStyle(color: p.green, fontSize: 10.5, fontWeight: FontWeight.w600)),
        if (running > 0) Text('● 실행 중 $running', style: TextStyle(color: p.yellow, fontSize: 10.5, fontWeight: FontWeight.w600)),
        if (failed > 0) Text('✕ 실패 $failed', style: TextStyle(color: p.red, fontSize: 10.5, fontWeight: FontWeight.w600)),
        if (awaitingApproval)
          ActionChip(
            key: const Key('dag-biometric-approve-canvas'),
            visualDensity: VisualDensity.compact,
            backgroundColor: p.yellow.withValues(alpha: 0.16),
            side: BorderSide(color: p.yellow.withValues(alpha: 0.55)),
            avatar: Icon(Icons.fingerprint_rounded, size: 14, color: p.yellow),
            label: Text(
              '생체 승인 → 캔버스',
              style: TextStyle(color: p.yellow, fontSize: 10.5, fontWeight: FontWeight.w700),
            ),
            onPressed: () => Navigator.of(context).push(
              CanvasStudioScreen.route(
                widget.controller,
                canvasId: runKey,
              ),
            ),
          ),
      ]),
    ]));
  }

  Widget _buildHorizontalWaveRow(HerdrPalette p, String runKey, DagWave wave, String selId) => Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
        Padding(
          padding: const EdgeInsets.only(bottom: 4),
          child: Row(children: [
            _chip('WAVE ${wave.waveNum}', wave.nodes.any((n) => n['status'] == 'running') ? p.yellow : p.accent),
            const SizedBox(width: 6),
            Text(wave.nodes.length > 1 ? '병렬 ${wave.nodes.length}' : '단일', style: TextStyle(color: p.dim, fontSize: 9.5)),
          ]),
        ),
        Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
          for (var i = 0; i < wave.nodes.length; i++) ...[if (i > 0) const SizedBox(width: 6), Expanded(child: _buildNodeBox(p, runKey, wave.nodes[i], selId))],
        ]),
      ]);

  Widget _buildNodeBox(HerdrPalette p, String runKey, Map<String, dynamic> n, String selId) {
    final nid = '${n['id'] ?? ''}', st = '${n['status'] ?? 'pending'}';
    final pauseReason = '${n['pauseReason'] ?? ''}';
    final awaiting = _isAwaitingApproval(n);
    final meta = _statusMeta(p, st, pauseReason: pauseReason);
    final selected = nid == selId;
    final deps = (n['deps'] is List) ? (n['deps'] as List).map((e) => '$e').toList() : const <String>[];
    final line2 = ['${n['route'] ?? ''}'.isNotEmpty ? '${n['route']}' : meta.label, if (n['elapsedSec'] != null) '${n['elapsedSec']}s'].join(' · ');
    return InkWell(
      onTap: () => setState(() { _autoFollow = false; _selectedRun = runKey; _selectedNode = '$runKey:$nid'; }),
      borderRadius: BorderRadius.circular(7),
      child: Container(
        padding: const EdgeInsets.symmetric(horizontal: 7, vertical: 6),
        decoration: BoxDecoration(color: selected ? p.accent.withValues(alpha: 0.14) : p.raised, borderRadius: BorderRadius.circular(7), border: Border.all(color: selected ? p.accent : (st == 'failed' ? p.red : (awaiting || st == 'running' ? p.yellow : p.border)))),
        child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          Row(children: [
            Text(meta.icon, style: TextStyle(color: meta.color, fontSize: 10, fontWeight: FontWeight.w700)),
            const SizedBox(width: 4),
            Expanded(child: Text(nid, maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(color: p.fg, fontSize: 11, fontWeight: FontWeight.w700))),
            if (n['cached'] == true) Text('⚡', style: TextStyle(color: p.green, fontSize: 9.5)),
          ]),
          if (awaiting) ...[
            const SizedBox(height: 3),
            KeyedSubtree(
              key: Key('dag-node-awaiting-approval-$nid'),
              child: _chip('승인 대기', p.yellow),
            ),
          ],
          const SizedBox(height: 2),
          Text(line2, maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(color: st == 'failed' ? p.red : (awaiting ? p.yellow : p.muted), fontSize: 9.5)),
          Text(deps.isNotEmpty ? '← ${deps.join(', ')}' : 'Start node', maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(color: p.dim, fontSize: 9)),
        ]),
      ),
    );
  }

  Widget _buildSelectedDetails(HerdrPalette p, String runKey, Map<String, dynamic> n) {
    final nid = '${n['id'] ?? ''}', st = '${n['status'] ?? 'pending'}';
    final awaiting = _isAwaitingApproval(n);
    final meta = _statusMeta(p, st, pauseReason: '${n['pauseReason'] ?? ''}');
    final detail = '${n['error'] ?? ''}'.isNotEmpty ? '${n['error']}' : '${n['preview'] ?? ''}';
    return _box(p, borderColor: (awaiting ? p.yellow : p.accent).withValues(alpha: 0.5), child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
      Wrap(spacing: 6, runSpacing: 4, crossAxisAlignment: WrapCrossAlignment.center, children: [
        Text('${meta.icon} ${meta.label}', style: TextStyle(color: meta.color, fontSize: 10.5, fontWeight: FontWeight.w700)),
        Text(nid, maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(color: p.fg, fontSize: 12, fontWeight: FontWeight.w700)),
        InkWell(onTap: () { widget.controller.quoteIntoComposer('[DAG $runKey / $nid] ${detail.isNotEmpty ? detail : meta.label}'); widget.onCloseDrawer(); }, child: Text('↩ 인용', style: TextStyle(color: p.accent, fontSize: 10.5, fontWeight: FontWeight.w700))),
        InkWell(onTap: () => Navigator.of(context).push(CanvasStudioScreen.route(widget.controller, canvasId: runKey)), child: Text('캔버스 편집', style: TextStyle(color: p.muted, fontSize: 10.5, fontWeight: FontWeight.w600))),
      ]),
      const SizedBox(height: 5),
      Wrap(spacing: 5, runSpacing: 4, children: [
        if (awaiting) _chip('승인 대기', p.yellow),
        if ('${n['mode'] ?? ''}'.isNotEmpty) _chip('${n['mode']}'.toUpperCase(), p.accent),
        if ('${n['route'] ?? ''}'.isNotEmpty) _chip('${n['route']}', p.muted),
        if ('${n['model'] ?? ''}'.isNotEmpty) _chip('${n['model']}', p.fg),
        if ('${n['laneAddress'] ?? ''}'.isNotEmpty) _chip('hc:${n['laneAddress']}', p.accent),
        if ('${n['channel'] ?? ''}'.isNotEmpty) _chip('#${n['channel']}', p.purple),
        if (n['cached'] == true) _chip('⚡ 캐시', p.green),
      ]),
      if (detail.isNotEmpty) Padding(padding: const EdgeInsets.only(top: 6), child: Text(detail, style: TextStyle(color: st == 'failed' ? p.red : p.muted, fontSize: 11))),
    ]));
  }

  List<Widget> _buildBoardAndMembers(HerdrPalette p, List<Map<String, dynamic>> members, List<Map<String, dynamic>> boardTail) => [
        if (members.isEmpty && boardTail.isEmpty) Text('활성 Swarm 멤버 또는 보드 메시지가 없습니다.', style: TextStyle(color: p.dim, fontSize: 12)),
        for (final m in members)
          ListTile(dense: true, tileColor: p.raised, title: Text('${m['name'] ?? ''}', style: TextStyle(color: p.fg, fontSize: 12.5, fontWeight: FontWeight.w600)), subtitle: Text('${m['state'] ?? m['phase'] ?? ''} · ${m['model'] ?? ''}', style: TextStyle(color: p.muted, fontSize: 11))),
        for (final b in boardTail.reversed)
          _box(p, margin: const EdgeInsets.only(top: 6), child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
            Text('${b['sender'] ?? b['channel'] ?? 'board'}', style: TextStyle(color: p.accent, fontSize: 10.5, fontWeight: FontWeight.w700)),
            const SizedBox(height: 2),
            Text('${b['text'] ?? b['preview'] ?? ''}', style: TextStyle(color: p.fg, fontSize: 11.5)),
          ])),
      ];

  Widget _box(HerdrPalette p, {required Widget child, Color? borderColor, EdgeInsets? margin}) => Container(
        margin: margin,
        padding: const EdgeInsets.all(9),
        decoration: BoxDecoration(color: p.raised, borderRadius: BorderRadius.circular(8), border: Border.all(color: borderColor ?? p.border)),
        child: child,
      );

  Widget _chip(String text, Color color) => Container(
        padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 1.5),
        decoration: BoxDecoration(color: color.withValues(alpha: 0.14), borderRadius: BorderRadius.circular(4), border: Border.all(color: color.withValues(alpha: 0.4))),
        child: Text(text, style: TextStyle(color: color, fontSize: 9.5, fontWeight: FontWeight.w700)),
      );
}
