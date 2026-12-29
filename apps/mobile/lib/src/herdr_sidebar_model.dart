import 'package:flutter/material.dart';
import 'models.dart';
import 'teammate_avatars.dart';
import 'ui_regions.dart';

const List<Color> kHerdrSpacePalette = [
  Color(0xFF22A99A),
  Color(0xFFE3814F),
  Color(0xFF5B8DEF),
  Color(0xFF8B7CF6),
  Color(0xFF3FAE6A),
  Color(0xFFD9649A),
];

Color herdrSpaceMarkColor(String seed) => kHerdrSpacePalette[fnv1a32(seed) % kHerdrSpacePalette.length];

String herdrSpaceMarkGlyph(String name) {
  final clean = cleanSpaceName(name);
  if (clean.isEmpty) return '?';
  final runes = clean.runes;
  if (runes.isEmpty) return '?';
  return String.fromCharCode(runes.first).toUpperCase();
}

int herdrAgentRank(String? status) => switch ((status ?? '').toLowerCase()) {
      'blocked' => 4,
      'working' => 2,
      'done' => 3,
      _ => 1,
    };

class HerdrSpaceEntry {
  const HerdrSpaceEntry({
    required this.key,
    required this.machine,
    required this.name,
    required this.cwd,
    required this.sessions,
    required this.primarySession,
    required this.hasBlocked,
    required this.hasWorking,
    this.agentCount = 0,
  });

  final String key;
  final String? machine;
  final String name;
  final String cwd;
  final List<TerminalSession> sessions;
  final TerminalSession primarySession;
  final bool hasBlocked;
  final bool hasWorking;
  final int agentCount;

  bool get isShellOnly => agentCount == 0;
}

class HerdrMachineSpaces {
  const HerdrMachineSpaces({
    required this.id,
    required this.machine,
    required this.label,
    required this.connected,
    required this.spaces,
  });

  final String id;
  final String? machine;
  final String label;
  final bool connected;
  final List<HerdrSpaceEntry> spaces;
}

class HerdrAgentGroup {
  const HerdrAgentGroup({
    required this.id,
    required this.label,
    required this.status,
    required this.items,
  });

  final String id;
  final String label;
  final String? status;
  final List<TerminalSession> items;
}

String resolveMobileAgentDetail(TerminalSession s) {
  final ws = cleanSpaceName(s.workspace).toLowerCase();
  final candidates = [s.sessionTitle.trim(), s.displayName.trim(), s.tabLabel.trim(), s.name.trim(), s.provider.toUpperCase()];
  for (final c in candidates) {
    if (c.isEmpty) continue;
    if (c.toLowerCase() == ws) continue;
    if (RegExp(r'^\d+$').hasMatch(c)) continue;
    return c;
  }
  return s.effectiveName;
}

