import 'dart:async';
import 'dart:io';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:herdr_chat_mobile/main.dart';
import 'package:herdr_chat_mobile/src/api_client.dart';
import 'package:herdr_chat_mobile/src/app_controller.dart';
import 'package:herdr_chat_mobile/src/github_auth_client.dart';
import 'package:herdr_chat_mobile/src/inbox_model.dart';
import 'package:herdr_chat_mobile/src/models.dart';
import 'package:herdr_chat_mobile/src/state_diff.dart';
import 'package:herdr_chat_mobile/src/theme.dart';
import 'package:herdr_chat_mobile/src/widgets/artifact_preview_sheet.dart';
import 'package:herdr_chat_mobile/src/widgets/github_auth_sheet.dart';
import 'package:herdr_chat_mobile/src/widgets/mobile_nav_chrome.dart';

void main() {
  setUp(() {
    SharedPreferences.setMockInitialValues(<String, Object>{});
  });

  test('splitDeviceCodeTiles, machineMonogram, and groupPriorityThreads structure Amp-style inbox', () {
    expect(splitDeviceCodeTiles('ABCD-5678'), ('ABCD', '5678'));
    expect(splitDeviceCodeTiles('G7K49M2P'), ('G7K4', '9M2P'));
    expect(machineMonogram(const MachineInfo(name: 'macbook', label: 'macbook', status: 'ready')), 'MAC');
    expect(machineMonogram(const MachineInfo(name: 'omarchy', label: 'omarchy', status: 'ready')), 'LIN');
    expect(machineMonogram(const MachineInfo(name: 'windows', label: 'windows', status: 'ready')), 'WIN');

    final groups = groupPriorityThreads(
      rootSessions: const [
        TerminalSession(address: 't1', name: 'AGY', workspace: 'app', provider: 'agy', status: 'working', isAgent: true),
        TerminalSession(address: 'workstation-a/t5', name: 'OmO', workspace: 'core', provider: 'omo', status: 'blocked', isAgent: true),
        TerminalSession(address: 't2', name: 'Sub', workspace: 'app', provider: 'codex', status: 'blocked', isAgent: true, isSubAgent: true),
      ],
      doriInfo: const DoriInfo(address: 'dori://local', label: 'Direct Bot'),
    );
    expect(groups.needsYou.map((s) => s.address).toList(), ['workstation-a/t5']);
    expect(groups.working.map((s) => s.address).toList(), ['t1']);
    expect(groups.recent.map((s) => s.address).toList(), ['dori://local']);
  });

  testWidgets('Phone layout exposes 5-tab bottom dock (Direct/Sessions/Chat/Tools/Settings) and top Chat|Terminal toggle', (tester) async {
    tester.view.physicalSize = const Size(430, 932);
    tester.view.devicePixelRatio = 1.0;
    addTearDown(tester.view.resetPhysicalSize);

    final ctrl = HerdrAppController(initialDemoMode: true);
    await ctrl.init(enablePolling: false);
    addTearDown(ctrl.dispose);

    await tester.pumpWidget(HerdrChatMobileApp(controller: ctrl));
    await tester.pumpAndSettle();

    expect(find.byKey(const Key('mobile-bottom-nav')), findsOneWidget);
    expect(find.byKey(const Key('mobile-nav-direct')), findsOneWidget);
    expect(find.byKey(const Key('mobile-nav-settings')), findsOneWidget);
    expect(find.byKey(const Key('topbar-chat-term-toggle')), findsOneWidget);
    expect(find.byKey(const Key('session-actions-more-btn')), findsOneWidget);

    // Switch to Terminal via TOP AppBar toggle -> full-bleed Ovis PTY + KeyBar, no Chat Composer
    await tester.tap(find.byKey(const Key('topbar-mode-term')));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('native-terminal-screen')), findsOneWidget);
    expect(find.byKey(const Key('ovis-terminal-keybar')), findsOneWidget);
    expect(find.byKey(const Key('chat-composer-input')), findsNothing);

    // Switch back to Chat via TOP AppBar toggle
    await tester.tap(find.byKey(const Key('topbar-mode-chat')));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('chat-composer-input')), findsOneWidget);

    // Tap bottom Direct tab -> opens direct bot chat directly
    await tester.tap(find.byKey(const Key('mobile-nav-direct')));
    await tester.pumpAndSettle();
    expect(ctrl.activeSession?.isDori, isTrue);

    // Tap bottom Settings tab -> opens dedicated theme & global settings view
    await tester.tap(find.byKey(const Key('mobile-nav-settings')));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('mobile-settings-view')), findsOneWidget);
    await tester.tap(find.byKey(const Key('settings-theme-light')));
    await tester.pumpAndSettle();
    expect(ctrl.themeMode, ThemeMode.light);

    // Switch to Inbox (Sessions) tab -> renders Inline GitHub Card + priority sections + Topbar GitHub Pill
    // Direct Bot is excluded from Phone session list because it already has its own bottom-dock tab.
    await tester.tap(find.byKey(const Key('mobile-nav-inbox')));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('mobile-thread-inbox')), findsOneWidget);
    expect(find.byKey(const ValueKey('inbox-thread-dori://local')), findsNothing);
    expect(find.textContaining('다이렉트 · 최근'), findsNothing);
    expect(find.byKey(const Key('inline-github-handoff-card')), findsOneWidget);
    expect(find.byKey(const Key('topbar-github-pill')), findsOneWidget);
    expect(find.textContaining('응답 필요'), findsOneWidget);

    // Tapping a thread jumps straight back into the Chat tab
    await tester.tap(find.byKey(const ValueKey('inbox-thread-workstation-a/t5')));
    await tester.pumpAndSettle();
    expect(ctrl.activeAddress, 'workstation-a/t5');
    expect(find.byKey(const Key('needs-answer-card')), findsOneWidget);

    // Tapping Tools tab opens inline inspector with unified Git (Diff merged) and collapsible cards
    await tester.tap(find.byKey(const Key('mobile-nav-changes')));
    await tester.pumpAndSettle();
    expect(find.textContaining('SWARM × DAG'), findsOneWidget);
    expect(find.byKey(const Key('unified-bottom-statusbar')), findsNothing);

    // Tapping header opens Agent-Native Connection Hub
    await tester.tap(find.byKey(const Key('mobile-nav-inbox')));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('topbar-github-pill')));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('gateway-github-login-btn')), findsOneWidget);
    expect(find.byKey(const Key('toggle-manual-relay-btn')), findsOneWidget);
  });

  testWidgets('Separated gesture zones: body drag never switches tabs while top bar swipe and bottom dock scrub navigate cleanly', (tester) async {
    expect(resolveMobileTabAtDragOffset(localDx: 10, dockWidth: 400, hasDirect: true), MobileShellTab.direct);
    expect(resolveMobileTabAtDragOffset(localDx: 10, dockWidth: 400, hasDirect: false), MobileShellTab.inbox);
    expect(resolveMobileTabAtDragOffset(localDx: 380, dockWidth: 400, hasDirect: true), MobileShellTab.settings);
    expect(resolveAdjacentMobileTab(MobileShellTab.inbox, 1, hasDirect: true), MobileShellTab.thread);
    expect(resolveAdjacentMobileTab(MobileShellTab.inbox, -1, hasDirect: true), MobileShellTab.direct);
    expect(resolveAdjacentMobileTab(MobileShellTab.inbox, -1, hasDirect: false), isNull);

    tester.view.physicalSize = const Size(430, 932);
    tester.view.devicePixelRatio = 1.0;
    addTearDown(tester.view.resetPhysicalSize);

    final ctrl = HerdrAppController(initialDemoMode: true);
    await ctrl.init(enablePolling: false);
    addTearDown(ctrl.dispose);

    await tester.pumpWidget(HerdrChatMobileApp(controller: ctrl));
    await tester.pumpAndSettle();

    // Dragging horizontally on chat content body MUST NOT accidentally switch tabs
    final bodyRect = tester.getRect(find.byKey(const Key('mobile-nav-swipe-body')));
    await tester.dragFrom(Offset(bodyRect.right - 40, bodyRect.center.dy), const Offset(-220, 0));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('chat-composer-input')), findsOneWidget);

    // Swipe left on Top AppBar zone: Chat (thread) -> Tools (changes) -> Settings
    final topRect = tester.getRect(find.byKey(const Key('mobile-topbar-swipe-zone')));
    await tester.dragFrom(Offset(topRect.right - 50, topRect.center.dy), const Offset(-140, 0));
    await tester.pumpAndSettle();
    expect(find.textContaining('SWARM × DAG'), findsOneWidget);

    await tester.dragFrom(Offset(topRect.right - 50, topRect.center.dy), const Offset(-140, 0));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('mobile-settings-view')), findsOneWidget);

    // Swipe right on Top AppBar zone: Settings -> Tools -> Chat -> Sessions -> Direct
    await tester.dragFrom(Offset(topRect.left + 50, topRect.center.dy), const Offset(140, 0));
    await tester.pumpAndSettle();
    expect(find.textContaining('SWARM × DAG'), findsOneWidget);

    await tester.dragFrom(Offset(topRect.left + 50, topRect.center.dy), const Offset(140, 0));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('chat-composer-input')), findsOneWidget);

    await tester.dragFrom(Offset(topRect.left + 50, topRect.center.dy), const Offset(140, 0));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('mobile-thread-inbox')), findsOneWidget);

    await tester.dragFrom(Offset(topRect.left + 50, topRect.center.dy), const Offset(140, 0));
    await tester.pumpAndSettle();
    expect(ctrl.activeSession?.isDori, isTrue);

    // Drag thumb across bottom nav dock from left (Direct) to far right (Settings)
    final dockRect = tester.getRect(find.byKey(const Key('mobile-bottom-nav')));
    final drag = await tester.startGesture(Offset(dockRect.left + 20, dockRect.center.dy));
    await drag.moveTo(Offset(dockRect.right - 20, dockRect.center.dy));
    await tester.pump();
    await drag.up();
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('mobile-settings-view')), findsOneWidget);

    // Drag thumb back to Sessions slot (2nd of 5)
    final drag2 = await tester.startGesture(Offset(dockRect.right - 20, dockRect.center.dy));
    await drag2.moveTo(Offset(dockRect.left + dockRect.width * 0.30, dockRect.center.dy));
    await tester.pump();
    await drag2.up();
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('mobile-thread-inbox')), findsOneWidget);
  });

  testWidgets('Session focus switching supports horizontal pill strip, counter flick, and vertical AppBar/strip swipe', (tester) async {
    tester.view.physicalSize = const Size(430, 932);
    tester.view.devicePixelRatio = 1.0;
    addTearDown(tester.view.resetPhysicalSize);

    final ctrl = HerdrAppController(initialDemoMode: true);
    await ctrl.init(enablePolling: false);
    addTearDown(ctrl.dispose);

    final ordered = resolveSwitchableSessions(rootSessions: ctrl.rootSessions);
    expect(ordered.length, greaterThanOrEqualTo(2));
    expect(resolveAdjacentSession(ordered, ordered.first.address, 1)?.address, ordered[1].address);
    expect(resolveAdjacentSession(ordered, ordered.first.address, -1, wrap: false), isNull);
    expect(resolveAdjacentSession(ordered, ordered.first.address, -1, wrap: true)?.address, ordered.last.address);

    await tester.pumpWidget(HerdrChatMobileApp(controller: ctrl));
    await tester.pumpAndSettle();

    expect(find.byKey(const Key('mobile-session-focus-strip')), findsOneWidget);
    final initialAddr = ctrl.activeAddress;

    // 1. Vertical swipe DOWN on session focus strip -> steps to next (lower) session
    final stripRect = tester.getRect(find.byKey(const Key('mobile-session-focus-strip')));
    await tester.dragFrom(stripRect.center, const Offset(0, 64));
    await tester.pumpAndSettle();
    expect(ctrl.activeAddress, isNot(initialAddr));
    final secondAddr = ctrl.activeAddress;

    // 2. Vertical swipe UP on Top AppBar -> steps back to previous (upper) session
    final topRect = tester.getRect(find.byKey(const Key('mobile-topbar-swipe-zone')));
    await tester.dragFrom(topRect.center, const Offset(0, -64));
    await tester.pumpAndSettle();
    expect(ctrl.activeAddress, initialAddr);

    // 3. Horizontal flick LEFT on session counter pill -> steps to next session
    final cntRect = tester.getRect(find.byKey(const Key('session-focus-counter')));
    await tester.dragFrom(cntRect.center, const Offset(-48, 0));
    await tester.pumpAndSettle();
    expect(ctrl.activeAddress, secondAddr);

    // 4. Tap initial session pill directly on horizontal focus strip -> switches back
    await tester.tap(find.byKey(ValueKey('session-focus-pill-$initialAddr')));
    await tester.pumpAndSettle();
    expect(ctrl.activeAddress, initialAddr);

    // 5. Vertical swipe DOWN on bottom dock (thumb zone) -> steps to next (lower) session
    final dockRect = tester.getRect(find.byKey(const Key('mobile-bottom-nav')));
    await tester.dragFrom(dockRect.center, const Offset(0, 64));
    await tester.pumpAndSettle();
    expect(ctrl.activeAddress, secondAddr);

    // 6. On Sessions tab, focus scrubber gestures step focus & Pin button / swipe right toggles Pin/Unpin, swipe left opens
    await tester.tap(find.byKey(const Key('mobile-nav-inbox')));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('inbox-focus-scrubber')), findsOneWidget);
    final scrubRect = tester.getRect(find.byKey(const Key('inbox-focus-scrubber')));
    final beforeScrub = ctrl.activeAddress;
    await tester.dragFrom(scrubRect.center, const Offset(0, 44));
    await tester.pumpAndSettle();
    expect(ctrl.activeAddress, isNot(beforeScrub));

    // Toggle pin on initialAddr via 1-tap pin button and via swipe-right
    final targetSession = ctrl.rootSessions.firstWhere((s) => s.address == initialAddr);
    final wasPinned = targetSession.isPinned;
    await tester.tap(find.byKey(ValueKey('inbox-pin-$initialAddr')));
    await tester.pumpAndSettle();
    expect(ctrl.rootSessions.firstWhere((s) => s.address == initialAddr).isPinned, !wasPinned);
    final rowRect = tester.getRect(find.byKey(ValueKey('inbox-thread-$initialAddr')));
    await tester.dragFrom(rowRect.center, const Offset(90, 0));
    await tester.pumpAndSettle();
    expect(ctrl.rootSessions.firstWhere((s) => s.address == initialAddr).isPinned, wasPinned);

    // Swipe LEFT on card opens that session directly in Chat
    final rowRect2 = tester.getRect(find.byKey(ValueKey('inbox-thread-$initialAddr')));
    await tester.dragFrom(rowRect2.center, const Offset(-90, 0));
    await tester.pumpAndSettle();
    expect(ctrl.activeAddress, initialAddr);
    expect(find.byKey(const Key('chat-composer-input')), findsOneWidget);
  });

  testWidgets('Artifact preview sheet and image dialog navigate prev/next across session artifacts', (tester) async {
    tester.view.physicalSize = const Size(430, 932);
    tester.view.devicePixelRatio = 1.0;
    addTearDown(tester.view.resetPhysicalSize);

    final ctrl = HerdrAppController(initialDemoMode: true);
    await ctrl.init(enablePolling: false);
    ctrl.inspector = NativeInspectorState(
      provider: 'agy',
      model: 'Gemini',
      artifacts: const [
        {'name': 'plan.md', 'path': '/tmp/plan.md', 'kind': 'markdown', 'mtime': 300},
        {'name': 'shot_a.png', 'path': '/tmp/shot_a.png', 'kind': 'image', 'mtime': 200},
        {'name': 'shot_b.png', 'path': '/tmp/shot_b.png', 'kind': 'image', 'mtime': 100},
      ],
    );
    addTearDown(ctrl.dispose);

    await tester.pumpWidget(MaterialApp(
      home: Builder(
        builder: (ctx) => Scaffold(
          body: Column(
            children: [
              ElevatedButton(
                onPressed: () => showArtifactPreviewSheet(ctx, ctrl, HerdrPalette.of(ctx), 'plan.md', '/tmp/plan.md', null),
                child: const Text('open-art-sheet'),
              ),
              ElevatedButton(
                onPressed: () => showImagePreviewDialog(ctx, ctrl, path: '/tmp/shot_a.png', title: 'shot_a.png'),
                child: const Text('open-img-dlg'),
              ),
            ],
          ),
        ),
      ),
    ));

    // Sheet prev/next across mixed docs + images
    await tester.tap(find.text('open-art-sheet'));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('artifact-sheet-counter')), findsOneWidget);
    expect(find.text('1/3'), findsOneWidget);
    await tester.tap(find.byKey(const Key('artifact-sheet-next-btn')));
    await tester.pumpAndSettle();
    expect(find.text('2/3'), findsOneWidget);
    expect(find.text('shot_a.png'), findsWidgets);
    await tester.tap(find.byKey(const Key('artifact-sheet-prev-btn')));
    await tester.pumpAndSettle();
    expect(find.text('1/3'), findsOneWidget);
    Navigator.of(tester.element(find.byKey(const Key('artifact-sheet-header')))).pop();
    await tester.pumpAndSettle();

    // Image dialog prev/next across images
    await tester.tap(find.text('open-img-dlg'));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('img-viewer-counter')), findsOneWidget);
    expect(find.text('1/2'), findsOneWidget);
    await tester.tap(find.byKey(const Key('img-viewer-next-btn')));
    await tester.pumpAndSettle();
    expect(find.text('2/2'), findsOneWidget);
    expect(find.text('shot_b.png'), findsWidgets);
  });

  testWidgets('Pad layout (1024x768) renders Amp 2-Pane Split with Machine Rail and Thread Inbox', (tester) async {
    tester.view.physicalSize = const Size(1024, 768);
    tester.view.devicePixelRatio = 1.0;
    addTearDown(tester.view.resetPhysicalSize);

    final ctrl = HerdrAppController(initialDemoMode: true);
    await ctrl.init(enablePolling: false);
    addTearDown(ctrl.dispose);

    await tester.pumpWidget(HerdrChatMobileApp(controller: ctrl));
    await tester.pumpAndSettle();

    expect(find.byKey(const Key('pad-machine-rail')), findsOneWidget);
    expect(find.byKey(const Key('pad-thread-inbox')), findsOneWidget);
    expect(find.byKey(const Key('mobile-bottom-nav')), findsNothing);
    expect(find.byKey(const Key('inline-github-handoff-card')), findsOneWidget);

    // Filter Pad Inbox by remote machine via Machine Rail
    await tester.tap(find.byKey(const ValueKey('pad-rail-workstation-a')));
    await tester.pumpAndSettle();
    expect(find.byKey(const ValueKey('inbox-thread-workstation-a/t5')), findsOneWidget);
    expect(find.byKey(const ValueKey('inbox-thread-t1')), findsNothing);
  });

  testWidgets('GitHub Device Flow survives transient SocketException (Android background abort) and authorizes on retry', (tester) async {
    final mock = _FlakySocketAuthTransport();
    final ctrl = HerdrAppController(liveTransport: mock, initialDemoMode: true);
    await ctrl.init(enablePolling: false);
    addTearDown(ctrl.dispose);

    final authClient = GithubAuthClient(mock, urlOpener: (_) async => true);
    await tester.pumpWidget(MaterialApp(
      home: Builder(
        builder: (ctx) => Scaffold(
          body: ElevatedButton(
            onPressed: () => showGithubAuthSheet(ctx, ctrl, profile: const GatewayProfile(name: 'Relay', baseUrl: 'https://relay.example.test/sub'), client: authClient),
            child: const Text('open-flaky'),
          ),
        ),
      ),
    ));

    await tester.tap(find.text('open-flaky'));
    await tester.pumpAndSettle();
    expect(find.text('ABCD-5678'), findsOneWidget);

    // First poll hits Android errno=103 SocketException -> MUST keep code alive and show reconnecting pill!
    await tester.tap(find.text('지금 확인'));
    await tester.pumpAndSettle();
    expect(find.text('ABCD-5678'), findsOneWidget);
    expect(find.text('네트워크 재연결 중'), findsOneWidget);

    // Second poll succeeds -> closes sheet and switches to live mode!
    await tester.tap(find.text('지금 확인'));
    await tester.pumpAndSettle();
    expect(ctrl.demoMode, isFalse);
    expect(ctrl.activeProfile.token, 'hcm_recovered_tok');
  });

  test('chatFeedSignature detects same-turn work/media/artifact updates and controller updates live status + reconnects SSE', () async {
    final sigA = chatFeedSignature(
      turns: const [ChatTurn(role: 'assistant', text: 'working', work: [WorkItem(name: 'read', summary: 'a.dart', category: 'tool')])],
      rawScreen: '',
      pendingPrompt: null,
      doriThreads: const [],
      inspector: null,
    );
    final sigB = chatFeedSignature(
      turns: const [ChatTurn(role: 'assistant', text: 'working', work: [WorkItem(name: 'read', summary: 'b.dart', category: 'tool')])],
      rawScreen: '',
      pendingPrompt: null,
      doriThreads: const [],
      inspector: null,
    );
    final sigC = chatFeedSignature(
      turns: const [ChatTurn(role: 'assistant', text: 'working', work: [WorkItem(name: 'read', summary: 'b.dart', category: 'tool')], media: [{'path': '/tmp/x.png'}])],
      rawScreen: '',
      pendingPrompt: null,
      doriThreads: const [],
      inspector: null,
    );
    expect(sigA, isNot(sigB));
    expect(sigB, isNot(sigC));

    final transport = _LiveUpdateTransport();
    final ctrl = HerdrAppController(liveTransport: transport, initialDemoMode: false);
    addTearDown(ctrl.dispose);
    await ctrl.init(enablePolling: true);
    expect(ctrl.activeSession?.status, 'working');

    // Simulate chat poll returning updated status='idle' and updated turn text without SSE state push
    transport.chatStatus = 'idle';
    transport.chatReplyText = 'done streaming reply';
    await ctrl.refreshActiveChat(force: true);
    expect(ctrl.activeSession?.status, 'idle');
    expect(ctrl.turns.last.text, 'done streaming reply');

    // Verify SSE auto-reconnects after stream closes (onDone)
    final initialSubCount = transport.sseSubCount;
    await transport.closeActiveSse();
    await Future<void>.delayed(const Duration(milliseconds: 2200));
    expect(transport.sseSubCount, greaterThan(initialSubCount));
  });
}

