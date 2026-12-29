import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:herdr_chat_mobile/src/api_client.dart';
import 'package:herdr_chat_mobile/src/app_controller.dart';
import 'package:herdr_chat_mobile/src/browser_device_revoke.dart';
import 'package:herdr_chat_mobile/src/github_auth_client.dart';
import 'package:herdr_chat_mobile/src/models.dart';
import 'package:herdr_chat_mobile/src/theme.dart';
import 'package:herdr_chat_mobile/src/widgets/auth_devices_sheet.dart';

class _FakeAuthDevicesTransport extends HerdrTransport {
  _FakeAuthDevicesTransport({
    required this.accountLogin,
    required List<Map<String, dynamic>> initialDevices,
    Set<String>? failRevokeIds,
    Set<String>? throwRevokeIds,
    this.invalidateAuthOnCurrentRevoke = false,
    this.failListCount = 0,
    this.failRefreshAfterRevoke = false,
  })  : _devices = initialDevices.map((e) => Map<String, dynamic>.from(e)).toList(),
        _failRevokeIds = Set<String>.from(failRevokeIds ?? const {}),
        _throwRevokeIds = Set<String>.from(throwRevokeIds ?? const {});

  final String accountLogin;
  final List<Map<String, dynamic>> _devices;
  final Set<String> _failRevokeIds;
  final Set<String> _throwRevokeIds;
  final bool invalidateAuthOnCurrentRevoke;
  int failListCount;
  bool failRefreshAfterRevoke;

  final List<String> revokedCalls = <String>[];
  final List<String?> revokeScopes = <String?>[];
  int listDevicesCalls = 0;
  bool _authInvalidated = false;

  @override
  Future<Map<String, dynamic>> getJson(GatewayProfile profile, String pathWithQuery) async {
    if (pathWithQuery == '/api/auth/devices') {
      listDevicesCalls += 1;
      if (_authInvalidated) throw Exception('HTTP 401 Unauthorized');
      if (failListCount > 0) {
        failListCount -= 1;
        throw Exception('simulated list load error');
      }
      if (failRefreshAfterRevoke && revokedCalls.isNotEmpty) {
        failRefreshAfterRevoke = false;
        throw Exception('simulated post-revoke refresh failure');
      }
      return <String, dynamic>{
        'accountLogin': accountLogin,
        'devices': _devices.map((e) => Map<String, dynamic>.from(e)).toList(),
      };
    }
    if (pathWithQuery == '/api/hosts/trusted') {
      return const <String, dynamic>{
        'hosts': <Map<String, dynamic>>[
          {'hostId': 'host_1', 'hostLabel': 'Work Mac', 'hcVersion': 'hc 0.9', 'approved': true},
        ],
        'requireDoriHost': true,
      };
    }
    return const <String, dynamic>{};
  }

  @override
  Future<Map<String, dynamic>> postJson(GatewayProfile profile, String path, Map<String, dynamic> body) async {
    if (path == '/api/auth/devices/revoke') {
      if (_authInvalidated) throw Exception('HTTP 401 Unauthorized');
      final id = '${body['id'] ?? ''}';
      revokedCalls.add(id);
      revokeScopes.add(body['scope'] as String?);
      if (_throwRevokeIds.contains(id)) {
        throw Exception('simulated network exception');
      }
      if (_failRevokeIds.contains(id)) {
        return const <String, dynamic>{'ok': false, 'error': 'simulated partial failure'};
      }
      final idx = _devices.indexWhere((d) => d['id'] == id);
      final wasCurrent = idx >= 0 && _devices[idx]['current'] == true;
      _devices.removeWhere((d) => d['id'] == id);
      if (invalidateAuthOnCurrentRevoke && wasCurrent) {
        _authInvalidated = true;
      }
      return <String, dynamic>{'ok': true, 'id': id};
    }
    return const <String, dynamic>{'ok': true};
  }

  @override
  Stream<Map<String, dynamic>> subscribeEvents(GatewayProfile profile, {String deviceId = ''}) =>
      const Stream<Map<String, dynamic>>.empty();

