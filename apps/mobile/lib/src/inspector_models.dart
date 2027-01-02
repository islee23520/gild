int asIntVal(dynamic v, [int fallback = 0]) =>
    v is int ? v : (v is num ? v.toInt() : (int.tryParse('$v') ?? fallback));

double? asDoubleOrNullVal(dynamic v) =>
    v is num ? v.toDouble() : (v == null ? null : double.tryParse('$v'));

Map<String, dynamic> asMapVal(dynamic v) =>
    v is Map<String, dynamic> ? v : (v is Map ? Map<String, dynamic>.from(v) : <String, dynamic>{});

List<Map<String, dynamic>> asListVal(dynamic v) =>
    v is List ? v.map(asMapVal).toList() : const <Map<String, dynamic>>[];

class QuotaBadge {
  const QuotaBadge({required this.label, required this.pct, this.reset = ''});
  final String label;
  final int pct;
  final String reset;

  String get displayLabel {
    final s = label.trim();
    if (RegExp(r'^codex\b', caseSensitive: false).hasMatch(s)) {
      return s.replaceFirst(RegExp(r'^codex', caseSensitive: false), 'Codex');
    }
    if (RegExp(r'^claude\b', caseSensitive: false).hasMatch(s)) {
      return s.replaceFirst(RegExp(r'^claude', caseSensitive: false), 'Claude');
    }
    return s;
  }

  factory QuotaBadge.fromJson(Map<String, dynamic> j) => QuotaBadge(
        label: '${j['label'] ?? ''}',
        pct: asIntVal(j['pct']),
        reset: '${j['reset'] ?? ''}',
      );
}

final RegExp _statusGlyphNoiseRe = RegExp(r'[\u2500-\u259F\u2800-\u28FF\uFFFD]+');

String sanitizeInspectorText(String raw) => raw.replaceAll(_statusGlyphNoiseRe, ' ').replaceAll(RegExp(r'\s+'), ' ').trim();

class NativeInspectorState {
  const NativeInspectorState({
    required this.provider,
    this.model = '',
    this.cycleMode = '',
    this.ctxPct,
    this.quotas = const [],
    this.statuslinePrefs = const {},
    this.keywords = const [],
    this.compoundMode = '',
    this.ulwArmed = false,
    this.capabilitiesMemory = const {},
    this.cockpitTelemetry = const {},
    this.activeTodoPreview = '',
    this.todos = const [],
    this.todoDone = 0,
    this.todoTotal = 0,
    this.subagents = const [],
    this.artifacts = const [],
    this.goalText = '',
    this.planText = '',
    this.memText = '',
    this.swarmSummary = '',
    this.swarmMembers = const [],
  });

  final String provider;
  final String model;
  final String cycleMode;
  final double? ctxPct;
  final List<QuotaBadge> quotas;
  final Map<String, dynamic> statuslinePrefs;
  final List<String> keywords;
  final String compoundMode;
  final bool ulwArmed;
  final Map<String, dynamic> capabilitiesMemory;
  final Map<String, dynamic> cockpitTelemetry;
  final String activeTodoPreview;
  final List<Map<String, dynamic>> todos;
  final int todoDone;
  final int todoTotal;
  final List<Map<String, dynamic>> subagents;
  final List<Map<String, dynamic>> artifacts;
  final String goalText;
  final String planText;
  final String memText;
  final String swarmSummary;
  final List<Map<String, dynamic>> swarmMembers;

  String get activeModeBadge {
    final cm = (compoundMode.isNotEmpty ? compoundMode : '${asMapVal(capabilitiesMemory['modes'])['compoundMode'] ?? ''}').trim().toLowerCase();
    final set = keywords.map((k) => k.trim().toUpperCase()).toSet();
    if (cm == 'mass-ulw-loop' || (set.contains('MASS-ULW') && set.contains('ULW-LOOP'))) return 'MASS ULW LOOP';
    if (set.contains('MASS-ULW')) return 'MASS ULW';
    if (set.contains('ULW-LOOP')) return 'ULW LOOP';
    if (set.contains('TEAMMODE')) return 'TEAMMODE';
    if (set.contains('ULW-CHEAT')) return 'ULW CHEAT';
    if (ulwArmed || set.any((k) => k.contains('ULW'))) return 'ULW';
    return '';
  }

