import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:herdr_chat_mobile/src/api_client.dart';
import 'package:herdr_chat_mobile/src/app_controller.dart';
import 'package:herdr_chat_mobile/src/models.dart';
import 'package:herdr_chat_mobile/src/theme.dart';
import 'package:herdr_chat_mobile/src/widgets/machines_status_page.dart';
import 'package:herdr_chat_mobile/src/widgets/remote_view_page.dart';

class _RecordingRemoteTransport extends DemoHerdrTransport {
  final List<String> getPaths = [];
  final List<(String, Map<String, dynamic>)> posts = [];

  @override
  Future<Map<String, dynamic>> getJson(GatewayProfile profile, String pathWithQuery) {
    getPaths.add(pathWithQuery);
    return super.getJson(profile, pathWithQuery);
  }

  @override
  Future<Map<String, dynamic>> postJson(GatewayProfile profile, String path, Map<String, dynamic> body) {
    posts.add((path, Map<String, dynamic>.from(body)));
    return super.postJson(profile, path, body);
  }
}

void main() {
  setUp(() {
    SharedPreferences.setMockInitialValues(<String, Object>{});
  });

  test('computeRemoteContainRect & mapOffsetToRemoteNorm preserve aspect ratio and bounds', () {
    final rect = computeRemoteContainRect(const Size(1000, 600), 1600, 800);
    expect(rect, const Rect.fromLTWH(0, 50, 1000, 500));

    expect(mapOffsetToRemoteNorm(const Offset(500, 10), rect), isNull);
    expect(mapOffsetToRemoteNorm(const Offset(500, 300), rect), const Offset(0.5, 0.5));
  });

  testWidgets('RemoteViewPage starts view-only and sends remote inputs only after enabling control', (tester) async {
    final transport = _RecordingRemoteTransport();
    final ctrl = HerdrAppController(demoTransport: transport);
    await ctrl.init();

    await tester.pumpWidget(MaterialApp(
      theme: buildHerdrTheme(Brightness.dark),
      home: RemoteViewPage(controller: ctrl, machine: 'workstation-a', label: 'workstation-a'),
    ));
    await tester.pump(const Duration(milliseconds: 200));

    expect(find.byKey(const Key('remote-view-page')), findsOneWidget);
    expect(find.text('보기 전용'), findsOneWidget);
    expect(find.byKey(const Key('remote-view-control-dock')), findsNothing);
    expect(transport.getPaths.any((p) => p.startsWith('/api/remote-view/frame') && p.contains('machine=workstation-a')), isTrue);
    expect(transport.posts, isEmpty);

    await tester.tap(find.byKey(const Key('remote-view-control-toggle')));
    await tester.pump(const Duration(milliseconds: 200));

    expect(find.text('제어 활성'), findsOneWidget);
    expect(find.byKey(const Key('remote-view-control-dock')), findsOneWidget);

    await tester.enterText(find.byKey(const Key('remote-view-text-input')), 'hello remote');
    await tester.tap(find.byKey(const Key('remote-view-send-text')));
    await tester.pump(const Duration(milliseconds: 300));

    expect(transport.posts.any((e) => e.$1 == '/api/remote-view/input' && e.$2['machine'] == 'workstation-a' && e.$2['kind'] == 'text' && e.$2['text'] == 'hello remote'), isTrue);

    await tester.tap(find.text('Esc'));
    await tester.pump(const Duration(milliseconds: 300));
    expect(transport.posts.any((e) => e.$1 == '/api/remote-view/input' && e.$2['kind'] == 'key' && e.$2['key'] == 'escape'), isTrue);

    ctrl.dispose();
  });

  testWidgets('MachinesStatusPage opens RemoteViewPage for a specific machine', (tester) async {
    final transport = _RecordingRemoteTransport();
    final ctrl = HerdrAppController(demoTransport: transport);
    await ctrl.init();

    await tester.pumpWidget(MaterialApp(
      theme: buildHerdrTheme(Brightness.dark),
      home: MachinesStatusPage(controller: ctrl),
    ));
    await tester.pump(const Duration(milliseconds: 200));

    final rvBtn = find.byKey(const Key('machine-remote-view-workstation-a'));
    expect(rvBtn, findsOneWidget);
    await tester.ensureVisible(rvBtn);
    await tester.pump();
    await tester.tap(rvBtn);
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 500));

    expect(find.byKey(const Key('remote-view-page')), findsOneWidget);
    expect(find.text('workstation-a'), findsWidgets);
    ctrl.dispose();
  });

  testWidgets('RemoteViewPage renders consent gate card when host screen sharing is disabled', (tester) async {
    final transport = _RecordingRemoteTransport();
    final ctrl = HerdrAppController(demoTransport: transport);
    await ctrl.init();

    await tester.pumpWidget(MaterialApp(
      theme: buildHerdrTheme(Brightness.dark),
      home: RemoteViewPage(controller: ctrl, machine: 'locked-host', label: 'locked-host'),
    ));
    await tester.pump(const Duration(milliseconds: 250));

    expect(find.byKey(const Key('remote-view-consent-card')), findsOneWidget);
    expect(find.text('호스트 머신 화면 공유 허락 필요'), findsOneWidget);
    expect(find.text('gildd remote-view enable'), findsOneWidget);
    expect(parseRemoteViewErrorPayload('HttpException: HTTP 423: {"code":"user_intervened","error":"paused"}')?['code'], 'user_intervened');
    ctrl.dispose();
  });
}
