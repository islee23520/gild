import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:herdr_chat_mobile/main.dart';
import 'package:herdr_chat_mobile/src/api_client.dart';
import 'package:herdr_chat_mobile/src/app_controller.dart';
import 'package:herdr_chat_mobile/src/composer_tokens.dart';
import 'package:herdr_chat_mobile/src/git_lanes.dart';
import 'package:herdr_chat_mobile/src/github_auth_client.dart';
import 'package:herdr_chat_mobile/src/models.dart';
import 'package:herdr_chat_mobile/src/widgets/dag_inspector_tab.dart';
import 'package:herdr_chat_mobile/src/widgets/git_graph_painter.dart';
import 'package:herdr_chat_mobile/src/widgets/github_auth_sheet.dart';
import 'package:herdr_chat_mobile/src/widgets/markdown_view.dart';

void main() {
  setUp(() {
    SharedPreferences.setMockInitialValues(<String, Object>{});
  });

  test('matchComposerToken and spliceComposerToken support mid-sentence and mid-cursor / and @ tokens', () {
    final sl = matchComposerToken('이거 /pl 확인해줘', '/', 6);
    expect(sl, isNotNull);
    expect(sl!.query, 'pl');
    expect(spliceComposerToken('이거 /pl 확인해줘', 'plan', '/', 6), (text: '이거 /plan 확인해줘', cursor: 9));
    expect(matchComposerToken('open src/app.js', '/'), isNull);
    expect(matchComposerToken('이거/ulw', '/')?.query, 'ulw');

    final at = matchComposerToken('이파일@src/app 확인', '@', 11);
    expect(at?.query, 'src/app');
    expect(spliceComposerToken('이파일@src/app 확인', 'src/app.dart', '@', 11), (text: '이파일@src/app.dart 확인', cursor: 17));
    expect(matchComposerToken('user@example.com', '@'), isNull);
  });

  test('parseMarkdownBlocks parses headings, code fences, GFM tables, and bullet lists with LRU memoization', () {
    const sample = '### Title\n\n```dart\nfinal x = 1;\n```\n\n| Col A | Col B |\n| --- | --- |\n| 1 | 2 |\n\n- item one\n- item two\n';
    final blocks = parseMarkdownBlocks(sample);
    final cached = parseMarkdownBlocks(sample);
    expect(identical(blocks, cached), isTrue);
    expect(blocks.length, 4);
    expect(blocks[0], isA<MdHeading>());
    expect(blocks[1], isA<MdCode>());
    expect(blocks[2], isA<MdTable>());
    expect(blocks[3], isA<MdList>());
  });

  test('layoutGitLanesCached returns identical layout instance when commit list reference and dirty count match', () {
    final commits = [
      {'hash': 'a100001', 'fullHash': 'a100001000000001', 'parents': const <String>[], 'head': true, 'subject': 'root'},
    ];
    final l1 = layoutGitLanesCached(commits, 1, 'a100001000000001');
    final l2 = layoutGitLanesCached(commits, 1, 'a100001000000001');
    final l3 = layoutGitLanesCached(commits, 2, 'a100001000000001');
    expect(identical(l1, l2), isTrue);
    expect(identical(l1, l3), isFalse);
  });

  test('layoutGitLanes routes feature branch fork + merge commit onto non-overlapping lanes with dashed Uncommitted row', () {
    final commits = withUncommittedRow([
      {
        'hash': 'm100001', 'fullHash': 'm100001000000001',
        'parents': ['a100002000000002', 'b100003000000003'],
        'head': true,
        'refItems': [
          {'kind': 'branch', 'name': 'main', 'head': true},
          {'kind': 'remote', 'name': 'origin/main', 'head': false},
        ],
        'subject': 'Merge feat into main',
      },
      {'hash': 'b100003', 'fullHash': 'b100003000000003', 'parents': ['r100004000000004'], 'subject': 'Feature commit'},
      {'hash': 'a100002', 'fullHash': 'a100002000000002', 'parents': ['r100004000000004'], 'subject': 'Mainline commit'},
      {'hash': 'r100004', 'fullHash': 'r100004000000004', 'parents': const <String>[], 'subject': 'Base commit'},
    ], 3, 'm100001000000001');

    final layout = layoutGitLanes(commits);
    expect(layout.rows.length, 5);
    expect(layout.width, 2);

    // Row 0: Uncommitted changes (3) on lane 0 with dashed segment
    expect(layout.rows[0].uncommitted, isTrue);
    expect(layout.rows[0].commit['subject'], 'Uncommitted changes (3)');
    expect(layout.rows[0].segments.any((s) => s.dashed), isTrue);

    // Row 1 (merge) on lane 0 forks second parent onto lane 1; feature & mainline sit on distinct lanes!
    expect(layout.rows[1].lane, 0);
    expect(layout.rows[1].segments.any((s) => s.fromLane == 0 && s.toLane == 1), isTrue);
    expect(layout.rows[2].lane, isNot(equals(layout.rows[3].lane)));

    // Combined branch + tracking remote pill
    final labels = buildCommitLabels(layout.rows[1].commit);
    expect(labels.length, 1);
    expect(labels.first.parts.map((p) => p.text).toList(), ['main', 'origin']);
  });

  test('HerdrAppController excludes live child sub-lanes from root navigation and isolates drafts', () async {
    final ctrl = HerdrAppController(initialDemoMode: true);
    await ctrl.init(enablePolling: false);

    final navAddrs = ctrl.navigableRootAgents.map((s) => s.address).toList();
    expect(navAddrs, containsAll(<String>['dori://local', 't1', 'workstation-a/t5']));
    expect(navAddrs, isNot(contains('t2')));

    await ctrl.selectSession('t1');
    ctrl.updateDraft('draft for t1');
    await ctrl.selectSession('workstation-a/t5');
    expect(ctrl.currentDraft, '');
    ctrl.updateDraft('draft for t5');
    await ctrl.selectSession('t1');
    expect(ctrl.currentDraft, 'draft for t1');
    ctrl.dispose();
  });

  testWidgets('Unified bottom statusbar renders dag badge in Chat & Terminal modes and Send dispatches message', (tester) async {
    tester.view.physicalSize = const Size(1280, 900);
    tester.view.devicePixelRatio = 1.0;
    addTearDown(tester.view.resetPhysicalSize);

    final ctrl = HerdrAppController(initialDemoMode: true);
    await ctrl.init(enablePolling: false);
    addTearDown(ctrl.dispose);

    await tester.pumpWidget(HerdrChatMobileApp(controller: ctrl));
    await tester.pumpAndSettle();

    expect(find.byKey(const Key('unified-bottom-statusbar')), findsOneWidget);
    expect(find.byKey(const Key('status-dag-pill')), findsOneWidget);
    expect(find.text('dag 1'), findsOneWidget);
    expect(find.text('⚡ ULW'), findsOneWidget);

    await tester.tap(find.byKey(const Key('topbar-mode-term')));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('native-terminal-screen')), findsOneWidget);
    expect(find.byKey(const Key('unified-bottom-statusbar')), findsOneWidget);

    await tester.tap(find.byKey(const Key('topbar-mode-chat')));
    await tester.pumpAndSettle();
    await tester.enterText(find.byKey(const Key('chat-composer-input')), '모바일 전송 테스트');
    await tester.pump();
    await tester.tap(find.byKey(const Key('chat-send-button')));
    await tester.pumpAndSettle();
    expect(find.text('모바일 전송 테스트'), findsOneWidget);
  });

  testWidgets('Right inspector renders live Swarm x DAG waves and Vector Cubic-Bezier Git Graph', (tester) async {
    tester.view.physicalSize = const Size(430, 932);
    tester.view.devicePixelRatio = 1.0;
    addTearDown(tester.view.resetPhysicalSize);

    final ctrl = HerdrAppController(initialDemoMode: true);
    await ctrl.init(enablePolling: false);
    addTearDown(ctrl.dispose);

    await tester.pumpWidget(HerdrChatMobileApp(controller: ctrl));
    await tester.pumpAndSettle();

    // Open mobile Tools tab (bottom main nav)
    await tester.tap(find.byKey(const Key('mobile-nav-changes')));
    await tester.pumpAndSettle();
    expect(find.textContaining('SWARM × DAG 다이나믹 워크플로'), findsOneWidget);

    // Switch to DAG tab (defaults to Board), then tap 그래프 to verify wave graph + connector painter
    await tester.tap(find.text('Factory 1'));
    await tester.pumpAndSettle();
    await tester.tap(find.textContaining('그래프'));
    await tester.pumpAndSettle();
    expect(find.text('SWARM × DAG'), findsOneWidget);
    expect(find.text('WAVE 1'), findsOneWidget);
    expect(find.text('WAVE 2'), findsOneWidget);
    expect(find.byWidgetPredicate((w) => w is CustomPaint && w.painter is DagWaveConnectorPainter), findsOneWidget);
    await tester.tap(find.byKey(const Key('dag-invalidate-failed-btn')));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('dag-invalidate-failed-btn')), findsNothing);

    // Topbar Diff buttons are removed and Git tab opens directly on Vector Git Graph without duplicate Diff subtab
    expect(find.byKey(const Key('mobile-header-diff-btn')), findsNothing);
    expect(find.byKey(const Key('pad-header-diff-btn')), findsNothing);
    await tester.tap(find.text('Git'));
    await tester.pumpAndSettle();
    expect(find.textContaining('변경 ('), findsNothing);
    expect(find.text('Uncommitted changes (2)'), findsOneWidget);
    expect(find.byWidgetPredicate((w) => w is CustomPaint && w.painter is GitRowBezierPainter), findsWidgets);
    await tester.tap(find.byKey(const ValueKey('git-graph-row-1')));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('git-commit-details-card')), findsOneWidget);
  });

  testWidgets('Blocked session renders NEEDS ANSWER card and Direct Bot shows clean Direct/All hub without Slack tabs', (tester) async {
    tester.view.physicalSize = const Size(1280, 900);
    tester.view.devicePixelRatio = 1.0;
    addTearDown(tester.view.resetPhysicalSize);

    final ctrl = HerdrAppController(initialDemoMode: true);
    await ctrl.init(enablePolling: false);
    addTearDown(ctrl.dispose);

    await tester.pumpWidget(HerdrChatMobileApp(controller: ctrl));
    await tester.pumpAndSettle();

    await ctrl.selectSession('workstation-a/t5');
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('needs-answer-card')), findsOneWidget);

    await ctrl.selectSession('dori://local');
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('dori-thread-filter-bar')), findsOneWidget);
    expect(find.textContaining('Slack'), findsNothing);
  });

  testWidgets('GitHub App Device Flow sheet issues code, polls to authorized, and saves live Bearer token', (tester) async {
    final mock = _MockGithubAuthTransport();
    final ctrl = HerdrAppController(liveTransport: mock, initialDemoMode: true);
    await ctrl.init(enablePolling: false);
    addTearDown(ctrl.dispose);

    // Unauthenticated connectGateway must fail closed when authRequired=true
    final rejected = await ctrl.connectGateway(const GatewayProfile(name: 'Hub', baseUrl: 'https://hub.example.test'), useDemo: false);
    expect(rejected, isFalse);
    expect(ctrl.connectionError, contains('GitHub 로그인'));

    String? copiedText;
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger.setMockMethodCallHandler(SystemChannels.platform, (call) async {
      if (call.method == 'Clipboard.setData') copiedText = (call.arguments as Map?)?['text']?.toString();
      return null;
    });
    addTearDown(() => TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger.setMockMethodCallHandler(SystemChannels.platform, null));

    String? openedUrl;
    final authClient = GithubAuthClient(mock, urlOpener: (u) async { openedUrl = u; return true; });
    await tester.pumpWidget(MaterialApp(
      home: Builder(
        builder: (ctx) => Scaffold(
          body: ElevatedButton(
            onPressed: () => showGithubAuthSheet(ctx, ctrl, profile: const GatewayProfile(name: 'Hub', baseUrl: 'https://hub.example.test'), client: authClient),
            child: const Text('open-gh'),
          ),
        ),
      ),
    ));

    await tester.tap(find.text('open-gh'));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('github-user-code')), findsOneWidget);
    expect(find.text('ABCD-5678'), findsOneWidget);

    await tester.tap(find.byKey(const Key('github-open-browser-btn')));
    await tester.pumpAndSettle();
    expect(copiedText, 'ABCD-5678');
    expect(openedUrl, 'https://github.com/login/device?user_code=ABCD-5678');

    // Trigger manual poll -> authorized -> saves token & switches to live mode
    await tester.tap(find.text('지금 확인'));
    await tester.pumpAndSettle();
    expect(ctrl.demoMode, isFalse);
    expect(ctrl.activeProfile.token, 'hcm_device_tok_1');
  });
}

class _MockGithubAuthTransport extends DemoHerdrTransport {
  @override
  Future<Map<String, dynamic>> getJson(GatewayProfile profile, String pathWithQuery) async {
    if (pathWithQuery == '/api/health') {
      final ok = profile.token == 'hcm_device_tok_1';
      return {'ok': true, 'version': '0.0.3', 'authRequired': true, 'authorized': ok, 'githubAuthEnabled': true};
    }
    return super.getJson(profile, pathWithQuery);
  }

  @override
  Future<Map<String, dynamic>> postJson(GatewayProfile profile, String path, Map<String, dynamic> body) async {
    if (path == '/api/auth/github/start') {
      return {'ok': true, 'flowId': 'f1', 'verifier': 'v1', 'userCode': 'ABCD-5678', 'verificationUri': 'https://github.com/login/device', 'interval': 60};
    }
    if (path == '/api/auth/github/poll') {
      return {'ok': true, 'status': 'authorized', 'token': 'hcm_device_tok_1', 'login': 'owner-dev', 'deviceId': 'dev_1'};
    }
    return super.postJson(profile, path, body);
  }
}