  String get trustAlertBadge {
    final gr = asMapVal(capabilitiesMemory['guardrails']);
    if (gr.isEmpty) return '';
    final cnt = asIntVal(gr['alertCount']).clamp(0, 999);
    final claim = gr['claimUnverified'] == true;
    final doomMax = asIntVal(gr['doomLoopMaxStreak']).clamp(0, 999);
    final doom = gr['doomLoopActive'] == true || doomMax >= 3;
    final stale = gr['staleGuardActive'] == true;
    if (cnt <= 0 && !claim && !doom && !stale) return '';
    final active = (claim ? 1 : 0) + (doom ? 1 : 0) + (stale ? 1 : 0);
    if (cnt >= 2 || active >= 2) return '!${cnt > active ? cnt : active} trust';
    if (claim) return '!claim';
    if (doom) return '!doom:${doomMax > 0 ? doomMax : 3}';
    if (stale) return '!stale';
    return '!$cnt trust';
  }

  List<String> get loadedSkills {
    final top = capabilitiesMemory['loadedSkills'];
    final raw = (top is List && top.isNotEmpty)
        ? top
        : asMapVal(asMapVal(asMapVal(capabilitiesMemory['capabilities'])['byRole'])['skill_catalog'])['loadedSkills'];
    if (raw is! List) return const [];
    return raw.map((e) => '$e'.trim()).where((s) => s.isNotEmpty).take(6).toList(growable: false);
  }

  List<String> get kibitzPaths {
    final raw = asMapVal(capabilitiesMemory['memfs'])['kibitzPaths'];
    if (raw is! List) return const [];
    return raw.map((e) => '$e'.trim()).where((s) => s.isNotEmpty).take(4).toList(growable: false);
  }

  int get memoryOversizedCount {
    final a = asIntVal(cockpitTelemetry['memoryOversizedCount']).clamp(0, 999);
    final b = asIntVal(asMapVal(capabilitiesMemory['memfs'])['oversizedCount']).clamp(0, 999);
    return a > b ? a : b;
  }

  int get pendingApprovalCount =>
      asIntVal(asMapVal(cockpitTelemetry['laneGovernorSummary'])['pendingApprovals']).clamp(0, 999);

  String get failedTurnBadge {
    final fe = asMapVal(cockpitTelemetry['failedTurnEvidence']);
    final cnt = asIntVal(fe['count']).clamp(0, 999);
    if (cnt <= 0) return '';
    final reason = '${fe['latestReason'] ?? ''}'.trim().replaceFirst('provider_', '');
    return reason.isNotEmpty ? '!fail:$reason' : '!fail:$cnt';
  }

  String get monitorBadge {
    final mc = asMapVal(cockpitTelemetry['monitorContractState']);
    final pend = asIntVal(mc['pendingCount']).clamp(0, 999);
    final mons = asIntVal(mc['monitorCount']).clamp(0, 999);
    if (pend > 0) return 'mon:$pend pending';
    if (mons > 0) return 'mon:$mons';
    return '';
  }

  String get cleanModel => sanitizeInspectorText(model);

  String get compactModel {
    final s = cleanModel;
    final trimmed = s.replaceFirst(RegExp(r'^(?:Gemini|Claude)\s+', caseSensitive: false), '').trim();
    return trimmed.isNotEmpty ? trimmed : s;
  }

