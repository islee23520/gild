import 'models.dart';

String meshStateSignature(
  List<MachineInfo> machines,
  List<TerminalSession> terminals,
  DoriInfo? dori,
  String? activeAddress,
  String? error,
) {
  final sb = StringBuffer()
    ..write(activeAddress ?? '')
    ..write('|')
    ..write(error ?? '')
    ..write('|')
    ..write(dori?.address ?? '')
    ..write(':')
    ..write(dori?.label ?? '')
    ..write('|m:');
  for (final m in machines) {
    sb..write(m.name ?? '')..write(':')..write(m.hostName ?? '')..write(':')..write(m.status)..write(',');
  }
  sb.write('|t:');
  for (final t in terminals) {
    sb
      ..write(t.address)..write(':')
      ..write(t.effectiveName)..write(':')
      ..write(t.sessionTitle)..write(':')
      ..write(t.isCustomTitle ? '1' : '0')..write(':')
      ..write(t.status ?? '')..write(':')
      ..write(t.workspace)..write(':')
      ..write(t.isSubAgent ? '1' : '0')..write(':')
      ..write(t.isPinned ? '1' : '0')..write(':')
      ..write(t.children.length)..write(',');
  }
  return sb.toString();
}

String chatFeedSignature({
  required List<ChatTurn> turns,
  required String rawScreen,
  required PendingPrompt? pendingPrompt,
  required List<DoriSlackThread> doriThreads,
  required NativeInspectorState? inspector,
  int totalTurns = 0,
  bool hasMoreOlder = false,
  bool loadingOlderHistory = false,
}) {
  final sb = StringBuffer()
    ..write(turns.length)..write(':')
    ..write(totalTurns)..write(':')
    ..write(hasMoreOlder ? '1' : '0')..write(':')
    ..write(loadingOlderHistory ? '1' : '0')..write('|')
    ..write(rawScreen.length)..write(':')..write(rawScreen.hashCode)..write('|')
    ..write(pendingPrompt?.kind ?? '')..write(':')..write(pendingPrompt?.title ?? '')..write('|')
    ..write(doriThreads.length)..write('|');
  for (final t in turns) {
    sb
      ..write(t.role)..write(':')
      ..write(t.text.length)..write(':')..write(t.text.hashCode)..write(':')
      ..write(t.work.length)..write(':')..write(t.workSummary.hashCode)..write(':')
      ..write(t.media.length)..write(':')..write(t.artifacts.length)..write(':')
      ..write(t.model)..write(':')..write(t.at);
    for (final w in t.work) {
      sb..write('/')..write(w.name)..write(':')..write(w.summary.hashCode);
    }
    for (final m in t.media) {
      sb..write('|m:')..write(m['path'] ?? m['name'] ?? '');
    }
    for (final a in t.artifacts) {
      sb..write('|a:')..write(a['path'] ?? a['name'] ?? '');
    }
    sb.write(';');
  }
  for (final th in doriThreads) {
    sb..write(th.key)..write(':')..write(th.externalCount)..write('/')..write(th.followupCount)..write(':')..write(th.threadTime)..write(';');
  }
  if (inspector != null) {
    sb
      ..write('i:')..write(inspector.model)..write(':')
      ..write(inspector.cycleMode)..write(':')
      ..write(inspector.ctxPct ?? '')..write(':')
      ..write(inspector.todoDone)..write('/')..write(inspector.todoTotal)..write(':')
      ..write(inspector.activeTodoPreview)..write(':')
      ..write(inspector.subagents.length)..write(':')
      ..write(inspector.artifacts.length)..write(':')
      ..write(inspector.artifacts.take(16).map((a) => '${a['path'] ?? a['name'] ?? ''}:${a['mtime'] ?? ''}').join(','))..write(':')
      ..write(inspector.swarmSummary)..write(':')
      ..write(inspector.goalText)..write(':')
      ..write(inspector.planText)..write(':')
      ..write(inspector.quotas.map((q) => '${q.label}=${q.pct}:${q.reset}').join(','));
  }
  return sb.toString();
}

String sidePanelsSignature({
  required GitRepoState gitState,
  required DagWorkspaceState dagState,
  required List<Map<String, dynamic>> diffFiles,
  required List<Map<String, dynamic>> configFields,
  required List<Map<String, dynamic>> slashCommands,
  required List<String> workspaceFiles,
}) {
  final sb = StringBuffer()
    ..write(gitState.isRepo ? '1' : '0')..write(':')
    ..write(gitState.root)..write(':')..write(gitState.branch)..write(':')..write(gitState.headHash)..write(':')
    ..write(gitState.dirtyCount)..write(':')..write(gitState.commits.length)..write(':')
    ..write(gitState.worktrees.length)..write(':')..write(gitState.submodules.length)..write(':')..write(gitState.prs.length)..write(':')..write(gitState.issues.length)..write('|')
    ..write(dagState.activeCount)..write(':')..write(dagState.runs.length)..write(':')..write(dagState.headline)..write('|')
    ..write(dagState.runs.map((r) => '${r['key']}:${r['status']}:${asMapVal(r['counts'])['failed']}:${asMapVal(r['counts'])['completed']}').join(','))..write('|')
    ..write(diffFiles.length)..write(':')..write(configFields.length)..write(':')
    ..write(slashCommands.length)..write(':')..write(workspaceFiles.length);
  for (final sm in gitState.submodules.take(30)) {
    sb
      ..write('|sm:')..write(sm['relPath'] ?? sm['name'] ?? '')
      ..write(':')..write(sm['head'] ?? '')
      ..write(':')..write(sm['branch'] ?? '')
      ..write(':')..write(sm['status'] ?? '')
      ..write(':')..write(sm['dirty'] ?? 0);
  }
  for (final d in diffFiles.take(20)) {
    sb..write('|')..write(d['path'] ?? '')..write(':')..write(d['additions'] ?? 0)..write(':')..write(d['deletions'] ?? 0);
  }
  for (final f in configFields) {
    sb..write('|')..write(f['key'] ?? '')..write('=')..write(f['value'] ?? '');
  }
  return sb.toString();
}
