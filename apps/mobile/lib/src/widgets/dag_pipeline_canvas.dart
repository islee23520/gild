import 'dart:math' as math;
import 'package:flutter/material.dart';
import '../inspector_models.dart';
import '../teammate_avatars.dart';
import '../theme.dart';
import 'git_graph_painter.dart';

final RegExp _kPrepRe = RegExp(
  r'\b(?:coord|orchestr|plan|design|arch|prep|concept|spec|trigger|owner|research|explore)',
  caseSensitive: false,
);
final RegExp _kVerifyRe = RegExp(
  r'\b(?:verif|review|gate|audit|monitor|qa|test|check|ship|approv|rollback)',
  caseSensitive: false,
);
const List<String> _kLoopPills = ['plan', 'code', 'test', 'gate'];

bool isLoopCardNode(Map<String, dynamic> n) {
  if ('${n['mode'] ?? ''}' == 'loop') return true;
  final hay = '${n['id'] ?? ''} ${n['label'] ?? ''} ${n['route'] ?? ''}';
  return _kVerifyRe.hasMatch(hay);
}

int _classifySwarmStage(Map<String, dynamic> n) {
  final hay = '${n['id'] ?? ''} ${n['label'] ?? ''} ${n['route'] ?? ''} ${n['role'] ?? ''}';
  if (_kVerifyRe.hasMatch(hay)) return 2;
  if (_kPrepRe.hasMatch(hay)) return 0;
  return 1;
}

String _stageStatusOf(List<Map<String, dynamic>> items) {
  if (items.any((n) => '${n['status'] ?? ''}' == 'failed')) return 'failed';
  if (items.any((n) => '${n['status'] ?? ''}' == 'paused')) return 'paused';
  if (items.any((n) => '${n['status'] ?? ''}' == 'running' || '${n['status'] ?? ''}' == 'completed')) return 'running';
  return 'pending';
}

String _stageHeaderLabel(int colIdx, int totalCols, List<Map<String, dynamic>> items, bool isSwarm) {
  if (isSwarm) {
    final rawCh = items
        .map((n) => '${n['channel'] ?? ''}'.trim())
        .firstWhere((c) => c.isNotEmpty, orElse: () => 'default')
        .replaceFirst(RegExp(r'^#+'), '');
    return 'AGY /SWARM · #${rawCh.toUpperCase()}';
  }
  final allVerify = items.isNotEmpty &&
      items.every((n) => _kVerifyRe.hasMatch('${n['id'] ?? ''} ${n['label'] ?? ''} ${n['route'] ?? ''}'));
  if (allVerify) return 'VERIFY · MONITOR';
  if (colIdx == 0 && items.any((n) => _kPrepRe.hasMatch('${n['id'] ?? ''} ${n['label'] ?? ''} ${n['route'] ?? ''}'))) {
    return 'ORCH · PREP';
  }
  if (colIdx == totalCols - 1 &&
      totalCols > 1 &&
      items.any((n) => _kVerifyRe.hasMatch('${n['id'] ?? ''} ${n['label'] ?? ''} ${n['route'] ?? ''}'))) {
    return 'VERIFY · GATE';
  }
  return 'STAGE ${colIdx + 1} · ${items.length}';
}

class _PipelineStage {
  const _PipelineStage({
    required this.index,
    required this.waveNum,
    required this.label,
    required this.isSwarmCluster,
    required this.nodes,
  });
  final int index;
  final int waveNum;
  final String label;
  final bool isSwarmCluster;
  final List<Map<String, dynamic>> nodes;
}

class DagWaveConnectorPainter extends CustomPainter {
  const DagWaveConnectorPainter({
    required this.waveIdx,
    required this.edges,
    required this.palette,
    this.horizontal = false,
    this.status = 'pending',
    this.sourceCount = 1,
    this.targetCount = 1,
  });

  final int waveIdx;
  final List<DagEdge> edges;
  final HerdrPalette palette;
  final bool horizontal;
  final String status;
  final int sourceCount;
  final int targetCount;

  Color _toneFor(String st) => switch (st) {
        'running' || 'completed' => palette.green,
        'failed' => palette.red,
        'paused' => palette.yellow,
        _ => palette.dim,
      };

