import 'models.dart';

class WorkspaceGuest {
  const WorkspaceGuest({
    required this.id,
    required this.kind,
    required this.label,
    required this.handle,
    this.workspace = '',
    this.machine = '',
    this.role = '',
    this.invitedAt = 0,
    this.lastSeenTurnCount = 0,
    this.autoAssist = false,
  });

  final String id, kind, label, handle, workspace, machine, role;
  final int invitedAt, lastSeenTurnCount;
  final bool autoAssist;

  bool get isDori => kind == 'dori' || id.startsWith('dori://');

  WorkspaceGuest copyWith({
    String? label,
    String? handle,
    String? workspace,
    String? machine,
    String? role,
    int? lastSeenTurnCount,
    bool? autoAssist,
  }) =>
      WorkspaceGuest(
        id: id,
        kind: kind,
        label: label ?? this.label,
        handle: handle ?? this.handle,
        workspace: workspace ?? this.workspace,
        machine: machine ?? this.machine,
        role: role ?? this.role,
        invitedAt: invitedAt,
        lastSeenTurnCount: lastSeenTurnCount ?? this.lastSeenTurnCount,
        autoAssist: autoAssist ?? this.autoAssist,
      );

  Map<String, dynamic> toJson() => {
        'id': id,
        'kind': kind,
        'label': label,
        'handle': handle,
        'workspace': workspace,
        'machine': machine,
        'role': role,
        'invitedAt': invitedAt,
        'lastSeenTurnCount': lastSeenTurnCount,
        'autoAssist': autoAssist,
      };

  factory WorkspaceGuest.fromJson(Map<String, dynamic> j) {
    final id = '${j['id'] ?? j['address'] ?? ''}'.trim();
    final kind = (j['kind'] == 'dori' || id.startsWith('dori://')) ? 'dori' : 'agent';
    final label = '${j['label'] ?? j['name'] ?? (kind == 'dori' ? 'Direct Bot' : id)}'.trim();
    return WorkspaceGuest(
      id: id,
      kind: kind,
      label: label,
      handle: '${j['handle'] ?? (kind == 'dori' ? label.replaceAll(RegExp(r'\s+'), '') : id)}'.trim(),
      workspace: '${j['workspace'] ?? ''}'.trim(),
      machine: '${j['machine'] ?? ''}'.trim(),
      role: '${j['role'] ?? (kind == 'dori' ? '총괄 · 외부 연동' : '협업 · 리뷰')}'.trim(),
      invitedAt: asIntVal(j['invitedAt']),
      lastSeenTurnCount: asIntVal(j['lastSeenTurnCount']),
      autoAssist: j['autoAssist'] == true,
    );
  }
}

class GuestInviteCandidate {
  const GuestInviteCandidate({
    required this.guest,
    required this.status,
    required this.joined,
  });

  final WorkspaceGuest guest;
  final String status;
  final bool joined;
}

class GuestSlashCommand {
  const GuestSlashCommand({
    required this.action,
    this.openPicker = false,
    this.match,
    this.query = '',
  });

  final String action; // 'invite' | 'kick'
  final bool openPicker;
  final WorkspaceGuest? match;
  final String query;
}

String _normTag(String raw) => raw.trim().toLowerCase().replaceFirst(RegExp(r'^[@#]+'), '');

String _bareOf(String addr) {
  final i = addr.indexOf('/');
  return i >= 0 ? addr.substring(i + 1) : addr;
}

List<GuestInviteCandidate> buildMobileGuestCandidates({
  required DoriInfo? doriInfo,
  required List<TerminalSession> terminals,
  required String currentAddress,
  required List<WorkspaceGuest> existingGuests,
}) {
  final joined = existingGuests.map((g) => g.id).toSet();
  final out = <GuestInviteCandidate>[];
  if (doriInfo != null) {
    final id = doriInfo.address.trim().isNotEmpty ? doriInfo.address.trim() : 'dori://local';
    final label = doriInfo.label.trim().isNotEmpty ? doriInfo.label.trim() : 'Direct Bot';
    out.add(GuestInviteCandidate(
      guest: WorkspaceGuest(
        id: id,
        kind: 'dori',
        label: label,
        handle: label.replaceAll(RegExp(r'\s+'), ''),
        machine: doriInfo.machine ?? '',
        role: '총괄 · 외부 연동',
        invitedAt: DateTime.now().millisecondsSinceEpoch,
      ),
      status: 'idle',
      joined: joined.contains(id),
    ));
  }
  for (final t in terminals) {
    if (t.isDori || t.isDoriInternal || !t.isAgent) continue;
    final id = t.address.trim();
    if (id.isEmpty || id == currentAddress) continue;
    final ws = t.workspace.trim().replaceFirst(RegExp(r'^#+\s*'), '');
    final label = ws.isNotEmpty ? '#$ws (${_bareOf(id)})' : id;
    out.add(GuestInviteCandidate(
      guest: WorkspaceGuest(
        id: id,
        kind: 'agent',
        label: label,
        handle: id,
        workspace: ws,
        machine: t.machine ?? '',
        role: '협업 · 리뷰',
        invitedAt: DateTime.now().millisecondsSinceEpoch,
      ),
      status: t.status ?? 'idle',
      joined: joined.contains(id),
    ));
  }
  return out;
}