  List<QuotaBadge> get visibleQuotas {
    if (quotas.isEmpty) return const [];
    final p = statuslinePrefs;
    final win = '${p['quota_window'] ?? 'weekly'}';
    final showGem = p['show_gemini'] != false;
    final show3p = p['show_3p'] != false;
    final showCodex = p['show_codex'] != false;
    final showClaude = p['show_claude'] != false;
    final showReset = p['show_reset'] != false;
    final out = <QuotaBadge>[];
    for (final q in quotas) {
      final lbl = q.label.trim();
      if (lbl.isEmpty) continue;
      final low = lbl.toLowerCase();
      final isGem = RegExp(r'^g(?:5h|7d)', caseSensitive: false).hasMatch(lbl);
      final is3p = RegExp(r'^3p(?:5h|7d)', caseSensitive: false).hasMatch(lbl);
      final isCodex = low.startsWith('codex');
      final isClaude = low.startsWith('claude');
      if (isGem && !showGem) continue;
      if (is3p && !show3p) continue;
      if (isCodex && !showCodex) continue;
      if (isClaude && !showClaude) continue;
      if ((isGem || is3p) && win == 'weekly' && RegExp(r'5h\b', caseSensitive: false).hasMatch(lbl)) continue;
      if ((isGem || is3p) && win == '5h' && RegExp(r'7d\b', caseSensitive: false).hasMatch(lbl)) continue;
      out.add(QuotaBadge(label: q.displayLabel, pct: q.pct.clamp(0, 100), reset: showReset ? q.reset.trim() : ''));
    }
    return out;
  }

  factory NativeInspectorState.fromJson(Map<String, dynamic> j, String fallbackProvider) {
    final goal = asMapVal(j['goal']);
    final plan = asMapVal(j['plan']);
    final mem = asMapVal(j['mem']);
    final swarm = asMapVal(j['swarm']);
    final counts = asMapVal(swarm['counts']);
    return NativeInspectorState(
      provider: '${j['provider'] ?? fallbackProvider}',
      model: sanitizeInspectorText('${j['model'] ?? ''}'),
      cycleMode: sanitizeInspectorText('${j['cycleMode'] ?? j['approvalPolicy'] ?? ''}'),
      ctxPct: asDoubleOrNullVal(j['ctxPct']),
      quotas: asListVal(j['quotas']).map(QuotaBadge.fromJson).toList(),
      statuslinePrefs: asMapVal(j['statuslinePrefs']),
      keywords: (j['keywords'] is List) ? (j['keywords'] as List).map((e) => '$e').toList() : const [],
      compoundMode: '${j['compoundMode'] ?? ''}',
      ulwArmed: j['ulwArmed'] == true,
      capabilitiesMemory: asMapVal(j['capabilitiesMemory']),
      cockpitTelemetry: asMapVal(j['cockpitTelemetry']),
      activeTodoPreview: '${j['activeTodoPreview'] ?? ''}',
      todos: asListVal(j['todos']),
      todoDone: asIntVal(j['todoDone']),
      todoTotal: asIntVal(j['todoTotal']),
      subagents: [...asListVal(j['hcLanes']), ...asListVal(j['liveSubagents']), ...asListVal(j['recentSubagents'])],
      artifacts: asListVal(j['artifacts']),
      goalText: goal.isNotEmpty ? 'goal ${goal['id'] ?? 'G001'} ${goal['done'] ?? 0}/${goal['total'] ?? 0}' : '',
      planText: plan.isNotEmpty ? 'plan ${plan['done'] ?? 0}/${plan['total'] ?? 0}' : '',
      memText: mem.isNotEmpty ? 'mem:${mem['name'] ?? ''} ${mem['age'] ?? ''}'.trim() : '',
      swarmSummary: counts.isNotEmpty ? 'swarm ${counts['working'] ?? 0}w/${counts['live'] ?? 0}a' : '',
      swarmMembers: asListVal(swarm['members']),
    );
  }
}

class GitRepoState {
  const GitRepoState({
    this.isRepo = false,
    this.root = '',
    this.repoName = '',
    this.branch = '',
    this.headHash = '',
    this.dirtyCount = 0,
    this.ahead = 0,
    this.behind = 0,
    this.commits = const [],
    this.worktrees = const [],
    this.submodules = const [],
    this.prs = const [],
    this.issues = const [],
  });

