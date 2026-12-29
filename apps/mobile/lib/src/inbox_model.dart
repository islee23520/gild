import 'models.dart';
import 'sidebar_state.dart';
import 'ui_regions.dart';

class PriorityThreadGroups {
  const PriorityThreadGroups({
    required this.pinned,
    required this.needsYou,
    required this.working,
    required this.recent,
    this.terminals = const [],
  });

  final List<TerminalSession> pinned;
  final List<TerminalSession> needsYou;
  final List<TerminalSession> working;
  final List<TerminalSession> recent;
  final List<TerminalSession> terminals;

  int get agentTotal => pinned.length + needsYou.length + working.length + recent.length;
  int get total => agentTotal + terminals.length;

  /// Ordered flat list matching the visible Inbox section order:
  /// Needs You -> Pinned -> Working -> Recent -> Non-agent Terminals.
  List<TerminalSession> get ordered => [...needsYou, ...pinned, ...working, ...recent, ...terminals];
}

/// Returns the ordered list of switchable phone sessions (excluding Direct Bot).
/// When [renderedOrder] is provided (recorded from the visible Sessions page),
/// preserves that exact rendered visual order so gesture navigation never jumps
/// unexpectedly when a session's working/idle status flips mid-swipe.
List<TerminalSession> resolveSwitchableSessions({
  required List<TerminalSession> rootSessions,
  String? machineFilter,
  Set<String> archivedKeys = const {},
  List<String> renderedOrder = const [],
}) {
  final fresh = groupPriorityThreads(
    rootSessions: rootSessions,
    doriInfo: null,
    machineFilter: machineFilter,
    archivedKeys: archivedKeys,
    includeDirect: false,
  ).ordered;
  if (renderedOrder.isEmpty) return fresh;
  final byAddr = {for (final s in fresh) s.address: s};
  final result = <TerminalSession>[];
  final seen = <String>{};
  for (final addr in renderedOrder) {
    final hit = byAddr[addr];
    if (hit != null && seen.add(addr)) result.add(hit);
  }
  for (final s in fresh) {
    if (seen.add(s.address)) result.add(s);
  }
  return result;
}

/// Unique workspace bucket key preserving unassigned sessions (empty workspace)
/// as distinct entries rather than collapsing them together.
String workspaceStepKey(TerminalSession s) {
  final ws = cleanSpaceName(s.workspace).toLowerCase();
  if (ws.isEmpty) return 'addr::${s.address}';
  return '${s.machine ?? 'local'}::$ws';
}

/// Steps [delta] (+1 next, -1 previous) across unique workspaces (and unassigned
/// sessions) in the exact visible order of [sessions].
TerminalSession? resolveNextWorkspaceSession(
  List<TerminalSession> sessions,
  TerminalSession? current,
  int delta,
) {
  if (sessions.isEmpty || delta == 0) return null;
  final byWs = <String, TerminalSession>{};
  for (final s in sessions) {
    byWs.putIfAbsent(workspaceStepKey(s), () => s);
  }
  final reps = byWs.values.toList();
  if (reps.length < 2) return null;
  final curKey = current == null ? '' : workspaceStepKey(current);
  final curIdx = curKey.isEmpty ? -1 : reps.indexWhere((s) => workspaceStepKey(s) == curKey);
  final step = delta > 0 ? 1 : -1;
  final nextIdx = curIdx < 0 ? (step > 0 ? 0 : reps.length - 1) : (curIdx + step + reps.length) % reps.length;
  return reps[nextIdx];
}

/// Steps [delta] (+1 next, -1 previous) along [sessions] from [currentAddress].
/// Returns null if already at the boundary or no switchable neighbor exists.
TerminalSession? resolveAdjacentSession(
  List<TerminalSession> sessions,
  String? currentAddress,
  int delta, {
  bool wrap = false,
}) {
  if (sessions.length < 2 || delta == 0) return null;
  final idx = currentAddress == null ? -1 : sessions.indexWhere((s) => s.address == currentAddress);
  if (idx < 0) return delta > 0 ? sessions.first : sessions.last;
  final step = delta > 0 ? 1 : -1;
  final rawNext = idx + step;
  if (rawNext < 0 || rawNext >= sessions.length) {
    if (!wrap) return null;
    return sessions[(rawNext + sessions.length) % sessions.length];
  }
  return sessions[rawNext];
}

/// Splits an 8-char GitHub Device Flow user code (e.g. "ABCD-5678") into two
/// scannable 4-char tiles for thumb-zone OTP display.
(String, String) splitDeviceCodeTiles(String rawCode) {
  final clean = rawCode.trim().toUpperCase();
  if (clean.contains('-')) {
    final parts = clean.split('-').where((p) => p.isNotEmpty).toList();
    if (parts.length >= 2) return (parts[0], parts.sublist(1).join('-'));
  }
  if (clean.length >= 6) {
    final mid = clean.length ~/ 2;
    return (clean.substring(0, mid), clean.substring(mid));
  }
  return (clean, '');
}

/// Short 2-3 character monogram for the Pad Machine/Orb rail.
String machineMonogram(MachineInfo m) {
  final raw = (m.name ?? m.hostName ?? m.label).trim();
  if (raw.isEmpty) return 'LOC';
  final cleaned = raw.replaceAll(RegExp(r'[^A-Za-z0-9]'), '').toUpperCase();
  if (cleaned.length <= 3) return cleaned.isEmpty ? 'LOC' : cleaned;
  if (raw.toLowerCase().contains('mac')) return 'MAC';
  if (raw.toLowerCase().contains('win')) return 'WIN';
  if (raw.toLowerCase().contains('omarchy') || raw.toLowerCase().contains('linux')) return 'LIN';
  return cleaned.substring(0, 3);
}

bool _matchesMachine(TerminalSession s, String? machineFilter) {
  if (machineFilter == null || machineFilter.isEmpty) return true;
  if (machineFilter == '__local__') return s.machine == null || s.machine!.isEmpty;
  return s.machine == machineFilter;
}

/// Groups root sessions into Amp-style priority buckets:
/// Needs You (blocked) -> Working -> Direct & Recent.
PriorityThreadGroups groupPriorityThreads({
  required List<TerminalSession> rootSessions,
  required DoriInfo? doriInfo,
  String? machineFilter,
  Set<String> archivedKeys = const {},
  bool includeDirect = true,
}) {
  final pinned = <TerminalSession>[];
  final needsYou = <TerminalSession>[];
  final working = <TerminalSession>[];
  final recent = <TerminalSession>[];
  final terminals = <TerminalSession>[];

  if (includeDirect && doriInfo != null && (machineFilter == null || machineFilter.isEmpty || machineFilter == '__local__')) {
    recent.add(doriInfo.toSession());
  }

  for (final s in rootSessions) {
    if (s.isSubAgent || s.isDoriInternal || !_matchesMachine(s, machineFilter)) continue;
    if (isSessionArchived(s, archivedKeys)) continue;
    if (!s.isAgent && !s.isDori) {
      terminals.add(s);
      continue;
    }
    if (s.status == 'blocked') {
      needsYou.add(s);
    } else if (s.isPinned) {
      pinned.add(s);
    } else if (s.status == 'working') {
      working.add(s);
    } else {
      recent.add(s);
    }
  }

  return PriorityThreadGroups(
    pinned: pinned,
    needsYou: needsYou,
    working: working,
    recent: recent,
    terminals: terminals,
  );
}
