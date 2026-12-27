import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:herdr_chat_mobile/src/app_controller.dart';
import 'package:herdr_chat_mobile/src/demo_transport.dart';
import 'package:herdr_chat_mobile/src/models.dart';
import 'package:herdr_chat_mobile/src/theme.dart';
import 'package:herdr_chat_mobile/src/widgets/composer_bar.dart';
import 'package:herdr_chat_mobile/src/widgets/feed_chrome.dart';
import 'package:herdr_chat_mobile/src/widgets/sessions_drawer.dart';
import 'package:herdr_chat_mobile/src/widgets/thread_inbox_view.dart';

class _SpyDemoTransport extends DemoHerdrTransport {
  final List<Map<String, dynamic>> postedKeys = [];
  final List<Map<String, dynamic>> resumedPayloads = [];
  final List<String> requestedPaths = [];
  bool simulateLegacyHistory = false;
  bool healthGeminiLive = true;
  bool healthHostAgyStream = true;

  @override
  Future<Map<String, dynamic>> getJson(GatewayProfile profile, String pathWithQuery) async {
    requestedPaths.add(pathWithQuery);
    final uri = Uri.parse('http://demo.local$pathWithQuery');
    if (uri.path == '/api/health') {
      return {
        'ok': true,
        'version': '0.2.34',
        'voiceLive': {
          'geminiLive': healthGeminiLive,
          'hostAgyStream': healthHostAgyStream,
          'defaultMode': healthGeminiLive ? 'gemini' : 'host_agy',
        },
      };
    }
    if (uri.path == '/api/sessions/history' && simulateLegacyHistory) {
      final mach = uri.queryParameters['machine'];
      if (mach == 'all') {
        return {'ok': true, 'items': const <Map<String, dynamic>>[]};
      }
      if (mach == 'workstation-a') {
        return {
          'ok': true,
          'items': [
            {
              'id': 'legacy-ws-1',
              'provider': 'claude',
              'title': 'Legacy Remote Session',
              'cwd': '~/workspace/remote-proj',
              'time': DateTime.now().subtract(const Duration(minutes: 15)).millisecondsSinceEpoch,
            },
          ],
        };
      }
      return {
        'ok': true,
        'items': [
          {
            'id': 'legacy-local-1',
            'provider': 'agy',
            'title': 'Legacy Local Session',
            'cwd': '~/workspace/herdr-chat-mobile',
            'time': DateTime.now().subtract(const Duration(minutes: 5)).millisecondsSinceEpoch,
          },
        ],
      };
    }
    return super.getJson(profile, pathWithQuery);
  }

  @override
  Future<Map<String, dynamic>> postJson(GatewayProfile profile, String path, Map<String, dynamic> body) async {
    if (path == '/api/keys') {
      postedKeys.add(Map<String, dynamic>.from(body));
      return {'ok': true};
    }
    if (path == '/api/sessions/resume') {
      resumedPayloads.add(Map<String, dynamic>.from(body));
    }
    return super.postJson(profile, path, body);
  }
}