List<HerdrMachineSpaces> buildMobileSpacesModel({
  required List<MachineInfo> machines,
  required List<TerminalSession> sessions,
  required String localLabel,
  String? activeAddress,
}) {
  final byMachine = <String, List<TerminalSession>>{};
  for (final s in sessions) {
    if (s.isDori) continue;
    final mKey = (s.machine ?? '').trim();
    byMachine.putIfAbsent(mKey, () => <TerminalSession>[]).add(s);
  }

  final machineOrder = <String>[];
  final machineMeta = <String, MachineInfo>{};
  for (final m in machines) {
    final k = (m.name ?? '').trim();
    machineMeta[k] = m;
    if (!machineOrder.contains(k)) machineOrder.add(k);
  }
  for (final k in byMachine.keys) {
    if (!machineOrder.contains(k)) machineOrder.add(k);
  }
  machineOrder.sort((a, b) {
    if (a.isEmpty && b.isNotEmpty) return -1;
    if (b.isEmpty && a.isNotEmpty) return 1;
    return a.compareTo(b);
  });

  final out = <HerdrMachineSpaces>[];
  for (final mKey in machineOrder) {
    final list = byMachine[mKey] ?? const <TerminalSession>[];
    if (list.isEmpty) continue;
    final bySpace = <String, List<TerminalSession>>{};
    for (final s in list) {
      final ws = cleanSpaceName(s.workspace);
      final name = ws.isNotEmpty ? ws : s.effectiveName;
      final spKey = '$mKey::${name.toLowerCase()}';
      bySpace.putIfAbsent(spKey, () => <TerminalSession>[]).add(s);
    }
    final spaceEntries = <HerdrSpaceEntry>[];
    bySpace.forEach((spKey, grp) {
      final ws = cleanSpaceName(grp.first.workspace);
      final name = ws.isNotEmpty ? ws : grp.first.effectiveName;
      final primary = grp.where((s) => s.address == activeAddress).firstOrNull ??
          grp.where((s) => s.isAgent && s.status == 'blocked').firstOrNull ??
          grp.where((s) => s.isAgent && s.status == 'working').firstOrNull ??
          grp.where((s) => s.isAgent).firstOrNull ??
          grp.first;
      final cwd = grp.map((s) => s.cwd.trim()).firstWhere((p) => p.isNotEmpty, orElse: () => '');
      spaceEntries.add(HerdrSpaceEntry(
        key: spKey,
        machine: mKey.isEmpty ? null : mKey,
        name: name,
        cwd: cwd,
        sessions: grp,
        primarySession: primary,
        hasBlocked: grp.any((s) => s.isAgent && s.status == 'blocked'),
        hasWorking: grp.any((s) => s.isAgent && s.status == 'working'),
        agentCount: grp.where((s) => s.isAgent).length,
      ));
    });
    final meta = machineMeta[mKey];
    out.add(HerdrMachineSpaces(
      id: mKey.isEmpty ? '__local__' : mKey,
      machine: mKey.isEmpty ? null : mKey,
      label: mKey.isEmpty ? localLabel : (meta?.label.isNotEmpty == true ? meta!.label : mKey),
      connected: mKey.isEmpty || (meta?.status ?? 'ready') == 'ready' || meta?.status == 'connected',
      spaces: spaceEntries,
    ));
  }
  return out;
}

List<HerdrAgentGroup> buildMobileAgentsModel({
  required List<TerminalSession> sessions,
  bool groupedBySpace = false,
  bool stableOrder = false,
}) {
  final list = sessions.where((s) => !s.isDori && s.isAgent).toList();
  final pinned = list.where((s) => s.isPinned).toList();
  final rest = list.where((s) => !s.isPinned).toList();
  final groups = <HerdrAgentGroup>[];
  if (pinned.isNotEmpty) {
    groups.add(HerdrAgentGroup(id: 'pinned', label: 'Pinned', status: null, items: pinned));
  }
  if (stableOrder) {
    if (rest.isNotEmpty) {
      groups.add(HerdrAgentGroup(id: 'all', label: 'Agents', status: null, items: rest));
    }
    return groups;
  }
  if (groupedBySpace) {
    final bySpace = <String, List<TerminalSession>>{};
    for (final s in rest) {
      final ws = cleanSpaceName(s.workspace);
      final label = ws.isNotEmpty ? ws : s.effectiveName;
      bySpace.putIfAbsent(label, () => <TerminalSession>[]).add(s);
    }
    bySpace.forEach((label, items) {
      groups.add(HerdrAgentGroup(id: 'sp-$label', label: label, status: null, items: items));
    });
    return groups;
  }

  const order = [
    (4, 'sec-4', 'Needs you', 'blocked'),
    (2, 'sec-2', 'Working', 'working'),
    (3, 'sec-3', 'Done', 'done'),
    (1, 'sec-1', 'Idle', 'idle'),
  ];
  for (final sec in order) {
    final matched = rest.where((s) => herdrAgentRank(s.status) == sec.$1).toList();
    if (matched.isNotEmpty) {
      groups.add(HerdrAgentGroup(id: sec.$2, label: sec.$3, status: sec.$4, items: matched));
    }
  }
  return groups;
}
