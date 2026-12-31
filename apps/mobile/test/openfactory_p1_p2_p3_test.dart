import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:herdr_chat_mobile/src/agent_radar.dart';
import 'package:herdr_chat_mobile/src/app_controller.dart';
import 'package:herdr_chat_mobile/src/demo_transport.dart';
import 'package:herdr_chat_mobile/src/models.dart';
import 'package:herdr_chat_mobile/src/secure_store.dart';
import 'package:herdr_chat_mobile/src/theme.dart';
import 'package:herdr_chat_mobile/src/widgets/agent_radar_strip.dart';
import 'package:herdr_chat_mobile/src/widgets/dag_inspector_tab.dart';
import 'package:herdr_chat_mobile/src/widgets/factory_audit_card.dart';
import 'package:herdr_chat_mobile/src/widgets/harness_accounts_card.dart';
import 'package:herdr_chat_mobile/src/widgets/noodle_pipeline_view.dart';
import 'package:shared_preferences/shared_preferences.dart';

class _MemSecureStore extends SecureStoreChannel {
  _MemSecureStore() : super(const MethodChannel('test/of_secure_store'), true);
  @override
  Future<String?> read(String key) async => null;
  @override
  Future<bool> write(String key, String value) async => true;
  @override
  Future<bool> delete(String key) async => true;
}

class _PaceMockTransport extends DemoHerdrTransport {
  @override
  Future<Map<String, dynamic>> getJson(GatewayProfile profile, String path) async {
    if (path.startsWith('/api/harnesses/status')) {
      return {
        'ok': true,
        'schemaVersion': 1,
        'machines': [
          {
            'machine': 'local',
            'state': 'connected',
            'harnesses': {
              'codex': {
                'installed': true,
                'version': '0.180.0',
                'authReady': true,
                'disabled': false,
                'quota': {'pct5h': 40, 'pct7d': 47},
                'pace': {
                  'window5h': {'exhausted': false, 'lasts': true, 'etaHours': 4.5, 'paceStatus': 'safe'},
                  'window7d': {'exhausted': false, 'lasts': true, 'etaHours': 90.0, 'paceStatus': 'safe'},
                  'summaryStatus': 'safe',
                },
              },
              'grok': {
                'installed': true,
                'version': '1.0.70',
                'authReady': true,
                'disabled': false,
                'quota': {'pct5h': 82},
                'pace': {
                  'window5h': {'exhausted': false, 'lasts': false, 'etaHours': 0.9, 'paceStatus': 'critical'},
                  'summaryStatus': 'critical',
                },
              },
            },
          },
        ],
      };
    }
    return super.getJson(profile, path);
  }
}

class _RadarStateMockTransport extends DemoHerdrTransport {
  _RadarStateMockTransport(this.bgTitleGetter);
  final String Function() bgTitleGetter;

  @override
  Future<Map<String, dynamic>> getJson(GatewayProfile profile, String pathWithQuery) async {
    if (pathWithQuery.startsWith('/api/state')) {
      return {
        'version': '0.0.2',
        'machines': [
          {'name': null, 'label': 'Local', 'status': 'ready'},
        ],
        'terminals': [
          {
            'address': 't-active',
            'name': 'Active',
            'workspace': 'gild',
            'provider': 'agy',
            'status': 'working',
            'sessionTitle': 'Main session',
            'isAgent': true,
          },
          {
            'address': 't-bg',
            'name': 'Background Worker',
            'workspace': 'gild',
            'provider': 'codex',
            'status': 'working',
            'sessionTitle': bgTitleGetter(),
            'isAgent': true,
          },
        ],
      };
    }
    return super.getJson(profile, pathWithQuery);
  }

