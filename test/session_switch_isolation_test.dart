import 'dart:async';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:herdr_chat_mobile/src/api_client.dart';
import 'package:herdr_chat_mobile/src/app_controller.dart';
import 'package:herdr_chat_mobile/src/models.dart';

class _RaceTransport extends HerdrTransport {
  final List<String> sentTargets = [];
  final Map<String, Completer<Map<String, dynamic>>> chatGates = {};
  bool dropSessionBOnce = false;

  @override
  Future<Map<String, dynamic>> getJson(GatewayProfile profile, String path) async {
    if (path.startsWith('/api/state')) {
      final terms = <Map<String, dynamic>>[
        {'address': 'host/t1', 'name': 'agy', 'workspace': 'alpha', 'provider': 'agy', 'isAgent': true, 'status': 'idle'},
        if (!dropSessionBOnce)
          {'address': 'host/t2', 'name': 'codex', 'workspace': 'beta', 'provider': 'codex', 'isAgent': true, 'status': 'idle'},
      ];
      dropSessionBOnce = false;
      return {
        'version': '0.2.6',
        'machines': [{'name': null, 'hostName': 'host', 'label': 'host (local)', 'status': 'ready'}],
        'terminals': terms,
        'agents': terms,
        'rootAgents': terms,
        'blocked': const [],
        'dori': null,
      };
    }
    if (path.startsWith('/api/chat')) {
      final uri = Uri.parse('http://x$path');
      final addr = uri.queryParameters['address'] ?? '';
      if (chatGates.containsKey(addr)) return chatGates[addr]!.future;
      return {
        'terminal': {'address': addr, 'name': addr, 'provider': 'agy', 'isAgent': true},
        'turns': [{'role': 'agent', 'text': 'hello from $addr', 'at': '10:00'}],
        'rawScreen': 'screen-$addr',
        'pendingPrompt': null,
      };
    }
    return const {};
  }

  @override
  Future<Map<String, dynamic>> postJson(GatewayProfile profile, String path, Map<String, dynamic> body) async {
    if (path == '/api/send') sentTargets.add('${body['address']}:${body['text']}');
    return const {'ok': true};
  }

  @override
  String resolveImageUrl(GatewayProfile profile, String path, String? machine) => 'http://localhost/img';

  @override
  Stream<Map<String, dynamic>> subscribeEvents(GatewayProfile profile, {String deviceId = ''}) => const Stream.empty();
}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  setUp(() {
    SharedPreferences.setMockInitialValues(<String, Object>{});
  });

  test('selectSession clears stale turns immediately, drops late A responses, resists transient state blip, and blocks wrong-session send', () async {
    final tr = _RaceTransport();
    final c = HerdrAppController(liveTransport: tr, initialDemoMode: false);
    addTearDown(c.dispose);
    await c.init(enablePolling: false);

    // Initially on host/t1 with t1 turns
    expect(c.activeAddress, 'host/t1');
    expect(c.turnsAddress, 'host/t1');
    expect(c.turns.single.text, 'hello from host/t1');

    // Start a slow poll on host/t1, then immediately switch to host/t2
    final slowT1 = Completer<Map<String, dynamic>>();
    final slowT2 = Completer<Map<String, dynamic>>();
    tr.chatGates['host/t1'] = slowT1;
    tr.chatGates['host/t2'] = slowT2;

    final pollT1 = c.refreshActiveChat(force: true);
    final selT2 = c.selectSession('host/t2');

    // Immediately upon switching: Session A turns MUST be cleared (no stale messages!)
    expect(c.activeAddress, 'host/t2');
    expect(c.turnsAddress, 'host/t2');
    expect(c.turns, isEmpty);
    expect(c.rawScreen, isEmpty);
    expect(c.chatLoading, isTrue);

    // Late response from host/t1 completes AFTER switching to host/t2 -> MUST be ignored!
    slowT1.complete({
      'terminal': {'address': 'host/t1', 'name': 't1', 'provider': 'agy', 'isAgent': true},
      'turns': [{'role': 'agent', 'text': 'STALE FROM T1', 'at': '10:01'}],
      'rawScreen': 'stale-t1',
    });
    await pollT1;
    expect(c.activeAddress, 'host/t2');
    expect(c.turns, isEmpty);

    // Now host/t2 response completes -> populates cleanly
    slowT2.complete({
      'terminal': {'address': 'host/t2', 'name': 't2', 'provider': 'codex', 'isAgent': true},
      'turns': [{'role': 'agent', 'text': 'FRESH FROM T2', 'at': '10:02'}],
      'rawScreen': 'fresh-t2',
    });
    await selT2;
    expect(c.chatLoading, isFalse);
    expect(c.turnsAddress, 'host/t2');
    expect(c.turns.single.text, 'FRESH FROM T2');

    // A single transient state poll omitting host/t2 MUST NOT hijack activeAddress back to host/t1
    tr.dropSessionBOnce = true;
    await c.refreshStateOnly();
    expect(c.activeAddress, 'host/t2');

    // Mismatched expectedAddress is strictly rejected (0 cross-session misdelivery)
    final rejected = await c.sendMessage('oops', 'host/t1');
    expect(rejected, isFalse);
    expect(tr.sentTargets, isEmpty);

    // Matching expectedAddress sends strictly to host/t2
    tr.chatGates.clear();
    final ok = await c.sendMessage('hello t2', 'host/t2');
    expect(ok, isTrue);
    expect(tr.sentTargets, ['host/t2:hello t2']);
  });
}
