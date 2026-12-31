import 'package:flutter/material.dart';
import '../app_controller.dart';
import '../inspector_models.dart';
import '../theme.dart';

/// Projects OpenFactory `factory/workflows/*.md` definitions from `/api/factory/audit`
/// into `DagInspectorTab`-compatible run maps with topological `wave` and `deps`,
/// so `layoutDagWaves` and `DagWaveConnectorPainter` render real 2D bezier graphs.
List<Map<String, dynamic>> projectFactoryWorkflowRuns(Map<String, dynamic>? audit) {
  if (audit == null) return const [];
  final factory = asMapVal(audit['factory']);
  final workflows = asListVal(factory['workflows']);
  if (workflows.isEmpty) return const [];

  final runs = <Map<String, dynamic>>[];
  for (var wIdx = 0; wIdx < workflows.length; wIdx++) {
    final wf = workflows[wIdx];
    final wfName = '${wf['name'] ?? 'workflow-${wIdx + 1}'}'.trim();
    if (wfName.isEmpty) continue;
    final file = '${wf['file'] ?? ''}'.trim();
    final rawSteps = asListVal(wf['steps']);
    if (rawSteps.isEmpty) continue;

    final stepIds = <String>[];
    final seenIds = <String>{};
    final nameToId = <String, String>{};
    final idToIndex = <String, int>{};
    final stepById = <String, Map<String, dynamic>>{};

    for (var i = 0; i < rawSteps.length; i++) {
      final s = rawSteps[i];
      var baseId = '${s['name'] ?? ''}'.trim();
      if (baseId.isEmpty) baseId = 'step-${i + 1}';
      var id = baseId;
      var suffix = 2;
      while (!seenIds.add(id)) {
        id = '$baseId-$suffix';
        suffix += 1;
      }
      stepIds.add(id);
      nameToId.putIfAbsent(baseId.toLowerCase(), () => id);
      nameToId[id.toLowerCase()] = id;
      idToIndex[id] = i;
      stepById[id] = s;
    }

    final depsById = <String, List<String>>{for (final id in stepIds) id: <String>[]};
    final retryTargetsById = <String, List<String>>{for (final id in stepIds) id: <String>[]};
    var hasForwardEdge = false;

    for (var i = 0; i < stepIds.length; i++) {
      final srcId = stepIds[i];
      final rawNext = stepById[srcId]?['next'];
      final nextList = rawNext is List ? rawNext.map((e) => '$e'.trim()).where((s) => s.isNotEmpty) : const <String>[];
      for (final targetName in nextList) {
        final dstId = nameToId[targetName.toLowerCase()];
        if (dstId == null || dstId == srcId) continue;
        final dstIdx = idToIndex[dstId]!;
        if (dstIdx <= i) {
          if (!retryTargetsById[srcId]!.contains(dstId)) {
            retryTargetsById[srcId]!.add(dstId);
          }
          continue;
        }
        hasForwardEdge = true;
        if (!depsById[dstId]!.contains(srcId)) {
          depsById[dstId]!.add(srcId);
        }
      }
    }

    // Fall back to a sequential pipeline if workflow steps omitted `Next:` links.
    if (!hasForwardEdge && stepIds.length > 1) {
      for (var i = 1; i < stepIds.length; i++) {
        depsById[stepIds[i]]!.add(stepIds[i - 1]);
      }
    }

    final waveMemo = <String, int>{};
    final visiting = <String>{};
    int computeWave(String id) {
      final cached = waveMemo[id];
      if (cached != null) return cached;
      if (!visiting.add(id)) return 1;
      var w = 1;
      for (final dep in depsById[id] ?? const <String>[]) {
        final candidate = computeWave(dep) + 1;
        if (candidate > w) w = candidate;
      }
      visiting.remove(id);
      return waveMemo[id] = w;
    }

    final nodes = <Map<String, dynamic>>[];
    for (final id in stepIds) {
      final s = stepById[id]!;
      final by = '${s['by'] ?? ''}'.trim();
      final asks = '${s['asks'] ?? ''}'.trim();
      final retries = retryTargetsById[id] ?? const <String>[];
      final previewParts = <String>[
        if (asks.isNotEmpty) '승인 게이트: $asks',
        if (retries.isNotEmpty) '재시도 → ${retries.join(', ')}',
      ];
      if (previewParts.isEmpty && file.isNotEmpty) {
        previewParts.add(file);
      }
      nodes.add({
        'id': id,
        'wave': computeWave(id),
        'deps': List<String>.from(depsById[id] ?? const <String>[]),
        'route': by.isNotEmpty ? by : 'factory',
        'mode': 'factory',
        'status': 'pending',
        'preview': previewParts.join(' · '),
      });
    }

    runs.add({
      'key': 'factory:$wfName',
      'name': 'factory/$wfName',
      'source': 'factory',
      'file': file,
      'status': 'pending',
      'total': nodes.length,
      'counts': {
        'completed': 0,
        'running': 0,
        'failed': 0,
        'pending': nodes.length,
      },
      'nodes': nodes,
      'boardTail': const <Map<String, dynamic>>[],
    });
  }
  return runs;
}