  @override
  void paint(Canvas canvas, Size size) {
    final stageEdges = edges.where((e) => e.toWaveIndex == waveIdx).toList();
    final effStatus = stageEdges.any((e) => e.status == 'failed')
        ? 'failed'
        : (stageEdges.any((e) => e.status == 'paused')
            ? 'paused'
            : (stageEdges.any((e) => e.status == 'running' || e.status == 'completed') ? 'running' : status));
    final col = _toneFor(effStatus);
    final isPending = effStatus == 'pending';
    final paint = Paint()
      ..color = col
      ..style = PaintingStyle.stroke
      ..strokeCap = StrokeCap.round
      ..strokeWidth = isPending ? 1.4 : 1.8;

    if (!horizontal) {
      final cx = size.width / 2;
      final tipY = size.height - 2;
      final path = Path()
        ..moveTo(cx, 1)
        ..lineTo(cx, tipY - 2);
      if (isPending) {
        drawDashedPath(canvas, path, paint);
      } else {
        canvas.drawPath(path, paint);
      }
      final arrow = Path()
        ..moveTo(cx - 4, tipY - 6)
        ..lineTo(cx, tipY)
        ..lineTo(cx + 4, tipY - 6);
      canvas.drawPath(arrow, paint);
      return;
    }

    // Horizontal orthogonal bus trunk (Desktop dag-graph-view busTransitions parity).
    final busX = size.width / 2;
    final srcN = math.max(1, sourceCount);
    final dstN = math.max(1, targetCount);
    final srcYs = [for (var i = 0; i < srcN; i++) size.height * (i + 0.5) / srcN];
    final dstYs = [for (var i = 0; i < dstN; i++) size.height * (i + 0.5) / dstN];
    final allYs = [...srcYs, ...dstYs];
    final minY = allYs.reduce(math.min);
    final maxY = allYs.reduce(math.max);

    void drawSeg(Path p) => isPending ? drawDashedPath(canvas, p, paint) : canvas.drawPath(p, paint);

    if ((maxY - minY).abs() > 1) {
      drawSeg(Path()
        ..moveTo(busX, minY)
        ..lineTo(busX, maxY));
    }
    for (final y in srcYs) {
      drawSeg(Path()
        ..moveTo(0, y)
        ..lineTo(busX, y));
    }
    for (final y in dstYs) {
      drawSeg(Path()
        ..moveTo(busX, y)
        ..lineTo(size.width - 3, y));
      final arrow = Path()
        ..moveTo(size.width - 8, y - 3.5)
        ..lineTo(size.width - 2, y)
        ..lineTo(size.width - 8, y + 3.5);
      canvas.drawPath(arrow, paint);
    }
  }

  @override
  bool shouldRepaint(covariant DagWaveConnectorPainter old) =>
      old.edges != edges ||
      old.waveIdx != waveIdx ||
      old.horizontal != horizontal ||
      old.status != status ||
      old.sourceCount != sourceCount ||
      old.targetCount != targetCount;
}

class _FeedbackRailPainter extends CustomPainter {
  const _FeedbackRailPainter({required this.color});
  final Color color;

  @override
  void paint(Canvas canvas, Size size) {
    final paint = Paint()
      ..color = color.withValues(alpha: 0.5)
      ..style = PaintingStyle.stroke
      ..strokeWidth = 1.2
      ..strokeCap = StrokeCap.round;
    final leftX = math.min(64.0, size.width * 0.14);
    final rightX = math.max(size.width - 64.0, size.width * 0.86);
    final railY = size.height - 4;
    final path = Path()
      ..moveTo(rightX, 0)
      ..lineTo(rightX, railY)
      ..lineTo(leftX, railY)
      ..lineTo(leftX, 2);
    drawDashedPath(canvas, path, paint);
    final arrow = Path()
      ..moveTo(leftX - 3.5, 6)
      ..lineTo(leftX, 1)
      ..lineTo(leftX + 3.5, 6);
    canvas.drawPath(arrow, paint);
  }

  @override
  bool shouldRepaint(covariant _FeedbackRailPainter old) => old.color != color;
}

