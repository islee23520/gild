import 'models.dart';

enum AgentRadarKind { needs, quiet, work, done }

class AgentRadarItem {
  const AgentRadarItem({
    required this.session,
    required this.kind,
    required this.idleMinutes,
    this.lastActivityAt,
  });

  final TerminalSession session;
  final AgentRadarKind kind;
  final int idleMinutes;
  final DateTime? lastActivityAt;

  String get idleLabel => formatRadarIdle(idleMinutes);

  String get displayTitle {
    final eff = session.effectiveTitle;
    if (eff.isNotEmpty) return eff;
    final status = (session.status ?? '').trim().toLowerCase();
    switch (kind) {
      case AgentRadarKind.needs:
        return status == 'blocked' ? '응답 대기 중' : '확인 필요';
      case AgentRadarKind.quiet:
        return '작업 정체 감지';
      case AgentRadarKind.work:
        return '작업 진행 중';
      case AgentRadarKind.done:
        return status == 'done' ? '작업 완료' : '유휴 상태';
    }
  }
}

class AgentRadarSnapshot {
  const AgentRadarSnapshot({
    required this.checkedAt,
    required this.quietThresholdMin,
    required this.needs,
    required this.quiet,
    required this.work,
    required this.done,
  });

  final DateTime checkedAt;
  final int quietThresholdMin;
  final List<AgentRadarItem> needs;
  final List<AgentRadarItem> quiet;
  final List<AgentRadarItem> work;
  final List<AgentRadarItem> done;

  int get needsCount => needs.length;
  int get quietCount => quiet.length;
  int get workCount => work.length;
  int get doneCount => done.length;
  int get totalCount => needs.length + quiet.length + work.length + done.length;

  bool get hasAttention => needs.isNotEmpty || quiet.isNotEmpty;
  bool get isEmpty => totalCount == 0;

  List<AgentRadarItem> get attentionItems => [...needs, ...quiet];

  List<AgentRadarItem> get items => [...needs, ...quiet, ...work, ...done];
}

String formatRadarIdle(int minutes) {
  if (minutes <= 0) return '방금';
  if (minutes < 60) return '$minutes분 무응답';
  final hours = minutes ~/ 60;
  final rem = minutes % 60;
  if (rem == 0) return '$hours시간 무응답';
  return '$hours시간 $rem분 무응답';
}

AgentRadarSnapshot buildLocalAgentRadar(
  List<TerminalSession> sessions, {
  Map<String, DateTime>? lastActivityByAddr,
  DateTime? now,
  int quietThresholdMin = 5,
}) {
  final refNow = now ?? DateTime.now();
  final threshold = quietThresholdMin < 0 ? 5 : quietThresholdMin;

  final needs = <AgentRadarItem>[];
  final quiet = <AgentRadarItem>[];
  final work = <AgentRadarItem>[];
  final done = <AgentRadarItem>[];

  for (final session in sessions) {
    final addr = session.address.trim();
    if (addr.isEmpty || session.isDoriInternal) continue;
    final status = (session.status ?? '').trim().toLowerCase();
    if (status == 'exited') continue;

    final lastActivity = lastActivityByAddr?[addr];
    var idleMinutes = 0;
    if (lastActivity != null) {
      final diffMin = refNow.difference(lastActivity).inMinutes;
      idleMinutes = diffMin > 0 ? diffMin : 0;
    }

    AgentRadarKind? kind;
    if (status == 'blocked' || status == 'needs_input') {
      kind = AgentRadarKind.needs;
    } else if (status == 'working' && idleMinutes >= threshold) {
      kind = AgentRadarKind.quiet;
    } else if (status == 'working') {
      kind = AgentRadarKind.work;
    } else if (status == 'done' || status == 'idle' || status.isEmpty) {
      kind = AgentRadarKind.done;
    }
    if (kind == null) continue;

    final item = AgentRadarItem(
      session: session,
      kind: kind,
      idleMinutes: idleMinutes,
      lastActivityAt: lastActivity,
    );
    switch (kind) {
      case AgentRadarKind.needs:
        needs.add(item);
      case AgentRadarKind.quiet:
        quiet.add(item);
      case AgentRadarKind.work:
        work.add(item);
      case AgentRadarKind.done:
        done.add(item);
    }
  }

  int byIdleDesc(AgentRadarItem a, AgentRadarItem b) {
    final diff = b.idleMinutes.compareTo(a.idleMinutes);
    return diff != 0 ? diff : a.session.address.compareTo(b.session.address);
  }

  int byRecentDesc(AgentRadarItem a, AgentRadarItem b) {
    final aMs = a.lastActivityAt?.millisecondsSinceEpoch ?? 0;
    final bMs = b.lastActivityAt?.millisecondsSinceEpoch ?? 0;
    final diff = bMs.compareTo(aMs);
    return diff != 0 ? diff : a.session.address.compareTo(b.session.address);
  }

  needs.sort(byIdleDesc);
  quiet.sort(byIdleDesc);
  work.sort(byRecentDesc);
  done.sort(byRecentDesc);

  return AgentRadarSnapshot(
    checkedAt: refNow,
    quietThresholdMin: threshold,
    needs: List<AgentRadarItem>.unmodifiable(needs),
    quiet: List<AgentRadarItem>.unmodifiable(quiet),
    work: List<AgentRadarItem>.unmodifiable(work),
    done: List<AgentRadarItem>.unmodifiable(done),
  );
}
