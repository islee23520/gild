import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import '../app_controller.dart';
import '../git_lanes.dart';
import '../inspector_models.dart';
import '../theme.dart';

List<Color> gitLanePalette(HerdrPalette p) =>
    [p.accent, p.green, p.purple, p.yellow, const Color(0xFF7DCFFF), p.red, const Color(0xFF73DACA), const Color(0xFFFF9E64)];

void drawDashedPath(Canvas canvas, Path path, Paint paint, [double dash = 3.0, double gap = 3.0]) {
  for (final metric in path.computeMetrics()) {
    for (var d = 0.0; d < metric.length; d += dash + gap) {
      canvas.drawPath(metric.extractPath(d, (d + dash).clamp(0.0, metric.length)), paint);
    }
  }
}

class GitRowBezierPainter extends CustomPainter {
  const GitRowBezierPainter({required this.row, required this.colors, required this.bg, required this.dim});
  final GitLaneRow row;
  final List<Color> colors;
  final Color bg, dim;

  static const double laneW = 13.0, padX = 6.0;
  static double xAt(int lane) => padX + lane * laneW + laneW / 2;

  @override
  void paint(Canvas canvas, Size size) {
    for (final seg in row.segments) {
      final x1 = xAt(seg.fromLane), y1 = seg.fromY * size.height, x2 = xAt(seg.toLane), y2 = seg.toY * size.height;
      final path = Path()..moveTo(x1, y1);
      if (seg.fromLane == seg.toLane) {
        path.lineTo(x2, y2);
      } else {
        final midY = (y1 + y2) / 2;
        path.cubicTo(x1, midY, x2, midY, x2, y2);
      }
      final paint = Paint()
        ..color = seg.dashed ? dim : colors[seg.colorLane % colors.length]
        ..style = PaintingStyle.stroke
        ..strokeCap = StrokeCap.round
        ..strokeWidth = seg.dashed ? 1.5 : 1.75;
      seg.dashed ? drawDashedPath(canvas, path, paint) : canvas.drawPath(path, paint);
    }
    final center = Offset(xAt(row.lane), size.height / 2);
    final dotColor = row.uncommitted ? dim : colors[row.lane % colors.length];
    if (row.head || row.uncommitted) {
      canvas.drawCircle(center, 4.0, Paint()..color = bg);
      canvas.drawCircle(center, 4.0, Paint()..color = dotColor..style = PaintingStyle.stroke..strokeWidth = 2.0);
    } else {
      canvas.drawCircle(center, 3.6, Paint()..color = dotColor);
    }
  }

  @override
  bool shouldRepaint(covariant GitRowBezierPainter old) => old.row != row || old.bg != bg;
}

class VectorGitGraphView extends StatelessWidget {
  const VectorGitGraphView({super.key, required this.controller, required this.onCloseDrawer});
  final HerdrAppController controller;
  final VoidCallback onCloseDrawer;