class _StageItem {
  const _StageItem({
    required this.name,
    required this.status,
    this.role = '',
    this.model = '',
    this.hasGate = false,
  });

  final String name;
  final String status;
  final String role;
  final String model;
  final bool hasGate;
}

/// Noodle (`poteto/noodle`) StageRail & OpenFactory pipeline inspector view.
class NoodlePipelineView extends StatefulWidget {
  const NoodlePipelineView({
    super.key,
    this.controller,
    this.loadAudit,
    this.onSelectWorkflowGraph,
    this.onQuoteCommand,
    this.onAuditLoaded,
  });

  final HerdrAppController? controller;
  final Future<Map<String, dynamic>> Function()? loadAudit;
  final ValueChanged<Map<String, dynamic>>? onSelectWorkflowGraph;
  final ValueChanged<String>? onQuoteCommand;
  final ValueChanged<Map<String, dynamic>>? onAuditLoaded;

  @override
  State<NoodlePipelineView> createState() => _NoodlePipelineViewState();
}

class _NoodlePipelineViewState extends State<NoodlePipelineView> {
  bool _loading = false;
  String? _error;
  Map<String, dynamic>? _audit;

  @override
  void initState() {
    super.initState();
    _refresh();
  }

  Future<void> _refresh() async {
    final loader = widget.loadAudit ??
        (widget.controller != null ? () => widget.controller!.fetchFactoryAudit() : null);
    if (loader == null || _loading) return;
    setState(() {
      _loading = true;
      _error = null;
    });
    try {
      final res = await loader();
      if (!mounted) return;
      if (res['ok'] == false) {
        setState(() {
          _error = '${res['error'] ?? '파이프라인 데이터를 불러오지 못했습니다.'}';
          _loading = false;
        });
        return;
      }
      setState(() {
        _audit = res;
        _error = null;
        _loading = false;
      });
      widget.onAuditLoaded?.call(res);
    } catch (err) {
      if (!mounted) return;
      setState(() {
        _error = '$err';
        _loading = false;
      });
    }
  }

  Color _statusColor(HerdrPalette p, String rawStatus) {
    switch (rawStatus.trim().toLowerCase()) {
      case 'completed':
      case 'done':
      case 'passed':
      case 'merged':
      case 'approved':
        return p.green;
      case 'running':
      case 'active':
      case 'working':
      case 'in_progress':
      case 'paused':
        return p.yellow;
      case 'failed':
      case 'error':
      case 'blocked':
      case 'rejected':
        return p.red;
      case 'review':
      case 'ready':
      case 'gate':
        return p.purple;
      default:
        return p.dim;
    }
  }

  String _statusLabel(String rawStatus) {
    switch (rawStatus.trim().toLowerCase()) {
      case 'completed':
      case 'done':
        return 'DONE';
      case 'running':
      case 'active':
      case 'working':
      case 'in_progress':
        return 'RUN';
      case 'failed':
      case 'error':
        return 'FAIL';
      case 'blocked':
        return 'BLOCKED';
      case 'paused':
        return 'PAUSE';
      case 'review':
      case 'ready':
        return 'REVIEW';
      case 'merged':
        return 'MERGED';
      case 'approved':
        return 'APPROVED';
      default:
        return rawStatus.trim().isEmpty ? 'PENDING' : rawStatus.trim().toUpperCase();
    }
  }