void main() {
  setUp(() {
    SharedPreferences.setMockInitialValues(<String, Object>{});
  });

  testWidgets('ComposerBar shows chat-stop-agent-button when working with empty input, sends esc on tap, and flips to chat-send-button while typing', (tester) async {
    final spy = _SpyDemoTransport();
    final c = HerdrAppController(demoTransport: spy, initialDemoMode: true);
    await c.init(enablePolling: false);
    addTearDown(c.dispose);

    expect(c.activeSession?.address, 't1');
    expect(c.activeSession?.status, 'working');

    tester.view.devicePixelRatio = 1.0;
    tester.view.physicalSize = const Size(390, 844);
    addTearDown(tester.view.reset);

    await tester.pumpWidget(MaterialApp(
      theme: buildHerdrTheme(Brightness.dark),
      home: Scaffold(
        body: Column(
          children: [
            LiveWorkingActivityBox(controller: c, session: c.activeSession!),
            ComposerBar(controller: c),
          ],
        ),
      ),
    ));
    await tester.pumpAndSettle();

    expect(find.byKey(const Key('chat-stop-agent-button')), findsOneWidget);
    expect(find.byKey(const Key('chat-send-button')), findsNothing);
    expect(find.byKey(const Key('live-typing-stop-btn')), findsOneWidget);

    await tester.tap(find.byKey(const Key('chat-stop-agent-button')));
    await tester.pump(const Duration(milliseconds: 260));
    expect(spy.postedKeys, isNotEmpty);
    expect(spy.postedKeys.last['keys'], ['esc']);

    await tester.tap(find.byKey(const Key('live-typing-stop-btn')));
    await tester.pump(const Duration(milliseconds: 260));
    expect(spy.postedKeys.length, 2);
    expect(spy.postedKeys.last['keys'], ['esc']);

    await tester.enterText(find.byKey(const Key('chat-composer-input')), '계속 진행해줘');
    await tester.pump();
    expect(find.byKey(const Key('chat-stop-agent-button')), findsNothing);
    expect(find.byKey(const Key('chat-send-button')), findsOneWidget);

    await tester.enterText(find.byKey(const Key('chat-composer-input')), '');
    await tester.pump();
    expect(find.byKey(const Key('chat-stop-agent-button')), findsOneWidget);
    expect(find.byKey(const Key('chat-send-button')), findsNothing);
    await tester.pump(const Duration(milliseconds: 450));
  });

  testWidgets('iPad permanent SessionsDrawer shows Archive & Close controls and All-Machines Sessions tab attaches or resumes', (tester) async {
    final spy = _SpyDemoTransport();
    final c = HerdrAppController(demoTransport: spy, initialDemoMode: true);
    await c.init(enablePolling: false);
    addTearDown(c.dispose);

    tester.view.devicePixelRatio = 1.0;
    tester.view.physicalSize = const Size(1024, 768);
    addTearDown(tester.view.reset);

    await tester.pumpWidget(MaterialApp(
      theme: buildHerdrTheme(Brightness.dark),
      home: Scaffold(
        body: Row(
          children: [
            ValueListenableBuilder<int>(
              valueListenable: c.channels.chrome,
              builder: (_, _, _) => SessionsDrawer(controller: c, isPermanent: true, width: 272),
            ),
            const Expanded(child: SizedBox()),
          ],
        ),
      ),
    ));
    await tester.pumpAndSettle();

    expect(find.byKey(const Key('drawer-tab-spaces')), findsOneWidget);
    expect(find.byKey(const Key('drawer-tab-agents')), findsOneWidget);
    expect(find.byKey(const Key('drawer-tab-sessions')), findsOneWidget);

    // Agents tab on permanent iPad sidebar exposes Archive & Close + Sub-agent Kill controls
    await tester.tap(find.byKey(const Key('drawer-tab-agents')));
    await tester.pumpAndSettle();

    expect(find.byKey(const Key('drawer-archive-t1')), findsOneWidget);
    expect(find.byKey(const Key('drawer-close-t1')), findsOneWidget);

    await tester.tap(find.byKey(const Key('drawer-sub-fold-t1')));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('drawer-close-t2')), findsOneWidget);

    // Switch to Sessions tab -> loads multi-machine sessions
    await tester.tap(find.byKey(const Key('drawer-tab-sessions')));
    await tester.pumpAndSettle();

    expect(find.byKey(const Key('all-machine-sessions-tab')), findsOneWidget);
    expect(find.text('AGY 모바일 터미널 개선'), findsOneWidget);
    expect(find.text('Claude 문서 정리'), findsOneWidget);

    // Tap live session on workstation-a -> selects directly without resume RPC
    await tester.tap(find.byKey(const Key('fleet-session-workstation-a-44444444-5555-4666-8777-888888888888')));
    await tester.pumpAndSettle();
    expect(c.activeAddress, 'workstation-a/t5');
    expect(spy.resumedPayloads, isEmpty);

    // Tap non-live Claude session on workstation-a -> calls /api/sessions/resume
    await tester.tap(find.byKey(const Key('fleet-session-workstation-a-33333333-4444-4555-8666-777777777777')));
    await tester.pumpAndSettle();
    expect(spy.resumedPayloads.length, 1);
    expect(spy.resumedPayloads.first['provider'], 'claude');
    expect(spy.resumedPayloads.first['machine'], 'workstation-a');
    expect(spy.resumedPayloads.first['cwd'], '~/workspace/herdr-chat-layout');
    expect(tester.takeException(), isNull);
  });

  testWidgets('Phone ThreadInboxView switches cleanly between 활성, 전체 세션, and 아카이브 tabs', (tester) async {
    final spy = _SpyDemoTransport();
    final c = HerdrAppController(demoTransport: spy, initialDemoMode: true);
    await c.init(enablePolling: false);
    addTearDown(c.dispose);

    TerminalSession? opened;
    tester.view.devicePixelRatio = 1.0;
    tester.view.physicalSize = const Size(390, 844);
    addTearDown(tester.view.reset);

    await tester.pumpWidget(MaterialApp(
      theme: buildHerdrTheme(Brightness.dark),
      home: Scaffold(
        body: ValueListenableBuilder<int>(
          valueListenable: c.channels.chrome,
          builder: (_, _, _) => ThreadInboxView(
            controller: c,
            isPad: false,
            onSelectThread: (s) => opened = s,
          ),
        ),
      ),
    ));
    await tester.pumpAndSettle();

    expect(find.byKey(const Key('inbox-tab-active')), findsOneWidget);
    expect(find.byKey(const Key('inbox-tab-sessions')), findsOneWidget);
    expect(find.byKey(const Key('inbox-tab-archived')), findsOneWidget);
    expect(find.byKey(const ValueKey('inbox-thread-t1')), findsOneWidget);

    // Switch to 전체 세션 tab
    await tester.tap(find.byKey(const Key('inbox-tab-sessions')));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('all-machine-sessions-tab')), findsOneWidget);
    expect(find.text('AGY 모바일 터미널 개선'), findsOneWidget);
    expect(find.text('Claude 문서 정리'), findsOneWidget);

    // Filter by Claude
    await tester.tap(find.byKey(const Key('all-sessions-filter-claude')));
    await tester.pumpAndSettle();
    expect(find.text('Claude 문서 정리'), findsOneWidget);
    expect(find.text('AGY 모바일 터미널 개선'), findsNothing);

    // Tap session -> resumes and triggers onSelectThread callback
    await tester.tap(find.byKey(const Key('fleet-session-workstation-a-33333333-4444-4555-8666-777777777777')));
    await tester.pumpAndSettle();
    expect(opened, isNotNull);
    expect(opened!.address, 'workstation-a/t5');

    // Switch to 아카이브 tab -> batch archive completed (idle) sessions -> restore
    await tester.tap(find.byKey(const Key('inbox-tab-archived')));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('inbox-archive-completed-btn')), findsOneWidget);

    await tester.tap(find.byKey(const Key('inbox-archive-completed-btn')));
    await tester.pumpAndSettle();
    expect(c.sidebarState.archived.any((e) => e.id == 't9'), isTrue);
    expect(find.byKey(const ValueKey('inbox-unarchive-item:t9')), findsOneWidget);

    await tester.tap(find.byKey(const ValueKey('inbox-unarchive-item:t9')));
    await tester.pumpAndSettle();
    expect(c.sidebarState.archived.any((e) => e.id == 't9'), isFalse);
    expect(tester.takeException(), isNull);
  });

  test('refreshHealth parses voiceLive capabilities and loadAllMachineSessionHistory falls back on legacy relay', () async {
    final spy = _SpyDemoTransport()..simulateLegacyHistory = true;
    final c = HerdrAppController(demoTransport: spy, initialDemoMode: true);
    await c.init(enablePolling: false);
    addTearDown(c.dispose);

    await c.refreshHealth();
    expect(c.voiceLiveGeminiAvailable, isTrue);
    expect(c.voiceLiveHostStreamAvailable, isTrue);

    await c.loadAllMachineSessionHistory(force: true);
    expect(c.fleetSessionHistory.length, 2);
    expect(c.fleetSessionHistory.any((e) => e['id'] == 'legacy-local-1' && e['isLocal'] == true), isTrue);
    expect(c.fleetSessionHistory.any((e) => e['id'] == 'legacy-ws-1' && e['machine'] == 'workstation-a'), isTrue);
  });
}