  @override
  String resolveImageUrl(GatewayProfile profile, String filePath, String? machine) => '';
}

Future<HerdrAppController> _makeController(_FakeAuthDevicesTransport transport) async {
  SharedPreferences.setMockInitialValues(<String, Object>{});
  final controller = HerdrAppController(liveTransport: transport);
  controller.demoMode = false;
  controller.activeProfile = const GatewayProfile(
    name: 'Test Relay',
    baseUrl: 'https://relay.example.test/gild-relay',
    token: 'hcm_test_token',
  );
  return controller;
}

void main() {
  test('strict browser classifier fails closed on missing kind, missing/__local__ owner, contradictory clientType, and ambiguous names', () {
    expect(isStrictBrowserDevice({'id': 'b1', 'login': 'alice-test', 'kind': 'client', 'deviceName': 'Gild Web Console'}, ownerLogin: 'alice-test'), isTrue);
    expect(isStrictBrowserDevice({'id': 'b2', 'login': 'alice-test', 'kind': 'client', 'deviceName': 'Gild Web Console (Chrome)'}, ownerLogin: 'alice-test'), isTrue);
    expect(isStrictBrowserDevice({'id': 'b3', 'login': 'alice-test', 'kind': 'client', 'deviceName': 'Safari on macOS'}, ownerLogin: 'alice-test'), isTrue);
    expect(isStrictBrowserDevice({'id': 'b4', 'login': 'alice-test', 'kind': 'client', 'clientType': 'browser', 'isBrowser': true, 'deviceName': 'Home Browser'}, ownerLogin: 'alice-test'), isTrue);

    // Fail-closed owner checks
    expect(isStrictBrowserDevice({'id': 'b1', 'login': 'alice-test', 'kind': 'client', 'deviceName': 'Gild Web Console'}, ownerLogin: ''), isFalse);
    expect(isStrictBrowserDevice({'id': 'b1', 'login': 'alice-test', 'kind': 'client', 'deviceName': 'Gild Web Console'}, ownerLogin: '__local__'), isFalse);
    expect(isStrictBrowserDevice({'id': 'f1', 'login': 'bob-test', 'kind': 'client', 'deviceName': 'Gild Web Console'}, ownerLogin: 'alice-test'), isFalse);

    // Missing kind / contradictory metadata / embedded ambiguous names
    expect(isStrictBrowserDevice({'id': 'nk', 'login': 'alice-test', 'deviceName': 'Arc'}, ownerLogin: 'alice-test'), isFalse);
    expect(isStrictBrowserDevice({'id': 'ct', 'login': 'alice-test', 'kind': 'client', 'clientType': 'desktop', 'deviceName': 'Gild Web Console'}, ownerLogin: 'alice-test'), isFalse);
    expect(isStrictBrowserDevice({'id': 'am0', 'login': 'alice-test', 'kind': 'client', 'deviceName': 'Gild Web Console (Desktop)'}, ownerLogin: 'alice-test'), isFalse);
    expect(isStrictBrowserDevice({'id': 'am0b', 'login': 'alice-test', 'kind': 'client', 'deviceName': 'Gild Web Console (Native App)'}, ownerLogin: 'alice-test'), isFalse);
    expect(isStrictBrowserDevice({'id': 'am0c', 'login': 'alice-test', 'kind': 'client', 'deviceName': 'Chrome on Personal PC'}, ownerLogin: 'alice-test'), isFalse);
    expect(isStrictBrowserDevice({'id': 'am1', 'login': 'alice-test', 'kind': 'client', 'deviceName': 'Chrome on My Laptop'}, ownerLogin: 'alice-test'), isFalse);
    expect(isStrictBrowserDevice({'id': 'am2', 'login': 'alice-test', 'kind': 'client', 'deviceName': 'Gild Web Console (Mobile Device)'}, ownerLogin: 'alice-test'), isFalse);
    expect(isStrictBrowserDevice({'id': 's1', 'login': 'alice-test', 'kind': 'client', 'deviceName': 'Gild Web Console', 'isBrowser': false}, ownerLogin: 'alice-test'), isFalse);
    for (final bad in const ['false', 0, 1, <String, dynamic>{}]) {
      expect(isStrictBrowserDevice({'id': 'mal', 'login': 'alice-test', 'kind': 'client', 'deviceName': 'Gild Web Console', 'isBrowser': bad}, ownerLogin: 'alice-test'), isFalse);
      expect(classifyDeviceClient({'id': 'mal', 'login': 'alice-test', 'kind': 'client', 'deviceName': 'Gild Web Console', 'isBrowser': bad}), AuthDeviceClientType.unknown);
    }

    // Non-browser apps & hosts
    expect(isStrictBrowserDevice({'id': 'm1', 'login': 'alice-test', 'kind': 'client', 'deviceName': 'Gild iOS'}, ownerLogin: 'alice-test'), isFalse);
    expect(isStrictBrowserDevice({'id': 'd1', 'login': 'alice-test', 'kind': 'client', 'deviceName': 'Gild Desktop'}, ownerLogin: 'alice-test'), isFalse);
    expect(isStrictBrowserDevice({'id': 'h1', 'login': 'alice-test', 'kind': 'host', 'deviceName': 'Gild Web Console'}, ownerLogin: 'alice-test'), isFalse);
    expect(isStrictBrowserDevice({'id': 'a1', 'login': 'alice-test', 'kind': 'client', 'deviceName': 'Mobile Device'}, ownerLogin: 'alice-test'), isFalse);
  });

  test('formatDeviceLastUsed formats relative and fallback timestamps cleanly', () {
    final now = DateTime.utc(2026, 12, 29, 12, 30);
    expect(formatDeviceLastUsed(null, now: now), '기록 없음');
    expect(formatDeviceLastUsed('not-a-date', now: now), '기록 없음');
    expect(formatDeviceLastUsed('2026-12-29T12:29:45Z', now: now), contains('방금 전'));
    expect(formatDeviceLastUsed('2026-12-29T12:15:00Z', now: now), contains('15분 전'));
    expect(formatDeviceLastUsed('2026-12-29T09:30:00Z', now: now), contains('3시간 전'));
  });

  testWidgets('sheet displays lastUsedAt, current badge, excludes non-browser/ambiguous/foreign devices, and cancel performs zero revokes', (tester) async {
    final transport = _FakeAuthDevicesTransport(
      accountLogin: 'alice-test',
      initialDevices: [
        {'id': 'dev_web_1', 'login': 'alice-test', 'kind': 'client', 'deviceName': 'Gild Web Console', 'current': true, 'lastUsedAt': '2026-12-29T12:00:00Z'},
        {'id': 'dev_web_2', 'login': 'alice-test', 'kind': 'client', 'deviceName': 'Chrome on macOS', 'current': false, 'lastUsedAt': '2026-12-28T08:15:00Z'},
        {'id': 'dev_ios_1', 'login': 'alice-test', 'kind': 'client', 'deviceName': 'Gild iOS', 'current': false, 'lastUsedAt': '2026-12-29T11:00:00Z'},
        {'id': 'dev_desk_1', 'login': 'alice-test', 'kind': 'client', 'deviceName': 'Gild Desktop', 'current': false, 'lastUsedAt': '2026-12-29T10:00:00Z'},
        {'id': 'dev_amb_1', 'login': 'alice-test', 'kind': 'client', 'deviceName': 'Mobile Device', 'current': false, 'lastUsedAt': '2026-12-29T09:00:00Z'},
        {'id': 'dev_host_1', 'login': 'alice-test', 'kind': 'host', 'deviceName': 'Gild Web Console', 'current': false, 'lastUsedAt': '2026-12-29T09:00:00Z'},
        {'id': 'dev_bob_1', 'login': 'bob-test', 'kind': 'client', 'deviceName': 'Gild Web Console', 'current': false, 'lastUsedAt': '2026-12-29T09:00:00Z'},
      ],
    );
    final controller = await _makeController(transport);

    await tester.pumpWidget(MaterialApp(
      theme: buildHerdrTheme(Brightness.dark),
      home: Scaffold(
        body: Builder(
          builder: (ctx) => ElevatedButton(
            onPressed: () => showAuthDevicesSheet(ctx, controller, client: GithubAuthClient(transport)),
            child: const Text('Open'),
          ),
        ),
      ),
    ));

    await tester.tap(find.text('Open'));
    await tester.pumpAndSettle();

    expect(find.text('브라우저 연결 (Web Console) (2)'), findsOneWidget);
    expect(find.text('브라우저 전체 해제 (2)'), findsOneWidget);
    expect(find.text('현재 기기'), findsOneWidget);
    expect(find.textContaining('마지막 사용:'), findsWidgets);
    expect(find.byKey(const Key('browser_device_tile_dev_bob_1')), findsNothing);
    expect(find.byKey(const Key('browser_device_tile_dev_host_1')), findsNothing);
    expect(find.byKey(const Key('browser_device_tile_dev_amb_1')), findsNothing);

    await tester.tap(find.byKey(const Key('revoke_browser_dev_web_1')));
    await tester.pumpAndSettle();
    expect(find.text('해제 대상: 1개 브라우저 연결'), findsOneWidget);
    expect(find.textContaining('GitHub 재로그인이 필요합니다'), findsOneWidget);
    expect(find.textContaining('현재 사용 중인 기기가 포함되어'), findsOneWidget);
    await tester.tap(find.text('취소'));
    await tester.pumpAndSettle();
    expect(transport.revokedCalls, isEmpty);

    await tester.tap(find.byKey(const Key('revoke_all_browsers_btn')));
    await tester.pumpAndSettle();
    expect(find.text('해제 대상: 2개 브라우저 연결'), findsOneWidget);
    await tester.tap(find.text('취소'));
    await tester.pumpAndSettle();
    expect(transport.revokedCalls, isEmpty);
  });

  testWidgets('sheet fails closed when accountLogin is missing or __local__', (tester) async {
    final transport = _FakeAuthDevicesTransport(
      accountLogin: '',
      initialDevices: [
        {'id': 'dev_web_1', 'login': 'alice-test', 'kind': 'client', 'deviceName': 'Gild Web Console', 'current': false},
      ],
    );
    final controller = await _makeController(transport);

    await tester.pumpWidget(MaterialApp(
      theme: buildHerdrTheme(Brightness.dark),
      home: Scaffold(
        body: Builder(
          builder: (ctx) => ElevatedButton(
            onPressed: () => showAuthDevicesSheet(ctx, controller, client: GithubAuthClient(transport)),
            child: const Text('Open'),
          ),
        ),
      ),
    ));

    await tester.tap(find.text('Open'));
    await tester.pumpAndSettle();

    expect(find.text('브라우저 연결 (Web Console) (0)'), findsOneWidget);
    expect(find.textContaining('검증된 계정 식별 정보가 없어'), findsOneWidget);
    expect(find.byKey(const Key('browser_device_tile_dev_web_1')), findsNothing);
  });

  testWidgets('bulk revoke defers current device to last so all targets succeed before 401 and shows clean re-login notice', (tester) async {
    final transport = _FakeAuthDevicesTransport(
      accountLogin: 'alice-test',
      invalidateAuthOnCurrentRevoke: true,
      initialDevices: [
        // current=true comes FIRST in server list; batch MUST revoke dev_web_2 first and dev_web_1 last!
        {'id': 'dev_web_1', 'login': 'alice-test', 'kind': 'client', 'deviceName': 'Gild Web Console', 'current': true, 'lastUsedAt': '2026-12-29T12:00:00Z'},
        {'id': 'dev_web_2', 'login': 'alice-test', 'kind': 'client', 'deviceName': 'Safari on macOS', 'current': false, 'lastUsedAt': '2026-12-29T11:30:00Z'},
      ],
    );
    final controller = await _makeController(transport);

    await tester.pumpWidget(MaterialApp(
      theme: buildHerdrTheme(Brightness.dark),
      home: Scaffold(
        body: Builder(
          builder: (ctx) => ElevatedButton(
            onPressed: () => showAuthDevicesSheet(ctx, controller, client: GithubAuthClient(transport)),
            child: const Text('Open'),
          ),
        ),
      ),
    ));

    await tester.tap(find.text('Open'));
    await tester.pumpAndSettle();

    await tester.tap(find.byKey(const Key('revoke_all_browsers_btn')));
    await tester.pumpAndSettle();
    await tester.tap(find.text('2개 해제 확인'));
    await tester.pumpAndSettle();

    expect(transport.revokedCalls, ['dev_web_2', 'dev_web_1']);
    expect(transport.revokeScopes, ['browser', 'browser']);
    expect(find.textContaining('브라우저 연결 2건을 해제했습니다'), findsOneWidget);
    expect(find.textContaining('GitHub 재로그인이 필요합니다'), findsOneWidget);
    // Must NOT contain contradictory copy
    expect(find.textContaining('목록을 갱신했습니다'), findsNothing);
  });

  testWidgets('bulk browser revoke handles thrown exceptions, partial failure, post-revoke refresh failure, and manual refresh recovery', (tester) async {
    final transport = _FakeAuthDevicesTransport(
      accountLogin: 'alice-test',
      failRevokeIds: {'dev_web_2'},
      throwRevokeIds: {'dev_web_3'},
      failRefreshAfterRevoke: true,
      initialDevices: [
        {'id': 'dev_web_1', 'login': 'alice-test', 'kind': 'client', 'deviceName': 'Gild Web Console', 'current': false},
        {'id': 'dev_web_2', 'login': 'alice-test', 'kind': 'client', 'deviceName': 'Gild Web Console (Firefox)', 'current': false},
        {'id': 'dev_web_3', 'login': 'alice-test', 'kind': 'client', 'deviceName': 'Chrome on macOS', 'current': false},
        {'id': 'dev_ios_1', 'login': 'alice-test', 'kind': 'client', 'deviceName': 'Gild iOS', 'current': true},
      ],
    );
    final controller = await _makeController(transport);

    await tester.pumpWidget(MaterialApp(
      theme: buildHerdrTheme(Brightness.dark),
      home: Scaffold(
        body: Builder(
          builder: (ctx) => ElevatedButton(
            onPressed: () => showAuthDevicesSheet(ctx, controller, client: GithubAuthClient(transport)),
            child: const Text('Open'),
          ),
        ),
      ),
    ));

    await tester.tap(find.text('Open'));
    await tester.pumpAndSettle();

    await tester.tap(find.byKey(const Key('revoke_all_browsers_btn')));
    await tester.pumpAndSettle();
    await tester.tap(find.text('3개 해제 확인'));
    await tester.pumpAndSettle();

    expect(transport.revokedCalls, ['dev_web_1', 'dev_web_2', 'dev_web_3']);
    expect(find.textContaining('브라우저 1건 해제 완료 · 2건 실패'), findsOneWidget);
    expect(find.textContaining('서버 목록 갱신에도 실패했습니다'), findsOneWidget);
    expect(find.textContaining('목록을 갱신했습니다'), findsNothing);

    // Manual refresh clears stale error banner cleanly
    await tester.tap(find.byKey(const Key('refresh_auth_devices_btn')));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('auth_devices_status_banner')), findsNothing);
    expect(find.text('브라우저 연결 (Web Console) (2)'), findsOneWidget);
    expect(find.byKey(const Key('other_device_tile_dev_ios_1')), findsOneWidget);
  });

  testWidgets('partial bulk failure combined with current-device self-revocation shows re-login guidance instead of refresh error', (tester) async {
    final transport = _FakeAuthDevicesTransport(
      accountLogin: 'alice-test',
      failRevokeIds: {'dev_web_2'},
      invalidateAuthOnCurrentRevoke: true,
      initialDevices: [
        {'id': 'dev_web_1', 'login': 'alice-test', 'kind': 'client', 'deviceName': 'Gild Web Console', 'current': true},
        {'id': 'dev_web_2', 'login': 'alice-test', 'kind': 'client', 'deviceName': 'Gild Web Console (Firefox)', 'current': false},
      ],
    );
    final controller = await _makeController(transport);

    await tester.pumpWidget(MaterialApp(
      theme: buildHerdrTheme(Brightness.dark),
      home: Scaffold(
        body: Builder(
          builder: (ctx) => ElevatedButton(
            onPressed: () => showAuthDevicesSheet(ctx, controller, client: GithubAuthClient(transport)),
            child: const Text('Open'),
          ),
        ),
      ),
    ));

    await tester.tap(find.text('Open'));
    await tester.pumpAndSettle();

    await tester.tap(find.byKey(const Key('revoke_all_browsers_btn')));
    await tester.pumpAndSettle();
    await tester.tap(find.text('2개 해제 확인'));
    await tester.pumpAndSettle();

    expect(transport.revokedCalls, ['dev_web_2', 'dev_web_1']);
    expect(find.textContaining('브라우저 1건 해제 완료 · 1건 실패'), findsOneWidget);
    expect(find.textContaining('Gild Web Console (Firefox)'), findsWidgets);
    expect(find.textContaining('GitHub 재로그인이 필요합니다'), findsOneWidget);
    expect(find.textContaining('서버 목록 갱신에도 실패했습니다'), findsNothing);
  });

  testWidgets('initial load failure shows error and manual refresh recovers cleanly', (tester) async {
    final transport = _FakeAuthDevicesTransport(
      accountLogin: 'alice-test',
      failListCount: 1,
      initialDevices: [
        {'id': 'dev_web_1', 'login': 'alice-test', 'kind': 'client', 'deviceName': 'Gild Web Console', 'current': false},
      ],
    );
    final controller = await _makeController(transport);

    await tester.pumpWidget(MaterialApp(
      theme: buildHerdrTheme(Brightness.dark),
      home: Scaffold(
        body: Builder(
          builder: (ctx) => ElevatedButton(
            onPressed: () => showAuthDevicesSheet(ctx, controller, client: GithubAuthClient(transport)),
            child: const Text('Open'),
          ),
        ),
      ),
    ));

    await tester.tap(find.text('Open'));
    await tester.pumpAndSettle();

    expect(find.textContaining('simulated list load error'), findsOneWidget);

    await tester.tap(find.byKey(const Key('refresh_auth_devices_btn')));
    await tester.pumpAndSettle();

    expect(find.textContaining('simulated list load error'), findsNothing);
    expect(find.text('브라우저 연결 (Web Console) (1)'), findsOneWidget);
    expect(find.byKey(const Key('browser_device_tile_dev_web_1')), findsOneWidget);
  });

  testWidgets('browserOnly mode from Paired Devices disables revoke actions on non-browser devices', (tester) async {
    final transport = _FakeAuthDevicesTransport(
      accountLogin: 'alice-test',
      initialDevices: [
        {'id': 'dev_web_1', 'login': 'alice-test', 'kind': 'client', 'deviceName': 'Gild Web Console', 'current': false},
        {'id': 'dev_ios_1', 'login': 'alice-test', 'kind': 'client', 'deviceName': 'Gild iOS', 'current': true},
      ],
    );
    final controller = await _makeController(transport);

    await tester.pumpWidget(MaterialApp(
      theme: buildHerdrTheme(Brightness.dark),
      home: Scaffold(
        body: Builder(
          builder: (ctx) => ElevatedButton(
            onPressed: () => showAuthDevicesSheet(ctx, controller, client: GithubAuthClient(transport), browserOnly: true),
            child: const Text('OpenBrowserOnly'),
          ),
        ),
      ),
    ));

    await tester.tap(find.text('OpenBrowserOnly'));
    await tester.pumpAndSettle();

    expect(find.byKey(const Key('revoke_browser_dev_web_1')), findsOneWidget);
    expect(find.byKey(const Key('revoke_other_dev_ios_1')), findsNothing);
    expect(find.text('제외됨'), findsOneWidget);
  });
}