  final bool isRepo;
  final String root;
  final String repoName;
  final String branch;
  final String headHash;
  final int dirtyCount;
  final int ahead;
  final int behind;
  final List<Map<String, dynamic>> commits;
  final List<Map<String, dynamic>> worktrees;
  final List<Map<String, dynamic>> submodules;
  final List<Map<String, dynamic>> prs;
  final List<Map<String, dynamic>> issues;

  factory GitRepoState.fromJson(Map<String, dynamic> j) => GitRepoState(
        isRepo: j['isRepo'] == true,
        root: '${j['root'] ?? ''}',
        repoName: '${j['repoName'] ?? ''}',
        branch: '${j['branch'] ?? ''}',
        headHash: '${j['headHash'] ?? ''}',
        dirtyCount: asIntVal(j['dirtyCount']),
        ahead: asIntVal(j['ahead']),
        behind: asIntVal(j['behind']),
        commits: asListVal(j['commits']),
        worktrees: asListVal(j['worktrees']),
        submodules: asListVal(j['submodules']),
        prs: asListVal(j['prs']),
        issues: asListVal(j['issues']),
      );
}

typedef DagEdge = ({int fromWaveIndex, int toWaveIndex, int fromColIndex, int fromColCount, int toColIndex, int toColCount, String status});
typedef DagWave = ({int waveNum, int waveIndex, List<Map<String, dynamic>> nodes});

class DagWorkspaceState {
  const DagWorkspaceState({this.activeCount = 0, this.maxSeq = 0, this.runs = const [], this.library = const []});
  final int activeCount;
  final int maxSeq;
  final List<Map<String, dynamic>> runs;
  final List<Map<String, dynamic>> library;

  static int _runSeq(Map<String, dynamic> r) => asIntVal(r['seq']);
  static double _runTs(Map<String, dynamic> r) {
    final iso = '${r['updatedAtIso'] ?? r['updatedAt'] ?? ''}'.trim();
    final dt = DateTime.tryParse(iso.contains(' ') ? iso.replaceFirst(' ', 'T') : iso);
    final mt = (r['mtime'] is num) ? (r['mtime'] as num).toDouble() * 1000.0 : 0.0;
    final ms = dt?.millisecondsSinceEpoch.toDouble() ?? 0.0;
    return ms > mt ? ms : mt;
  }

  /// Monotonic freshness gate: slower polls never clobber newer (seq, updatedAt) state.
  DagWorkspaceState chooseNewer(DagWorkspaceState next) {
    if (maxSeq > 0 && next.maxSeq > 0 && next.maxSeq < maxSeq) return this;
    if (maxSeq == next.maxSeq && runs.isNotEmpty && next.runs.isNotEmpty) {
      final curTs = runs.map(_runTs).reduce((a, b) => a > b ? a : b);
      final nxtTs = next.runs.map(_runTs).reduce((a, b) => a > b ? a : b);
      if (curTs > 0 && nxtTs > 0 && nxtTs < curTs) return this;
    }
    return next;
  }

  Map<String, dynamic>? get latestFocusHint {
    Map<String, dynamic>? best;
    var bestSeq = -1;
    for (final r in runs) {
      final fh = asMapVal(r['focusHint']);
      if (fh.isEmpty) continue;
      final seq = asIntVal(fh['seq'], _runSeq(r));
      if (seq >= bestSeq) {
        bestSeq = seq;
        best = {...fh, 'seq': seq, 'target_key': '${fh['target_key'] ?? r['key'] ?? ''}'};
      }
    }
    return best;
  }

  Map<String, dynamic>? get primaryRun {
    final active = runs.where((r) => r['status'] == 'running' || r['status'] == 'paused').toList();
    if (active.isEmpty) return runs.isNotEmpty ? runs.first : null;
    final hint = latestFocusHint;
    final hk = '${hint?['target_key'] ?? ''}';
    if (hk.isNotEmpty) {
      final hit = active.where((r) => '${r['key']}' == hk).firstOrNull;
      if (hit != null) return hit;
    }
    active.sort((a, b) {
      final sc = _runSeq(b).compareTo(_runSeq(a));
      return sc != 0 ? sc : _runTs(b).compareTo(_runTs(a));
    });
    return active.first;
  }

