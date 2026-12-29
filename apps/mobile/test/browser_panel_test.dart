import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:herdr_chat_mobile/src/api_client.dart';
import 'package:herdr_chat_mobile/src/app_controller.dart';
import 'package:herdr_chat_mobile/src/theme.dart';
import 'package:herdr_chat_mobile/src/widgets/browser_panel.dart';

void main() {
  setUp(() {
    SharedPreferences.setMockInitialValues(<String, Object>{});
  });

  testWidgets('BrowserInspectorPanel switches Global/Workspace scope, loads local bookmarks without external sync, toggles readOnly, and sends context', (tester) async {
    final demo = DemoHerdrTransport();
    final ctrl = HerdrAppController(demoTransport: demo);
    await ctrl.init();

    final rawBms = await ctrl.fetchBrowserBookmarks();
    expect(rawBms.containsKey('synced'), isFalse);

    await tester.pumpWidget(MaterialApp(
      theme: buildHerdrTheme(Brightness.dark),
      home: Scaffold(body: BrowserInspectorPanel(controller: ctrl)),
    ));
    await tester.pumpAndSettle();

    expect(find.byKey(const Key('mobile-browser-panel')), findsOneWidget);
    expect(find.byKey(const Key('mb-br-global')), findsOneWidget);
    expect(find.byKey(const Key('mb-br-ws')), findsOneWidget);

    await tester.tap(find.byKey(const Key('mb-br-ro')));
    await tester.pumpAndSettle();
    expect(find.text('보기 전용'), findsOneWidget);

    await tester.tap(find.byKey(const Key('mb-br-bm')));
    await tester.pumpAndSettle();
    expect(find.text('Gild Docs'), findsOneWidget);
    expect(find.textContaining('Chrome'), findsNothing);

    await tester.tap(find.byKey(const Key('mb-br-ctx')));
    await tester.pumpAndSettle();
    expect(ctrl.turns.any((t) => t.text.contains('[Gild Browser Context')), isTrue);

    ctrl.dispose();
  });
}
