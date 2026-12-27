import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:herdr_chat_mobile/src/app_controller.dart';
import 'package:herdr_chat_mobile/src/demo_transport.dart';
import 'package:herdr_chat_mobile/src/gateway_rpc.dart';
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

    // Switch to Sessions tab -> loads unified multi-machine sessions across all installed agents
    await tester.tap(find.byKey(const Key('drawer-tab-sessions')));
    await tester.pumpAndSettle();

    expect(find.byKey(const Key('all-machine-sessions-tab')), findsOneWidget);
    expect(find.byKey(const Key('all-sessions-filter-all')), findsNothing);
    expect(find.byKey(const Key('all-sessions-filter-agy')), findsNothing);
    expect(find.byKey(const Key('all-sessions-filter-codex')), findsNothing);
    expect(find.byKey(const Key('all-sessions-filter-claude')), findsNothing);
    expect(find.text('전체 머신 세션 · 6'), findsOneWidget);
    expect(find.byKey(const Key('all-sessions-refresh-btn')), findsOneWidget);
    expect(find.text('AGY'), findsWidgets);
    expect(find.text('CDX'), findsOneWidget);
    expect(find.text('CLD'), findsOneWidget);
    expect(find.text('OMO'), findsOneWidget);
    expect(find.text('OC'), findsOneWidget);
    expect(find.text('AGY 모바일 터미널 개선'), findsOneWidget);
    expect(find.text('OmO 자동화 파이프라인 점검'), findsOneWidget);
    expect(find.text('OpenCode 리팩터링 세션'), findsOneWidget);
    expect(find.text('Claude 문서 정리'), findsOneWidget);

    // Tap live session on workstation-a -> selects directly without resume RPC
    await tester.ensureVisible(find.byKey(const Key('fleet-session-workstation-a-44444444-5555-4666-8777-888888888888')));
    await tester.tap(find.byKey(const Key('fleet-session-workstation-a-44444444-5555-4666-8777-888888888888')));
    await tester.pumpAndSettle();
    expect(c.activeAddress, 'workstation-a/t5');
    expect(spy.resumedPayloads, isEmpty);

    // Tap non-live OmO session -> calls /api/sessions/resume with sessionFile forwarded
    await tester.ensureVisible(find.byKey(const Key('fleet-session-__local__-55555555-6666-4777-8888-999999999999')));
    await tester.tap(find.byKey(const Key('fleet-session-__local__-55555555-6666-4777-8888-999999999999')));
    await tester.pumpAndSettle();
    expect(spy.resumedPayloads.length, 1);
    expect(spy.resumedPayloads.first['provider'], 'omo');
    expect(spy.resumedPayloads.first['sessionFile'], '/demo/.omo/sessions/55555555.jsonl');

    // Tap non-live Claude session on workstation-a -> calls /api/sessions/resume
    await tester.ensureVisible(find.byKey(const Key('fleet-session-workstation-a-33333333-4444-4555-8666-777777777777')));
    await tester.tap(find.byKey(const Key('fleet-session-workstation-a-33333333-4444-4555-8666-777777777777')));
    await tester.pumpAndSettle();
    expect(spy.resumedPayloads.length, 2);
    expect(spy.resumedPayloads.last['provider'], 'claude');
    expect(spy.resumedPayloads.last['machine'], 'workstation-a');
    expect(spy.resumedPayloads.last['cwd'], '~/workspace/herdr-chat-layout');
    expect(tester.takeException(), isNull);
  });

  testWidgets('Phone ThreadInboxView shows unified All-Installed-Agents sessions and supports Archive & 1-tap Restore', (tester) async {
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

    // Switch to 전체 세션 tab -> unified list with NO provider sub-tabs
    await tester.tap(find.byKey(const Key('inbox-tab-sessions')));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('all-machine-sessions-tab')), findsOneWidget);
    expect(find.byKey(const Key('all-sessions-filter-all')), findsNothing);
    expect(find.byKey(const Key('all-sessions-filter-agy')), findsNothing);
    expect(find.byKey(const Key('all-sessions-filter-codex')), findsNothing);
    expect(find.byKey(const Key('all-sessions-filter-claude')), findsNothing);
    expect(find.text('전체 머신 세션 · 6'), findsOneWidget);
    expect(find.text('AGY'), findsWidgets);
    expect(find.text('CDX'), findsOneWidget);
    expect(find.text('OMO'), findsOneWidget);
    expect(find.text('OC'), findsOneWidget);
    expect(find.text('AGY 모바일 터미널 개선'), findsOneWidget);
    expect(find.text('OmO 자동화 파이프라인 점검'), findsOneWidget);
    expect(find.text('OpenCode 리팩터링 세션'), findsOneWidget);
    expect(find.text('Claude 문서 정리'), findsOneWidget);

    // Archive OmO session -> moves into 보관함 (1) with synced session: key
    const omoArchKey = 'session:local:omo:55555555-6666-4777-8888-999999999999';
    await tester.tap(find.byKey(const Key('fleet-session-archive-__local__-55555555-6666-4777-8888-999999999999')));
    await tester.pumpAndSettle();
    expect(c.sidebarState.archivedKeys.contains(omoArchKey), isTrue);
    expect(find.text('전체 머신 세션 · 5'), findsOneWidget);
    expect(find.byKey(const Key('fleet-session-__local__-55555555-6666-4777-8888-999999999999')), findsNothing);
    expect(find.byKey(const Key('all-sessions-archived-toggle')), findsOneWidget);
    expect(find.text('보관함 (1)'), findsOneWidget);

    // Expand 보관함 (1) and 1-tap Restore -> brings session right back to active list
    await tester.ensureVisible(find.byKey(const Key('all-sessions-archived-toggle')));
    await tester.tap(find.byKey(const Key('all-sessions-archived-toggle')));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('fleet-session-unarchive-$omoArchKey')), findsOneWidget);

    await tester.ensureVisible(find.byKey(const Key('fleet-session-unarchive-$omoArchKey')));
    await tester.tap(find.byKey(const Key('fleet-session-unarchive-$omoArchKey')));
    await tester.pumpAndSettle();
    expect(c.sidebarState.archivedKeys.contains(omoArchKey), isFalse);
    expect(find.text('전체 머신 세션 · 6'), findsOneWidget);
    expect(find.byKey(const Key('all-sessions-archived-toggle')), findsNothing);
    expect(find.byKey(const Key('fleet-session-__local__-55555555-6666-4777-8888-999999999999')), findsOneWidget);

    // Tap session -> resumes and triggers onSelectThread callback
    await tester.ensureVisible(find.byKey(const Key('fleet-session-workstation-a-33333333-4444-4555-8666-777777777777')));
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

  test('archiveKeyForFleetSession matches Desktop key format across local and remote machines', () {
    expect(
      archiveKeyForFleetSession({'machine': null, 'isLocal': true, 'provider': 'AGY', 'id': 'ABC-123'}),
      'session:local:agy:abc-123',
    );
    expect(
      archiveKeyForFleetSession({'machine': '__local__', 'provider': 'OMO', 'id': 'Sess-42'}),
      'session:local:omo:sess-42',
    );
    expect(
      archiveKeyForFleetSession({'machine': 'workstation-a', 'isLocal': false, 'provider': 'OpenCode', 'id': 'OC-99'}),
      'session:workstation-a:opencode:oc-99',
    );
    expect(archiveKeyForFleetSession({'machine': null, 'provider': 'agy', 'id': ''}), '');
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

  testWidgets('AllMachineSessionsTab supports Machine/Workspace/Recent grouping and multi-select batch archive & restore', (tester) async {
    final spy = _SpyDemoTransport();
    final c = HerdrAppController(demoTransport: spy, initialDemoMode: true);
    await c.init(enablePolling: false);
    addTearDown(c.dispose);

    tester.view.devicePixelRatio = 1.0;
    tester.view.physicalSize = const Size(412, 1280);
    addTearDown(tester.view.reset);

    await tester.pumpWidget(MaterialApp(
      theme: buildHerdrTheme(Brightness.dark),
      home: Scaffold(
        body: ThreadInboxView(
          controller: c,
          isPad: false,
          onSelectThread: (_) {},
        ),
      ),
    ));
    await tester.pumpAndSettle();

    await tester.tap(find.byKey(const Key('inbox-tab-sessions')));
    await tester.pumpAndSettle();

    // Switch grouping modes: 머신별 -> 워크스페이스 -> 최근 -> 머신별
    expect(find.byKey(const Key('all-sessions-group-machine')), findsOneWidget);
    expect(find.byKey(const Key('all-sessions-group-workspace')), findsOneWidget);
    expect(find.byKey(const Key('all-sessions-group-recent')), findsOneWidget);

    await tester.tap(find.byKey(const Key('all-sessions-group-workspace')));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('all-sessions-group-workspace')), findsOneWidget);

    await tester.tap(find.byKey(const Key('all-sessions-group-recent')));
    await tester.pumpAndSettle();
    expect(find.text('AGY 모바일 터미널 개선'), findsOneWidget);

    await tester.tap(find.byKey(const Key('all-sessions-group-machine')));
    await tester.pumpAndSettle();

    // Enter multi-select mode -> select 2 sessions -> batch archive
    await tester.tap(find.byKey(const Key('all-sessions-select-toggle')));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('all-sessions-batch-bar')), findsOneWidget);

    const k1 = 'session:local:omo:55555555-6666-4777-8888-999999999999';
    const k2 = 'session:workstation-a:opencode:66666666-7777-4888-8999-aaaaaaaaaaaa';
    await tester.ensureVisible(find.byKey(const Key('fleet-session-__local__-55555555-6666-4777-8888-999999999999')));
    await tester.tap(find.byKey(const Key('fleet-session-__local__-55555555-6666-4777-8888-999999999999')));
    await tester.ensureVisible(find.byKey(const Key('fleet-session-workstation-a-66666666-7777-4888-8999-aaaaaaaaaaaa')));
    await tester.tap(find.byKey(const Key('fleet-session-workstation-a-66666666-7777-4888-8999-aaaaaaaaaaaa')));
    await tester.pumpAndSettle();

    expect(find.text('2개 선택'), findsOneWidget);
    await tester.tap(find.byKey(const Key('all-sessions-batch-archive')));
    await tester.pumpAndSettle();

    expect(c.sidebarState.archivedKeys.contains(k1), isTrue);
    expect(c.sidebarState.archivedKeys.contains(k2), isTrue);
    expect(find.text('보관함 (2)'), findsOneWidget);

    // Batch restore via controller
    await c.unarchiveSidebarKeysBatch([k1, k2]);
    await tester.pumpAndSettle();
    expect(c.sidebarState.archivedKeys.contains(k1), isFalse);
    expect(c.sidebarState.archivedKeys.contains(k2), isFalse);
    expect(tester.takeException(), isNull);
  });
}