class DagPipelineCanvas extends StatelessWidget {
  const DagPipelineCanvas({
    super.key,
    required this.run,
    required this.runKey,
    required this.nodes,
    required this.waveGraph,
    required this.selectedNodeId,
    required this.palette,
    required this.onSelectNode,
  });

  final Map<String, dynamic> run;
  final String runKey;
  final List<Map<String, dynamic>> nodes;
  final ({List<DagWave> waves, List<DagEdge> edges}) waveGraph;
  final String selectedNodeId;
  final HerdrPalette palette;
  final ValueChanged<String> onSelectNode;

  List<_PipelineStage> _buildStages() {
    final rawWaves = waveGraph.waves;
    List<List<Map<String, dynamic>>> rawCols;
    final isFlat = rawWaves.length == 1 && nodes.length >= 3 && waveGraph.edges.isEmpty;
    if (isFlat) {
      final buckets = [<Map<String, dynamic>>[], <Map<String, dynamic>>[], <Map<String, dynamic>>[]];
      for (final n in nodes) {
        buckets[_classifySwarmStage(n)].add(n);
      }
      final nonEmpty = buckets.where((b) => b.isNotEmpty).toList();
      rawCols = nonEmpty.length >= 2 ? nonEmpty : rawWaves.map((w) => w.nodes).toList();
    } else {
      rawCols = rawWaves.map((w) => w.nodes).toList();
    }

    final isSwarmRun = '${run['kind'] ?? ''}' == 'swarm' ||
        '${run['kind'] ?? ''}' == 'hybrid' ||
        nodes.any((n) => '${n['mode'] ?? ''}' == 'swarm_group');

    bool isClusterCol(List<Map<String, dynamic>> items, int ci) =>
        isSwarmRun &&
        items.any((n) => '${n['mode'] ?? ''}' == 'swarm_group') &&
        (rawCols.length == 1 ||
            ci == math.min(1, rawCols.length - 1) ||
            items.every((n) => !_kPrepRe.hasMatch('${n['id'] ?? ''}') && !_kVerifyRe.hasMatch('${n['id'] ?? ''}')));

    return [
      for (var ci = 0; ci < rawCols.length; ci++)
        _PipelineStage(
          index: ci,
          waveNum: ci < rawWaves.length ? rawWaves[ci].waveNum : ci + 1,
          label: _stageHeaderLabel(ci, rawCols.length, rawCols[ci], isClusterCol(rawCols[ci], ci)),
          isSwarmCluster: isClusterCol(rawCols[ci], ci),
          nodes: rawCols[ci],
        ),
    ];
  }

  @override
  Widget build(BuildContext context) {
    final stages = _buildStages();
    if (stages.isEmpty) {
      return Padding(
        padding: const EdgeInsets.all(10),
        child: Text('표시할 파이프라인 노드가 없습니다.', style: TextStyle(color: palette.muted, fontSize: 11)),
      );
    }

    return LayoutBuilder(
      builder: (context, constraints) {
        final availW = constraints.maxWidth.isFinite ? constraints.maxWidth : 340.0;
        if (availW < 450) {
          return _buildVerticalPipeline(stages, availW);
        }
        return _buildHorizontalPipeline(stages, availW);
      },
    );
  }