({String contextSummary, int nextSeenTurnCount}) buildMobileGuestDeltaContext({
  required WorkspaceGuest guest,
  required List<ChatTurn> turns,
  required List<ChatTurn> summonTurns,
  required List<WorkspaceGuest> guests,
  required String hostLabel,
  required bool isFirstCall,
}) {
  final all = [...turns, ...summonTurns];
  final seen = guest.lastSeenTurnCount;
  final slice = (isFirstCall || seen <= 0)
      ? (all.length > 4 ? all.sublist(all.length - 4) : all)
      : (() {
          final start = seen.clamp(0, all.length);
          final tail = all.sublist(start);
          return tail.length > 6 ? tail.sublist(tail.length - 6) : tail;
        })();
  final roster = [hostLabel, ...guests.map((g) => g.label)].where((s) => s.isNotEmpty).join(', ');
  final lines = slice
      .map((t) {
        final txt = t.text.trim().replaceAll(RegExp(r'\s+'), ' ');
        if (txt.isEmpty) return '';
        final who = t.role == 'user' ? 'User' : (t.sender.isNotEmpty ? t.sender : hostLabel);
        final clipped = txt.length > 140 ? '${txt.substring(0, 140)}…' : txt;
        return '$who: $clipped';
      })
      .where((s) => s.isNotEmpty)
      .join(' | ');
  final prefix = isFirstCall ? '[방 합류 · 참여자: $roster]' : '[직전 이후 새 대화 · 참여자: $roster]';
  final summary = lines.isEmpty ? prefix : '$prefix $lines';
  return (
    contextSummary: summary.length > 420 ? summary.substring(0, 420) : summary,
    nextSeenTurnCount: all.length,
  );
}

GuestSlashCommand? parseMobileGuestSlashCommand(
  String rawText,
  List<GuestInviteCandidate> candidates,
  List<WorkspaceGuest> existingGuests,
) {
  final m = RegExp(r'^/(invite|초대|kick|leave|내보내기)(?:\s+(.+))?$', caseSensitive: false).firstMatch(rawText.trim());
  if (m == null) return null;
  final verb = (m.group(1) ?? '').toLowerCase();
  final action = (verb == 'invite' || verb == '초대') ? 'invite' : 'kick';
  final query = _normTag(m.group(2) ?? '');
  if (query.isEmpty) return GuestSlashCommand(action: action, openPicker: true);
  final pool = action == 'invite' ? candidates.map((c) => c.guest).toList() : existingGuests;
  for (final g in pool) {
    final keys = [
      g.id,
      _bareOf(g.id),
      g.handle,
      g.label,
      g.workspace,
      if (g.isDori) 'dori',
      if (g.isDori) '도리',
    ].map(_normTag).where((s) => s.isNotEmpty).toList();
    if (keys.contains(query) || keys.any((k) => k.contains(query))) {
      return GuestSlashCommand(action: action, match: g, query: query);
    }
  }
  return GuestSlashCommand(action: action, query: query);
}

int _parseTurnTimeMs(String raw) {
  final s = raw.trim();
  if (s.isEmpty) return 0;
  final dt = DateTime.tryParse(s);
  return dt?.millisecondsSinceEpoch ?? 0;
}

List<ChatTurn> mergeTurnsChronologically(List<ChatTurn> base, List<ChatTurn> summoned) {
  if (summoned.isEmpty) return base;
  if (base.isEmpty) return summoned;
  final tagged = <({ChatTurn turn, int ts, int seq})>[];
  var seq = 0;
  var lastTs = 0;
  for (final t in base) {
    final ms = _parseTurnTimeMs(t.at);
    final sortTs = ms > 0 ? ms : (lastTs > 0 ? lastTs + 1 : 1);
    if (sortTs > lastTs) lastTs = sortTs;
    tagged.add((turn: t, ts: sortTs, seq: seq++));
  }
  final maxBaseTs = lastTs > 0 ? lastTs : DateTime.now().millisecondsSinceEpoch;
  for (final s in summoned) {
    final ms = _parseTurnTimeMs(s.at);
    final sortTs = ms > 0 ? ms : (maxBaseTs + 1 + seq);
    tagged.add((turn: s, ts: sortTs, seq: seq++));
  }
  tagged.sort((a, b) {
    final cmp = a.ts.compareTo(b.ts);
    return cmp != 0 ? cmp : a.seq.compareTo(b.seq);
  });
  return [for (final item in tagged) item.turn];
}
