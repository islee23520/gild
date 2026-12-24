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

  factory QuotaBadge.fromJson(Map<String, dynamic> j) => QuotaBadge(
        label: '${j['label'] ?? ''}',
        pct: asIntVal(j['pct']),
        reset: '${j['reset'] ?? ''}',
      );
}

class NativeInspectorState {
  const NativeInspectorState({
    required this.provider,
    this.model = '',
    this.cycleMode = '',
    this.ctxPct,
    this.quotas = const [],
    this.keywords = const [],
    this.ulwArmed = false,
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
  final List<String> keywords;
  final bool ulwArmed;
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

  factory NativeInspectorState.fromJson(Map<String, dynamic> j, String fallbackProvider) {
    final goal = asMapVal(j['goal']);
    final plan = asMapVal(j['plan']);
    final mem = asMapVal(j['mem']);
    final swarm = asMapVal(j['swarm']);
    final counts = asMapVal(swarm['counts']);
    return NativeInspectorState(
      provider: '${j['provider'] ?? fallbackProvider}',
      model: '${j['model'] ?? ''}',
      cycleMode: '${j['cycleMode'] ?? j['approvalPolicy'] ?? ''}',
      ctxPct: asDoubleOrNullVal(j['ctxPct']),
      quotas: asListVal(j['quotas']).map(QuotaBadge.fromJson).toList(),
      keywords: (j['keywords'] is List) ? (j['keywords'] as List).map((e) => '$e').toList() : const [],
      ulwArmed: j['ulwArmed'] == true,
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
    this.branch = '',
    this.ahead = 0,
    this.behind = 0,
    this.commits = const [],
    this.worktrees = const [],
    this.prs = const [],
    this.issues = const [],
  });

  final bool isRepo;
  final String branch;
  final int ahead;
  final int behind;
  final List<Map<String, dynamic>> commits;
  final List<Map<String, dynamic>> worktrees;
  final List<Map<String, dynamic>> prs;
  final List<Map<String, dynamic>> issues;

  factory GitRepoState.fromJson(Map<String, dynamic> j) => GitRepoState(
        isRepo: j['isRepo'] == true,
        branch: '${j['branch'] ?? ''}',
        ahead: asIntVal(j['ahead']),
        behind: asIntVal(j['behind']),
        commits: asListVal(j['commits']),
        worktrees: asListVal(j['worktrees']),
        prs: asListVal(j['prs']),
        issues: asListVal(j['issues']),
      );
}
