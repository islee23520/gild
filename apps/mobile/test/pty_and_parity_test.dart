import 'dart:async';
import 'dart:io';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:xterm/xterm.dart';
import 'package:herdr_chat_mobile/main.dart';
import 'package:herdr_chat_mobile/src/app_controller.dart';
import 'package:herdr_chat_mobile/src/back_nav.dart';
import 'package:herdr_chat_mobile/src/demo_transport.dart';
import 'package:herdr_chat_mobile/src/home_screen.dart';
import 'package:herdr_chat_mobile/src/inbox_model.dart';
import 'package:herdr_chat_mobile/src/models.dart';
import 'package:herdr_chat_mobile/src/notifications.dart';
import 'package:herdr_chat_mobile/src/pty_socket.dart';
import 'package:herdr_chat_mobile/src/teammate_avatars.dart';
import 'package:herdr_chat_mobile/src/terminal_viewport.dart';
import 'package:herdr_chat_mobile/src/theme.dart';
import 'package:herdr_chat_mobile/src/widgets/artifact_preview_sheet.dart';
import 'package:herdr_chat_mobile/src/widgets/image_markup_editor.dart';
import 'package:herdr_chat_mobile/src/widgets/media_studio_viewer.dart';
import 'package:herdr_chat_mobile/src/widgets/inline_github_card.dart';
import 'package:herdr_chat_mobile/src/widgets/launch_sheet.dart';
import 'package:herdr_chat_mobile/src/widgets/mobile_nav_chrome.dart';
import 'package:herdr_chat_mobile/src/widgets/session_context_bars.dart';
import 'package:herdr_chat_mobile/src/widgets/sessions_drawer.dart';
import 'package:herdr_chat_mobile/src/widgets/terminal_direct_input.dart';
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

    // Mobile terminal opens in read/scroll-first mode: no soft keyboard popup on entry,
    // while physical hardware keyboard routing stays active.
    expect(find.byKey(const Key('terminal-ime-input-bar')), findsNothing);
    expect(find.byType(TerminalDirectInput), findsOneWidget);
    expect(tester.widget<TerminalDirectInput>(find.byType(TerminalDirectInput)).enabled, isFalse);
    expect(tester.widget<TerminalDirectInput>(find.byType(TerminalDirectInput)).hardwareKeyboard, isTrue);
    expect(tester.widget<TerminalDirectInput>(find.byType(TerminalDirectInput)).autofocus, isTrue);
    expect(tester.state<TerminalDirectInputState>(find.byType(TerminalDirectInput)).hasInputConnection, isFalse);

    // Distinct Direct Terminal Keyboard vs Chat-style IME Input Bar toggle
    expect(find.byKey(const Key('terminal-direct-kbd-toggle')), findsOneWidget);

    // Tapping Direct keyboard toggle explicitly opens direct input mode
    await tester.tap(find.byKey(const Key('terminal-direct-kbd-toggle')));
    await tester.pump();
    expect(tester.widget<TerminalDirectInput>(find.byType(TerminalDirectInput)).enabled, isTrue);
    expect(tester.state<TerminalDirectInputState>(find.byType(TerminalDirectInput)).hasInputConnection, isTrue);

    // Switching to IME Input Bar turns off direct mode and opens the line composer bar
    await tester.tap(find.byKey(const Key('terminal-kbd-toggle')));
    await tester.pump();
    expect(find.byKey(const Key('terminal-ime-input-bar')), findsOneWidget);
    expect(tester.widget<TerminalDirectInput>(find.byType(TerminalDirectInput)).enabled, isFalse);

    // Switching back to Direct Terminal Input closes the IME bar and re-enables direct input
    await tester.tap(find.byKey(const Key('terminal-direct-kbd-toggle')));
    await tester.pump();
    expect(find.byKey(const Key('terminal-ime-input-bar')), findsNothing);
    expect(tester.widget<TerminalDirectInput>(find.byType(TerminalDirectInput)).enabled, isTrue);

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

  testWidgets('NativeTerminalView reuses identical TerminalTheme/TerminalStyle across rebuilds and keeps xterm in hardwareKeyboardOnly mode', (tester) async {
    final c = HerdrAppController(initialDemoMode: true);
    await c.init(enablePolling: false);
    addTearDown(c.dispose);
    await tester.pumpWidget(MaterialApp(
      theme: buildHerdrTheme(Brightness.dark),
      home: Scaffold(body: NativeTerminalView(controller: c)),
    ));
    await tester.pump();
    final tv1 = tester.widget<TerminalView>(find.byType(TerminalView));
    // Always hardwareKeyboardOnly so xterm never mounts its slow per-keystroke setEditingState CustomTextEdit.
    expect(tv1.hardwareKeyboardOnly, isTrue);

    // Trigger parent rebuild (e.g. toggling Ctrl key or chrome tick) -> theme & textStyle must remain identical instances
    // so xterm's RenderTerminal never wipes its 10240-entry ParagraphCache.
    await tester.tap(find.text('Ctrl'));
    await tester.pump();
    final tv2 = tester.widget<TerminalView>(find.byType(TerminalView));
    expect(identical(tv1.theme, tv2.theme), isTrue);
    expect(identical(tv1.textStyle, tv2.textStyle), isTrue);
    await tester.pump(const Duration(milliseconds: 200));
  });

  test('computeDirectInputDiff streams ASCII and Korean Hangul without per-keystroke setEditingState resets', () {
    var committed = kDirectInputSentinel;
    // 1. ASCII typing ("ls") emits incrementally with zero buffer resets
    final d1 = computeDirectInputDiff(committed, TextEditingValue(text: '${committed}l'));
    expect(d1.payload, 'l');
    expect(d1.shouldResetBuffer, isFalse);
    committed = d1.nextCommitted;

    final d2 = computeDirectInputDiff(committed, TextEditingValue(text: '${committed}s'));
    expect(d2.payload, 's');
    expect(d2.shouldResetBuffer, isFalse);
    committed = d2.nextCommitted;

    // 2. Korean composition: "ㅎ" -> "하" -> "한" (composing only, zero PTY emit), then "한ㄱ" commits "한" immediately
    final k1 = computeDirectInputDiff(
      committed,
      TextEditingValue(text: '$committed한', composing: TextRange(start: committed.length, end: committed.length + 1)),
    );
    expect(k1.payload, '');
    expect(k1.composing, '한');
    expect(k1.shouldResetBuffer, isFalse);
    committed = k1.nextCommitted;

    final k2 = computeDirectInputDiff(
      committed,
      TextEditingValue(text: '$committed한ㄱ', composing: TextRange(start: committed.length + 1, end: committed.length + 2)),
    );
    expect(k2.payload, '한');
    expect(k2.composing, 'ㄱ');
    expect(k2.shouldResetBuffer, isFalse);
    committed = k2.nextCommitted;

    // 3. Space finishes "글 " -> emits "글 " immediately without reset
    final k3 = computeDirectInputDiff(committed, TextEditingValue(text: '$committed글 '));
    expect(k3.payload, '글 ');
    expect(k3.composing, '');
    expect(k3.shouldResetBuffer, isFalse);
    committed = k3.nextCommitted;

    // 4. Backspace emits \x7f cleanly
    final b1 = computeDirectInputDiff(committed, TextEditingValue(text: committed.substring(0, committed.length - 1)));
    expect(b1.payload, '\x7f');
    expect(b1.shouldResetBuffer, isFalse);
    committed = b1.nextCommitted;

    // 5. Enter (\n) maps to \r and resets buffer cleanly for next command
    final e1 = computeDirectInputDiff(committed, TextEditingValue(text: '$committed\n'));
    expect(e1.payload, '\r');
    expect(e1.shouldResetBuffer, isTrue);
    expect(e1.nextCommitted, kDirectInputSentinel);
  });

  test('computeDirectInputDiff streams pure-ASCII keyboard composing immediately with 0ms delay', () {
    var committed = kDirectInputSentinel;
    // Android/iOS soft keyboards wrap English words in value.composing for spell-check/autocorrect.
    // Pure-ASCII composing must stream immediately instead of stalling until Space/Enter.
    final a1 = computeDirectInputDiff(
      committed,
      TextEditingValue(text: '${committed}g', composing: TextRange(start: committed.length, end: committed.length + 1)),
    );
    expect(a1.payload, 'g');
    expect(a1.composing, '');
    expect(a1.shouldResetBuffer, isFalse);
    committed = a1.nextCommitted;

    final a2 = computeDirectInputDiff(
      committed,
      TextEditingValue(text: '${committed}it', composing: TextRange(start: kDirectInputSentinel.length, end: committed.length + 2)),
    );
    expect(a2.payload, 'it');
    expect(a2.composing, '');
    expect(a2.shouldResetBuffer, isFalse);
    committed = a2.nextCommitted;

    // Backspace inside an ASCII composing word must still emit \x7f immediately.
    final a3 = computeDirectInputDiff(
      committed,
      TextEditingValue(text: committed.substring(0, committed.length - 1), composing: TextRange(start: kDirectInputSentinel.length, end: committed.length - 1)),
    );
    expect(a3.payload, '\x7f');
    expect(a3.composing, '');
    expect(a3.shouldResetBuffer, isFalse);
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

  test('HerdrAppController.apkDownloadUrl appends ?v= cache-buster and isNewerAppVersion handles semver + build numbers matching pubspec.yaml', () {
    final c = HerdrAppController(initialDemoMode: false);
    addTearDown(c.dispose);
    c.activeProfile = const GatewayProfile(name: 'Relay', baseUrl: 'https://relay.example.com/gild-relay');
    expect(c.apkDownloadUrl, 'https://relay.example.com/gild-relay/download/gild-android.apk');
    c.latestApkVersion = 'v0.2.71';
    expect(c.apkDownloadUrl, 'https://relay.example.com/gild-relay/download/gild-android.apk?v=v0.2.71');

    // Lock kAppVersion + kAppBuildNumber to pubspec.yaml so they never drift again.
    final pubspec = File('pubspec.yaml').readAsStringSync();
    final match = RegExp(r'^version:\s*([0-9]+\.[0-9]+\.[0-9]+)\+([0-9]+)', multiLine: true).firstMatch(pubspec);
    expect(match, isNotNull);
    expect(kAppVersion, match!.group(1));
    expect(kAppBuildNumber, int.parse(match.group(2)!));

    // Semver + build comparisons + malformed rejection
    expect(isNewerAppVersion('v0.2.70', currentVersion: '0.2.71', currentBuild: 84), isFalse);
    expect(isNewerAppVersion('v0.2.71', currentVersion: '0.2.71', currentBuild: 84), isFalse);
    expect(isNewerAppVersion('v0.2.71+84', currentVersion: '0.2.71', currentBuild: 84), isFalse);
    expect(isNewerAppVersion('v0.2.71+85', currentVersion: '0.2.71', currentBuild: 84), isTrue);
    expect(isNewerAppVersion('v0.2.72+85', currentVersion: '0.2.71', currentBuild: 84), isTrue);
    expect(isNewerAppVersion('0.3.0', currentVersion: '0.2.71', currentBuild: 84), isTrue);
    expect(isNewerAppVersion('v1.bad', currentVersion: '0.2.71', currentBuild: 84), isFalse);
    expect(isNewerAppVersion('0.3.x', currentVersion: '0.2.71', currentBuild: 84), isFalse);
    expect(isNewerAppVersion('0.2.71+85+bad', currentVersion: '0.2.71', currentBuild: 84), isFalse);
    expect(isNewerAppVersion('0.2.71+0xFF', currentVersion: '0.2.71', currentBuild: 84), isFalse);
    expect(isNewerAppVersion('V0.2.72', currentVersion: '0.2.71', currentBuild: 84), isFalse);
    expect(isNewerAppVersion('9999999999999999999999.0.0', currentVersion: '0.2.71', currentBuild: 84), isFalse);
    expect(isNewerAppVersion('0.2.71+9999999999999999999999', currentVersion: '0.2.71', currentBuild: 84), isFalse);
  });

  test('computeDirectInputDiff handles emoji/non-BMP deletion, shared-surrogate replacement, mid-text composition, and composing CR/LF boundary reset', () {
    // A🚀 -> A deletes 1 character (1 DEL, NOT 2 UTF-16 code units!)
    final d1 = computeDirectInputDiff('${kDirectInputSentinel}A🚀', const TextEditingValue(text: '${kDirectInputSentinel}A'));
    expect(d1.payload, '\x7f');

    // 🚀 -> 🚁 shares UTF-16 high surrogate 0xD83D; must emit 1 DEL + complete 🚁 (never unpaired low surrogate!)
    final d2 = computeDirectInputDiff('$kDirectInputSentinel🚀', const TextEditingValue(text: '$kDirectInputSentinel🚁'));
    expect(d2.payload, '\x7f🚁');
    expect(d2.payload.runes.length, 2);

    // Mid-text composition: committed "ab" -> "a한b" (composing "한") must NOT delete "b"!
    final d3 = computeDirectInputDiff(
      '${kDirectInputSentinel}ab',
      TextEditingValue(
        text: '${kDirectInputSentinel}a한b',
        composing: TextRange(start: kDirectInputSentinel.length + 1, end: kDirectInputSentinel.length + 2),
      ),
    );
    expect(d3.payload, '');
    expect(d3.composing, '한');
    expect(d3.nextCommitted, '${kDirectInputSentinel}ab');

    // Composing update containing CR/LF MUST trigger destructive reset so executed command cannot replay!
    final d4 = computeDirectInputDiff(
      '${kDirectInputSentinel}ab',
      TextEditingValue(
        text: '${kDirectInputSentinel}ab\n한',
        composing: TextRange(start: kDirectInputSentinel.length + 3, end: kDirectInputSentinel.length + 4),
      ),
    );
    expect(d4.payload, '\r한');
    expect(d4.shouldResetBuffer, isTrue);
    expect(d4.nextCommitted, kDirectInputSentinel);
  });

  test('DirectInputBufferTracker enforces generation gating so stale pre-reset updates never replay commands or drop repeated input', () {
    // 1. S+pwd\n rotates generation -> stale S+pwd from old generation is ignored cleanly
    final t1 = DirectInputBufferTracker();
    final g0 = t1.generation;
    final r1a = t1.apply(const TextEditingValue(text: '${kDirectInputSentinel}pwd\n'), generation: g0);
    expect(r1a!.payload, 'pwd\r');
    expect(r1a.shouldResetBuffer, isTrue);
    final g1 = t1.generation;
    expect(g1, greaterThan(g0));
    expect(t1.apply(const TextEditingValue(text: '${kDirectInputSentinel}pwd'), generation: g0), isNull);

    // 2. S+pwd\r rotates generation -> stale S+pwd\rx from old gen ignored; fresh edit on new gen works!
    final r2a = t1.apply(const TextEditingValue(text: '${kDirectInputSentinel}pwd\r'), generation: g1);
    expect(r2a!.payload, 'pwd\r');
    final g2 = t1.generation;
    expect(t1.apply(const TextEditingValue(text: '${kDirectInputSentinel}pwd\rx'), generation: g1), isNull);

    // 3. Repeated S+x\n -> S+x\n across new generation emits BOTH x\r submissions!
    final r3a = t1.apply(const TextEditingValue(text: '${kDirectInputSentinel}x\n'), generation: g2);
    expect(r3a!.payload, 'x\r');
    final g3 = t1.generation;
    final r3b = t1.apply(const TextEditingValue(text: '${kDirectInputSentinel}x\n'), generation: g3);
    expect(r3b!.payload, 'x\r');

    // 4. Sentinel exhaustion rotates generation so stale 3-space buffer edits cannot corrupt new sentinel
    final t4 = DirectInputBufferTracker();
    final ga = t4.generation;
    final r4a = t4.apply(const TextEditingValue(text: '   '), generation: ga);
    expect(r4a!.payload, '\x7f' * 5);
    expect(r4a.shouldResetBuffer, isTrue);
    expect(t4.apply(const TextEditingValue(text: '   a'), generation: ga), isNull);
    final r4b = t4.apply(const TextEditingValue(text: '${kDirectInputSentinel}a'), generation: t4.generation);
    expect(r4b!.payload, 'a');
  });

  test('resolveDirectHardwareKeySequence maps Backspace, Enter, and Ctrl chords even when event.character is null', () {
    const ts = Duration(milliseconds: 10);
    expect(
      resolveDirectHardwareKeySequence(
        const KeyDownEvent(physicalKey: PhysicalKeyboardKey.backspace, logicalKey: LogicalKeyboardKey.backspace, timeStamp: ts),
        ctrlPressed: false,
        altPressed: false,
        shiftPressed: false,
      ),
      '\x7f',
    );
    expect(
      resolveDirectHardwareKeySequence(
        const KeyDownEvent(physicalKey: PhysicalKeyboardKey.enter, logicalKey: LogicalKeyboardKey.enter, timeStamp: ts),
        ctrlPressed: false,
        altPressed: false,
        shiftPressed: false,
      ),
      '\r',
    );
    expect(
      resolveDirectHardwareKeySequence(
        const KeyDownEvent(physicalKey: PhysicalKeyboardKey.keyC, logicalKey: LogicalKeyboardKey.keyC, character: null, timeStamp: ts),
        ctrlPressed: true,
        altPressed: false,
        shiftPressed: false,
      ),
      '\x03',
    );
    expect(
      resolveDirectHardwareKeySequence(
        const KeyDownEvent(physicalKey: PhysicalKeyboardKey.keyA, logicalKey: LogicalKeyboardKey.keyA, character: null, timeStamp: ts),
        ctrlPressed: true,
        altPressed: false,
        shiftPressed: false,
      ),
      '\x01',
    );
  });

  testWidgets('TerminalDirectInput auto-attaches IME, streams without per-key setEditingState, allows rapid x/Enter/x/Enter, flushes Hangul on keybar Enter, and pauses cleanly', (tester) async {
    final focus = FocusNode();
    final composing = ValueNotifier<String>('');
    final outputs = <String>[];
    final key = GlobalKey<TerminalDirectInputState>();
    addTearDown(() {
      focus.dispose();
      composing.dispose();
    });

    await tester.pumpWidget(MaterialApp(
      home: Scaffold(
        body: TerminalDirectInput(
          key: key,
          enabled: true,
          autofocus: true,
          paused: false,
          focusNode: focus,
          composingNotifier: composing,
          onOutput: outputs.add,
          child: const SizedBox.expand(),
        ),
      ),
    ));
    await tester.pump();
    expect(key.currentState!.hasInputConnection, isTrue);

    // Count TextInput.setEditingState calls after initial attach.
    final beforeTypingLogLen = tester.testTextInput.log.where((m) => m.method == 'TextInput.setEditingState').length;

    tester.testTextInput.updateEditingValue(const TextEditingValue(text: '${kDirectInputSentinel}l'));
    tester.testTextInput.updateEditingValue(const TextEditingValue(text: '${kDirectInputSentinel}ls'));
    tester.testTextInput.updateEditingValue(TextEditingValue(
      text: '${kDirectInputSentinel}ls한',
      composing: TextRange(start: kDirectInputSentinel.length + 2, end: kDirectInputSentinel.length + 3),
    ));
    expect(composing.value, '한');
    tester.testTextInput.updateEditingValue(const TextEditingValue(text: '${kDirectInputSentinel}ls한 '));
    expect(composing.value, '');
    expect(outputs.join(), 'ls한 ');

    // Zero setEditingState calls during normal typing & Korean composition!
    final afterTypingLogLen = tester.testTextInput.log.where((m) => m.method == 'TextInput.setEditingState').length;
    expect(afterTypingLogLen, beforeTypingLogLen);

    // Rapid repeated x, Enter, x, Enter -> emits x\rx\r (second x must NEVER be dropped!)
    outputs.clear();
    key.currentState!.resetBuffer();
    tester.testTextInput.updateEditingValue(const TextEditingValue(text: '${kDirectInputSentinel}x'));
    await tester.testTextInput.receiveAction(TextInputAction.send);
    tester.testTextInput.updateEditingValue(const TextEditingValue(text: '${kDirectInputSentinel}x'));
    await tester.testTextInput.receiveAction(TextInputAction.send);
    await tester.pump();
    expect(outputs.join(), 'x\rx\r');

    // Visible keybar Enter (submitEnter) flushes pending Hangul composition at exact mid-text cursor position!
    outputs.clear();
    tester.testTextInput.updateEditingValue(const TextEditingValue(text: '${kDirectInputSentinel}ab'));
    expect(outputs.join(), 'ab');
    outputs.clear();
    tester.testTextInput.updateEditingValue(TextEditingValue(
      text: '${kDirectInputSentinel}a한b',
      composing: TextRange(start: kDirectInputSentinel.length + 1, end: kDirectInputSentinel.length + 2),
    ));
    expect(composing.value, '한');
    key.currentState!.submitEnter();
    expect(outputs.join(), '\x7f한b\r');
    expect(composing.value, '');

    // Esc cancels pending composition cleanly without committing it
    outputs.clear();
    tester.testTextInput.updateEditingValue(TextEditingValue(
      text: '$kDirectInputSentinel가',
      composing: TextRange(start: kDirectInputSentinel.length, end: kDirectInputSentinel.length + 1),
    ));
    key.currentState!.cancelCompositionAndSend('\x1b');
    expect(outputs.join(), '\x1b');
    expect(composing.value, '');

    // Pausing (e.g. left drawer opened) disconnects keyboard cleanly.
    await tester.pumpWidget(MaterialApp(
      home: Scaffold(
        body: TerminalDirectInput(
          key: key,
          enabled: true,
          autofocus: true,
          paused: true,
          focusNode: focus,
          composingNotifier: composing,
          onOutput: outputs.add,
          child: const SizedBox.expand(),
        ),
      ),
    ));
    await tester.pump();
    expect(key.currentState!.hasInputConnection, isFalse);
  });

  testWidgets('Tablet left sidebar virtualizes single huge workspace (300 agents) + 300 fleet sessions and isolates ch.feed/inspector ticks', (tester) async {
    tester.view.physicalSize = const Size(1024, 768);
    tester.view.devicePixelRatio = 1.0;
    addTearDown(() {
      tester.view.resetPhysicalSize();
      tester.view.resetDevicePixelRatio();
    });

    final c = HerdrAppController(initialDemoMode: true);
    await c.init(enablePolling: false);
    addTearDown(c.dispose);
    // Single giant workspace with 300 agents (auto-expanded!) + 3 blocked sessions
    c.terminals = [
      for (var i = 0; i < 300; i++)
        TerminalSession(
          address: 'host-a/t$i',
          machine: 'host-a',
          name: 'agent-$i',
          displayName: 'Mega Agent #$i',
          workspace: 'mega-space',
          provider: 'agy',
          status: i < 3 ? 'blocked' : (i == 3 ? 'working' : 'idle'),
          isAgent: true,
        ),
    ];
    c.activeAddress = 'host-a/t0';
    c.setViewMode(ChatViewMode.terminal);

    await tester.pumpWidget(MaterialApp(
      theme: buildHerdrTheme(Brightness.dark),
      home: HerdrHomeScreen(controller: c),
    ));
    await tester.pumpAndSettle();

    // Permanent tablet left sidebar is visible alongside TerminalDirectInput (never paused,
    // does not auto-open soft keyboard on entry, attaches cleanly on explicit toggle) and virtualizes 300 children.
    final directState = tester.state<TerminalDirectInputState>(find.byType(TerminalDirectInput));
    expect(directState.hasInputConnection, isFalse);
    await tester.tap(find.byKey(const Key('terminal-direct-kbd-toggle')));
    await tester.pump();
    expect(directState.hasInputConnection, isTrue);
    expect(find.byKey(const Key('drawer-tab-spaces')), findsOneWidget);
    // Virtualized inside single expanded workspace: tail agent #299 is NOT built offscreen!
    expect(find.byKey(const Key('drawer-space-sess-host-a/t299')), findsNothing);

    // ch.feed and ch.inspector bumps MUST NOT rebuild SessionsDrawer!
    final drawerElem = tester.element(find.byType(SessionsDrawer));
    final beforeWidget = drawerElem.widget;
    c.channels.bump(c.channels.feed);
    c.channels.bump(c.channels.inspector);
    await tester.pump();
    expect(identical(drawerElem.widget, beforeWidget), isTrue);

    // ch.chrome bump DOES rebuild SessionsDrawer cleanly!
    c.channels.bump(c.channels.chrome);
    await tester.pump();
    expect(identical(drawerElem.widget, beforeWidget), isFalse);

    // Switch to Sessions tab and populate 300 fleet sessions -> ListView.builder virtualizes offscreen rows!
    await tester.tap(find.byKey(const Key('drawer-tab-sessions')));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('all-machine-sessions-tab')), findsOneWidget);
    c.fleetSessionHistory = [
      for (var i = 0; i < 300; i++)
        <String, dynamic>{
          'id': 'hist-$i',
          'provider': 'agy',
          'machine': 'host-a',
          'machineName': 'Host A',
          'spaceName': 'space-${i % 12}',
          'title': 'Historical Session #$i',
          'time': 1700000000000 - (i * 1000),
        },
    ];
    c.channels.bump(c.channels.chrome);
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('all-machine-sessions-tab')), findsOneWidget);
    expect(find.text('Historical Session #0'), findsOneWidget);
    expect(find.text('Historical Session #299'), findsNothing);
  });

  testWidgets('NativeImageMarkupEditor runs 100% in-app without WebView/redirect, draws pen/box strokes, and writes review draft', (tester) async {
    final c = HerdrAppController(initialDemoMode: true);
    await c.init(enablePolling: false);
    addTearDown(c.dispose);
    var completed = false;

    await tester.pumpWidget(MaterialApp(
      theme: buildHerdrTheme(Brightness.dark),
      home: Scaffold(
        body: NativeImageMarkupEditor(
          controller: c,
          origin: StudioOriginSnapshot.capture(c),
          path: 'sample/sample-photo.png',
          title: 'sample-photo.png',
          onCompleted: () => completed = true,
        ),
      ),
    ));
    await tester.pumpAndSettle();

    expect(find.byKey(const Key('native-image-markup-editor')), findsOneWidget);
    expect(find.byKey(const Key('markup-draw-surface')), findsOneWidget);
    expect(find.byKey(const Key('media-studio-webview-pane')), findsNothing);

    // Draw a pen stroke directly on the photo canvas without any extra mode-activation tap.
    final surface = find.byKey(const Key('markup-draw-surface'));
    final center = tester.getCenter(surface);
    await tester.dragFrom(center - const Offset(30, 10), const Offset(60, 20));
    await tester.pump();

    // Enter feedback note & save -> updates composer draft cleanly and triggers onCompleted.
    await tester.enterText(find.byKey(const Key('markup-note-input')), '여기 색감 조금만 밝게 해줘');
    await tester.pump();
    await tester.tap(find.byKey(const Key('markup-save-btn')));
    await tester.pumpAndSettle();

    expect(completed, isTrue);
    expect(c.currentDraft, contains('sample/sample-photo.png'));
    expect(c.currentDraft, contains('여기 색감 조금만 밝게 해줘'));
  });

  test('computeDirectInputDiff handles composing CR/LF boundaries, invalid/surrogate ranges, and whole-buffer sentinel replacement', () {
    const base = '${kDirectInputSentinel}ab';

    // 1. ab[X]\n -> emits X\r + reset (does not drop X)
    final d1 = computeDirectInputDiff(
      base,
      const TextEditingValue(
        text: '${kDirectInputSentinel}abX\n',
        composing: TextRange(start: kDirectInputSentinel.length + 2, end: kDirectInputSentinel.length + 3),
      ),
    );
    expect(d1.payload, 'X\r');
    expect(d1.shouldResetBuffer, isTrue);

    // 2. ab[X\n] -> emits X\r + reset (does not stall newline inside composing)
    final d2 = computeDirectInputDiff(
      base,
      const TextEditingValue(
        text: '${kDirectInputSentinel}abX\n',
        composing: TextRange(start: kDirectInputSentinel.length + 2, end: kDirectInputSentinel.length + 4),
      ),
    );
    expect(d2.payload, 'X\r');
    expect(d2.shouldResetBuffer, isTrue);

    // 3. ab\n[X] -> emits \rX + reset in order (does not drop X)
    final d3 = computeDirectInputDiff(
      base,
      const TextEditingValue(
        text: '${kDirectInputSentinel}ab\nX',
        composing: TextRange(start: kDirectInputSentinel.length + 3, end: kDirectInputSentinel.length + 4),
      ),
    );
    expect(d3.payload, '\rX');
    expect(d3.shouldResetBuffer, isTrue);

    // 4. Mid-surrogate composing range on non-BMP emoji (🚀) MUST NOT emit lone surrogate
    final emojiText = '$kDirectInputSentinel🚀';
    final d4 = computeDirectInputDiff(
      kDirectInputSentinel,
      TextEditingValue(
        text: emojiText,
        composing: TextRange(start: kDirectInputSentinel.length, end: kDirectInputSentinel.length + 1),
      ),
    );
    expect(d4.payload, '🚀');
    expect(d4.composing, '');

    // 5. Reversed composing offsets MUST NOT throw RangeError
    final d5 = computeDirectInputDiff(
      base,
      const TextEditingValue(
        text: '${kDirectInputSentinel}abc',
        composing: TextRange(start: kDirectInputSentinel.length + 3, end: kDirectInputSentinel.length + 1),
      ),
    );
    expect(d5.payload, 'c');

    // 6. Replacing entire buffer ('        ab' -> 'q') deletes only 2 user chars ('ab'), NOT 8 sentinel spaces
    final d6 = computeDirectInputDiff(base, const TextEditingValue(text: 'q'));
    expect(d6.payload, '\x7f\x7fq');
    expect(d6.shouldResetBuffer, isTrue);

    // 7. Composition-only replacement of sentinel ('        ' -> '한'[0,1)) MUST NOT emit \x7f before commitment!
    final d7 = computeDirectInputDiff(
      kDirectInputSentinel,
      const TextEditingValue(text: '한', composing: TextRange(start: 0, end: 1)),
    );
    expect(d7.payload, '');
    expect(d7.composing, '한');
    expect(d7.nextCommitted, kDirectInputSentinel);
    // Canceling composition back to sentinel emits nothing:
    final d7Cancel = computeDirectInputDiff(d7.nextCommitted, const TextEditingValue(text: kDirectInputSentinel));
    expect(d7Cancel.payload, '');
    // Committing '한' emits '한' with zero spurious \x7f and resets buffer:
    final d7Commit = computeDirectInputDiff(d7.nextCommitted, const TextEditingValue(text: '한'));
    expect(d7Commit.payload, '한');
    expect(d7Commit.shouldResetBuffer, isTrue);

    // 7b. Sentinel-preserved composing replacement ('        ab' -> '        한'[8,9)) defers \x7f until commit,
    // and canceling composition-only '한'[0,1) to empty '' emits zero synthetic \x7f!
    final tComp = DirectInputBufferTracker();
    tComp.apply(const TextEditingValue(text: '${kDirectInputSentinel}ab'));
    final repStart = tComp.apply(const TextEditingValue(
      text: '$kDirectInputSentinel한',
      composing: TextRange(start: kDirectInputSentinel.length, end: kDirectInputSentinel.length + 1),
    ));
    expect(repStart!.payload, '');
    final repCancel = tComp.apply(const TextEditingValue(text: '${kDirectInputSentinel}ab'));
    expect(repCancel!.payload, '');
    final repStart2 = tComp.apply(const TextEditingValue(
      text: '$kDirectInputSentinel한',
      composing: TextRange(start: kDirectInputSentinel.length, end: kDirectInputSentinel.length + 1),
    ));
    expect(repStart2!.payload, '');
    final repCommit = tComp.apply(const TextEditingValue(text: '$kDirectInputSentinel한'));
    expect(repCommit!.payload, '\x7f\x7f한');

    final tCancelEmpty = DirectInputBufferTracker();
    final onlyStart = tCancelEmpty.apply(const TextEditingValue(text: '한', composing: TextRange(start: 0, end: 1)));
    expect(onlyStart!.payload, '');
    final onlyCancelEmpty = tCancelEmpty.apply(const TextEditingValue(text: ''));
    expect(onlyCancelEmpty!.payload, '');
    expect(onlyCancelEmpty.shouldResetBuffer, isTrue);

    // 7c. Mid-text composing replacement (S+abc -> S+a[한]c) MUST NOT emit destructive DEL before commit,
    // and sentinel shrink/regrowth (8 -> 7 -> 8 spaces + Select-All 'q') must erase the 1 typed space (\x7fq)!
    final tMid = DirectInputBufferTracker();
    tMid.apply(const TextEditingValue(text: '${kDirectInputSentinel}abc'));
    final midComp = tMid.apply(const TextEditingValue(
      text: '${kDirectInputSentinel}a한c',
      composing: TextRange(start: kDirectInputSentinel.length + 1, end: kDirectInputSentinel.length + 2),
    ));
    expect(midComp!.payload, '');
    expect(tMid.committed, '${kDirectInputSentinel}abc');
    final midCommit = tMid.apply(const TextEditingValue(text: '${kDirectInputSentinel}a한c'));
    expect(midCommit!.payload, '\x7f\x7f한c');

    final tRegrow = DirectInputBufferTracker();
    final bs = tRegrow.apply(const TextEditingValue(text: '       ')); // 7 spaces -> 1 DEL, sentinelLen=7
    expect(bs!.payload, '\x7f');
    final sp = tRegrow.apply(const TextEditingValue(text: '        ')); // user types 1 real space -> sentinelLen stays 7!
    expect(sp!.payload, ' ');
    final repQ = tRegrow.apply(const TextEditingValue(text: 'q')); // replaces the 1 real space -> \x7fq!
    expect(repQ!.payload, '\x7fq');
    expect(repQ.shouldResetBuffer, isTrue);

    // 7d. Sentinel-spanning selections: [6, 11) + Delete -> DEL x3 (NOT 5), and [0, 11) + " q" -> DEL x3 + " q"!
    final tSelDel = DirectInputBufferTracker();
    tSelDel.apply(const TextEditingValue(
      text: '${kDirectInputSentinel}abc',
      selection: TextSelection(baseOffset: 6, extentOffset: 11),
    ));
    final selDel = tSelDel.apply(const TextEditingValue(
      text: '      ',
      selection: TextSelection.collapsed(offset: 6),
    ));
    expect(selDel!.payload, '\x7f\x7f\x7f');
    expect(selDel.shouldResetBuffer, isTrue);

    final tSelRep = DirectInputBufferTracker();
    tSelRep.apply(const TextEditingValue(
      text: '${kDirectInputSentinel}abc',
      selection: TextSelection(baseOffset: 0, extentOffset: 11),
    ));
    final selRep = tSelRep.apply(const TextEditingValue(
      text: ' q',
      selection: TextSelection.collapsed(offset: 2),
    ));
    expect(selRep!.payload, '\x7f\x7f\x7f q');
    expect(selRep.shouldResetBuffer, isTrue);

    // 7e. Selection collapse without edit ([0,11) -> collapsed on same text) is a pure no-op,
    // and sentinel-only edit ([2,4) Delete) emits ZERO DELs and ZERO synthetic spaces!
    final tCollapse = DirectInputBufferTracker();
    tCollapse.apply(const TextEditingValue(
      text: '${kDirectInputSentinel}abc',
      selection: TextSelection(baseOffset: 0, extentOffset: 11),
    ));
    final collapsed = tCollapse.apply(const TextEditingValue(
      text: '${kDirectInputSentinel}abc',
      selection: TextSelection.collapsed(offset: 11),
    ));
    expect(collapsed!.payload, '');
    expect(collapsed.shouldResetBuffer, isFalse);

    final tSentOnly = DirectInputBufferTracker();
    tSentOnly.apply(const TextEditingValue(
      text: '${kDirectInputSentinel}abc',
      selection: TextSelection(baseOffset: 2, extentOffset: 4),
    ));
    final sentDel = tSentOnly.apply(const TextEditingValue(
      text: '      abc',
      selection: TextSelection.collapsed(offset: 2),
    ));
    expect(sentDel!.payload, '');
    expect(sentDel.shouldResetBuffer, isTrue);

    // 7f. Composing over a sentinel-only selection ([2,4) -> '한' composing -> commit) MUST NOT emit synthetic sentinel spaces!
    final tSentComp = DirectInputBufferTracker();
    tSentComp.apply(const TextEditingValue(
      text: '${kDirectInputSentinel}abc',
      selection: TextSelection(baseOffset: 2, extentOffset: 4),
    ));
    final compOverSent = tSentComp.apply(const TextEditingValue(
      text: '  한    abc',
      selection: TextSelection.collapsed(offset: 3),
      composing: TextRange(start: 2, end: 3),
    ));
    expect(compOverSent!.payload, '');
    expect(compOverSent.composing, '한');
    expect(tSentComp.committed, '${kDirectInputSentinel}abc');
    final commitOverSent = tSentComp.apply(const TextEditingValue(
      text: '  한    abc',
      selection: TextSelection.collapsed(offset: 3),
    ));
    expect(commitOverSent!.payload, '\x7f\x7f\x7f한abc');
    expect(commitOverSent.shouldResetBuffer, isTrue);

    // 7g. Collapsed cursor inside synthetic sentinel (offset 2 in S+abc) composing + committing '한'
    // MUST NOT emit the remaining 6 synthetic sentinel spaces!
    final tCollapsedSent = DirectInputBufferTracker();
    tCollapsedSent.apply(const TextEditingValue(
      text: '${kDirectInputSentinel}abc',
      selection: TextSelection.collapsed(offset: 2),
    ));
    final colComp = tCollapsedSent.apply(const TextEditingValue(
      text: '  한      abc',
      selection: TextSelection.collapsed(offset: 3),
      composing: TextRange(start: 2, end: 3),
    ));
    expect(colComp!.payload, '');
    final colCommit = tCollapsedSent.apply(const TextEditingValue(
      text: '  한      abc',
      selection: TextSelection.collapsed(offset: 3),
    ));
    expect(colCommit!.payload, '\x7f\x7f\x7f한abc');
    expect(colCommit.shouldResetBuffer, isTrue);

    // 7h. Collapsed-cursor Backspace inside synthetic sentinel (offset 2 on S+" " and S+"abc")
    // MUST NOT erase real trailing characters or needlessly erase/retype "abc"!
    final tColBsSpace = DirectInputBufferTracker();
    tColBsSpace.apply(const TextEditingValue(
      text: '$kDirectInputSentinel ',
      selection: TextSelection.collapsed(offset: 2),
    ));
    final colBsSpace = tColBsSpace.apply(const TextEditingValue(
      text: kDirectInputSentinel,
      selection: TextSelection.collapsed(offset: 1),
    ));
    expect(colBsSpace!.payload, '');
    expect(colBsSpace.shouldResetBuffer, isTrue);

    final tColBsAbc = DirectInputBufferTracker();
    tColBsAbc.apply(const TextEditingValue(
      text: '${kDirectInputSentinel}abc',
      selection: TextSelection.collapsed(offset: 2),
    ));
    final colBsAbc = tColBsAbc.apply(const TextEditingValue(
      text: '       abc',
      selection: TextSelection.collapsed(offset: 1),
    ));
    expect(colBsAbc!.payload, '');
    expect(colBsAbc.shouldResetBuffer, isTrue);

    // 7i. Inclusive sentinel endpoint (offset == leadingSentinel == 8) Backspace on S+" ", S+"abc",
    // Unicode S+"🚀한", and shortened sentinel (offset 7 on 7 spaces + "abc") MUST NOT emit DEL or retype!
    // While bare sentinel S at offset 8 still emits 1 real DEL.
    final tEndSpace = DirectInputBufferTracker();
    tEndSpace.apply(const TextEditingValue(text: '$kDirectInputSentinel ', selection: TextSelection.collapsed(offset: 8)));
    final endSpace = tEndSpace.apply(const TextEditingValue(text: kDirectInputSentinel, selection: TextSelection.collapsed(offset: 7)));
    expect(endSpace!.payload, '');
    expect(endSpace.shouldResetBuffer, isTrue);

    final tEndUni = DirectInputBufferTracker();
    tEndUni.apply(const TextEditingValue(text: '$kDirectInputSentinel🚀한', selection: TextSelection.collapsed(offset: 8)));
    final endUni = tEndUni.apply(const TextEditingValue(text: '       🚀한', selection: TextSelection.collapsed(offset: 7)));
    expect(endUni!.payload, '');
    expect(endUni.shouldResetBuffer, isTrue);

    final tBareEnd = DirectInputBufferTracker();
    final bareBs = tBareEnd.apply(const TextEditingValue(text: '       ', selection: TextSelection.collapsed(offset: 7)));
    expect(bareBs!.payload, '\x7f');

    // 8. Degenerate 1D horizontal/vertical/single-point boxes are rejected; valid 2D boxes accepted
    expect(
      isDegenerateMarkupBox(MarkupStroke(tool: MarkupTool.box, color: Colors.red, strokeWidthNorm: 0.01, points: const [Offset(0.1, 0.5), Offset(0.9, 0.5)])),
      isTrue,
    );
    expect(
      isDegenerateMarkupBox(MarkupStroke(tool: MarkupTool.box, color: Colors.red, strokeWidthNorm: 0.01, points: const [Offset(0.5, 0.1), Offset(0.5, 0.9)])),
      isTrue,
    );
    expect(
      isDegenerateMarkupBox(MarkupStroke(tool: MarkupTool.box, color: Colors.red, strokeWidthNorm: 0.01, points: const [Offset(0.1, 0.1), Offset(0.4, 0.4)])),
      isFalse,
    );

    // 8b. Structured Agent AX pins + bbox formatting
    final pins = exportMarkupPins([
      MarkupStroke(tool: MarkupTool.box, color: Colors.red, strokeWidthNorm: 0.01, points: const [Offset(0.2, 0.1), Offset(0.6, 0.4)], note: '수직 중앙 정렬'),
      MarkupStroke(tool: MarkupTool.arrow, color: Colors.amber, strokeWidthNorm: 0.01, points: const [Offset(0.1, 0.7), Offset(0.3, 0.5)], note: '배지 분리'),
    ]);
    expect(pins.length, 2);
    expect(pins.first['bbox'], [0.2, 0.1, 0.4, 0.3]);
    final axDraft = formatMobileStudioDraft('', {'mode': 'image', 'source': '/tmp/ui.png', 'pins': pins, 'note': '전체 확인'});
    expect(axDraft, contains('#1 [box bbox=0.200,0.100,0.400,0.300] 수직 중앙 정렬'));
    expect(axDraft, contains('#2 [arrow bbox=0.100,0.500,0.200,0.200] 배지 분리'));

    // 9. Multi-machine identical artifact paths remain distinct & blank-machine items stay pinned (no dynamic fallback to newly switched machine)
    expect(
      artifactIdentityKey('out/screen.png', 'machine-a'),
      isNot(artifactIdentityKey('out/screen.png', 'machine-b')),
    );
    final pinCtrl = HerdrAppController(initialDemoMode: true);
    addTearDown(pinCtrl.dispose);
    pinCtrl.terminals = [
      TerminalSession(address: 'host-b/t2', machine: 'machine-b', name: 'b', workspace: 'ws', provider: 'agy', isAgent: true),
    ];
    pinCtrl.activeAddress = 'host-b/t2';
    final pinnedPath = pinCtrl.buildImageApiPath('out/local.png', '', machinePinned: true);
    expect(pinnedPath, '/api/image?path=out%2Flocal.png');
    expect(pinnedPath.contains('machine-b'), isFalse);
  });

  testWidgets('TerminalDirectInput unifies dispatch across hardware Ctrl-C, printable aux keys, and sticky modifiers', (tester) async {
    final focus = FocusNode();
    final composing = ValueNotifier<String>('');
    final emitted = <String>[];
    var ctrlArmed = false;
    final key = GlobalKey<TerminalDirectInputState>();
    addTearDown(() {
      focus.dispose();
      composing.dispose();
    });

    await tester.pumpWidget(MaterialApp(
      home: Scaffold(
        body: TerminalDirectInput(
          key: key,
          enabled: true,
          autofocus: true,
          focusNode: focus,
          composingNotifier: composing,
          consumeStickyModifiers: (raw) {
            final out = applyStickyModifiers(raw, ctrl: ctrlArmed, alt: false);
            ctrlArmed = false;
            return out;
          },
          onOutput: emitted.add,
          child: const SizedBox.expand(),
        ),
      ),
    ));
    await tester.pumpAndSettle();

    // Pending Hangul composition '한' + keybar printable '/' + Enter -> emits '한/' then '\r' in order!
    tester.testTextInput.updateEditingValue(const TextEditingValue(
      text: '$kDirectInputSentinel한',
      selection: TextSelection.collapsed(offset: kDirectInputSentinel.length + 1),
      composing: TextRange(start: kDirectInputSentinel.length, end: kDirectInputSentinel.length + 1),
    ));
    await tester.pump();
    expect(composing.value, '한');

    key.currentState!.dispatchSequence('/');
    key.currentState!.dispatchSequence('\r');
    expect(emitted.join(), '한/\r');
    emitted.clear();

    // Pending composition '가' + Ctrl-C (\x03) cancels composition identically for hardware & keybar!
    tester.testTextInput.updateEditingValue(const TextEditingValue(
      text: '$kDirectInputSentinel가',
      selection: TextSelection.collapsed(offset: kDirectInputSentinel.length + 1),
      composing: TextRange(start: kDirectInputSentinel.length, end: kDirectInputSentinel.length + 1),
    ));
    await tester.pump();
    key.currentState!.dispatchSequence('\x03');
    expect(emitted, ['\x03']);
    expect(composing.value, '');
    emitted.clear();

    // Sticky Ctrl armed + soft keyboard 'c' emits \x03 and rotates buffer cleanly
    ctrlArmed = true;
    final genBefore = key.currentState!.inputGeneration;
    tester.testTextInput.updateEditingValue(const TextEditingValue(
      text: '${kDirectInputSentinel}c',
      selection: TextSelection.collapsed(offset: kDirectInputSentinel.length + 1),
    ));
    await tester.pump();
    expect(emitted, ['\x03']);
    expect(key.currentState!.inputGeneration, greaterThan(genBefore));
  });

  testWidgets('Disconnected embedded terminal with overrideAddress dispatches keys to overrideAddress, never activeAddress', (tester) async {
    final c = HerdrAppController(initialDemoMode: true);
    await c.init(enablePolling: false);
    addTearDown(c.dispose);
    c.terminals = [
      TerminalSession(address: 'host-a/t1', machine: 'host-a', name: 'chat-a', workspace: 'ws', provider: 'agy', isAgent: true),
      TerminalSession(address: 'host-a/t2', machine: 'host-a', name: 'term-b', workspace: 'ws', provider: 'codex', isAgent: true),
    ];
    c.activeAddress = 'host-a/t1';

    final dispatched = <(String, List<String>)>[];
    final transport = _SpyKeyTransport(dispatched);
    final spyController = HerdrAppController(initialDemoMode: true, demoTransport: transport);
    await spyController.init(enablePolling: false);
    addTearDown(spyController.dispose);
    spyController.terminals = c.terminals;
    spyController.activeAddress = 'host-a/t1';

    await tester.pumpWidget(MaterialApp(
      theme: buildHerdrTheme(Brightness.dark),
      home: Scaffold(
        body: NativeTerminalView(
          controller: spyController,
          embedded: true,
          overrideAddress: 'host-a/t2',
        ),
      ),
    ));
    await tester.pumpAndSettle();

    await tester.tap(find.byKey(const Key('terminal-send-enter')));
    await tester.pumpAndSettle();

    expect(dispatched, isNotEmpty);
    expect(dispatched.every((e) => e.$1 == 'host-a/t2'), isTrue);
    expect(dispatched.any((e) => e.$1 == 'host-a/t1'), isFalse);
  });
}

class _SpyKeyTransport extends DemoHerdrTransport {
  _SpyKeyTransport(this.calls);
  final List<(String, List<String>)> calls;

  @override
  Future<Map<String, dynamic>> postJson(GatewayProfile profile, String path, Map<String, dynamic> body) async {
    if (path == '/api/keys') {
      final addr = '${body['address'] ?? ''}';
      final keys = (body['keys'] as List? ?? const []).map((e) => '$e').toList();
      calls.add((addr, keys));
    }
    return super.postJson(profile, path, body);
  }
}