class _LiveUpdateTransport extends DemoHerdrTransport {
  String chatStatus = 'working';
  String chatReplyText = 'initial streaming';
  int sseSubCount = 0;
  StreamController<Map<String, dynamic>>? _sseCtrl;

  Future<void> closeActiveSse() async {
    final c = _sseCtrl;
    _sseCtrl = null;
    if (c != null && !c.isClosed) await c.close();
  }

  @override
  Stream<Map<String, dynamic>> subscribeEvents(GatewayProfile profile, {String deviceId = ''}) {
    sseSubCount += 1;
    _sseCtrl = StreamController<Map<String, dynamic>>();
    return _sseCtrl!.stream;
  }

  @override
  Future<Map<String, dynamic>> getJson(GatewayProfile profile, String pathWithQuery) async {
    final base = await super.getJson(profile, pathWithQuery);
    if (pathWithQuery.startsWith('/api/chat')) {
      final term = Map<String, dynamic>.from((base['terminal'] as Map?) ?? const {});
      term['status'] = chatStatus;
      return {
        ...base,
        'terminal': term,
        'turns': [
          {'role': 'user', 'text': 'hello'},
          {'role': 'assistant', 'text': chatReplyText},
        ],
      };
    }
    return base;
  }
}

class _FlakySocketAuthTransport extends DemoHerdrTransport {
  int pollCount = 0;

  @override
  Future<Map<String, dynamic>> getJson(GatewayProfile profile, String pathWithQuery) async {
    if (pathWithQuery == '/api/health') {
      return {'ok': true, 'version': '0.0.3', 'authRequired': true, 'authorized': profile.token == 'hcm_recovered_tok', 'githubAuthEnabled': true};
    }
    return super.getJson(profile, pathWithQuery);
  }

  @override
  Future<Map<String, dynamic>> postJson(GatewayProfile profile, String path, Map<String, dynamic> body) async {
    if (path == '/api/auth/github/start') {
      return {'ok': true, 'flowId': 'f1', 'verifier': 'v1', 'userCode': 'ABCD-5678', 'verificationUri': 'https://github.com/login/device', 'interval': 60};
    }
    if (path == '/api/auth/github/poll') {
      pollCount += 1;
      if (pollCount == 1) {
        throw const SocketException('Software caused connection abort', osError: OSError('Software caused connection abort', 103));
      }
      return {'ok': true, 'status': 'authorized', 'token': 'hcm_recovered_tok', 'login': 'owner-dev', 'deviceId': 'dev_2'};
    }
    return super.postJson(profile, path, body);
  }
}
