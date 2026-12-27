import 'package:flutter/services.dart';
import 'models.dart';
import 'ui_regions.dart';

class AgentAlertEvent {
  const AgentAlertEvent({
    required this.id,
    required this.address,
    required this.title,
    required this.body,
    required this.isBlocked,
  });

  final int id;
  final String address;
  final String title;
  final String body;
  final bool isBlocked;
}

/// Native Android/iOS notification bridge (`NotificationManager` / `UNUserNotificationCenter`).
class AgentAlertChannel {
  const AgentAlertChannel();
  static const MethodChannel _ch = MethodChannel('herdr_chat_mobile/notifications');

  Future<bool> requestPermission() async {
    try {
      return (await _ch.invokeMethod<bool>('requestPermission')) ?? false;
    } catch (_) {
      return false;
    }
  }

  Future<bool> notify(AgentAlertEvent event) async {
    try {
      return (await _ch.invokeMethod<bool>('notify', <String, Object>{
            'id': event.id,
            'title': event.title,
            'body': event.body,
            'address': event.address,
          })) ??
          false;
    } catch (_) {
      return false;
    }
  }
}

/// Detects meaningful agent state transitions (`-> blocked`, `working -> done/idle`)
/// without spamming on initial hydration or duplicate polls.
class AgentAlertTracker {
  final Map<String, String> _lastStatus = {};
  bool _seeded = false;

  void reset() {
    _lastStatus.clear();
    _seeded = false;
  }

  List<AgentAlertEvent> inspect(List<TerminalSession> terminals) {
    final visible = terminals.where((t) => t.isAgent && !t.isSubAgent && !t.isDoriInternal).toList();
    if (!_seeded) {
      for (final t in visible) {
        _lastStatus[t.address] = (t.status ?? '').toLowerCase();
      }
      if (visible.isNotEmpty) _seeded = true;
      return const [];
    }

    final events = <AgentAlertEvent>[];
    final alive = <String>{};
    for (final t in visible) {
      alive.add(t.address);
      final cur = (t.status ?? '').toLowerCase();
      final prev = _lastStatus[t.address] ?? '';
      _lastStatus[t.address] = cur;
      if (cur == prev) continue;

      final ws = cleanSpaceName(t.workspace);
      final where = ws.isNotEmpty ? '#$ws' : t.effectiveName;
      final who = t.effectiveName;
      final id = t.address.hashCode & 0x7fffffff;

      if (cur == 'blocked') {
        events.add(AgentAlertEvent(
          id: id,
          address: t.address,
          title: '승인 · 응답 필요',
          body: '$where · $who가 응답을 기다리고 있습니다',
          isBlocked: true,
        ));
      } else if (prev == 'working' && (cur == 'done' || cur == 'idle')) {
        events.add(AgentAlertEvent(
          id: id,
          address: t.address,
          title: '작업 완료',
          body: '$where · $who 작업이 완료되었습니다',
          isBlocked: false,
        ));
      }
    }
    _lastStatus.removeWhere((k, _) => !alive.contains(k));
    return events;
  }
}
