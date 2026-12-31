import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:herdr_chat_mobile/src/app_controller.dart';
import 'package:herdr_chat_mobile/src/demo_transport.dart';
import 'package:herdr_chat_mobile/src/models.dart';
import 'package:herdr_chat_mobile/src/theme.dart';
import 'package:herdr_chat_mobile/src/widgets/sessions_drawer.dart';

class _PriorityNamingTransport extends DemoHerdrTransport {
  @override
  Future<Map<String, dynamic>> getJson(GatewayProfile profile, String pathWithQuery) async {
    final uri = Uri.parse('http://demo.local$pathWithQuery');
    if (uri.path == '/api/state') {
      return {
        'version': '0.0.2',
        'terminals': [
          {
            'address': 'win-box/t2mw',
            'machine': 'win-box',
            'name': 'agy',
            'workspace': 'seoul-dengoku',
            'tabLabel': '캐릭터 만들기',
            'displayName': 'seoul-dengoku',
            'provider': 'agy',
            'isAgent': true,
            'status': 'working',
          },
          {
            'address': 'mac-mini/t1a',
            'machine': 'mac-mini',
            'name': 'agy',
            'workspace': 'gild',
            'tabLabel': 'Antigravity',
            'displayName': 'gild',
            'provider': 'agy',
            'isAgent': true,
            'status': 'blocked',
          },
          {
            'address': 't3c',
            'name': 'codex',
            'workspace': 'connect',
            'tabLabel': '릴레이 패치',
            'displayName': '릴레이 패치',
            'provider': 'codex',
            'isAgent': true,
            'status': 'idle',
          },
        ],
        'machines': [
          {'name': null, 'label': 'Local Mac', 'status': 'ready'},
          {'name': 'win-box', 'label': 'win-box', 'status': 'ready'},
          {'name': 'mac-mini', 'label': 'mac-mini', 'status': 'ready'},
        ],
      };
    }
    return super.getJson(profile, pathWithQuery);
  }
}

void main() {
  setUp(() {
    SharedPreferences.setMockInitialValues(<String, Object>{});
  });

  testWidgets('Priority tab shows space names, agent display names, remote machine labels, and status groups cleanly', (tester) async {
    final c = HerdrAppController(demoTransport: _PriorityNamingTransport(), initialDemoMode: true);
    addTearDown(c.dispose);
    await c.init(enablePolling: false);

    await tester.pumpWidget(MaterialApp(
      theme: buildHerdrTheme(Brightness.dark),
      home: Scaffold(
        body: SizedBox(
          width: 280,
          height: 800,
          child: SessionsDrawer(controller: c, isPermanent: true, width: 280),
        ),
      ),
    ));
    await tester.pumpAndSettle();

    // Switch to Priority tab
    await tester.tap(find.byKey(const Key('drawer-tab-priority')));
    await tester.pumpAndSettle();

    // Status group headers exist
    expect(find.byKey(const Key('drawer-priority-grp-blocked')), findsOneWidget);
    expect(find.byKey(const Key('drawer-priority-grp-working')), findsOneWidget);

    // Blocked session without custom tabLabel shows space name (#gild) + provider detail + machine
    final blockedRow = find.byKey(const Key('drawer-priority-sess-mac-mini/t1a'));
    expect(blockedRow, findsOneWidget);
    expect(find.descendant(of: blockedRow, matching: find.text('#gild')), findsOneWidget);
    expect(find.descendant(of: blockedRow, matching: find.textContaining('mac-mini')), findsOneWidget);

    // Working session with custom tabLabel promotes custom tabLabel to primary + #space · machine in meta
    final workingRow = find.byKey(const Key('drawer-priority-sess-win-box/t2mw'));
    expect(workingRow, findsOneWidget);
    expect(find.descendant(of: workingRow, matching: find.text('캐릭터 만들기')), findsOneWidget);
    expect(find.descendant(of: workingRow, matching: find.text('#seoul-dengoku · win-box')), findsOneWidget);

    // Idle group starts collapsed, expanding reveals custom tab name + #space
    expect(find.byKey(const Key('drawer-priority-sess-t3c')), findsNothing);
    await tester.tap(find.byKey(const Key('drawer-priority-idle-toggle')));
    await tester.pumpAndSettle();
    final idleRow = find.byKey(const Key('drawer-priority-sess-t3c'));
    expect(idleRow, findsOneWidget);
    expect(find.descendant(of: idleRow, matching: find.text('릴레이 패치')), findsOneWidget);
    expect(find.descendant(of: idleRow, matching: find.text('#connect')), findsOneWidget);

    expect(tester.takeException(), isNull);
  });

  testWidgets('Priority tab renders cleanly at narrow 185pt sidebar width with 0 overflows', (tester) async {
    final c = HerdrAppController(demoTransport: _PriorityNamingTransport(), initialDemoMode: true);
    addTearDown(c.dispose);
    await c.init(enablePolling: false);

    await tester.pumpWidget(MaterialApp(
      theme: buildHerdrTheme(Brightness.dark),
      home: Scaffold(
        body: SizedBox(
          width: 185,
          height: 800,
          child: SessionsDrawer(controller: c, isPermanent: true, width: 185),
        ),
      ),
    ));
    await tester.pumpAndSettle();

    await tester.tap(find.byKey(const Key('drawer-tab-priority')));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('drawer-priority-idle-toggle')));
    await tester.pumpAndSettle();

    expect(find.byKey(const Key('drawer-priority-sess-win-box/t2mw')), findsOneWidget);
    expect(tester.takeException(), isNull);
  });
}