  @override
  Widget build(BuildContext context) {
    final p = HerdrPalette.of(context), g = controller.gitState;
    final head = g.headHash.isNotEmpty ? g.headHash : '${g.commits.firstOrNull?['fullHash'] ?? g.commits.firstOrNull?['hash'] ?? ''}';
    final layout = layoutGitLanes(withUncommittedRow(g.commits, g.dirtyCount, head));
    final colors = gitLanePalette(p);
    final graphW = (GitRowBezierPainter.padX * 2 + layout.width * GitRowBezierPainter.laneW).clamp(40.0, 148.0);

    return Column(
      children: [
        Container(
          margin: const EdgeInsets.fromLTRB(12, 0, 12, 6),
          padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 5),
          decoration: BoxDecoration(color: p.raised, borderRadius: BorderRadius.circular(7), border: Border.all(color: p.border)),
          child: Wrap(spacing: 6, runSpacing: 4, crossAxisAlignment: WrapCrossAlignment.center, children: [
            _segBtn(p, const Key('git-scope-all'), 'All branches', controller.gitAllBranches, () => controller.setGitGraphFilter(allBranches: true)),
            _segBtn(p, const Key('git-scope-current'), 'Current', !controller.gitAllBranches, () => controller.setGitGraphFilter(allBranches: false)),
            InkWell(
              key: const Key('git-remotes-toggle'),
              onTap: () => controller.setGitGraphFilter(showRemotes: !controller.gitShowRemotes),
              borderRadius: BorderRadius.circular(5),
              child: Padding(
                padding: const EdgeInsets.symmetric(horizontal: 5, vertical: 3),
                child: Row(mainAxisSize: MainAxisSize.min, children: [
                  Icon(controller.gitShowRemotes ? Icons.check_box_rounded : Icons.check_box_outline_blank_rounded, size: 15, color: controller.gitShowRemotes ? p.accent : p.dim),
                  const SizedBox(width: 4),
                  Text('Remotes', style: TextStyle(color: controller.gitShowRemotes ? p.fg : p.muted, fontSize: 11, fontWeight: FontWeight.w600)),
                ]),
              ),
            ),
            if (g.ahead > 0 || g.behind > 0) Text('↑${g.ahead} ↓${g.behind}', style: TextStyle(color: p.accent, fontSize: 10.5, fontFamily: 'monospace', fontWeight: FontWeight.w700)),
          ]),
        ),
        Expanded(
          child: Container(
            margin: const EdgeInsets.symmetric(horizontal: 12),
            decoration: BoxDecoration(color: p.bg, borderRadius: BorderRadius.circular(8), border: Border.all(color: p.border)),
            child: layout.rows.isEmpty
                ? Center(child: Text('표시할 커밋 히스토리가 없습니다.', style: TextStyle(color: p.dim, fontSize: 12)))
                : ListView.builder(
                    itemCount: layout.rows.length,
                    itemBuilder: (_, idx) {
                      final r = layout.rows[idx], cm = r.commit, sha = '${cm['hash'] ?? ''}';
                      final selected = !r.uncommitted && controller.selectedCommitSha == sha;
                      final laneColor = colors[r.lane % colors.length];
                      final labels = buildCommitLabels(cm, showRemotes: controller.gitShowRemotes);
                      final age = r.uncommitted ? '*' : formatGitAgo(asIntVal(cm['time']), '${cm['date'] ?? cm['relTime'] ?? ''}');
                      return InkWell(
                        key: ValueKey('git-graph-row-$idx'),
                        onTap: r.uncommitted ? null : () => controller.inspectGitCommit(sha),
                        child: Container(
                          height: 28,
                          padding: const EdgeInsets.only(right: 8),
                          color: selected ? p.accent.withValues(alpha: 0.18) : (r.head ? laneColor.withValues(alpha: 0.08) : Colors.transparent),
                          child: Row(children: [
                            CustomPaint(key: ValueKey('git-bezier-paint-$idx'), size: Size(graphW, 28), painter: GitRowBezierPainter(row: r, colors: colors, bg: p.bg, dim: p.dim)),
                            Expanded(
                              child: SingleChildScrollView(
                                scrollDirection: Axis.horizontal,
                                child: Row(children: [
                                  for (final lbl in labels.take(2)) _refPill(p, lbl, laneColor),
                                  Text('${cm['subject'] ?? ''}', maxLines: 1, style: TextStyle(color: r.uncommitted ? p.muted : p.fg, fontSize: 11.5, fontWeight: r.head ? FontWeight.w700 : FontWeight.w500)),
                                ]),
                              ),
                            ),
                            const SizedBox(width: 6),
                            Text(age, style: TextStyle(color: p.dim, fontSize: 10, fontFamily: 'monospace')),
                          ]),
                        ),
                      );
                    },
                  ),
          ),
        ),
        if (controller.selectedCommitSha.isNotEmpty) _commitDetailCard(p),
        const SizedBox(height: 8),
      ],
    );
  }

  Widget _segBtn(HerdrPalette p, Key key, String text, bool active, VoidCallback onTap) => InkWell(
        key: key, onTap: onTap, borderRadius: BorderRadius.circular(5),
        child: Container(
          padding: const EdgeInsets.symmetric(horizontal: 7, vertical: 3),
          decoration: BoxDecoration(color: active ? p.bg : Colors.transparent, borderRadius: BorderRadius.circular(5)),
          child: Text(text, style: TextStyle(color: active ? p.fg : p.muted, fontSize: 10.5, fontWeight: active ? FontWeight.w700 : FontWeight.w500)),
        ),
      );

  Widget _refPill(HerdrPalette p, GitCommitLabel lbl, Color laneColor) {
    final isCur = lbl.kind == 'branch' && lbl.head;
    final tone = lbl.kind == 'tag' ? p.yellow : (lbl.kind == 'head' ? p.accent : laneColor);
    return Container(
      margin: const EdgeInsets.only(right: 5),
      decoration: BoxDecoration(color: isCur ? tone : tone.withValues(alpha: 0.16), borderRadius: BorderRadius.circular(4), border: Border.all(color: tone.withValues(alpha: 0.5))),
      child: Row(mainAxisSize: MainAxisSize.min, children: [
        for (var i = 0; i < lbl.parts.length; i++)
          Container(
            padding: const EdgeInsets.symmetric(horizontal: 5, vertical: 1.5),
            decoration: i > 0 ? BoxDecoration(border: Border(left: BorderSide(color: tone.withValues(alpha: 0.4)))) : null,
            child: Text(lbl.parts[i].text, style: TextStyle(color: isCur ? p.bg : (i > 0 ? p.muted : p.fg), fontSize: 9.5, fontWeight: isCur ? FontWeight.w700 : FontWeight.w600)),
          ),
      ]),
    );
  }

  Widget _commitDetailCard(HerdrPalette p) {
    final d = controller.selectedCommitDetail ?? <String, dynamic>{};
    final sha = '${d['hash'] ?? controller.selectedCommitSha}', msg = '${d['message'] ?? ''}'.trim();
    final stats = (d['statLines'] is List) ? (d['statLines'] as List).map((e) => '$e').toList() : const <String>[];
    return Container(
      key: const Key('git-commit-details-card'),
      margin: const EdgeInsets.fromLTRB(12, 6, 12, 0),
      padding: const EdgeInsets.all(9),
      decoration: BoxDecoration(color: p.raised, borderRadius: BorderRadius.circular(8), border: Border.all(color: p.border)),
      child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
        Row(children: [
          Text(sha, style: TextStyle(color: p.accent, fontSize: 11.5, fontFamily: 'monospace', fontWeight: FontWeight.w700)),
          const SizedBox(width: 6),
          Expanded(child: Text('${d['author'] ?? ''} · ${d['date'] ?? ''}', maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(color: p.muted, fontSize: 10.5))),
          InkWell(onTap: () => Clipboard.setData(ClipboardData(text: sha)), child: Padding(padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 2), child: Text('SHA 복사', style: TextStyle(color: p.muted, fontSize: 10.5, fontWeight: FontWeight.w600)))),
          InkWell(
            onTap: () { controller.quoteIntoComposer('commit $sha: ${msg.split('\n').first}'); onCloseDrawer(); },
            child: Padding(padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 2), child: Text('↩ 인용', style: TextStyle(color: p.accent, fontSize: 10.5, fontWeight: FontWeight.w700))),
          ),
        ]),
        if (controller.loadingCommit)
          Padding(padding: const EdgeInsets.only(top: 4), child: Text('커밋 상세 불러오는 중…', style: TextStyle(color: p.dim, fontSize: 11)))
        else ...[
          if (msg.isNotEmpty) Padding(padding: const EdgeInsets.only(top: 4), child: Text(msg, maxLines: 3, overflow: TextOverflow.ellipsis, style: TextStyle(color: p.fg, fontSize: 11.5))),
          if (stats.isNotEmpty)
            Padding(
              padding: const EdgeInsets.only(top: 4),
              child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                for (final ln in stats.take(5)) Text(ln, maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(color: p.muted, fontSize: 10, fontFamily: 'monospace')),
              ]),
            ),
        ],
      ]),
    );
  }
}
