import 'inspector_models.dart';

typedef GitLabelPart = ({String kind, String name, String text, bool head});
typedef GitCommitLabel = ({String kind, bool head, List<GitLabelPart> parts});

class GitSegment {
  const GitSegment(this.fromLane, this.fromY, this.toLane, this.toY, this.colorLane, this.dashed);
  final int fromLane, toLane, colorLane;
  final double fromY, toY;
  final bool dashed;
  List<Object> toTuple() => [fromLane, fromY, toLane, toY, colorLane, dashed];
}

class GitLaneRow {
  const GitLaneRow({required this.commit, required this.lane, required this.segments});
  final Map<String, dynamic> commit;
  final int lane;
  final List<GitSegment> segments;
  bool get uncommitted => commit['uncommitted'] == true;
  bool get head => commit['head'] == true;
}

class GitLaneLayout {
  const GitLaneLayout({required this.rows, required this.width});
  final List<GitLaneRow> rows;
  final int width;
}

List<Map<String, dynamic>> withUncommittedRow(List<Map<String, dynamic>> commits, int dirtyCount, String headHash) =>
    (dirtyCount <= 0 || (commits.isNotEmpty && commits.first['uncommitted'] == true))
        ? commits
        : [{'hash': '*', 'fullHash': '*', 'parents': headHash.isNotEmpty ? <String>[headHash] : const <String>[], 'uncommitted': true, 'dashed': true, 'refs': const <String>[], 'refItems': const <Map<String, dynamic>>[], 'head': false, 'subject': 'Uncommitted changes ($dirtyCount)', 'author': '', 'date': '*'}, ...commits];

bool _sameHash(String a, String b) =>
    a.isNotEmpty && b.isNotEmpty && (a == b || (a.length >= 4 && b.length >= 4 && (a.startsWith(b) || b.startsWith(a))));

int _allocLane(List<({String target, int color, bool dashed})?> lanes) {
  final idx = lanes.indexOf(null);
  if (idx != -1) return idx;
  lanes.add(null);
  return lanes.length - 1;
}

