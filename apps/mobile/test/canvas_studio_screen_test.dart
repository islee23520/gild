import 'dart:convert';
import 'dart:io';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:herdr_chat_mobile/src/api_client.dart';
import 'package:herdr_chat_mobile/src/app_controller.dart';
import 'package:herdr_chat_mobile/src/e2ee_v2.dart';
import 'package:herdr_chat_mobile/src/models.dart';
import 'package:herdr_chat_mobile/src/theme.dart';
import 'package:herdr_chat_mobile/src/widgets/canvas_studio_screen.dart';
import 'package:herdr_chat_mobile/src/widgets/dag_inspector_tab.dart';

class _FakeCanvasTransport implements HerdrTransport {
  final List<({String method, GatewayProfile profile, String path, Map<String, dynamic>? body})> calls = [];
  Object? nextError;

  @override
  Future<Map<String, dynamic>> getJson(GatewayProfile profile, String pathWithQuery) async {
    calls.add((method: 'GET', profile: profile, path: pathWithQuery, body: null));
    if (nextError != null) {
      final err = nextError!;
      nextError = null;
      throw err;
    }
    if (pathWithQuery.startsWith('/api/canvas/list')) {
      return {
        'ok': true,
        'items': [
          {'id': 'demo', 'title': 'Demo Canvas', 'rev': 1},
        ],
      };
    }
    return {'ok': true, 'path': pathWithQuery};
  }

  @override
  Future<Map<String, dynamic>> postJson(
    GatewayProfile profile,
    String path,
    Map<String, dynamic> body,
  ) async {
    calls.add((method: 'POST', profile: profile, path: path, body: body));
    if (nextError != null) {
      final err = nextError!;
      nextError = null;
      throw err;
    }
    if (path.startsWith('/api/canvas/demo/patch')) {
      return {
        'ok': true,
        'canvas': {'id': 'demo', 'rev': ((body['baseRev'] as int?) ?? 1) + 1},
      };
    }
    return {'ok': true, 'canvas': {'id': body['id'] ?? 'demo', 'rev': 1}};
  }

  @override
  Future<Map<String, dynamic>> deleteJson(GatewayProfile profile, String path) async => {'ok': true};

  @override
  Future<Map<String, dynamic>> fetchUserAvatarMeta(GatewayProfile profile) async => {'ok': true};

  @override
  Future<Map<String, dynamic>> uploadCustomUserAvatar(
    GatewayProfile profile,
    List<int> bytes, {
    String? mimeType,
  }) async =>
      {'ok': true};

  @override
  Future<Map<String, dynamic>> deleteCustomUserAvatar(GatewayProfile profile) async => {'ok': true};

  @override
  String userAvatarUrl(GatewayProfile profile, int version) => '';

  @override
  Stream<Map<String, dynamic>> subscribeEvents(GatewayProfile profile, {String deviceId = ''}) =>
      const Stream.empty();

  @override
  Future<String?> refreshMediaTicket(GatewayProfile profile) async => null;

  @override
  String resolveImageUrl(GatewayProfile profile, String filePath, String? machine) => '';

  @override
  void close() {}
}