  String _shortTimestamp(String rawTs) {
    final s = rawTs.trim();
    if (s.isEmpty) return '';
    final dt = DateTime.tryParse(s);
    if (dt != null) {
      final hh = dt.hour.toString().padLeft(2, '0');
      final mm = dt.minute.toString().padLeft(2, '0');
      return '$hh:$mm';
    }
    return s.length > 10 ? s.substring(0, 10) : s;
  }

  @override
  Widget build(BuildContext context) {
    final p = HerdrPalette.of(context);
    final noodle = asMapVal(_audit?['noodle']);
    final noodleOrders = asListVal(noodle['orders']);
    final noodleReviews = asListVal(noodle['reviews']);
    final noodleEvents = asListVal(noodle['events']);
    final factoryWorkflows = asListVal(asMapVal(_audit?['factory'])['workflows']);
    final projectedRuns = projectFactoryWorkflowRuns(_audit);

    final liveDagRuns = widget.controller?.dagState.runs ?? const <Map<String, dynamic>>[];
    final swarmMembers = widget.controller?.inspector?.swarmMembers ?? const <Map<String, dynamic>>[];
    final gitWorktrees = widget.controller?.gitState.worktrees ?? const <Map<String, dynamic>>[];

    final mergedEvents = <Map<String, dynamic>>[
      ...noodleEvents,
      for (final run in liveDagRuns)
        for (final msg in asListVal(run['boardTail']))
          {
            'ts': '${msg['ts'] ?? msg['time'] ?? ''}',
            'actor': '${msg['sender'] ?? msg['channel'] ?? run['name'] ?? 'dag'}',
            'text': '${msg['text'] ?? msg['preview'] ?? ''}',
          },
    ].where((e) => '${e['text'] ?? ''}'.trim().isNotEmpty).toList();

    final hasAnyRail = noodleOrders.isNotEmpty || liveDagRuns.isNotEmpty || projectedRuns.isNotEmpty;

    return SingleChildScrollView(
      key: const Key('noodle-pipeline-view'),
      padding: const EdgeInsets.fromLTRB(12, 4, 12, 14),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          _buildHeader(
            p,
            orderCount: noodleOrders.length,
            liveRunCount: liveDagRuns.length,
            workflowCount: projectedRuns.length,
          ),
          if (_error != null) ...[
            const SizedBox(height: 8),
            _box(
              p,
              borderColor: p.red.withValues(alpha: 0.5),
              child: Text(_error!, style: TextStyle(color: p.red, fontSize: 11)),
            ),
          ],
          if (!hasAnyRail && !_loading && _error == null) ...[
            const SizedBox(height: 8),
            _box(
              p,
              child: Text(
                '표시할 Noodle 주문(.noodle/orders.json), 실시간 Swarm × DAG 실행, 또는 factory/workflows/*.md 파이프라인이 없습니다.',
                style: TextStyle(color: p.muted, fontSize: 11.5, height: 1.35),
              ),
            ),
          ],
          if (noodleOrders.isNotEmpty) ...[
            const SizedBox(height: 10),
            _sectionHeader(p, 'NOODLE ORDERS', noodleOrders.length, p.accent),
            const SizedBox(height: 6),
            for (var i = 0; i < noodleOrders.length; i++) ...[
              if (i > 0) const SizedBox(height: 8),
              _buildNoodleOrderCard(p, noodleOrders[i]),
            ],
          ],
          if (liveDagRuns.isNotEmpty || swarmMembers.isNotEmpty) ...[
            const SizedBox(height: 10),
            _sectionHeader(p, 'LIVE SWARM × DAG', liveDagRuns.length, p.yellow),
            const SizedBox(height: 6),
            for (var i = 0; i < liveDagRuns.length; i++) ...[
              if (i > 0) const SizedBox(height: 8),
              _buildLiveDagRailCard(p, liveDagRuns[i]),
            ],
            if (swarmMembers.isNotEmpty) ...[
              if (liveDagRuns.isNotEmpty) const SizedBox(height: 8),
              _buildSwarmMembersStrip(p, swarmMembers),
            ],
          ],
          if (projectedRuns.isNotEmpty) ...[
            const SizedBox(height: 10),
            _sectionHeader(p, 'FACTORY WORKFLOWS', projectedRuns.length, p.purple),
            const SizedBox(height: 6),
            for (var i = 0; i < projectedRuns.length; i++) ...[
              if (i > 0) const SizedBox(height: 8),
              _buildFactoryWorkflowCard(
                p,
                projectedRuns[i],
                factoryWorkflows.firstWhere(
                  (w) => 'factory:${'${w['name'] ?? ''}'.trim()}' == '${projectedRuns[i]['key'] ?? ''}',
                  orElse: () => const <String, dynamic>{},
                ),
              ),
            ],
          ],
          if (noodleReviews.isNotEmpty || gitWorktrees.isNotEmpty) ...[
            const SizedBox(height: 10),
            _sectionHeader(
              p,
              'WORKTREE · REVIEW QUEUE',
              noodleReviews.length + gitWorktrees.length,
              p.green,
            ),
            const SizedBox(height: 6),
            _buildReviewAndWorktreeQueue(p, noodleReviews, gitWorktrees),
          ],
          if (mergedEvents.isNotEmpty) ...[
            const SizedBox(height: 10),
            _sectionHeader(p, 'LIVE EVENT FEED', mergedEvents.length, p.muted),
            const SizedBox(height: 6),
            _buildEventFeed(p, mergedEvents),
          ],
        ],
      ),
    );
  }

  Widget _buildHeader(
    HerdrPalette p, {
    required int orderCount,
    required int liveRunCount,
    required int workflowCount,
  }) {
    return _box(
      p,
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              Icon(Icons.linear_scale_rounded, size: 16, color: p.accent),
              const SizedBox(width: 6),
              Expanded(
                child: Text(
                  'StageRail · 파이프라인',
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: TextStyle(color: p.fg, fontSize: 12, fontWeight: FontWeight.w700),
                ),
              ),
              IconButton(
                key: const Key('noodle-pipeline-refresh-btn'),
                visualDensity: VisualDensity.compact,
                padding: const EdgeInsets.all(2),
                constraints: const BoxConstraints(minWidth: 26, minHeight: 26),
                tooltip: '파이프라인 새로고침',
                onPressed: _loading ? null : _refresh,
                icon: _loading
                    ? SizedBox(
                        width: 13,
                        height: 13,
                        child: CircularProgressIndicator(strokeWidth: 2, color: p.accent),
                      )
                    : Icon(Icons.refresh_rounded, size: 16, color: p.muted),
              ),
            ],
          ),
          const SizedBox(height: 4),
          Wrap(
            spacing: 5,
            runSpacing: 4,
            children: [
              _chip('Orders $orderCount', orderCount > 0 ? p.accent : p.dim),
              _chip('Live DAG $liveRunCount', liveRunCount > 0 ? p.yellow : p.dim),
              _chip('Workflows $workflowCount', workflowCount > 0 ? p.purple : p.dim),
            ],
          ),
        ],
      ),
    );
  }

  Widget _buildNoodleOrderCard(HerdrPalette p, Map<String, dynamic> order) {
    final id = '${order['id'] ?? ''}'.trim();
    final title = '${order['title'] ?? id}'.trim();
    final status = '${order['status'] ?? 'pending'}'.trim();
    final branch = '${order['branch'] ?? ''}'.trim();
    final rawStages = asListVal(order['stages']);
    final stages = rawStages
        .map(
          (s) => _StageItem(
            name: '${s['name'] ?? ''}'.trim(),
            status: '${s['status'] ?? 'pending'}'.trim(),
            role: '${s['role'] ?? ''}'.trim(),
            model: '${s['model'] ?? ''}'.trim(),
          ),
        )
        .where((s) => s.name.isNotEmpty)
        .toList();
    final statusColor = _statusColor(p, status);

    return _box(
      p,
      key: Key('noodle-order-card-$id'),
      borderColor: status == 'running' ? p.yellow.withValues(alpha: 0.65) : p.border,
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              _dot(statusColor),
              const SizedBox(width: 6),
              Expanded(
                child: Text(
                  title.isNotEmpty ? title : id,
                  maxLines: 2,
                  overflow: TextOverflow.ellipsis,
                  style: TextStyle(color: p.fg, fontSize: 12, fontWeight: FontWeight.w700),
                ),
              ),
              const SizedBox(width: 6),
              _chip(_statusLabel(status), statusColor),
            ],
          ),
          if (branch.isNotEmpty || id.isNotEmpty) ...[
            const SizedBox(height: 5),
            Wrap(
              spacing: 5,
              runSpacing: 4,
              children: [
                if (id.isNotEmpty) _chip('#$id', p.dim),
                if (branch.isNotEmpty) _branchChip(p, branch),
              ],
            ),
          ],
          if (stages.isNotEmpty) ...[
            const SizedBox(height: 8),
            _buildStageRail(p, stages),
          ],
          if (widget.onQuoteCommand != null) ...[
            const SizedBox(height: 6),
            Wrap(
              spacing: 6,
              runSpacing: 4,
              children: [
                _actionBtn(
                  p,
                  label: '실행 인용',
                  icon: Icons.format_quote_rounded,
                  color: p.accent,
                  onTap: () => widget.onQuoteCommand?.call('Noodle 주문 $id ($title) 상태를 확인하고 이어서 진행해줘'),
                ),
              ],
            ),
          ],
        ],
      ),
    );
  }

  Widget _buildLiveDagRailCard(HerdrPalette p, Map<String, dynamic> run) {
    final key = '${run['key'] ?? ''}'.trim();
    final name = '${run['name'] ?? key}'.trim();
    final status = '${run['status'] ?? 'pending'}'.trim();
    final counts = asMapVal(run['counts']);
    final done = asIntVal(counts['completed']);
    final total = asIntVal(run['total']);
    final nodes = asListVal(run['nodes']);
    final stages = nodes
        .map(
          (n) => _StageItem(
            name: '${n['id'] ?? ''}'.trim(),
            status: '${n['status'] ?? 'pending'}'.trim(),
            role: '${n['route'] ?? ''}'.trim(),
            model: '${n['model'] ?? ''}'.trim(),
          ),
        )
        .where((s) => s.name.isNotEmpty)
        .toList();
    final stColor = _statusColor(p, status);

    return _box(
      p,
      key: Key('live-dag-rail-$key'),
      borderColor: status == 'running' ? p.accent.withValues(alpha: 0.7) : p.border,
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              _dot(stColor),
              const SizedBox(width: 6),
              Expanded(
                child: Text(
                  name.isNotEmpty ? name : 'DAG Run',
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: TextStyle(color: p.fg, fontSize: 12, fontWeight: FontWeight.w700),
                ),
              ),
              const SizedBox(width: 6),
              _chip('$done/$total', stColor),
            ],
          ),
          if (stages.isNotEmpty) ...[
            const SizedBox(height: 8),
            _buildStageRail(p, stages),
          ],
          if (widget.onSelectWorkflowGraph != null) ...[
            const SizedBox(height: 6),
            Wrap(
              spacing: 6,
              runSpacing: 4,
              children: [
                _actionBtn(
                  p,
                  label: '그래프로 보기',
                  icon: Icons.account_tree_outlined,
                  color: p.accent,
                  onTap: () => widget.onSelectWorkflowGraph?.call(run),
                ),
              ],
            ),
          ],
        ],
      ),
    );
  }

  Widget _buildSwarmMembersStrip(HerdrPalette p, List<Map<String, dynamic>> members) {
    return _box(
      p,
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text(
            '활성 Swarm 멤버 (${members.length})',
            style: TextStyle(color: p.muted, fontSize: 10.5, fontWeight: FontWeight.w700),
          ),
          const SizedBox(height: 6),
          Wrap(
            spacing: 5,
            runSpacing: 5,
            children: [
              for (final m in members)
                _chip(
                  [
                    '${m['name'] ?? 'member'}',
                    if ('${m['state'] ?? m['phase'] ?? ''}'.trim().isNotEmpty)
                      '${m['state'] ?? m['phase']}',
                  ].join(' · '),
                  _statusColor(p, '${m['state'] ?? m['phase'] ?? 'working'}'),
                ),
            ],
          ),
        ],
      ),
    );
  }

  Widget _buildFactoryWorkflowCard(
    HerdrPalette p,
    Map<String, dynamic> projectedRun,
    Map<String, dynamic> rawWorkflow,
  ) {
    final wfName = '${rawWorkflow['name'] ?? projectedRun['name'] ?? 'workflow'}'
        .replaceFirst(RegExp(r'^factory/'), '')
        .trim();
    final rawSteps = asListVal(rawWorkflow['steps']);
    final nodes = asListVal(projectedRun['nodes']);
    final stages = rawSteps.isNotEmpty
        ? rawSteps
            .map(
              (s) => _StageItem(
                name: '${s['name'] ?? ''}'.trim(),
                status: '${s['asks'] ?? ''}'.trim().isNotEmpty ? 'gate' : 'pending',
                role: '${s['by'] ?? ''}'.trim(),
                hasGate: '${s['asks'] ?? ''}'.trim().isNotEmpty,
              ),
            )
            .where((s) => s.name.isNotEmpty)
            .toList()
        : nodes
            .map(
              (n) => _StageItem(
                name: '${n['id'] ?? ''}'.trim(),
                status: '${n['status'] ?? 'pending'}'.trim(),
                role: '${n['route'] ?? ''}'.trim(),
              ),
            )
            .where((s) => s.name.isNotEmpty)
            .toList();

    return _box(
      p,
      key: Key('factory-workflow-card-$wfName'),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              Icon(Icons.account_tree_outlined, size: 14, color: p.purple),
              const SizedBox(width: 6),
              Expanded(
                child: Text(
                  'factory/$wfName',
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: TextStyle(color: p.fg, fontSize: 12, fontWeight: FontWeight.w700),
                ),
              ),
              const SizedBox(width: 6),
              _chip('${stages.length}단계', p.purple),
            ],
          ),
          if (stages.isNotEmpty) ...[
            const SizedBox(height: 8),
            _buildStageRail(p, stages),
          ],
          const SizedBox(height: 7),
          Wrap(
            spacing: 6,
            runSpacing: 5,
            children: [
              _actionBtn(
                p,
                key: Key('factory-view-graph-$wfName'),
                label: '그래프로 보기',
                icon: Icons.hub_outlined,
                color: p.accent,
                onTap: () => widget.onSelectWorkflowGraph?.call(projectedRun),
              ),
              _actionBtn(
                p,
                key: Key('factory-quote-cmd-$wfName'),
                label: '실행 인용',
                icon: Icons.play_arrow_rounded,
                color: p.purple,
                onTap: () => widget.onQuoteCommand?.call('factory/$wfName 워크플로 실행해줘'),
              ),
            ],
          ),
        ],
      ),
    );
  }

  Widget _buildStageRail(HerdrPalette p, List<_StageItem> stages) {
    return SingleChildScrollView(
      scrollDirection: Axis.horizontal,
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.center,
        children: [
          for (var i = 0; i < stages.length; i++) ...[
            if (i > 0)
              Container(
                width: 18,
                height: 1.5,
                margin: const EdgeInsets.symmetric(horizontal: 2),
                color: _connectorColor(p, stages[i - 1].status, stages[i].status),
              ),
            _buildStageNode(p, stages[i]),
          ],
        ],
      ),
    );
  }

  Color _connectorColor(HerdrPalette p, String prevStatus, String nextStatus) {
    final prev = prevStatus.trim().toLowerCase();
    final next = nextStatus.trim().toLowerCase();
    if (next == 'failed' || next == 'blocked') return p.red.withValues(alpha: 0.7);
    if (next == 'running' || next == 'working' || next == 'active') return p.yellow.withValues(alpha: 0.8);
    if (prev == 'completed' || prev == 'done') return p.green.withValues(alpha: 0.75);
    return p.border;
  }

  Widget _buildStageNode(HerdrPalette p, _StageItem stage) {
    final color = _statusColor(p, stage.status);
    final roleOrModel = [
      if (stage.role.isNotEmpty) stage.role,
      if (stage.model.isNotEmpty && stage.model != stage.role) stage.model,
    ].join(' · ');

    return Container(
      constraints: const BoxConstraints(maxWidth: 160),
      padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 5),
      decoration: BoxDecoration(
        color: p.chrome,
        borderRadius: BorderRadius.circular(8),
        border: Border.all(
          color: stage.status == 'running' || stage.status == 'failed'
              ? color.withValues(alpha: 0.65)
              : p.border,
        ),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        mainAxisSize: MainAxisSize.min,
        children: [
          Row(
            mainAxisSize: MainAxisSize.min,
            children: [
              _dot(color),
              const SizedBox(width: 5),
              Flexible(
                child: Text(
                  stage.name,
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: TextStyle(color: p.fg, fontSize: 11, fontWeight: FontWeight.w600),
                ),
              ),
              if (stage.hasGate) ...[
                const SizedBox(width: 4),
                Icon(Icons.verified_user_outlined, size: 11, color: p.purple),
              ],
            ],
          ),
          if (roleOrModel.isNotEmpty) ...[
            const SizedBox(height: 3),
            Container(
              padding: const EdgeInsets.symmetric(horizontal: 5, vertical: 1),
              decoration: BoxDecoration(
                color: p.quietWash,
                borderRadius: BorderRadius.circular(4),
              ),
              child: Text(
                roleOrModel,
                maxLines: 1,
                overflow: TextOverflow.ellipsis,
                style: TextStyle(color: p.muted, fontSize: 9.5, fontWeight: FontWeight.w600),
              ),
            ),
          ],
        ],
      ),
    );
  }

  Widget _buildReviewAndWorktreeQueue(
    HerdrPalette p,
    List<Map<String, dynamic>> reviews,
    List<Map<String, dynamic>> worktrees,
  ) {
    return _box(
      p,
      key: const Key('noodle-review-queue'),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          for (var i = 0; i < reviews.length; i++) ...[
            if (i > 0) Divider(height: 12, color: p.hairline),
            _buildReviewItem(p, reviews[i]),
          ],
          if (reviews.isNotEmpty && worktrees.isNotEmpty) Divider(height: 12, color: p.hairline),
          for (var i = 0; i < worktrees.length; i++) ...[
            if (i > 0) Divider(height: 10, color: p.hairline),
            _buildWorktreeItem(p, worktrees[i]),
          ],
        ],
      ),
    );
  }

  Widget _buildReviewItem(HerdrPalette p, Map<String, dynamic> rev) {
    final id = '${rev['id'] ?? ''}'.trim();
    final title = '${rev['title'] ?? id}'.trim();
    final branch = '${rev['branch'] ?? ''}'.trim();
    final status = '${rev['status'] ?? 'pending'}'.trim();
    final color = _statusColor(p, status);

    return Column(
      key: Key('noodle-review-$id'),
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Row(
          children: [
            _dot(color),
            const SizedBox(width: 6),
            Expanded(
              child: Text(
                title,
                maxLines: 2,
                overflow: TextOverflow.ellipsis,
                style: TextStyle(color: p.fg, fontSize: 11.5, fontWeight: FontWeight.w600),
              ),
            ),
            const SizedBox(width: 6),
            _chip(_statusLabel(status), color),
          ],
        ),
        if (branch.isNotEmpty) ...[
          const SizedBox(height: 4),
          _branchChip(p, branch),
        ],
      ],
    );
  }

  Widget _buildWorktreeItem(HerdrPalette p, Map<String, dynamic> wt) {
    final branch = '${wt['branch'] ?? wt['head'] ?? 'detached'}'.trim();
    final wtPath = '${wt['path'] ?? ''}'.trim();
    return Wrap(
      spacing: 6,
      runSpacing: 4,
      crossAxisAlignment: WrapCrossAlignment.center,
      children: [
        _branchChip(p, branch),
        if (wtPath.isNotEmpty)
          Text(
            wtPath,
            maxLines: 1,
            overflow: TextOverflow.ellipsis,
            style: TextStyle(color: p.dim, fontSize: 10, fontFamily: 'monospace'),
          ),
      ],
    );
  }

  Widget _buildEventFeed(HerdrPalette p, List<Map<String, dynamic>> events) {
    return _box(
      p,
      key: const Key('noodle-event-feed'),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          for (var i = 0; i < events.length; i++) ...[
            if (i > 0) Divider(height: 10, color: p.hairline),
            _buildEventRow(p, events[i]),
          ],
        ],
      ),
    );
  }

  Widget _buildEventRow(HerdrPalette p, Map<String, dynamic> ev) {
    final actor = '${ev['actor'] ?? ''}'.trim();
    final ts = _shortTimestamp('${ev['ts'] ?? ''}');
    final text = '${ev['text'] ?? ''}'.trim();
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Wrap(
          spacing: 6,
          runSpacing: 3,
          crossAxisAlignment: WrapCrossAlignment.center,
          children: [
            if (actor.isNotEmpty) _chip(actor, p.accent),
            if (ts.isNotEmpty)
              Text(
                ts,
                style: TextStyle(color: p.dim, fontSize: 9.5, fontFamily: 'monospace'),
              ),
          ],
        ),
        if (text.isNotEmpty) ...[
          const SizedBox(height: 3),
          Text(
            text,
            style: TextStyle(color: p.fg, fontSize: 11, height: 1.35),
          ),
        ],
      ],
    );
  }

  Widget _sectionHeader(HerdrPalette p, String title, int count, Color color) => Row(
        children: [
          Expanded(
            child: Text(
              title,
              maxLines: 1,
              overflow: TextOverflow.ellipsis,
              style: TextStyle(color: p.muted, fontSize: 10, fontWeight: FontWeight.w700, letterSpacing: 0.4),
            ),
          ),
          const SizedBox(width: 6),
          _chip('$count', color),
        ],
      );

  Widget _branchChip(HerdrPalette p, String branch) => Container(
        padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 2),
        decoration: BoxDecoration(
          color: p.quietWash,
          borderRadius: BorderRadius.circular(5),
          border: Border.all(color: p.border),
        ),
        child: Row(
          mainAxisSize: MainAxisSize.min,
          children: [
            Icon(Icons.call_split_rounded, size: 11, color: p.dim),
            const SizedBox(width: 3),
            Flexible(
              child: Text(
                branch,
                maxLines: 1,
                overflow: TextOverflow.ellipsis,
                style: TextStyle(color: p.muted, fontSize: 9.5, fontFamily: 'monospace'),
              ),
            ),
          ],
        ),
      );

  Widget _actionBtn(
    HerdrPalette p, {
    Key? key,
    required String label,
    required IconData icon,
    required Color color,
    required VoidCallback onTap,
  }) =>
      InkWell(
        key: key,
        onTap: onTap,
        borderRadius: BorderRadius.circular(6),
        child: Container(
          padding: const EdgeInsets.symmetric(horizontal: 7, vertical: 4),
          decoration: BoxDecoration(
            color: color.withValues(alpha: 0.12),
            borderRadius: BorderRadius.circular(6),
            border: Border.all(color: color.withValues(alpha: 0.35)),
          ),
          child: Row(
            mainAxisSize: MainAxisSize.min,
            children: [
              Icon(icon, size: 12, color: color),
              const SizedBox(width: 4),
              Text(
                label,
                style: TextStyle(color: color, fontSize: 10.5, fontWeight: FontWeight.w700),
              ),
            ],
          ),
        ),
      );

  Widget _dot(Color color) => Container(
        width: 7,
        height: 7,
        decoration: BoxDecoration(color: color, shape: BoxShape.circle),
      );

  Widget _box(HerdrPalette p, {Key? key, required Widget child, Color? borderColor}) => Container(
        key: key,
        padding: const EdgeInsets.all(9),
        decoration: BoxDecoration(
          color: p.raised,
          borderRadius: BorderRadius.circular(8),
          border: Border.all(color: borderColor ?? p.border),
        ),
        child: child,
      );

  Widget _chip(String text, Color color) => Container(
        padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 1.5),
        decoration: BoxDecoration(
          color: color.withValues(alpha: 0.14),
          borderRadius: BorderRadius.circular(4),
          border: Border.all(color: color.withValues(alpha: 0.4)),
        ),
        child: Text(
          text,
          maxLines: 1,
          overflow: TextOverflow.ellipsis,
          style: TextStyle(color: color, fontSize: 9.5, fontWeight: FontWeight.w700),
        ),
      );
}