  String get headline {
    final p = primaryRun;
    if (p != null) {
      final c = asMapVal(p['counts']);
      final runN = asIntVal(c['running']);
      return '${p['name'] ?? p['key'] ?? 'DAG'} · ${asIntVal(c['completed'])}/${asIntVal(p['total'])} 완료${runN > 0 ? ' · $runN 실행 중' : ''}';
    }
    return library.isNotEmpty ? '저장된 워크플로 ${library.length}개' : '실행 중인 DAG 워크플로가 없습니다.';
  }

  factory DagWorkspaceState.fromJson(Map<String, dynamic> j) {
    final runs = asListVal(j['runs']);
    var maxSeq = asIntVal(j['maxSeq']);
    for (final r in runs) {
      final s = _runSeq(r);
      if (s > maxSeq) maxSeq = s;
    }
    return DagWorkspaceState(
      activeCount: j.containsKey('activeCount') ? asIntVal(j['activeCount']) : runs.where((r) => r['status'] == 'running').length,
      maxSeq: maxSeq,
      runs: runs,
      library: asListVal(j['library']),
    );
  }
}

({List<DagWave> waves, List<DagEdge> edges}) layoutDagWaves(List<Map<String, dynamic>> nodes) {
  final list = nodes.where((n) => '${n['id'] ?? ''}'.isNotEmpty).toList();
  if (list.isEmpty) return (waves: const [], edges: const []);
  final byId = {for (final n in list) '${n['id']}': n};
  final memo = <String, int>{};
  final visiting = <String>{};

  int resolveWave(String id) {
    if (memo.containsKey(id)) return memo[id]!;
    final n = byId[id];
    if (n == null) return 1;
    final baseW = asIntVal(n['wave'], 1) > 0 ? asIntVal(n['wave'], 1) : 1;
    if (!visiting.add(id)) return baseW;
    var w = baseW;
    for (final rawDep in (n['deps'] is List ? (n['deps'] as List) : const [])) {
      final dep = '$rawDep';
      if (byId.containsKey(dep)) {
        final next = resolveWave(dep) + 1;
        if (next > w) w = next;
      }
    }
    visiting.remove(id);
    return memo[id] = w;
  }

  final buckets = <int, List<Map<String, dynamic>>>{};
  for (final n in list) {
    final w = resolveWave('${n['id']}');
    (buckets[w] ??= []).add(n);
  }
  final sortedNums = buckets.keys.toList()..sort();
  final pos = <String, ({int waveIndex, int colIndex, int colCount})>{};
  final waves = <DagWave>[];
  for (var wIdx = 0; wIdx < sortedNums.length; wIdx++) {
    final wNum = sortedNums[wIdx];
    final items = buckets[wNum]!;
    for (var cIdx = 0; cIdx < items.length; cIdx++) {
      pos['${items[cIdx]['id']}'] = (waveIndex: wIdx, colIndex: cIdx, colCount: items.length);
    }
    waves.add((waveNum: wNum, waveIndex: wIdx, nodes: items));
  }
  final edges = <DagEdge>[];
  for (final n in list) {
    final toP = pos['${n['id']}'];
    if (toP == null) continue;
    for (final rawDep in (n['deps'] is List ? (n['deps'] as List) : const [])) {
      final depId = '$rawDep';
      final fromP = pos[depId], fromN = byId[depId];
      if (fromP == null || fromN == null) continue;
      final st = n['status'] == 'running' ? 'running' : (n['status'] == 'failed' ? 'failed' : '${fromN['status'] ?? 'pending'}');
      edges.add((
        fromWaveIndex: fromP.waveIndex, toWaveIndex: toP.waveIndex,
        fromColIndex: fromP.colIndex, fromColCount: fromP.colCount,
        toColIndex: toP.colIndex, toColCount: toP.colCount, status: st,
      ));
    }
  }
  return (waves: waves, edges: edges);
}