void main() {
  const testProfile = GatewayProfile(
    name: 'Test Relay',
    baseUrl: 'https://relay.example.test',
    token: 'tok-e2ee-test',
  );

  group('CanvasBridgeHandler', () {
    test('routes GET /api/canvas/list, POST /api/canvas, and POST /api/canvas/demo/patch with cwd', () async {
      final fake = _FakeCanvasTransport();
      final replies = <Map<String, dynamic>>[];
      final bridge = CanvasBridgeHandler(
        transport: fake,
        profile: testProfile,
        cwd: '/workspace/project',
        onReply: (r) async => replies.add(r),
      );

      final r1 = await bridge.handleMessage(jsonEncode({
        'id': 'req-1',
        'method': 'GET',
        'path': '/api/canvas/list',
      }));
      expect(r1['ok'], isTrue);
      expect(r1['id'], 'req-1');
      expect(r1['reqId'], 'req-1');
      expect((r1['data'] as Map)['items'], hasLength(1));
      expect(fake.calls[0].method, 'GET');
      expect(fake.calls[0].profile.baseUrl, testProfile.baseUrl);
      expect(fake.calls[0].path, '/api/canvas/list?cwd=%2Fworkspace%2Fproject');

      final r2 = await bridge.handleMessage(jsonEncode({
        'id': 'req-2',
        'method': 'POST',
        'path': '/api/canvas',
        'body': {'id': 'demo', 'title': 'Demo'},
      }));
      expect(r2['ok'], isTrue);
      expect(r2['id'], 'req-2');
      expect(fake.calls[1].method, 'POST');
      expect(fake.calls[1].path, '/api/canvas?cwd=%2Fworkspace%2Fproject');
      expect(fake.calls[1].body, {'id': 'demo', 'title': 'Demo'});

      final r3 = await bridge.handleMessage(jsonEncode({
        'reqId': 'c-3',
        'type': 'canvas.rpc',
        'method': 'POST',
        'path': '/api/canvas/demo/patch',
        'body': {
          'baseRev': 1,
          'patch': [
            {'op': 'replace', 'path': '/title', 'value': 'Updated'},
          ],
        },
      }));
      expect(r3['ok'], isTrue);
      expect(r3['id'], 'c-3');
      expect(r3['reqId'], 'c-3');
      expect(((r3['data'] as Map)['canvas'] as Map)['rev'], 2);
      expect(fake.calls[2].method, 'POST');
      expect(fake.calls[2].path, '/api/canvas/demo/patch?cwd=%2Fworkspace%2Fproject');

      // Also supports canvas-state.js shorthand `/canvas/...` normalized into `/api/canvas/...`.
      final r4 = await bridge.handleMessage(jsonEncode({
        'reqId': 'c-4',
        'type': 'canvas.rpc',
        'method': 'POST',
        'path': '/canvas/demo/patch',
        'body': {'baseRev': 2, 'patch': const []},
      }));
      expect(r4['ok'], isTrue);
      expect(fake.calls[3].path, '/api/canvas/demo/patch?cwd=%2Fworkspace%2Fproject');
      expect(replies, hasLength(4));
    });

    test('rejects disallowed and traversal paths with FORBIDDEN_PATH without calling transport', () async {
      final fake = _FakeCanvasTransport();
      final bridge = CanvasBridgeHandler(
        transport: fake,
        profile: testProfile,
        cwd: '/workspace/project',
      );

      final badPaths = <String>[
        '../etc',
        '../etc/passwd',
        '/api/state',
        '/api/health',
        '/api/canvas2',
        '/api/canvas/../state',
        '/api/canvas/%2e%2e/state',
        '/api/canvas/%252e%252e/state',
        'https://evil.example/api/canvas/list',
        '//evil.example/api/canvas/list',
        '',
      ];

      for (var i = 0; i < badPaths.length; i++) {
        final reply = await bridge.handleMessage(jsonEncode({
          'id': 'bad-$i',
          'method': 'GET',
          'path': badPaths[i],
        }));
        expect(reply['id'], 'bad-$i', reason: 'path=${badPaths[i]}');
        expect(reply['ok'], isFalse, reason: 'path=${badPaths[i]}');
        expect(reply['error'], 'FORBIDDEN_PATH', reason: 'path=${badPaths[i]}');
      }
      expect(fake.calls, isEmpty);
    });

    test('handles send_to_chat composer handoff and /send-to-chat RPC cleanly', () async {
      final controller = HerdrAppController(initialDemoMode: true)..activeAddress = 't1';
      final fake = _FakeCanvasTransport();
      bool closed = false;
      final bridge = CanvasBridgeHandler(
        transport: fake,
        profile: testProfile,
        cwd: '/workspace/project',
        onSendToChat: (text, {bool closeAfterSend = false}) {
          controller.quoteIntoComposer(text);
          if (closeAfterSend) closed = true;
        },
      );

      final r1 = await bridge.handleMessage(jsonEncode({
        'id': 'chat-1',
        'type': 'send_to_chat',
        'summary': 'demo rev=3 added node sora',
        'closeAfterSend': true,
      }));
      expect(r1['ok'], isTrue);
      expect(closed, isTrue);
      expect(controller.currentDraft, contains('[Canvas Delta] demo rev=3 added node sora'));
      expect(fake.calls, isEmpty);

      final r2 = await bridge.handleMessage(jsonEncode({
        'reqId': 'c-delta',
        'type': 'canvas.rpc',
        'method': 'POST',
        'path': '/canvas/demo/send-to-chat',
        'body': {'summary': '[Canvas Delta] demo rev=4 nodes=10 edges=15'},
      }));
      expect(r2['ok'], isTrue);
      expect(controller.currentDraft, contains('[Canvas Delta] demo rev=4 nodes=10 edges=15'));
      expect(fake.calls, isEmpty);
      controller.dispose();
    });

    test('blocks stale origin and propagates E2EE v2 transport errors', () async {
      final fake = _FakeCanvasTransport();
      var valid = false;
      final bridge = CanvasBridgeHandler(
        transport: fake,
        profile: testProfile,
        isOriginValid: () => valid,
      );

      final stale = await bridge.handleMessage(jsonEncode({
        'id': 'stale-1',
        'method': 'GET',
        'path': '/api/canvas/list',
      }));
      expect(stale['ok'], isFalse);
      expect(stale['error'], 'ORIGIN_CHANGED');
      expect(fake.calls, isEmpty);

      valid = true;
      fake.nextError = const E2eeV2Exception('e2ee_required', 'E2EE required', statusCode: 403);
      final errReply = await bridge.handleMessage(jsonEncode({
        'id': 'err-1',
        'method': 'GET',
        'path': '/api/canvas/list',
      }));
      expect(errReply['ok'], isFalse);
      expect(errReply['code'], 'e2ee_required');
      expect(errReply['status'], 403);
    });

    test('builds initial config and receive scripts with ../avatars and hybrid mode', () {
      final cfgJs = CanvasBridgeHandler.buildInitialConfigScript(
        canvasId: 'demo',
        cwd: '/workspace/gild',
      );
      expect(cfgJs, contains('"avatarBaseUrl":"../avatars"'));
      expect(cfgJs, contains('"canvasId":"demo"'));
      expect(cfgJs, contains('"cwd":"/workspace/gild"'));
      expect(cfgJs, contains('"mode":"hybrid"'));

      final rxJs = CanvasBridgeHandler.buildReceiveScript({'id': '1', 'reqId': '1', 'ok': true});
      expect(rxJs, contains('window.__gildCanvasReceive'));
      expect(rxJs, contains('"ok":true'));
    });
  });

  testWidgets('DagInspectorTab renders dag-open-canvas chip and pushes CanvasStudioScreen', (tester) async {
    final c = HerdrAppController(initialDemoMode: true);
    await tester.pumpWidget(
      MaterialApp(
        theme: buildHerdrTheme(Brightness.dark),
        home: Scaffold(
          body: DagInspectorTab(
            controller: c,
            onCloseDrawer: () {},
            loadAudit: () async => const <String, dynamic>{},
          ),
        ),
      ),
    );
    await tester.pump();

    final canvasChip = find.byKey(const Key('dag-open-canvas'));
    expect(canvasChip, findsOneWidget);
    expect(find.text('캔버스'), findsOneWidget);

    await tester.tap(canvasChip);
    await tester.pumpAndSettle();

    expect(find.byType(CanvasStudioScreen), findsOneWidget);
    expect(find.byKey(const Key('canvas-studio-headless-fallback')), findsOneWidget);
    c.dispose();
  });

  test('bundled offline canvas asset exists on disk', () {
    final canvasHtml = File('assets/canvas/canvas.html');
    expect(canvasHtml.existsSync(), isTrue);
    expect(canvasHtml.readAsStringSync(), contains('canvas-interact.js'));
  });
}
