import 'package:flutter/material.dart';
import '../app_controller.dart';
import '../inspector_models.dart';
import '../teammate_avatars.dart';
import '../theme.dart';
import 'canvas_studio_screen.dart';
import 'dag_pipeline_canvas.dart';
import 'noodle_pipeline_view.dart';

export 'dag_pipeline_canvas.dart' show DagWaveConnectorPainter;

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
              child: _hairlinePill(
                p,
                key: const Key('dag-mobile-follow-rearm'),
                icon: Icons.my_location_rounded,
                iconColor: p.accent,
                label: '● 활성 실행 추적 (${activeRuns.first['name'] ?? activeRuns.first['key']})',
                active: true,
                onTap: () => setState(() { _autoFollow = true; _selectedRun = ''; _selectedNode = ''; }),
              ),
            ),
          if (_subTab == 'runs' && runs.length > 1)
            Padding(
              padding: const EdgeInsets.only(bottom: 8),
              child: Wrap(spacing: 6, runSpacing: 5, children: [
                for (final r in activeRuns)
                  _hairlinePill(
                    p,
                    label: '● ${r['name'] ?? r['key']}',
                    active: runKey == '${r['key']}',
                    onTap: () => setState(() { _autoFollow = false; _selectedRun = '${r['key']}'; }),
                  ),
                if (completedRuns.isNotEmpty && activeRuns.isNotEmpty)
                  _hairlinePill(
                    p,
                    label: '완료 ${completedRuns.length} [${_showCompleted ? '−' : '+'}]',
                    active: _showCompleted,
                    onTap: () => setState(() => _showCompleted = !_showCompleted),
                  ),
                if (_showCompleted || activeRuns.isEmpty)
                  for (final r in completedRuns)
                    _hairlinePill(
                      p,
                      label: '${r['name'] ?? r['key']}',
                      active: runKey == '${r['key']}',
                      onTap: () => setState(() { _autoFollow = false; _selectedRun = '${r['key']}'; }),
                    ),
              ]),
            ),
          if (_subTab == 'runs' && curRun == null)
            _box(p, child: Text('활성 또는 최근 기록된 Swarm × DAG 워크플로가 없습니다.', style: TextStyle(color: p.muted, fontSize: 12))),
          if (_subTab == 'runs' && curRun != null) ...[
            _buildRunHeader(p, curRun),
            const SizedBox(height: 8),
            DagPipelineCanvas(
              run: curRun,
              runKey: runKey,
              nodes: nodes,
              waveGraph: waveGraph,
              selectedNodeId: selId,
              palette: p,
              onSelectNode: (nid) => setState(() {
                _autoFollow = false;
                _selectedRun = runKey;
                _selectedNode = '$runKey:$nid';
              }),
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
    const trackW = 56.0;
    final doneW = ((done / total) * trackW).clamp(0.0, trackW);
    final runW = running > 0 ? ((running / total) * trackW).clamp(6.0, trackW - doneW) : 0.0;
    return _box(p, borderColor: awaitingApproval ? p.border : (running > 0 ? p.accent.withValues(alpha: 0.45) : p.hairline), child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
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
      const SizedBox(height: 7),
      Wrap(spacing: 8, runSpacing: 5, crossAxisAlignment: WrapCrossAlignment.center, children: [
        ClipRRect(
          borderRadius: BorderRadius.circular(99),
          child: Container(
            width: trackW,
            height: 3,
            color: p.fg.withValues(alpha: 0.12),
            child: Row(
              children: [
                if (doneW > 0) Container(width: doneW, height: 3, color: p.green),
                if (runW > 0) Container(width: runW, height: 3, color: p.yellow),
              ],
            ),
          ),
        ),
        Text('완료 $done/${asIntVal(run['total'])}', style: TextStyle(color: p.green, fontSize: 10.5, fontWeight: FontWeight.w600)),
        if (running > 0) Text('● 실행 중 $running', style: TextStyle(color: p.yellow, fontSize: 10.5, fontWeight: FontWeight.w600)),
        if (failed > 0) Text('✕ 실패 $failed', style: TextStyle(color: p.red, fontSize: 10.5, fontWeight: FontWeight.w600)),
      ]),
      if (awaitingApproval) ...[
        const SizedBox(height: 8),
        Container(
          padding: const EdgeInsets.symmetric(horizontal: 11, vertical: 9),
          decoration: BoxDecoration(
            color: p.isDark ? p.surface : p.bg,
            borderRadius: BorderRadius.circular(16),
            border: Border.all(color: p.border),
          ),
          child: Row(
            children: [
              Container(width: 6, height: 6, decoration: BoxDecoration(color: p.yellow, shape: BoxShape.circle)),
              const SizedBox(width: 7),
              Expanded(
                child: Text(
                  '오너 생체 승인 대기 중',
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: TextStyle(color: p.fg, fontSize: 11.5, fontWeight: FontWeight.w700),
                ),
              ),
              const SizedBox(width: 6),
              InkWell(
                key: const Key('dag-biometric-approve-canvas'),
                borderRadius: BorderRadius.circular(10),
                onTap: () => Navigator.of(context).push(
                  CanvasStudioScreen.route(
                    widget.controller,
                    canvasId: runKey,
                  ),
                ),
                child: Container(
                  padding: const EdgeInsets.symmetric(horizontal: 11, vertical: 6),
                  decoration: BoxDecoration(
                    color: p.monoPrimaryBg,
                    borderRadius: BorderRadius.circular(10),
                  ),
                  child: Row(
                    mainAxisSize: MainAxisSize.min,
                    children: [
                      Icon(Icons.fingerprint_rounded, size: 13, color: p.monoPrimaryFg),
                      const SizedBox(width: 4),
                      Text(
                        '생체 승인 → 캔버스',
                        style: TextStyle(color: p.monoPrimaryFg, fontSize: 10.5, fontWeight: FontWeight.w700),
                      ),
                    ],
                  ),
                ),
              ),
            ],
          ),
        ),
      ],
    ]));
  }

  Widget _hairlinePill(
    HerdrPalette p, {
    Key? key,
    IconData? icon,
    Color? iconColor,
    required String label,
    required bool active,
    required VoidCallback onTap,
  }) =>
      InkWell(
        key: key,
        onTap: onTap,
        borderRadius: BorderRadius.circular(99),
        child: Container(
          padding: const EdgeInsets.symmetric(horizontal: 9, vertical: 4),
          decoration: BoxDecoration(
            color: active ? p.fg.withValues(alpha: 0.08) : Colors.transparent,
            borderRadius: BorderRadius.circular(99),
            border: Border.all(color: active ? p.accent.withValues(alpha: 0.5) : p.hairline),
          ),
          child: Row(
            mainAxisSize: MainAxisSize.min,
            children: [
              if (icon != null) ...[
                Icon(icon, size: 13, color: iconColor ?? p.muted),
                const SizedBox(width: 4),
              ],
              Flexible(
                child: Text(
                  label,
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: TextStyle(
                    color: active ? p.fg : p.muted,
                    fontSize: 10.5,
                    fontWeight: active ? FontWeight.w600 : FontWeight.w500,
                  ),
                ),
              ),
            ],
          ),
        ),
      );

  Widget _buildSelectedDetails(HerdrPalette p, String runKey, Map<String, dynamic> n) {
    final nid = '${n['id'] ?? ''}', st = '${n['status'] ?? 'pending'}';
    final rawLabel = '${n['label'] ?? nid}';
    final dispLabel = formatDagNodeTitle(rawLabel);
    final awaiting = _isAwaitingApproval(n);
    final meta = _statusMeta(p, st, pauseReason: '${n['pauseReason'] ?? ''}');
    final detail = '${n['error'] ?? ''}'.isNotEmpty ? '${n['error']}' : '${n['preview'] ?? ''}';
    final laneAddr = '${n['laneAddress'] ?? ''}'.trim();
    final subMeta = [
      if ('${n['model'] ?? ''}'.trim().isNotEmpty) '${n['model']}'.trim()
      else if ('${n['route'] ?? ''}'.trim().isNotEmpty) '${n['route']}'.trim(),
      if (laneAddr.isNotEmpty) laneAddr,
      if (n['elapsedSec'] != null) '${n['elapsedSec']}s',
    ].join(' · ');
    final seed = '${n['laneAddress'] ?? n['conversationId'] ?? nid}';
    final teammate = teammateForKey(seed);

    return Container(
      padding: const EdgeInsets.all(12),
      decoration: BoxDecoration(
        color: p.isDark ? p.surface : p.bg,
        borderRadius: BorderRadius.circular(16),
        border: Border.all(color: (awaiting ? p.yellow : p.border)),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Container(
                padding: const EdgeInsets.all(1.5),
                decoration: BoxDecoration(
                  shape: BoxShape.circle,
                  border: Border.all(color: meta.color, width: 1.5),
                ),
                child: TeammateAvatarBadge(teammate: teammate, size: 30, showRing: false),
              ),
              const SizedBox(width: 9),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Row(
                      children: [
                        Container(
                          padding: const EdgeInsets.symmetric(horizontal: 7, vertical: 1.5),
                          decoration: BoxDecoration(
                            color: meta.color.withValues(alpha: 0.14),
                            borderRadius: BorderRadius.circular(99),
                          ),
                          child: Text(meta.label, style: TextStyle(color: meta.color, fontSize: 9.5, fontWeight: FontWeight.w700)),
                        ),
                        if (subMeta.isNotEmpty) ...[
                          const SizedBox(width: 6),
                          Expanded(
                            child: Text(
                              subMeta,
                              maxLines: 1,
                              overflow: TextOverflow.ellipsis,
                              style: TextStyle(color: p.muted, fontSize: 10),
                            ),
                          ),
                        ],
                      ],
                    ),
                    const SizedBox(height: 4),
                    Text(
                      dispLabel,
                      maxLines: 3,
                      overflow: TextOverflow.ellipsis,
                      style: TextStyle(color: p.fg, fontSize: 12.5, fontWeight: FontWeight.w700, height: 1.25),
                    ),
                  ],
                ),
              ),
            ],
          ),
          const SizedBox(height: 8),
          Wrap(
            spacing: 6,
            runSpacing: 5,
            children: [
              if (laneAddr.isNotEmpty)
                _hairlinePill(
                  p,
                  icon: Icons.terminal_rounded,
                  iconColor: p.accent,
                  label: '터미널',
                  active: false,
                  onTap: () {
                    widget.controller.selectSession(laneAddr);
                    widget.onCloseDrawer();
                  },
                ),
              _hairlinePill(
                p,
                icon: Icons.reply_rounded,
                label: '인용',
                active: false,
                onTap: () {
                  widget.controller.quoteIntoComposer('[DAG $runKey / $nid] ${detail.isNotEmpty ? detail : meta.label}');
                  widget.onCloseDrawer();
                },
              ),
              _hairlinePill(
                p,
                icon: Icons.open_in_new_rounded,
                label: '캔버스 편집',
                active: false,
                onTap: () => Navigator.of(context).push(CanvasStudioScreen.route(widget.controller, canvasId: runKey)),
              ),
              if (awaiting) _chip('승인 대기', p.yellow),
              if ('${n['channel'] ?? ''}'.isNotEmpty) _chip('#${n['channel']}', p.purple),
              if (n['cached'] == true) _chip('⚡ 캐시', p.green),
            ],
          ),
          if (detail.isNotEmpty)
            Padding(
              padding: const EdgeInsets.only(top: 7),
              child: Text(detail, style: TextStyle(color: st == 'failed' ? p.red : p.muted, fontSize: 11)),
            ),
        ],
      ),
    );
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
