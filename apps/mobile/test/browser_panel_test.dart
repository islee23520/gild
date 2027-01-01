import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:herdr_chat_mobile/src/api_client.dart';
import 'package:herdr_chat_mobile/src/app_controller.dart';
import 'package:herdr_chat_mobile/src/browser_session_state.dart';
import 'package:herdr_chat_mobile/src/theme.dart';
import 'package:herdr_chat_mobile/src/widgets/browser_panel.dart';

void main() {
  setUp(() {
    SharedPreferences.setMockInitialValues(<String, Object>{});
  });

  test('normalizeMobileBrowserUrl normalizes domains, localhost, and search queries', () {
    expect(normalizeMobileBrowserUrl('https://example.com/a'), 'https://example.com/a');
    expect(normalizeMobileBrowserUrl('github.com/openai'), 'https://github.com/openai');
    expect(normalizeMobileBrowserUrl('localhost:3000/app'), 'http://localhost:3000/app');
    expect(normalizeMobileBrowserUrl('192.168.0.10:8080'), 'http://192.168.0.10:8080');
    expect(normalizeMobileBrowserUrl('flutter webview'), 'https://www.google.com/search?q=flutter+webview');
    expect(normalizeMobileBrowserUrl('   '), '');
  });

  testWidgets('Native browser omits bookmark UI, navigates via URL bar, supports tabs/UA, and sends context', (tester) async {
    final demo = DemoHerdrTransport();
    final ctrl = HerdrAppController(demoTransport: demo);
    await ctrl.init();

    await tester.pumpWidget(MaterialApp(
      theme: buildHerdrTheme(Brightness.dark),
      home: Scaffold(body: BrowserInspectorPanel(controller: ctrl)),
    ));
    await tester.pumpAndSettle();

    expect(find.byKey(const Key('mb-br-star')), findsNothing);
    expect(find.byKey(const Key('mb-br-bm')), findsNothing);
    expect(find.byKey(const Key('mb-br-start-page')), findsOneWidget);

    await tester.enterText(find.byKey(const Key('mb-br-url')), 'example.com');
    await tester.tap(find.byKey(const Key('mb-br-go')));
    await tester.pumpAndSettle();
    expect(ctrl.browserSession.url, 'https://example.com');

    await tester.tap(find.byKey(const Key('mb-br-ua')));
    await tester.pumpAndSettle();
    expect(ctrl.browserSession.desktopUserAgent, isFalse);

    await tester.tap(find.byKey(const Key('mb-br-ctx')));
    await tester.pumpAndSettle();
    expect(ctrl.turns.any((t) => t.text.contains('[Gild Browser Context')), isTrue);

    await tester.tap(find.byKey(const Key('mb-br-new-tab')));
    await tester.pumpAndSettle();
    expect(ctrl.browserSession.tabs.length, 2);
    expect(ctrl.browserSession.url, '');

    ctrl.dispose();
  });

  testWidgets('Start page omits Slack+Discord split CTA and opens sites in separate tabs cleanly', (tester) async {
    final demo = DemoHerdrTransport();
    final ctrl = HerdrAppController(demoTransport: demo);
    await ctrl.init();

    await tester.pumpWidget(MaterialApp(
      theme: buildHerdrTheme(Brightness.dark),
      home: Scaffold(body: BrowserInspectorPanel(controller: ctrl)),
    ));
    await tester.pumpAndSettle();

    expect(find.byKey(const Key('mb-br-slack-discord')), findsNothing);

    await tester.tap(find.text('Slack'));
    await tester.pumpAndSettle();
    expect(ctrl.browserSession.activeTab.url, kSlackWebUrl);
    expect(ctrl.browserSession.splitMode, isFalse);

    await tester.tap(find.byKey(const Key('mb-br-new-tab')));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Discord'));
    await tester.pumpAndSettle();
    expect(ctrl.browserSession.tabs.length, 2);
    expect(ctrl.browserSession.tabs[0].url, kSlackWebUrl);
    expect(ctrl.browserSession.tabs[1].url, kDiscordWebUrl);

    // Verify session restores cleanly on a fresh controller instance
    final ctrl2 = HerdrAppController(demoTransport: demo);
    await ctrl2.init();
    await ctrl2.browserSession.ensureLoaded();
    expect(ctrl2.browserSession.splitMode, isFalse);
    expect(ctrl2.browserSession.tabs.length, 2);
    expect(ctrl2.browserSession.tabs[0].url, kSlackWebUrl);
    expect(ctrl2.browserSession.tabs[1].url, kDiscordWebUrl);

    ctrl.dispose();
    ctrl2.dispose();
  });

  testWidgets('Remote engine mode exposes global/workspace scope and read-only toggle', (tester) async {
    final demo = DemoHerdrTransport();
    final ctrl = HerdrAppController(demoTransport: demo);
    await ctrl.init();

    await tester.pumpWidget(MaterialApp(
      theme: buildHerdrTheme(Brightness.dark),
      home: Scaffold(body: BrowserInspectorPanel(controller: ctrl)),
    ));
    await tester.pumpAndSettle();

    await tester.tap(find.byKey(const Key('mb-br-engine')));
    await tester.pumpAndSettle();

    expect(find.byKey(const Key('mb-br-global')), findsOneWidget);
    expect(find.byKey(const Key('mb-br-ws')), findsOneWidget);
    expect(find.byKey(const Key('mb-br-ro')), findsOneWidget);

    await tester.tap(find.byKey(const Key('mb-br-ro')));
    await tester.pumpAndSettle();
    expect(find.text('보기 전용'), findsOneWidget);

    ctrl.dispose();
  });
}
