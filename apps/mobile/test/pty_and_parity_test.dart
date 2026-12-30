import 'dart:async';
import 'dart:io';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:xterm/xterm.dart';
import 'package:herdr_chat_mobile/main.dart';
import 'package:herdr_chat_mobile/src/app_controller.dart';
import 'package:herdr_chat_mobile/src/back_nav.dart';
import 'package:herdr_chat_mobile/src/inbox_model.dart';
import 'package:herdr_chat_mobile/src/models.dart';
import 'package:herdr_chat_mobile/src/notifications.dart';
import 'package:herdr_chat_mobile/src/pty_socket.dart';
import 'package:herdr_chat_mobile/src/teammate_avatars.dart';
import 'package:herdr_chat_mobile/src/terminal_viewport.dart';
import 'package:herdr_chat_mobile/src/theme.dart';
import 'package:herdr_chat_mobile/src/widgets/inline_github_card.dart';
import 'package:herdr_chat_mobile/src/widgets/launch_sheet.dart';
import 'package:herdr_chat_mobile/src/widgets/mobile_nav_chrome.dart';
import 'package:herdr_chat_mobile/src/widgets/session_context_bars.dart';
import 'package:herdr_chat_mobile/src/widgets/terminal_view.dart';
import 'package:herdr_chat_mobile/src/widgets/turn_attachments.dart';

