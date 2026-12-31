import 'api_client.dart';
import 'models.dart';

class SidebarArchiveEntry {
  const SidebarArchiveEntry({
    required this.key,
    required this.kind,
    required this.id,
    required this.label,
    this.branch = '',
    this.folder = '',
    this.archivedAt = 0,
  });

  final String key, kind, id, label, branch, folder;
  final int archivedAt;

  Map<String, dynamic> toJson() => {
        'key': key,
        'kind': kind,
        'id': id,
        'label': label,
        if (branch.isNotEmpty) 'branch': branch,
        if (folder.isNotEmpty) 'folder': folder,
        if (archivedAt > 0) 'archivedAt': archivedAt,
      };

  factory SidebarArchiveEntry.fromJson(Map<String, dynamic> j) => SidebarArchiveEntry(
        key: '${j['key'] ?? ''}',
        kind: '${j['kind'] ?? 'item'}',
        id: '${j['id'] ?? ''}',
        label: '${j['label'] ?? j['id'] ?? ''}',
        branch: '${j['branch'] ?? ''}',
        folder: '${j['folder'] ?? ''}',
        archivedAt: asIntVal(j['archivedAt']),
      );
}

class DesktopSidebarState {
  const DesktopSidebarState({this.viewMode = 'projects', this.archived = const []});
  final String viewMode;
  final List<SidebarArchiveEntry> archived;

  bool get isProjectsMode => viewMode != 'machines';
  Set<String> get archivedKeys => {for (final e in archived) if (e.key.isNotEmpty) e.key};

  factory DesktopSidebarState.fromJson(Map<String, dynamic>? j) {
    if (j == null) return const DesktopSidebarState();
    return DesktopSidebarState(
      viewMode: '${j['viewMode'] ?? 'projects'}' == 'machines' ? 'machines' : 'projects',
      archived: asListVal(j['archived']).map(SidebarArchiveEntry.fromJson).where((e) => e.key.isNotEmpty).toList(),
    );
  }
}

class ProjectSessionGroup {
  const ProjectSessionGroup({
    required this.key,
    required this.label,
    required this.machine,
    required this.sessions,
    required this.workingCount,
    required this.blockedCount,
  });

  final String key, label;
  final String? machine;
  final List<TerminalSession> sessions;
  final int workingCount, blockedCount;
}

String _normFolder(String raw) {
  var s = raw.trim().replaceAll('\\', '/').replaceAll(RegExp(r'/+$'), '');
  if (RegExp(r'^[A-Za-z]:/').hasMatch(s)) s = '${s[0].toLowerCase()}${s.substring(1)}';
  return s;
}

String archiveKeyForSession(TerminalSession s) => 'item:${s.address}';

String folderArchiveKeyForSession(TerminalSession s) {
  final f = _normFolder(s.cwd);
  if (f.isEmpty) return '';
  final prefix = (s.machine ?? '').isNotEmpty ? '${s.machine}/' : '';
  return 'workspace:$prefix$f';
}

bool isSessionArchived(TerminalSession s, Set<String> archivedKeys) {
  if (archivedKeys.isEmpty || s.status == 'blocked') return false;
  if (archivedKeys.contains(archiveKeyForSession(s))) return true;
  final fk = folderArchiveKeyForSession(s);
  return fk.isNotEmpty && archivedKeys.contains(fk);
}

({String key, String label, bool isWorktree}) deriveSessionProject(TerminalSession s) {
  final norm = _normFolder(s.cwd);
  final segs = norm.split('/').where((x) => x.isNotEmpty).toList();
  final prefix = s.machine ?? 'local';
  for (var i = segs.length - 1; i >= 0; i -= 1) {
    final seg = segs[i];
    final sib = RegExp(r'^(.+?)[-_]wt[-_](.+)$', caseSensitive: false).firstMatch(seg);
    if (sib != null && seg != 'ai-lanes-wt') {
      final root = '${segs.sublist(0, i).join('/')}/${sib.group(1)!}';
      return (key: '$prefix::$root', label: sib.group(1)!, isWorktree: true);
    }
    if ((seg == 'worktrees' || seg == '.worktrees') && i + 1 < segs.length) {
      final parent = i > 0 ? segs[i - 1] : '';
      if (parent != '.git') {
        final lbl = (parent == '.claude' && i >= 2) ? segs[i - 2] : (parent.isNotEmpty ? parent : segs[i + 1]);
        return (key: '$prefix::wt:${lbl.toLowerCase()}', label: lbl, isWorktree: true);
      }
    }
  }
  final label = s.workspace.trim().isNotEmpty ? s.workspace.trim() : (segs.isNotEmpty ? segs.last : s.effectiveName);
  return (key: norm.isNotEmpty ? '$prefix::$norm' : '$prefix::name:${label.toLowerCase()}', label: label, isWorktree: false);
}