  @override
  Future<Map<String, dynamic>> postJson(
    GatewayProfile profile,
    String path,
    Map<String, dynamic> body,
  ) async {
    if (path == '/api/sessions/handoff') {
      return {
        'ok': true,
        'fromAddress': body['fromAddress'],
        'toAddress': 't-new',
        'targetProvider': body['targetProvider'],
        'targetMachine': 'local',
        'promptSent': false,
        'promptError': 'pty not ready',
      };
    }
    return super.postJson(profile, path, body);
  }
}

void main() {
  testWidgets('P1: HarnessAccountsCard renders quota burn-rate & exhaustion ETA chips', (tester) async {
    SharedPreferences.setMockInitialValues({});
    final tr = _PaceMockTransport();
    final ctrl = HerdrAppController(
      liveTransport: tr,
      demoTransport: tr,
      secureStore: _MemSecureStore(),
      initialDemoMode: false,
    );
    await ctrl.init(enablePolling: false);
    addTearDown(ctrl.dispose);

    await tester.pumpWidget(MaterialApp(
      theme: buildHerdrTheme(Brightness.dark),
      home: Scaffold(
        body: SingleChildScrollView(
          child: HarnessAccountsCard(controller: ctrl),
        ),
      ),
    ));
    await tester.pump(const Duration(milliseconds: 150));

    expect(find.byKey(const Key('harness-pace-local-codex')), findsOneWidget);
    expect(find.byKey(const Key('harness-pace-local-grok')), findsOneWidget);
    expect(find.textContaining('리셋 전 여유'), findsWidgets);
    expect(find.textContaining('0.9h 후 소진'), findsOneWidget);
  });

  testWidgets('P2: AgentRadar classifies 4 buckets (needs/quiet/work/done) & triggers 1-tap handoff', (tester) async {
    final now = DateTime(2026, 12, 31, 17, 0);
    const sessions = [
      TerminalSession(address: 't1', name: 'Blocked Agent', workspace: 'gild', provider: 'agy', status: 'blocked', isAgent: true),
      TerminalSession(address: 't2', name: 'Quiet Worker', workspace: 'gild', provider: 'codex', status: 'working', isAgent: true),
      TerminalSession(address: 't3', name: 'Active Builder', workspace: 'gild', provider: 'agy', status: 'working', isAgent: true),
      TerminalSession(address: 't4', name: 'Finished Task', workspace: 'gild', provider: 'omo', status: 'done', isAgent: true),
    ];
    final lastAct = {
      't1': now.subtract(const Duration(minutes: 2)),
      't2': now.subtract(const Duration(minutes: 12)),
      't3': now.subtract(const Duration(minutes: 1)),
      't4': now.subtract(const Duration(minutes: 30)),
    };

    final snap = buildLocalAgentRadar(sessions, lastActivityByAddr: lastAct, now: now, quietThresholdMin: 5);
    expect(snap.needs.length, 1);
    expect(snap.quiet.length, 1);
    expect(snap.work.length, 1);
    expect(snap.done.length, 1);
    expect(formatRadarIdle(12), '12분 무응답');
    expect(formatRadarIdle(72), '1시간 12분 무응답');

    TerminalSession? handedFrom;
    String? handedProvider;
    await tester.pumpWidget(MaterialApp(
      theme: buildHerdrTheme(Brightness.dark),
      home: Scaffold(
        body: AgentRadarStrip(
          sessions: sessions,
          lastActivityByAddr: lastAct,
          now: now,
          initiallyExpanded: true,
          onSelectSession: (_) {},
          onHandoff: (from, provider, _) async {
            handedFrom = from;
            handedProvider = provider;
          },
        ),
      ),
    ));
    await tester.pumpAndSettle();

    expect(find.byKey(const Key('agent-radar-strip')), findsOneWidget);
    expect(find.byKey(const Key('agent-radar-handoff-t2')), findsOneWidget);
    await tester.tap(find.byKey(const Key('agent-radar-handoff-t2')));
    await tester.pumpAndSettle();

    // Tap 'codex' or 'grok' in handoff sheet
    await tester.tap(find.textContaining('grok').first);
    await tester.pumpAndSettle();
    expect(handedFrom?.address, 't2');
    expect(handedProvider, 'grok');
  });

  test('P2: refreshStateOnly tracks activity for background sessions without active chat open', () async {
    SharedPreferences.setMockInitialValues({});
    var bgTitle = 'Indexing workspace';
    final tr = _RadarStateMockTransport(() => bgTitle);
    final ctrl = HerdrAppController(
      liveTransport: tr,
      demoTransport: tr,
      secureStore: _MemSecureStore(),
      initialDemoMode: false,
    );
    await ctrl.init(enablePolling: false);
    addTearDown(ctrl.dispose);

    // Non-active background session t-bg should be seeded on refreshStateOnly
    await ctrl.refreshStateOnly();
    expect(ctrl.sessionLastActivityAt.containsKey('t-bg'), isTrue);

    // Backdate t-bg by 10 minutes; an unchanged poll must keep the aged timestamp (enabling quiet detection)
    final aged = DateTime.now().subtract(const Duration(minutes: 10));
    ctrl.sessionLastActivityAt['t-bg'] = aged;
    await ctrl.refreshStateOnly();
    expect(ctrl.sessionLastActivityAt['t-bg'], aged);
    final radarQuiet = buildLocalAgentRadar(
      ctrl.terminals,
      lastActivityByAddr: ctrl.sessionLastActivityAt,
      quietThresholdMin: 5,
    );
    expect(radarQuiet.quiet.any((i) => i.session.address == 't-bg'), isTrue);

    // When t-bg's status/title changes, refreshStateOnly must bump its activity timestamp
    bgTitle = 'Running final checks';
    await ctrl.refreshStateOnly();
    expect(ctrl.sessionLastActivityAt['t-bg']!.isAfter(aged), isTrue);
    final radarActive = buildLocalAgentRadar(
      ctrl.terminals,
      lastActivityByAddr: ctrl.sessionLastActivityAt,
      quietThresholdMin: 5,
    );
    expect(radarActive.work.any((i) => i.session.address == 't-bg'), isTrue);

    // Partial handoff failure (promptSent: false) must surface failure notice instead of success
    String? navNotice;
    ctrl.onRemoteNavigate = ({String? tab, String? address, ChatViewMode? viewMode, String? notice}) {
      navNotice = notice;
    };
    const fromSession = TerminalSession(address: 't-bg', name: 'Background Worker', workspace: 'gild', provider: 'codex', status: 'working', isAgent: true);
    final res = await ctrl.handoffSession(from: fromSession, targetProvider: 'grok');
    expect(res['promptSent'], isFalse);
    expect(navNotice, isNotNull);
    expect(navNotice, contains('프롬프트 전달에 실패'));
    expect(navNotice, contains('pty not ready'));
  });

  testWidgets('P3: FactoryAuditCard displays 9-row OpenFactory audit, workflows & 14-day pace', (tester) async {
    await tester.pumpWidget(MaterialApp(
      theme: buildHerdrTheme(Brightness.dark),
      home: Scaffold(
        body: SingleChildScrollView(
          child: FactoryAuditCard(
            loadAudit: () async => {
              'ok': true,
              'schemaVersion': 1,
              'repoName': 'gild',
              'summary': {'pass': 8, 'warn': 0, 'missing': 0, 'ask': 1, 'problem': 0, 'total': 9},
              'rows': const [
                {'id': 'upkeep', 'station': 'find', 'title': 'Scheduled upkeep', 'status': 'ask', 'evidence': {'file': '', 'reason': 'No CI schedule'}},
                {'id': 'tools', 'station': 'find', 'title': 'Connected tools', 'status': 'pass', 'evidence': {'file': 'AGENTS.md', 'reason': 'Clean'}},
                {'id': 'principles', 'station': 'build', 'title': 'Principles', 'status': 'pass', 'evidence': {'file': 'AGENTS.md', 'reason': 'OK'}},
                {'id': 'instructions', 'station': 'build', 'title': 'Instructions', 'status': 'pass', 'evidence': {'file': 'AGENTS.md', 'reason': 'OK'}},
                {'id': 'safety', 'station': 'build', 'title': 'Safety', 'status': 'pass', 'evidence': {'file': 'AGENTS.md', 'reason': 'OK'}},
                {'id': 'fresh-copy', 'station': 'build', 'title': 'Fresh copy', 'status': 'pass', 'evidence': {'file': 'scripts/verify-local.sh', 'reason': 'OK'}},
                {'id': 'self-check', 'station': 'check', 'title': 'Self check', 'status': 'pass', 'evidence': {'file': 'test/', 'reason': 'OK'}},
                {'id': 'second-review', 'station': 'check', 'title': 'Second review', 'status': 'pass', 'evidence': {'file': 'AGENTS.md', 'reason': 'OK'}},
                {'id': 'merge', 'station': 'ship', 'title': 'Merge rules', 'status': 'pass', 'evidence': {'file': 'AGENTS.md', 'reason': 'OK'}},
              ],
              'factory': {
                'present': true,
                'roles': const ['lead', 'builder', 'reviewer'],
                'workflows': const [
                  {
                    'name': 'ship',
                    'file': 'factory/workflows/ship.md',
                    'steps': [
                      {'name': 'Build', 'by': 'builder', 'next': ['review'], 'asks': ''},
                      {'name': 'Review', 'by': 'reviewer', 'next': ['merge'], 'asks': ''},
                    ],
                  },
                ],
              },
              'deliveryPace': {
                'available': true,
                'days': const [0, 1, 2, 0, 1, 3, 2, 1, 2, 1, 3, 2, 4, 3],
                'thisWeek': {'shipped': 16, 'repairs': 2},
                'lastWeek': {'shipped': 9, 'repairs': 1},
              },
            },
          ),
        ),
      ),
    ));
    await tester.pumpAndSettle();

    expect(find.byKey(const Key('factory-audit-card')), findsOneWidget);
    expect(find.textContaining('8/9'), findsWidgets);
    expect(find.textContaining('ship'), findsWidgets);
    expect(find.textContaining('16'), findsWidgets);
  });

  testWidgets('P2: mounted AgentRadarStrip transitions work -> quiet automatically via periodic tick', (tester) async {
    var fakeNow = DateTime(2026, 12, 31, 17, 0);
    const sessions = [
      TerminalSession(address: 't-tick', name: 'Quiet Candidate', workspace: 'gild', provider: 'codex', status: 'working', isAgent: true),
    ];
    final lastAct = {'t-tick': fakeNow};

    await tester.pumpWidget(MaterialApp(
      theme: buildHerdrTheme(Brightness.dark),
      home: Scaffold(
        body: AgentRadarStrip(
          sessions: sessions,
          lastActivityByAddr: lastAct,
          nowBuilder: () => fakeNow,
          refreshInterval: const Duration(seconds: 30),
          quietThresholdMin: 5,
          onSelectSession: (_) {},
          onHandoff: (_, _, _) {},
        ),
      ),
    ));

    expect(find.text('작업 중 1'), findsOneWidget);
    expect(find.text('정체 0'), findsOneWidget);

    // Advance clock by 6 minutes and pump periodic timer without any parent setState
    fakeNow = fakeNow.add(const Duration(minutes: 6));
    await tester.pump(const Duration(seconds: 30));

    expect(find.text('정체 1'), findsOneWidget);
    expect(find.text('작업 중 0'), findsOneWidget);
  });

  testWidgets('P3: FactoryAuditCard scales repair-heavy days using total (shipped + repairs)', (tester) async {
    await tester.pumpWidget(MaterialApp(
      theme: buildHerdrTheme(Brightness.dark),
      home: Scaffold(
        body: SingleChildScrollView(
          child: FactoryAuditCard(
            loadAudit: () async => {
              'ok': true,
              'schemaVersion': 1,
              'repoName': 'gild',
              'summary': {'pass': 9, 'warn': 0, 'missing': 0, 'ask': 0, 'problem': 0, 'total': 9},
              'rows': const [],
              'factory': const {'present': false, 'roles': [], 'workflows': []},
              'deliveryPace': const {
                'available': true,
                'days': [
                  {'date': '2026-12-30', 'shipped': 1, 'repairs': 1},
                  {'date': '2026-12-31', 'shipped': 1, 'repairs': 9},
                ],
                'thisWeek': {'shipped': 2, 'repairs': 10},
                'lastWeek': {'shipped': 0, 'repairs': 0},
              },
            },
          ),
        ),
      ),
    ));
    await tester.pumpAndSettle();

    final tooltips = tester.widgetList<Tooltip>(find.byType(Tooltip)).toList();
    final day1Bar = tooltips.firstWhere((t) => (t.message ?? '').contains('2026-12-30')).child as Container;
    final day2Bar = tooltips.firstWhere((t) => (t.message ?? '').contains('2026-12-31')).child as Container;
    // Day 1 total=2 vs Day 2 total=10 -> Day 2 must be strictly taller than Day 1 (not both clamped to 24.0!)
    expect(day2Bar.constraints!.maxHeight, greaterThan(day1Bar.constraints!.maxHeight));
  });

  testWidgets('NoodlePipelineView renders StageRail orders, Factory workflows, reviews, events at 280pt with 0 overflows and projects 2D DAG waves', (tester) async {
    final mockAudit = <String, dynamic>{
      'ok': true,
      'schemaVersion': 1,
      'repoName': 'gild',
      'factory': {
        'present': true,
        'workflows': [
          {
            'name': 'ship',
            'file': 'factory/workflows/ship.md',
            'steps': [
              {'name': 'Plan', 'by': 'architect', 'next': ['Backend', 'Frontend'], 'asks': null},
              {'name': 'Backend', 'by': 'builder', 'next': ['Verify'], 'asks': null},
              {'name': 'Frontend', 'by': 'designer', 'next': ['Verify'], 'asks': null},
              {'name': 'Verify', 'by': 'reviewer', 'next': ['Plan'], 'asks': 'Confirm release checklist'},
            ],
          },
        ],
      },
      'noodle': {
        'present': true,
        'orders': [
          {
            'id': 'ord-101',
            'title': 'Implement StageRail pipeline inspector card with long wrapping title',
            'status': 'running',
            'branch': 'feat/noodle-stagerail',
            'stages': [
              {'name': 'plan', 'status': 'completed', 'role': 'architect', 'model': 'gemini-pro'},
              {'name': 'execute', 'status': 'running', 'role': 'builder', 'model': 'codex-high'},
              {'name': 'review', 'status': 'pending', 'role': 'reviewer', 'model': 'claude-opus'},
            ],
          },
        ],
        'reviews': [
          {
            'id': 'rev-1',
            'title': 'StageRail & 2D Bezier Graph PR',
            'branch': 'feat/noodle-stagerail',
            'status': 'ready',
          },
        ],
        'events': [
          {
            'ts': '2026-12-31T09:15:00Z',
            'actor': 'builder',
            'text': 'Stage execute started on feat/noodle-stagerail',
          },
        ],
      },
    };

    // 1. Unit check: projectFactoryWorkflowRuns produces valid 2D DAG waves & edges (fan-out + fan-in, back-edge ignored in deps)
    final projected = projectFactoryWorkflowRuns(mockAudit);
    expect(projected.length, 1);
    final shipRun = projected.first;
    expect(shipRun['key'], 'factory:ship');
    final nodes = asListVal(shipRun['nodes']);
    expect(nodes.length, 4);
    final waveGraph = layoutDagWaves(nodes);
    expect(waveGraph.waves.length, 3);
    expect(waveGraph.waves[0].nodes.map((n) => n['id']).toList(), ['Plan']);
    expect(waveGraph.waves[1].nodes.map((n) => n['id']).toList(), ['Backend', 'Frontend']);
    expect(waveGraph.waves[2].nodes.map((n) => n['id']).toList(), ['Verify']);
    expect(waveGraph.edges.length, 4);

    // 2. Narrow 280pt widget test for NoodlePipelineView (0 RenderFlex overflows)
    Map<String, dynamic>? selectedGraphRun;
    String? quotedCommand;
    await tester.pumpWidget(MaterialApp(
      theme: buildHerdrTheme(Brightness.dark),
      home: Scaffold(
        body: SizedBox(
          width: 280,
          height: 760,
          child: NoodlePipelineView(
            loadAudit: () async => mockAudit,
            onSelectWorkflowGraph: (run) => selectedGraphRun = run,
            onQuoteCommand: (cmd) => quotedCommand = cmd,
          ),
        ),
      ),
    ));
    await tester.pumpAndSettle();

    expect(find.byKey(const Key('noodle-pipeline-view')), findsOneWidget);
    expect(find.byKey(const Key('noodle-order-card-ord-101')), findsOneWidget);
    expect(find.byKey(const Key('factory-workflow-card-ship')), findsOneWidget);
    expect(find.byKey(const Key('noodle-review-rev-1')), findsOneWidget);
    expect(find.byKey(const Key('noodle-event-feed')), findsOneWidget);
    expect(find.text('execute'), findsOneWidget);
    expect(find.text('Backend'), findsOneWidget);
    expect(find.text('StageRail & 2D Bezier Graph PR'), findsOneWidget);
    expect(find.textContaining('Stage execute started'), findsOneWidget);
    expect(tester.takeException(), isNull);

    await tester.ensureVisible(find.byKey(const Key('factory-view-graph-ship')));
    await tester.tap(find.byKey(const Key('factory-view-graph-ship')));
    await tester.pumpAndSettle();
    expect(selectedGraphRun?['key'], 'factory:ship');

    await tester.ensureVisible(find.byKey(const Key('factory-quote-cmd-ship')));
    await tester.tap(find.byKey(const Key('factory-quote-cmd-ship')));
    await tester.pumpAndSettle();
    expect(quotedCommand, contains('factory/ship'));

    // 3. End-to-end DagInspectorTab check at 280pt: 파이프라인 -> 그래프로 보기 -> DagWaveConnectorPainter
    SharedPreferences.setMockInitialValues({});
    final ctrl = HerdrAppController(initialDemoMode: true, secureStore: _MemSecureStore());
    await ctrl.init(enablePolling: false);
    addTearDown(ctrl.dispose);

    await tester.pumpWidget(MaterialApp(
      theme: buildHerdrTheme(Brightness.dark),
      home: Scaffold(
        body: SizedBox(
          width: 280,
          height: 760,
          child: DagInspectorTab(
            controller: ctrl,
            onCloseDrawer: () {},
            loadAudit: () async => mockAudit,
          ),
        ),
      ),
    ));
    await tester.pumpAndSettle();

    await tester.tap(find.byKey(const Key('dag-subtab-pipeline')));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('noodle-order-card-ord-101')), findsOneWidget);
    expect(tester.takeException(), isNull);

    await tester.ensureVisible(find.byKey(const Key('factory-view-graph-ship')));
    await tester.tap(find.byKey(const Key('factory-view-graph-ship')));
    await tester.pumpAndSettle();

    expect(find.byKey(const ValueKey('dag-wave-connector-1')), findsOneWidget);
    expect(find.byKey(const ValueKey('dag-wave-connector-2')), findsOneWidget);
    expect(find.text('FACTORY WORKFLOW'), findsOneWidget);
    expect(tester.takeException(), isNull);
  });
}