GitLaneLayout layoutGitLanes(List<Map<String, dynamic>> commits) {
  final rows = commits.where((c) => c['graphOnly'] != true).toList();
  final exact = <String, String>{};
  final fullList = <({String full, String short, String id})>[];
  for (var i = 0; i < rows.length; i++) {
    final full = '${rows[i]['fullHash'] ?? rows[i]['hash'] ?? ''}'.trim(), short = '${rows[i]['hash'] ?? rows[i]['fullHash'] ?? ''}'.trim();
    final id = full.isNotEmpty ? full : (short.isNotEmpty ? short : '#$i');
    if (full.isNotEmpty) exact[full] = id;
    if (short.isNotEmpty) exact[short] = id;
    if (full.length >= 4) fullList.add((full: full, short: short, id: id));
  }
  String resolve(String raw) {
    final h = raw.trim();
    if (h.isEmpty || exact.containsKey(h)) return exact[h] ?? '';
    final hits = h.length >= 4 ? fullList.where((it) => _sameHash(it.full, h) || _sameHash(it.short, h)).toList() : const [];
    return hits.length == 1 ? hits.first.id : h;
  }

  final lanes = <({String target, int color, bool dashed})?>[], out = <GitLaneRow>[];
  var maxLane = 0;
  for (var i = 0; i < rows.length; i++) {
    final c = rows[i], id = resolve('${c['fullHash'] ?? c['hash'] ?? '#$i'}');
    final isDashed = c['dashed'] == true || c['uncommitted'] == true;
    final parents = ((c['parents'] as List?) ?? const []).map((e) => resolve('$e')).where((s) => s.isNotEmpty).toSet().toList();
    final matching = [for (var col = 0; col < lanes.length; col++) if (lanes[col] != null && _sameHash(lanes[col]!.target, id)) col];
    final lane = matching.isNotEmpty ? matching.first : _allocLane(lanes);
    final primaryColor = matching.isNotEmpty ? lanes[lane]!.color : lane;
    final matchSet = matching.toSet();
    final segs = <GitSegment>[
      for (var col = 0; col < lanes.length; col++)
        if (lanes[col] != null && !matchSet.contains(col)) GitSegment(col, 0, col, 1, lanes[col]!.color, lanes[col]!.dashed),
      for (final col in matching) GitSegment(col, 0, lane, 0.5, lanes[col]!.color, lanes[col]!.dashed),
    ];
    for (final col in matching) { lanes[col] = null; }
    if (parents.isNotEmpty) {
      lanes[lane] = (target: parents.first, color: primaryColor, dashed: isDashed);
      segs.add(GitSegment(lane, 0.5, lane, 1, primaryColor, isDashed));
      for (var p = 1; p < parents.length; p++) {
        final pid = parents[p];
        final ex = [for (var col = 0; col < lanes.length; col++) if (col != lane && lanes[col] != null && !lanes[col]!.dashed && _sameHash(lanes[col]!.target, pid)) col];
        if (ex.isNotEmpty) {
          segs.add(GitSegment(lane, 0.5, ex.first, 1, lanes[ex.first]!.color, isDashed));
        } else {
          final pCol = _allocLane(lanes);
          lanes[pCol] = (target: pid, color: pCol, dashed: isDashed);
          segs.add(GitSegment(lane, 0.5, pCol, 1, pCol, isDashed));
        }
      }
    }
    for (final s in segs) { maxLane = [maxLane, s.fromLane, s.toLane].reduce((a, b) => a > b ? a : b); }
    if (lane > maxLane) maxLane = lane;
    while (lanes.isNotEmpty && lanes.last == null) { lanes.removeLast(); }
    out.add(GitLaneRow(commit: c, lane: lane, segments: segs));
  }
  return GitLaneLayout(rows: out, width: rows.isNotEmpty ? maxLane + 1 : 0);
}

List<Map<String, dynamic>>? _lastGitCommits;
int _lastGitDirty = -1;
String _lastGitHead = '';
GitLaneLayout? _lastGitLayout;

GitLaneLayout layoutGitLanesCached(List<Map<String, dynamic>> commits, int dirtyCount, String headHash) {
  if (identical(_lastGitCommits, commits) && _lastGitDirty == dirtyCount && _lastGitHead == headHash && _lastGitLayout != null) {
    return _lastGitLayout!;
  }
  _lastGitCommits = commits;
  _lastGitDirty = dirtyCount;
  _lastGitHead = headHash;
  _lastGitLayout = layoutGitLanes(withUncommittedRow(commits, dirtyCount, headHash));
  return _lastGitLayout!;
}

String _fit(String s, [int max = 20]) => s.length > max ? '${s.substring(0, max - 1)}…' : s;

List<GitCommitLabel> buildCommitLabels(Map<String, dynamic> commit, {bool showRemotes = true, bool showTags = true}) {
  if (commit['uncommitted'] == true) return const [];
  var items = asListVal(commit['refItems']);
  if (items.isEmpty && commit['refs'] != null) {
    final rawList = commit['refs'] is List ? (commit['refs'] as List).map((e) => '$e') : '${commit['refs']}'.split(',');
    items = [for (final r in rawList) if (r.trim().isNotEmpty) _fallbackRef(r.trim())];
  }
  final remotes = showRemotes ? items.where((r) => r['kind'] == 'remote').toList() : const <Map<String, dynamic>>[];
  final paired = <String>{}, labels = <GitCommitLabel>[];
  for (final ref in items) {
    final kind = '${ref['kind'] ?? ''}', name = '${ref['name'] ?? ''}', isHead = ref['head'] == true;
    if (kind == 'detached') labels.add((kind: 'head', head: true, parts: [(kind: 'head', name: 'HEAD', text: 'HEAD', head: true)]));
    if (kind != 'branch') continue;
    final parts = <GitLabelPart>[(kind: 'branch', name: name, text: _fit(name), head: isHead)];
    for (final rem in remotes) {
      final rn = '${rem['name'] ?? ''}', sl = rn.indexOf('/');
      if (sl > 0 && rn.substring(sl + 1) == name && paired.add(rn)) parts.add((kind: 'remote', name: rn, text: _fit(rn.substring(0, sl), 10), head: false));
    }
    labels.add((kind: 'branch', head: isHead, parts: parts));
  }
  for (final rem in remotes.where((r) => !paired.contains('${r['name'] ?? ''}'))) {
    final rn = '${rem['name'] ?? ''}';
    labels.add((kind: 'remote', head: false, parts: [(kind: 'remote', name: rn, text: _fit(rn), head: false)]));
  }
  if (showTags) {
    for (final ref in items.where((r) => r['kind'] == 'tag')) {
      final tn = '${ref['name'] ?? ''}';
      labels.add((kind: 'tag', head: false, parts: [(kind: 'tag', name: tn, text: '🏷 ${_fit(tn, 16)}', head: false)]));
    }
  }
  labels.sort((a, b) => (b.head ? 1 : 0) - (a.head ? 1 : 0));
  return labels;
}

final _headArrowRe = RegExp(r'^HEAD\s*(?:->|→)\s*');

Map<String, dynamic> _fallbackRef(String raw) {
  final head = raw.startsWith('HEAD -> ') || raw.startsWith('HEAD → ');
  final s = head ? raw.replaceFirst(_headArrowRe, '').trim() : raw;
  return s == 'HEAD'
      ? {'kind': 'detached', 'name': 'HEAD', 'head': true}
      : (s.startsWith('tag:') ? {'kind': 'tag', 'name': s.substring(4).trim(), 'head': false} : {'kind': s.contains('/') && !head ? 'remote' : 'branch', 'name': s, 'head': head});
}

String formatGitAgo(int unixSec, [String fallback = '']) {
  if (unixSec <= 0) return fallback;
  final d = ((DateTime.now().millisecondsSinceEpoch ~/ 1000) - unixSec).clamp(0, 1 << 30);
  return d < 60 ? 'now' : (d < 3600 ? '${(d / 60).round()}m' : (d < 86400 ? '${(d / 3600).round()}h' : (d < 86400 * 30 ? '${(d / 86400).round()}d' : fallback)));
}