List<ProjectSessionGroup> groupSessionsByProject(List<TerminalSession> roots, Set<String> archivedKeys) {
  final buckets = <String, List<TerminalSession>>{};
  final labels = <String, String>{};
  for (final s in roots) {
    if (isSessionArchived(s, archivedKeys)) continue;
    final p = deriveSessionProject(s);
    buckets.putIfAbsent(p.key, () => []).add(s);
    labels.putIfAbsent(p.key, () => p.label);
  }
  final groups = buckets.entries.map((e) {
    final list = e.value;
    final blocked = list.where((x) => x.status == 'blocked').length;
    final working = list.where((x) => x.status == 'working').length;
    return ProjectSessionGroup(
      key: e.key,
      label: labels[e.key] ?? e.key,
      machine: list.first.machine,
      sessions: list,
      workingCount: working,
      blockedCount: blocked,
    );
  }).toList();
  int rank(ProjectSessionGroup g) => g.blockedCount > 0 ? 0 : (g.workingCount > 0 ? 1 : 2);
  groups.sort((a, b) {
    final r = rank(a).compareTo(rank(b));
    return r != 0 ? r : a.label.toLowerCase().compareTo(b.label.toLowerCase());
  });
  return groups;
}

DesktopSidebarState applyLocalToggleArchive(DesktopSidebarState cur, TerminalSession s) {
  final entry = SidebarArchiveEntry(key: archiveKeyForSession(s), kind: 'item', id: s.address, label: s.workspace.isNotEmpty ? s.workspace : s.effectiveName, folder: s.cwd, archivedAt: DateTime.now().millisecondsSinceEpoch);
  final exists = cur.archivedKeys.contains(entry.key);
  return DesktopSidebarState(viewMode: cur.viewMode, archived: exists ? cur.archived.where((e) => e.key != entry.key).toList() : [...cur.archived, entry]);
}

DesktopSidebarState applyLocalArchiveCompleted(DesktopSidebarState cur, List<TerminalSession> list) {
  final entries = list.where((s) => s.status == 'idle' || s.status == 'done' || s.status == null).map((s) => SidebarArchiveEntry(key: archiveKeyForSession(s), kind: 'item', id: s.address, label: s.workspace.isNotEmpty ? s.workspace : s.effectiveName, folder: s.cwd, archivedAt: DateTime.now().millisecondsSinceEpoch)).toList();
  if (entries.isEmpty) return cur;
  final byKey = {for (final e in cur.archived) e.key: e, for (final e in entries) e.key: e};
  return DesktopSidebarState(viewMode: cur.viewMode, archived: byKey.values.toList());
}

Future<DesktopSidebarState?> dispatchSidebarArchive(HerdrTransport t, GatewayProfile p, Map<String, dynamic> body) async {
  final res = await t.postJson(p, '/api/sidebar/archive', body);
  return res['sidebarState'] is Map ? DesktopSidebarState.fromJson(Map<String, dynamic>.from(res['sidebarState'] as Map)) : null;
}

Future<Map<String, dynamic>> dispatchArtifactReview(
  HerdrTransport t,
  GatewayProfile p, {
  required String address,
  required String action,
  required String artifactName,
  required String artifactPath,
  String comment = '',
  List<Map<String, dynamic>> comments = const [],
  List<Map<String, dynamic>> decisions = const [],
  bool approveAll = false,
}) =>
    t.postJson(p, '/api/artifact/review', {
      'address': address,
      'action': action,
      'artifactName': artifactName,
      'artifactPath': artifactPath,
      if (comment.trim().isNotEmpty) 'comment': comment.trim(),
      if (comments.isNotEmpty) 'comments': comments,
      if (decisions.isNotEmpty) 'decisions': decisions,
      if (approveAll) 'approveAll': true,
    });

Future<Map<String, dynamic>> dispatchSessionClose(
  HerdrTransport t,
  GatewayProfile p, {
  required String address,
  String mode = 'tab',
}) =>
    t.postJson(p, '/api/session/close', {'address': address, 'mode': mode});

class OptimisticTurnEntry {
  const OptimisticTurnEntry({required this.turn, required this.atMs});
  final ChatTurn turn;
  final int atMs;
}

String _normTurnText(String raw) => raw.replaceAll(RegExp(r'\s+'), ' ').trim();

/// Merges server turns with locally-echoed optimistic user turns (45s TTL), dropping any
/// optimistic turn once the server transcript reflects the same text so it never duplicates.
List<ChatTurn> mergeOptimisticTurns(
  List<ChatTurn> serverTurns,
  List<OptimisticTurnEntry> pending, {
  int? nowMs,
}) {
  if (pending.isEmpty) return serverTurns;
  final now = nowMs ?? DateTime.now().millisecondsSinceEpoch;
  final recentServerUserTexts = <String>{
    for (final t in serverTurns.reversed.take(12))
      if (t.role == 'user' && t.text.trim().isNotEmpty) _normTurnText(t.text),
  };
  final kept = <OptimisticTurnEntry>[];
  for (final e in pending) {
    if (now - e.atMs > 45000) continue;
    if (recentServerUserTexts.contains(_normTurnText(e.turn.text))) continue;
    kept.add(e);
  }
  pending
    ..clear()
    ..addAll(kept);
  if (kept.isEmpty) return serverTurns;
  return [...serverTurns, ...kept.map((e) => e.turn)];
}