  Widget _buildVerticalPipeline(List<_PipelineStage> stages, double availW) {
    final twoCol = availW >= 290;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        for (var i = 0; i < stages.length; i++) ...[
          if (i > 0)
            SizedBox(
              height: 24,
              child: CustomPaint(
                key: ValueKey('dag-wave-connector-$i'),
                painter: DagWaveConnectorPainter(
                  waveIdx: i,
                  edges: waveGraph.edges,
                  palette: palette,
                  horizontal: false,
                  status: _stageStatusOf(stages[i - 1].nodes),
                ),
              ),
            ),
          _buildStageBlock(stages[i], twoCol: twoCol, compact: true),
        ],
      ],
    );
  }

  Widget _buildHorizontalPipeline(List<_PipelineStage> stages, double availW) {
    const colGap = 36.0;
    final nCols = stages.length;
    final fitW = (availW - colGap * math.max(0, nCols - 1)) / nCols;
    final cardW = fitW.clamp(156.0, 210.0);
    final maxNodesInCol = stages.fold<int>(1, (acc, s) => math.max(acc, s.nodes.length));
    final bodyH = math.max(76.0, maxNodesInCol * 84.0);
    final hasFeedback = stages.length >= 3 && stages.last.nodes.any(isLoopCardNode);

    final row = Row(
      crossAxisAlignment: CrossAxisAlignment.center,
      mainAxisSize: MainAxisSize.min,
      children: [
        for (var i = 0; i < stages.length; i++) ...[
          if (i > 0)
            SizedBox(
              width: colGap,
              height: bodyH,
              child: CustomPaint(
                key: ValueKey('dag-wave-connector-$i'),
                painter: DagWaveConnectorPainter(
                  waveIdx: i,
                  edges: waveGraph.edges,
                  palette: palette,
                  horizontal: true,
                  status: _stageStatusOf(stages[i - 1].nodes),
                  sourceCount: stages[i - 1].nodes.length,
                  targetCount: stages[i].nodes.length,
                ),
              ),
            ),
          SizedBox(
            width: cardW,
            child: _buildStageBlock(stages[i], twoCol: false, compact: availW < 700),
          ),
        ],
      ],
    );

    final totalW = nCols * cardW + math.max(0, nCols - 1) * colGap;
    final content = Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      mainAxisSize: MainAxisSize.min,
      children: [
        row,
        if (hasFeedback)
          SizedBox(
            width: totalW,
            height: 18,
            child: CustomPaint(painter: _FeedbackRailPainter(color: palette.muted)),
          ),
      ],
    );

    return totalW > availW + 2
        ? SingleChildScrollView(scrollDirection: Axis.horizontal, child: content)
        : content;
  }

  Widget _buildStageBlock(_PipelineStage stage, {required bool twoCol, required bool compact}) {
    final p = palette;
    final st = _stageStatusOf(stage.nodes);
    final isPrep = stage.index == 0 || stage.label.contains('PREP');
    final isVerify = stage.label.contains('VERIFY') || stage.label.contains('GATE');
    final sky = p.isDark ? const Color(0xFF38BDF8) : const Color(0xFF0284C7);
    final violet = p.isDark ? const Color(0xFFA78BFA) : const Color(0xFF7C5CFF);
    final tone = switch (st) {
      'failed' => p.red,
      'paused' => p.yellow,
      _ => (isVerify || st == 'running' && stage.nodes.every((n) => '${n['status'] ?? ''}' == 'completed')
          ? p.green
          : (stage.isSwarmCluster || stage.index == 1 ? violet : (isPrep ? sky : p.accent))),
    };
    final subtitle = switch (st) {
      'failed' => 'needs attention',
      'paused' => 'waiting for approval',
      _ => isVerify
          ? 'checks & ships'
          : (stage.isSwarmCluster ? 'agents build in parallel' : (isPrep ? 'prepares the task' : '${stage.nodes.length} steps')),
    };
    final header = Padding(
      padding: const EdgeInsets.only(bottom: 8, left: 2, right: 2),
      child: Row(
        children: [
          Container(
            width: 6,
            height: 6,
            decoration: BoxDecoration(color: tone, shape: BoxShape.circle),
          ),
          const SizedBox(width: 6),
          Flexible(
            child: Text(
              stage.label,
              maxLines: 1,
              overflow: TextOverflow.ellipsis,
              style: TextStyle(
                color: p.fg,
                fontSize: 10.5,
                fontWeight: FontWeight.w800,
                letterSpacing: -0.1,
              ),
            ),
          ),
          const SizedBox(width: 6),
          Flexible(
            child: Text(
              subtitle,
              maxLines: 1,
              overflow: TextOverflow.ellipsis,
              style: TextStyle(color: p.muted, fontSize: 9.5),
            ),
          ),
          const SizedBox(width: 6),
          Text(
            'WAVE ${stage.waveNum}',
            style: TextStyle(
              color: p.dim,
              fontSize: 8.5,
              fontWeight: FontWeight.w600,
            ),
          ),
        ],
      ),
    );

    Widget cards;
    if (twoCol && stage.nodes.length >= 2) {
      final rows = <Widget>[];
      for (var i = 0; i < stage.nodes.length; i += 2) {
        final pair = stage.nodes.sublist(i, math.min(i + 2, stage.nodes.length));
        rows.add(
          Padding(
            padding: EdgeInsets.only(top: i > 0 ? 6 : 0),
            child: Row(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Expanded(child: _buildNodeCard(pair[0], compact: compact)),
                if (pair.length > 1) ...[
                  const SizedBox(width: 6),
                  Expanded(child: _buildNodeCard(pair[1], compact: compact)),
                ] else
                  const Expanded(child: SizedBox.shrink()),
              ],
            ),
          ),
        );
      }
      cards = Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: rows);
    } else {
      cards = Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          for (var i = 0; i < stage.nodes.length; i++)
            Padding(
              padding: EdgeInsets.only(top: i > 0 ? 6 : 0),
              child: _buildNodeCard(stage.nodes[i], compact: compact),
            ),
        ],
      );
    }

    return Container(
      padding: const EdgeInsets.fromLTRB(9, 8, 9, 9),
      decoration: BoxDecoration(
        color: tone.withValues(alpha: 0.045),
        borderRadius: BorderRadius.circular(18),
        border: Border.all(color: tone.withValues(alpha: 0.52), width: 1.5),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        mainAxisSize: MainAxisSize.min,
        children: [header, cards],
      ),
    );
  }

  Widget _buildNodeCard(Map<String, dynamic> n, {required bool compact}) {
    final p = palette;
    final nid = '${n['id'] ?? ''}';
    final label = '${n['label'] ?? nid}';
    final st = '${n['status'] ?? 'pending'}';
    final pauseReason = '${n['pauseReason'] ?? ''}';
    final awaiting = st == 'paused' && pauseReason == 'awaiting_approval';
    final isRun = st == 'running';
    final isDone = st == 'completed';
    final isFail = st == 'failed';
    final isPause = st == 'paused';
    final isWait = !isRun && !isDone && !isFail && !isPause;
    final selected = nid == selectedNodeId;

    final ringCol = isFail
        ? p.red
        : (isPause ? p.yellow : ((isRun || isDone) ? p.green : p.border));
    final borderCol = selected
        ? p.accent
        : (isFail ? p.red : (awaiting ? p.yellow : (isRun ? p.green.withValues(alpha: 0.55) : p.border)));

    final seed = '${n['laneAddress'] ?? n['conversationId'] ?? nid}';
    final teammate = teammateForKey(seed);
    final modelStr = '${n['model'] ?? ''}'.trim();
    final durStr = n['elapsedSec'] != null ? '${n['elapsedSec']}s' : '';
    final fallbackLabel = awaiting
        ? '승인 대기'
        : switch (st) {
            'running' => 'RUNNING',
            'completed' => 'DONE',
            'failed' => 'FAILED',
            'paused' => 'PAUSED',
            _ => 'PENDING',
          };
    final showPills = isLoopCardNode(n);
    final litPill = isDone ? 3 : (isRun ? 2 : (isPause ? 3 : -1));
    final avSize = compact ? 32.0 : 38.0;

    return InkWell(
      onTap: () => onSelectNode(nid),
      borderRadius: BorderRadius.circular(16),
      child: Container(
        padding: EdgeInsets.symmetric(horizontal: compact ? 8 : 10, vertical: compact ? 7 : 8),
        decoration: BoxDecoration(
          color: selected
              ? p.accent.withValues(alpha: 0.14)
              : (isFail ? p.red.withValues(alpha: 0.09) : (p.isDark ? p.surface : p.bg)),
          borderRadius: BorderRadius.circular(16),
          border: Border.all(color: borderCol, width: selected ? 1.5 : 1),
        ),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          mainAxisSize: MainAxisSize.min,
          children: [
            Row(
              children: [
                Stack(
                  clipBehavior: Clip.none,
                  children: [
                    Container(
                      padding: const EdgeInsets.all(2),
                      decoration: BoxDecoration(
                        shape: BoxShape.circle,
                        color: p.chrome,
                        border: Border.all(color: ringCol, width: 2),
                      ),
                      child: TeammateAvatarBadge(
                        teammate: teammate,
                        size: avSize,
                        showRing: false,
                      ),
                    ),
                    Positioned(
                      top: -3,
                      right: -3,
                      child: Container(
                        width: 15,
                        height: 15,
                        alignment: Alignment.center,
                        decoration: BoxDecoration(
                          color: p.fg,
                          shape: BoxShape.circle,
                        ),
                        child: Text(
                          isWait ? '·' : (isDone ? '✓' : '●'),
                          style: TextStyle(color: p.bg, fontSize: 8, fontWeight: FontWeight.w800),
                        ),
                      ),
                    ),
                  ],
                ),
                const SizedBox(width: 7),
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    mainAxisSize: MainAxisSize.min,
                    children: [
                      Row(
                        children: [
                          Expanded(
                            child: Text(
                              label,
                              maxLines: 1,
                              overflow: TextOverflow.ellipsis,
                              style: TextStyle(
                                color: p.fg,
                                fontSize: compact ? 10.5 : 11.5,
                                fontWeight: FontWeight.w700,
                              ),
                            ),
                          ),
                          if (n['cached'] == true)
                            Text('⚡', style: TextStyle(color: p.green, fontSize: 9)),
                        ],
                      ),
                      const SizedBox(height: 2),
                      Row(
                        children: [
                          Text(
                            fallbackLabel,
                            style: TextStyle(
                              color: isFail ? p.red : (awaiting || isRun ? p.yellow : (isDone ? p.green : p.muted)),
                              fontSize: compact ? 8.5 : 9,
                              fontWeight: FontWeight.w700,
                            ),
                          ),
                          if (durStr.isNotEmpty || modelStr.isNotEmpty) ...[
                            const SizedBox(width: 4),
                            Expanded(
                              child: Text(
                                '· ${[if (durStr.isNotEmpty) durStr, if (modelStr.isNotEmpty) modelStr].join(' · ')}',
                                maxLines: 1,
                                overflow: TextOverflow.ellipsis,
                                style: TextStyle(color: p.muted, fontSize: compact ? 8.5 : 9),
                              ),
                            ),
                          ],
                        ],
                      ),
                    ],
                  ),
                ),
              ],
            ),
            if (awaiting) ...[
              const SizedBox(height: 4),
              Container(
                key: Key('dag-node-awaiting-approval-$nid'),
                padding: const EdgeInsets.symmetric(horizontal: 5, vertical: 1.5),
                decoration: BoxDecoration(
                  color: p.yellow.withValues(alpha: 0.14),
                  borderRadius: BorderRadius.circular(4),
                  border: Border.all(color: p.yellow.withValues(alpha: 0.4)),
                ),
                child: Text(
                  '승인 대기',
                  style: TextStyle(color: p.yellow, fontSize: 9, fontWeight: FontWeight.w700),
                ),
              ),
            ],
            if (showPills) ...[
              const SizedBox(height: 5),
              Row(
                children: [
                  for (var idx = 0; idx < _kLoopPills.length; idx++) ...[
                    if (idx > 0) const SizedBox(width: 3),
                    Expanded(
                      child: Container(
                        height: 15,
                        alignment: Alignment.center,
                        decoration: BoxDecoration(
                          color: (idx <= litPill && !isWait)
                              ? p.green.withValues(alpha: 0.16)
                              : p.bg.withValues(alpha: 0.45),
                          borderRadius: BorderRadius.circular(4),
                          border: Border.all(
                            color: (idx <= litPill && !isWait)
                                ? p.green.withValues(alpha: 0.5)
                                : p.border,
                          ),
                        ),
                        child: Text(
                          _kLoopPills[idx],
                          maxLines: 1,
                          overflow: TextOverflow.clip,
                          style: TextStyle(
                            color: (idx <= litPill && !isWait) ? p.green : p.muted,
                            fontSize: 7.5,
                            fontWeight: FontWeight.w600,
                          ),
                        ),
                      ),
                    ),
                  ],
                ],
              ),
            ],
          ],
        ),
      ),
    );
  }
}
