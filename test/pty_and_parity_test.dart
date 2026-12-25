import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:herdr_chat_mobile/main.dart';
import 'package:herdr_chat_mobile/src/app_controller.dart';
import 'package:herdr_chat_mobile/src/back_nav.dart';
import 'package:herdr_chat_mobile/src/inbox_model.dart';
import 'package:herdr_chat_mobile/src/models.dart';
import 'package:herdr_chat_mobile/src/notifications.dart';
import 'package:herdr_chat_mobile/src/pty_socket.dart';
import 'package:herdr_chat_mobile/src/theme.dart';
import 'package:herdr_chat_mobile/src/widgets/inline_github_card.dart';
import 'package:herdr_chat_mobile/src/widgets/mobile_nav_chrome.dart';
import 'package:herdr_chat_mobile/src/widgets/session_context_bars.dart';
import 'package:herdr_chat_mobile/src/widgets/terminal_view.dart';
import 'package:herdr_chat_mobile/src/widgets/turn_attachments.dart';

void main() {
  setUp(() {
    SharedPreferences.setMockInitialValues(<String, Object>{});
  });

  test('buildPtyWebSocketUri preserves basePath and maps https to wss', () {
    const profile = GatewayProfile(name: 'Relay', baseUrl: 'https://relay.example.com/gonow-relay/');
    final uri = buildPtyWebSocketUri(profile, 'linux-a/t5s', cols: 117, rows: 33);
    expect(uri.scheme, 'wss');
    expect(uri.path, '/gonow-relay/api/pty/ws');
    expect(uri.queryParameters['address'], 'linux-a/t5s');
    expect(uri.queryParameters['cols'], '117');
    expect(uri.queryParameters['rows'], '33');
  });

  test('groupPriorityThreads hides Dori internal sessions and elevates Desktop pinned sessions', () {
    const dori = DoriInfo(address: 'dori://local', label: 'Direct Bot', hcCount: 4);
    const sessions = [
      TerminalSession(address: 't9p', name: 'dori', workspace: 'ws', provider: 'omo', isAgent: true, isDoriInternal: true),
      TerminalSession(address: 'linux-a/t5s', name: 'antigravity', displayName: 'Cora', workspace: 'herdr-chat-layout', provider: 'agy', isAgent: true, status: 'working', isPinned: true),
      TerminalSession(address: 'mac-a/t150', name: 'antigravity', displayName: 'Milo', workspace: 'proj-a', provider: 'agy', isAgent: true, status: 'working'),
    ];
    final g = groupPriorityThreads(rootSessions: sessions, doriInfo: dori);
    expect(g.pinned.map((e) => e.address), ['linux-a/t5s']);
    expect(g.working.map((e) => e.address), ['mac-a/t150']);
    expect(g.recent.map((e) => e.address), ['dori://local']);
    expect([...g.pinned, ...g.working, ...g.needsYou, ...g.recent].any((e) => e.address == 't9p'), isFalse);
  });

  testWidgets('NativeTerminalView exposes Fit/1:1 width toggle and sticky Ctrl modifier keybar', (tester) async {
    final c = HerdrAppController(initialDemoMode: true);
    await c.init(enablePolling: false);
    await tester.pumpWidget(MaterialApp(
      theme: buildHerdrTheme(Brightness.dark),
      home: Scaffold(body: NativeTerminalView(controller: c)),
    ));
    await tester.pump();
    expect(find.byKey(const Key('native-terminal-screen')), findsOneWidget);
    expect(find.text('폭 맞춤'), findsOneWidget);
    expect(find.text('Ctrl'), findsOneWidget);
    await tester.tap(find.text('폭 맞춤'));
    await tester.pump();
    expect(find.text('1:1 스크롤'), findsOneWidget);
    expect(find.text('A+'), findsOneWidget);
    c.dispose();
  });

  testWidgets('Android Predictive Back and iOS left-edge swipe step cleanly through Changes -> Thread -> Inbox', (tester) async {
    tester.view.physicalSize = const Size(430, 932);
    tester.view.devicePixelRatio = 1.0;
    addTearDown(tester.view.resetPhysicalSize);

    final c = HerdrAppController(initialDemoMode: true);
    await c.init(enablePolling: false);
    addTearDown(c.dispose);

    await tester.pumpWidget(HerdrChatMobileApp(controller: c));
    await tester.pumpAndSettle();

    // Go to Changes tab
    await tester.tap(find.byKey(const Key('mobile-nav-changes')));
    await tester.pumpAndSettle();
    expect(find.textContaining('SWARM × DAG'), findsOneWidget);

    // System back #1: Changes -> Thread
    await tester.binding.handlePopRoute();
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('chat-composer-input')), findsOneWidget);

    // System back #2: Thread -> Inbox
    await tester.binding.handlePopRoute();
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('mobile-thread-inbox')), findsOneWidget);

    // Pure resolver priority check for Terminal -> Chat and machineFilter reset
    c.setViewMode(ChatViewMode.terminal);
    expect(
      resolveInAppBackAction(
        isPad: false,
        drawerOpen: false,
        endDrawerOpen: false,
        padInspectorOpen: false,
        mobileTab: MobileShellTab.thread,
        machineFilter: null,
        controller: c,
      ),
      BackAction.exitTerminalMode,
    );
  });

  test('AgentAlertTracker skips initial seed, ignores Dori internal, and fires on blocked and working->done', () {
    final tracker = AgentAlertTracker();
    const t1Work = TerminalSession(address: 'linux-a/t5s', name: 'agy', displayName: 'Cora', workspace: 'demo-space', provider: 'agy', isAgent: true, status: 'working');
    const tDori = TerminalSession(address: 't9p', name: 'dori', workspace: 'ws', provider: 'omo', isAgent: true, status: 'blocked', isDoriInternal: true);
    expect(tracker.inspect(const [t1Work, tDori]), isEmpty);

    const t1Blocked = TerminalSession(address: 'linux-a/t5s', name: 'agy', displayName: 'Cora', workspace: 'demo-space', provider: 'agy', isAgent: true, status: 'blocked');
    final ev1 = tracker.inspect(const [t1Blocked, tDori]);
    expect(ev1.length, 1);
    expect(ev1.first.isBlocked, isTrue);
    expect(ev1.first.body, contains('#demo-space'));
    expect(tracker.inspect(const [t1Blocked, tDori]), isEmpty);

    expect(tracker.inspect(const [t1Work]), isEmpty);
    const t1Done = TerminalSession(address: 'linux-a/t5s', name: 'agy', displayName: 'Cora', workspace: 'demo-space', provider: 'agy', isAgent: true, status: 'done');
    final ev2 = tracker.inspect(const [t1Done]);
    expect(ev2.length, 1);
    expect(ev2.first.isBlocked, isFalse);
  });

  testWidgets('TurnAttachmentsStrip renders deduplicated inline image and doc artifacts on Direct Bot turns and SessionFeedBar opens title dialog', (tester) async {
    final c = HerdrAppController(initialDemoMode: true);
    await c.init(enablePolling: false);
    addTearDown(c.dispose);

    const turn = ChatTurn(
      role: 'agent',
      text: '합성 첨부 확인',
      media: [
        {'path': '/tmp/synth/preview.png', 'label': 'preview.png', 'machine': 'host-a'},
        {'path': '/tmp/synth/preview.png', 'label': 'preview.png', 'machine': 'host-a'},
      ],
      artifacts: [
        {'name': 'preview.png', 'path': '/tmp/synth/preview.png', 'kind': 'image', 'machine': 'host-a'},
        {'name': 'plan.md', 'path': '/tmp/synth/plan.md', 'kind': 'doc', 'machine': 'host-a'},
        {'name': 'plan.md', 'path': '/tmp/synth/plan.md', 'kind': 'doc', 'machine': 'host-a'},
      ],
    );

    await tester.pumpWidget(MaterialApp(
      theme: buildHerdrTheme(Brightness.dark),
      home: Scaffold(
        body: Column(
          children: [
            SessionFeedBar(controller: c),
            TurnAttachmentsStrip(controller: c, turn: turn),
          ],
        ),
      ),
    ));
    await tester.pump();
    expect(find.byKey(const ValueKey('turn-media-/tmp/synth/preview.png')), findsOneWidget);
    expect(find.byKey(const ValueKey('turn-artifact-/tmp/synth/plan.md')), findsOneWidget);
    await tester.tap(find.byKey(const Key('edit-session-title-btn')));
    await tester.pumpAndSettle();
    expect(find.text('세션 타이틀'), findsOneWidget);
  });

  testWidgets('InlineGithubCard renders multi-tenant gonow-host onboarding card when signed in without a linked host', (tester) async {
    final c = HerdrAppController(initialDemoMode: false);
    c.activeProfile = const GatewayProfile(name: 'Relay', baseUrl: 'https://relay.example.com/gonow-relay', token: 'hcm_test_tok');
    c.accountLogin = 'alice';
    c.multiTenant = true;
    c.hostConnected = false;
    addTearDown(c.dispose);

    await tester.pumpWidget(MaterialApp(
      theme: buildHerdrTheme(Brightness.dark),
      home: Scaffold(body: InlineGithubCard(controller: c)),
    ));
    await tester.pump();
    expect(find.byKey(const Key('inline-host-onboarding-card')), findsOneWidget);
    expect(find.textContaining('@alice'), findsOneWidget);
    expect(find.text('연결 명령 복사'), findsOneWidget);
  });
}