void main() {
  setUp(() {
    SharedPreferences.setMockInitialValues(<String, Object>{});
  });

  test('buildPtyWebSocketUri preserves basePath and maps https to wss', () {
    const profile = GatewayProfile(name: 'Relay', baseUrl: 'https://relay.example.com/gild-relay/');
    final uri = buildPtyWebSocketUri(profile, 'linux-a/t5s', cols: 117, rows: 33);
    expect(uri.scheme, 'wss');
    expect(uri.path, '/gild-relay/api/pty/ws');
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

  test('Ovis terminal viewport helpers compute pinch font size, SGR wheel, sticky modifiers, and touch lines', () {
    expect(computePinchFontSize(12.0, 1.5), 18.0);
    expect(computePinchFontSize(12.0, 5.0), kTerminalFontMax);
    expect(computePinchFontSize(12.0, 0.2), kTerminalFontMin);
    expect(computePinchTextScale(1.0, 1.25), 1.25);
    expect(encodeSgrWheel(-1, col: 5, row: 10), '\x1b[<64;5;10M');
    expect(encodeSgrWheel(1, col: 5, row: 10), '\x1b[<65;5;10M');
    expect(applyStickyModifiers('c', ctrl: true, alt: false), '\x03');
    expect(applyStickyModifiers('x', ctrl: false, alt: true), '\x1bx');
    final acc = TouchLineAccumulator();
    expect(acc.consume(10, 15), 0);
    expect(acc.consume(10, 15), 1);
  });

  testWidgets('NativeTerminalView hides top Fit overlay while keeping Direct/IME keyboard, keybar, and pinch zoom', (tester) async {
    final c = HerdrAppController(initialDemoMode: true);
    await c.init(enablePolling: false);
    await tester.pumpWidget(MaterialApp(
      theme: buildHerdrTheme(Brightness.dark),
      home: Scaffold(body: NativeTerminalView(controller: c)),
    ));
    await tester.pump();
    expect(find.byKey(const Key('native-terminal-screen')), findsOneWidget);
    expect(find.byKey(const Key('ovis-terminal-keybar')), findsOneWidget);
    expect(find.byKey(const Key('terminal-fit-toggle')), findsNothing);
    expect(find.text('Ctrl'), findsOneWidget);
    expect(find.text('Alt'), findsOneWidget);
    expect(find.text('붙여넣기'), findsOneWidget);
    expect(find.byKey(const Key('terminal-send-enter')), findsOneWidget);

    // Mobile terminal opens with the IME command input bar visible by default (!embedded).
    expect(find.byKey(const Key('terminal-ime-input-bar')), findsOneWidget);

    // Distinct Direct Terminal Keyboard vs Chat-style IME Input Bar toggle
    expect(find.byKey(const Key('terminal-direct-kbd-toggle')), findsOneWidget);
    await tester.tap(find.byKey(const Key('terminal-direct-kbd-toggle')));
    await tester.pump();
    expect(find.byKey(const Key('terminal-ime-input-bar')), findsNothing);

    // Switching to IME Input Bar turns off direct mode and opens the line composer bar
    await tester.tap(find.byKey(const Key('terminal-kbd-toggle')));
    await tester.pump();
    expect(find.byKey(const Key('terminal-ime-input-bar')), findsOneWidget);

    // Switching back to Direct Terminal Input closes the IME bar
    await tester.tap(find.byKey(const Key('terminal-direct-kbd-toggle')));
    await tester.pump();
    expect(find.byKey(const Key('terminal-ime-input-bar')), findsNothing);

    // Two-finger pinch zoom-in in Reflow mode shows live px badge and persists larger font size
    final g1 = await tester.startGesture(const Offset(140, 220), pointer: 1);
    final g2 = await tester.startGesture(const Offset(240, 220), pointer: 2);
    await tester.pump();
    await g1.moveTo(const Offset(90, 220));
    await g2.moveTo(const Offset(290, 220));
    await tester.pump();
    expect(find.byKey(const Key('terminal-pinch-badge')), findsOneWidget);
    await g1.up();
    await g2.up();
    await tester.pump(const Duration(seconds: 1));
    expect(c.terminalFontSize, greaterThan(12.0));
    c.dispose();
  });

  testWidgets('LaunchSessionSheet exposes Resume tab with AGY/Codex/Claude history and one-tap resume', (tester) async {
    final c = HerdrAppController(initialDemoMode: true);
    await c.init(enablePolling: false);
    addTearDown(c.dispose);
    await tester.pumpWidget(MaterialApp(
      theme: buildHerdrTheme(Brightness.dark),
      home: Scaffold(
        body: Builder(
          builder: (ctx) => ElevatedButton(
            onPressed: () => showLaunchSessionSheet(ctx, c, initialTab: 'resume'),
            child: const Text('open'),
          ),
        ),
      ),
    ));
    await tester.tap(find.text('open'));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('resume-filter-agy')), findsOneWidget);
    expect(find.text('AGY 모바일 터미널 개선'), findsOneWidget);
    await tester.tap(find.byKey(const Key('resume-item-0')));
    await tester.pumpAndSettle();
    expect(find.textContaining('세션 이어가기 시작'), findsOneWidget);
  });

  testWidgets('Android Predictive Back and iOS left-edge swipe step cleanly through Tools -> Chat -> Sessions and Terminal -> Chat', (tester) async {
    tester.view.physicalSize = const Size(430, 932);
    tester.view.devicePixelRatio = 1.0;
    addTearDown(tester.view.resetPhysicalSize);

    final c = HerdrAppController(initialDemoMode: true);
    await c.init(enablePolling: false);
    addTearDown(c.dispose);

    await tester.pumpWidget(HerdrChatMobileApp(controller: c));
    await tester.pumpAndSettle();

    // Switch to Terminal via top AppBar toggle -> system back returns to Chat mode
    await tester.tap(find.byKey(const Key('topbar-mode-term')));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('native-terminal-screen')), findsOneWidget);
    await tester.binding.handlePopRoute();
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('chat-composer-input')), findsOneWidget);

    // Go to Tools tab -> system back returns to Chat tab
    await tester.tap(find.byKey(const Key('mobile-nav-changes')));
    await tester.pumpAndSettle();
    expect(find.textContaining('SWARM × DAG'), findsOneWidget);
    await tester.binding.handlePopRoute();
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('chat-composer-input')), findsOneWidget);

    // System back from Chat tab -> Sessions (Inbox) tab
    await tester.binding.handlePopRoute();
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('mobile-thread-inbox')), findsOneWidget);

    // Pure resolver check for Settings tab back action
    expect(
      resolveInAppBackAction(
        isPad: false,
        drawerOpen: false,
        endDrawerOpen: false,
        padInspectorOpen: false,
        mobileTab: MobileShellTab.settings,
        machineFilter: null,
        controller: c,
      ),
      BackAction.goThreadTab,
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

  testWidgets('NativeTerminalView reuses identical TerminalTheme/TerminalStyle across rebuilds and uses emailAddress keyboardType', (tester) async {
    final c = HerdrAppController(initialDemoMode: true);
    await c.init(enablePolling: false);
    addTearDown(c.dispose);
    await tester.pumpWidget(MaterialApp(
      theme: buildHerdrTheme(Brightness.dark),
      home: Scaffold(body: NativeTerminalView(controller: c)),
    ));
    await tester.pump();
    final tv1 = tester.widget<TerminalView>(find.byType(TerminalView));
    expect(tv1.keyboardType, TextInputType.emailAddress);

    // Trigger parent rebuild (e.g. toggling Ctrl key or chrome tick) -> theme & textStyle must remain identical instances
    // so xterm's RenderTerminal never wipes its 10240-entry ParagraphCache.
    await tester.tap(find.text('Ctrl'));
    await tester.pump();
    final tv2 = tester.widget<TerminalView>(find.byType(TerminalView));
    expect(identical(tv1.theme, tv2.theme), isTrue);
    expect(identical(tv1.textStyle, tv2.textStyle), isTrue);
    await tester.pump(const Duration(milliseconds: 200));
  });

  testWidgets('SessionFeedBar displays Desktop-assigned session name instead of teammate persona name while keeping portrait avatar', (tester) async {
    final c = HerdrAppController(initialDemoMode: true);
    await c.init(enablePolling: false);
    addTearDown(c.dispose);
    c.terminals = const [
      TerminalSession(
        address: 'win/t2mw',
        machine: 'windows',
        name: 'agy',
        workspace: 'seoul-dengoku',
        tabLabel: '캐릭터 만들기',
        displayName: '캐릭터 만들기',
        sessionTitle: '캐릭터 모델링 작업',
        provider: 'agy',
        status: 'working',
        isAgent: true,
      ),
    ];
    c.activeAddress = 'win/t2mw';

    await tester.pumpWidget(MaterialApp(
      theme: buildHerdrTheme(Brightness.dark),
      home: Scaffold(body: SessionFeedBar(controller: c)),
    ));
    await tester.pump();

    expect(find.byType(TeammateAvatarBadge), findsOneWidget);
    expect(find.textContaining('캐릭터 만들기'), findsOneWidget);
    expect(find.textContaining('#seoul-dengoku'), findsOneWidget);
    // Old teammate persona names must never appear in the feed bar text.
    for (final oldName in const ['Sora', 'Mina', 'Yuna', 'Haeun', 'Taemin', 'Sion', 'Juno', 'Leo']) {
      expect(find.textContaining(oldName), findsNothing);
    }

    // SessionFeedBar deduplicates '#project' title against '#project' headline.
    c.terminals = const [
      TerminalSession(
        address: 'mac/t99',
        machine: 'mac',
        name: 'codex',
        workspace: 'project',
        displayName: 'Codex',
        sessionTitle: '#project',
        provider: 'codex',
        status: 'idle',
        isAgent: true,
      ),
    ];
    c.activeAddress = 'mac/t99';
    await tester.pumpWidget(MaterialApp(
      theme: buildHerdrTheme(Brightness.dark),
      home: Scaffold(body: SessionFeedBar(controller: c)),
    ));
    await tester.pump();
    expect(find.text('#project'), findsOneWidget);
    expect(find.textContaining('—'), findsNothing);
  });

  test('PtySocketClient streams UTF-8 across split WebSocket frames without corrupting Korean or emoji', () async {
    final server = await HttpServer.bind(InternetAddress.loopbackIPv4, 0);
    addTearDown(() => server.close(force: true));
    server.listen((req) async {
      final ws = await WebSocketTransformer.upgrade(req);
      // Split Korean "한" (0xED 0x95 0x9C) and 4-byte emoji "🚀" (0xF0 0x9F 0x9A 0x80) across separate frames.
      ws.add(<int>[0xED]);
      await Future<void>.delayed(const Duration(milliseconds: 5));
      ws.add(<int>[0x95, 0x9C, 0xF0, 0x9F]);
      await Future<void>.delayed(const Duration(milliseconds: 5));
      ws.add(<int>[0x9A, 0x80]);
    });

    final received = StringBuffer();
    final done = Completer<void>();
    final client = PtySocketClient(
      onData: (chunk) {
        received.write(chunk);
        if (received.toString() == '한🚀' && !done.isCompleted) done.complete();
      },
      onMeta: (_, _, _, _) {},
      onState: (_, _) {},
    );
    addTearDown(client.dispose);
    await client.connect(
      GatewayProfile(name: 'Test', baseUrl: 'http://127.0.0.1:${server.port}'),
      't1',
    );
    await done.future.timeout(const Duration(seconds: 3));
    expect(received.toString(), '한🚀');
    expect(received.toString().contains('\uFFFD'), isFalse);
  });

  testWidgets('InlineGithubCard renders multi-tenant gild-host onboarding card when signed in without a linked host', (tester) async {
    final c = HerdrAppController(initialDemoMode: false);
    c.activeProfile = const GatewayProfile(name: 'Relay', baseUrl: 'https://relay.example.com/gild-relay', token: 'hcm_test_tok');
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
