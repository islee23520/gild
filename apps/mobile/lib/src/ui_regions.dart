import 'models.dart';

const String kLocalMachineLabel = 'local';

enum TopBarLocationKind { dori, space, empty }

class TopBarLocation {
  const TopBarLocation({
    required this.kind,
    required this.machineLabel,
    required this.isRemote,
    required this.text,
    this.machine,
    this.botLabel = '',
    this.spaceLabel = '',
    this.spaceDisplay = '',
  });

  final TopBarLocationKind kind;
  final String? machine;
  final String machineLabel;
  final bool isRemote;
  final String botLabel;
  final String spaceLabel;
  final String spaceDisplay;
  final String text;
}

class SessionGoalSummary {
  const SessionGoalSummary({
    required this.title,
    required this.badge,
    required this.badgeKind,
    required this.subagentCount,
  });

  final String title;
  final String badge;
  final String badgeKind;
  final int subagentCount;
}

String bareAddress(String address) {
  final s = address.trim();
  if (s.isEmpty || s.startsWith('dori://')) return s;
  final idx = s.indexOf('/');
  return idx >= 0 ? s.substring(idx + 1) : s;
}

String cleanSpaceName(String raw) {
  return raw.trim().replaceFirst(RegExp(r'^#+\s*'), '').trim();
}

String? normalizeMachineName(String? raw) {
  final s = (raw ?? '').trim();
  if (s.isEmpty || s == '__local__' || s.toLowerCase() == kLocalMachineLabel) return null;
  return s;
}

String resolveLocalMachineLabel(List<MachineInfo> machines) {
  for (final m in machines) {
    if (m.name == null) {
      final host = (m.hostName ?? '').trim();
      if (host.isNotEmpty) return host;
    }
  }
  return kLocalMachineLabel;
}

String formatMachineLabel(String? machine, {String? localLabel}) {
  final remote = normalizeMachineName(machine);
  if (remote != null) return remote;
  final local = (localLabel ?? '').trim();
  return local.isNotEmpty ? local : kLocalMachineLabel;
}

String formatFlatListMachine(TerminalSession session, {String? localLabel}) {
  final direct = normalizeMachineName(session.machine);
  if (direct != null) return direct;
  if (!session.address.startsWith('dori://') && session.address.contains('/')) {
    final prefix = normalizeMachineName(session.address.split('/').first);
    if (prefix != null) return prefix;
  }
  return formatMachineLabel(null, localLabel: localLabel);
}

bool isRemoteSession(TerminalSession session) {
  if (normalizeMachineName(session.machine) != null) return true;
  if (!session.address.startsWith('dori://') && session.address.contains('/')) {
    return normalizeMachineName(session.address.split('/').first) != null;
  }
  return false;
}

TopBarLocation resolveTopBarLocation({
  TerminalSession? session,
  DoriInfo? doriInfo,
  String? localLabel,
}) {
  if (session == null) {
    final fallback = formatMachineLabel(null, localLabel: localLabel);
    return TopBarLocation(
      kind: TopBarLocationKind.empty,
      machineLabel: fallback,
      isRemote: false,
      text: fallback,
    );
  }
  if (session.isDori) {
    final rawMachine = normalizeMachineName(session.machine ?? doriInfo?.machine);
    final machLabel = formatMachineLabel(rawMachine, localLabel: localLabel);
    final bot = session.name.trim().isNotEmpty
        ? session.name.trim()
        : ((doriInfo?.label.trim().isNotEmpty ?? false) ? doriInfo!.label.trim() : 'Direct Bot');
    return TopBarLocation(
      kind: TopBarLocationKind.dori,
      machine: rawMachine,
      machineLabel: machLabel,
      isRemote: rawMachine != null,
      botLabel: bot,
      text: '$bot · $machLabel',
    );
  }
  final rawMachine = normalizeMachineName(session.machine) ??
      (session.address.contains('/') ? normalizeMachineName(session.address.split('/').first) : null);
  final machLabel = formatMachineLabel(rawMachine, localLabel: localLabel);
  final ws = cleanSpaceName(session.workspace);
  final spaceLabel = ws.isNotEmpty ? ws : 'workspace';
  return TopBarLocation(
    kind: TopBarLocationKind.space,
    machine: rawMachine,
    machineLabel: machLabel,
    isRemote: rawMachine != null,
    spaceLabel: spaceLabel,
    spaceDisplay: '#$spaceLabel',
    text: '[$machLabel] / #$spaceLabel',
  );
}

String formatSessionSubLabel(TerminalSession session) {
  final shortId = bareAddress(session.address);
  final nm = session.effectiveName;
  return shortId.isEmpty ? nm : '$nm · $shortId';
}

SessionGoalSummary? resolveSessionGoalBar({
  TerminalSession? session,
  NativeInspectorState? inspector,
}) {
  if (session == null || session.isDori) return null;
  final st = inspector;
  final preview = (st?.activeTodoPreview ?? '').trim();
  final goal = (st?.goalText ?? '').trim();
  final plan = (st?.planText ?? '').trim();
  final swarm = (st?.swarmSummary ?? '').trim();
  final subCount = (st?.subagents.length ?? 0) > session.children.length
      ? (st?.subagents.length ?? 0)
      : session.children.length;

  var badge = '';
  var badgeKind = '';
  if (goal.isNotEmpty) {
    badge = goal.toUpperCase();
    badgeKind = 'goal';
  } else if (plan.isNotEmpty) {
    badge = plan.toUpperCase();
    badgeKind = 'plan';
  } else if (swarm.isNotEmpty) {
    badge = swarm.toUpperCase();
    badgeKind = 'swarm';
  } else if ((st?.todoTotal ?? 0) > 0) {
    badge = 'TODO ${st!.todoDone}/${st.todoTotal}';
    badgeKind = 'todo';
  }

  final title = preview.isNotEmpty ? preview : (goal.isNotEmpty ? goal : (plan.isNotEmpty ? plan : swarm));
  if (title.isEmpty && badge.isEmpty && subCount == 0) return null;
  return SessionGoalSummary(
    title: title.isNotEmpty ? title : badge,
    badge: badge,
    badgeKind: badgeKind,
    subagentCount: subCount,
  );
}

bool shouldShowComposerTargetBar({
  TerminalSession? session,
  DoriSlackThread? lockedThread,
}) {
  return session == null || session.isDori || session.isSubAgent || lockedThread != null;
}

String formatGenericStatusBarText(TerminalSession? session) {
  if (session == null) return '활성 터미널 없음';
  final name = session.name.trim().isNotEmpty ? session.name.trim() : 'Terminal';
  final state = (session.status ?? '').trim().isNotEmpty ? session.status!.trim() : 'shell';
  return '$name · $state';
}
