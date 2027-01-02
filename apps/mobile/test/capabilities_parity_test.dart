import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:herdr_chat_mobile/src/app_controller.dart';
import 'package:herdr_chat_mobile/src/models.dart';
import 'package:herdr_chat_mobile/src/theme.dart';
import 'package:herdr_chat_mobile/src/widgets/right_inspector_drawer.dart';
import 'package:shared_preferences/shared_preferences.dart';

void main() {
  setUp(() {
    SharedPreferences.setMockInitialValues(<String, Object>{});
  });

  test('NativeInspectorState derives trustAlertBadge, loadedSkills, and kibitzPaths with caps', () {
    const healthy = NativeInspectorState(
      provider: 'agy',
      capabilitiesMemory: {
        'guardrails': {'alertCount': 0, 'claimUnverified': false, 'doomLoopActive': false, 'staleGuardActive': false},
      },
    );
    expect(healthy.trustAlertBadge, isEmpty);
    expect(healthy.loadedSkills, isEmpty);
    expect(healthy.kibitzPaths, isEmpty);

    const claim = NativeInspectorState(
      provider: 'agy',
      capabilitiesMemory: {
        'guardrails': {'alertCount': 1, 'claimUnverified': true},
      },
    );
    expect(claim.trustAlertBadge, '!claim');

    const doom = NativeInspectorState(
      provider: 'agy',
      capabilitiesMemory: {
        'guardrails': {'alertCount': 1, 'doomLoopActive': true, 'doomLoopMaxStreak': 4},
      },
    );
    expect(doom.trustAlertBadge, '!doom:4');

    const stale = NativeInspectorState(
      provider: 'agy',
      capabilitiesMemory: {
        'guardrails': {'alertCount': 1, 'staleGuardActive': true},
      },
    );
    expect(stale.trustAlertBadge, '!stale');

    const multi = NativeInspectorState(
      provider: 'agy',
      capabilitiesMemory: {
        'guardrails': {'alertCount': 2, 'claimUnverified': true, 'staleGuardActive': true},
        'loadedSkills': ['s1', 's2', 's3', 's4', 's5', 's6', 's7'],
        'memfs': {
          'kibitzPaths': ['p1.md', 'p2.md', 'p3.md', 'p4.md', 'p5.md'],
        },
      },
    );
    expect(multi.trustAlertBadge, '!2 trust');
    expect(multi.loadedSkills, ['s1', 's2', 's3', 's4', 's5', 's6']);
    expect(multi.kibitzPaths, ['p1.md', 'p2.md', 'p3.md', 'p4.md']);
  });

  testWidgets('RightInspectorDrawer hides trust/reflect/dream/chips when healthy', (tester) async {
    final c = HerdrAppController(initialDemoMode: true);
    await c.init(enablePolling: false);
    addTearDown(c.dispose);
    c.inspector = const NativeInspectorState(
      provider: 'agy',
      capabilitiesMemory: {
        'guardrails': {'alertCount': 0},
        'memfs': {'enabled': true, 'headSha': 'abcdef1', 'systemTokensEst': 800, 'systemTokenCap': 4000, 'reflectionDue': false, 'dreamOverdue': false},
      },
    );

    await tester.pumpWidget(
      MaterialApp(
        theme: buildHerdrTheme(Brightness.dark),
        home: Scaffold(body: SizedBox(width: 360, child: RightInspectorDrawer(controller: c, isPermanent: true))),
      ),
    );
    await tester.pumpAndSettle();

    expect(find.byKey(const Key('overview-capabilities-memory-card')), findsOneWidget);
    expect(find.byKey(const Key('overview-trust-alert-badge')), findsNothing);
    expect(find.byKey(const Key('overview-reflect-due-pill')), findsNothing);
    expect(find.byKey(const Key('overview-dream-due-pill')), findsNothing);
    expect(find.byKey(const ValueKey('overview-kibitz-path-0')), findsNothing);
    expect(find.byKey(const ValueKey('overview-loaded-skill-0')), findsNothing);
  });

  testWidgets('RightInspectorDrawer renders trust alert, reflect!, dream!, kibitzPaths (<=4), and loadedSkills (<=6) without overflow', (tester) async {
    final c = HerdrAppController(initialDemoMode: true);
    await c.init(enablePolling: false);
    addTearDown(c.dispose);
    c.inspector = const NativeInspectorState(
      provider: 'agy',
      capabilitiesMemory: {
        'guardrails': {'alertCount': 1, 'claimUnverified': true},
        'loadedSkills': ['debugging', 'frontend', 'git', 'github', 'refactor', 'visual-qa', 'extra-ignored'],
        'memfs': {
          'enabled': true,
          'headSha': '7b132fa4',
          'systemTokensEst': 1420,
          'systemTokenCap': 4000,
          'reflectionDue': true,
          'dreamOverdue': true,
          'kibitzCount': 3,
          'kibitzPaths': ['skills/memory-discipline/SKILL.md', 'notes/a.md', 'notes/b.md', 'notes/c.md', 'notes/ignored.md'],
        },
      },
    );

    await tester.pumpWidget(
      MaterialApp(
        theme: buildHerdrTheme(Brightness.dark),
        home: Scaffold(body: SizedBox(width: 360, child: RightInspectorDrawer(controller: c, isPermanent: true))),
      ),
    );
    await tester.pumpAndSettle();

    expect(find.byKey(const Key('overview-trust-alert-badge')), findsOneWidget);
    expect(find.text('!claim'), findsOneWidget);
    expect(find.byKey(const Key('overview-reflect-due-pill')), findsOneWidget);
    expect(find.text('reflect!'), findsOneWidget);
    expect(find.byKey(const Key('overview-dream-due-pill')), findsOneWidget);
    expect(find.text('dream!'), findsOneWidget);
    expect(find.byKey(const ValueKey('overview-kibitz-path-3')), findsOneWidget);
    expect(find.byKey(const ValueKey('overview-kibitz-path-4')), findsNothing);
    expect(find.byKey(const ValueKey('overview-loaded-skill-5')), findsOneWidget);
    expect(find.byKey(const ValueKey('overview-loaded-skill-6')), findsNothing);
    expect(tester.takeException(), isNull);
  });

  test('NativeInspectorState derives Wave-2 cockpitTelemetry getters cleanly', () {
    const empty = NativeInspectorState(provider: 'agy');
    expect(empty.failedTurnBadge, isEmpty);
    expect(empty.pendingApprovalCount, 0);
    expect(empty.memoryOversizedCount, 0);
    expect(empty.monitorBadge, isEmpty);

    final populated = NativeInspectorState.fromJson({
      'provider': 'agy',
      'cockpitTelemetry': {
        'failedTurnEvidence': {'count': 2, 'latestReason': 'provider_rate_limited', 'httpStatus': 429},
        'laneGovernorSummary': {'total': 3, 'working': 1, 'failed': 1, 'pendingApprovals': 2},
        'monitorContractState': {'monitorCount': 2, 'confirmedCount': 4, 'pendingCount': 1, 'seq': 9},
        'memoryOversizedCount': 3,
      },
    }, 'agy');
    expect(populated.failedTurnBadge, '!fail:rate_limited');
    expect(populated.pendingApprovalCount, 2);
    expect(populated.memoryOversizedCount, 3);
    expect(populated.monitorBadge, 'mon:1 pending');
  });

  testWidgets('RightInspectorDrawer renders Wave-2 cockpit telemetry pills when active and hides when healthy', (tester) async {
    final c = HerdrAppController(initialDemoMode: true);
    await c.init(enablePolling: false);
    addTearDown(c.dispose);
    c.inspector = const NativeInspectorState(
      provider: 'agy',
      cockpitTelemetry: {
        'failedTurnEvidence': {'count': 1, 'latestReason': 'context_exhausted'},
        'laneGovernorSummary': {'total': 2, 'working': 1, 'failed': 0, 'pendingApprovals': 1},
        'monitorContractState': {'monitorCount': 1, 'confirmedCount': 1, 'pendingCount': 2, 'seq': 3},
        'memoryOversizedCount': 2,
      },
    );

    await tester.pumpWidget(
      MaterialApp(
        theme: buildHerdrTheme(Brightness.dark),
        home: Scaffold(body: SizedBox(width: 360, child: RightInspectorDrawer(controller: c, isPermanent: true))),
      ),
    );
    await tester.pumpAndSettle();

    expect(find.byKey(const Key('overview-failed-turn-pill')), findsOneWidget);
    expect(find.text('!fail:context_exhausted'), findsOneWidget);
    expect(find.byKey(const Key('overview-hotl-pending-pill')), findsOneWidget);
    expect(find.text('HotL 1'), findsOneWidget);
    expect(find.byKey(const Key('overview-mem-oversized-pill')), findsOneWidget);
    expect(find.text('debloat 2'), findsOneWidget);
    expect(find.byKey(const Key('overview-monitor-pill')), findsOneWidget);
    expect(find.text('mon:2 pending'), findsOneWidget);
    expect(tester.takeException(), isNull);
  });
}
