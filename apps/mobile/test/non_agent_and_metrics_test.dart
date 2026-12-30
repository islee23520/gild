import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:herdr_chat_mobile/src/app_controller.dart';
import 'package:herdr_chat_mobile/src/herdr_sidebar_model.dart';
import 'package:herdr_chat_mobile/src/home_screen.dart';
import 'package:herdr_chat_mobile/src/inbox_model.dart';
import 'package:herdr_chat_mobile/src/models.dart';
import 'package:herdr_chat_mobile/src/theme.dart';
import 'package:herdr_chat_mobile/src/widgets/machine_metrics_card.dart';

TerminalSession _makeSession({
  required String address,
  required String name,
  required String workspace,
  required bool isAgent,
  String provider = 'generic',
  String? status = 'idle',
  String? machine,
  bool isPinned = false,
}) =>
    TerminalSession(
      address: address,
      name: name,
      workspace: workspace,
      provider: provider,
      status: status,
      machine: machine,
      isAgent: isAgent,
      isPinned: isPinned,
    );

void main() {
  test('groupPriorityThreads keeps non-agent terminals out of agent buckets', () {
    final agyWorking = _makeSession(
      address: 't1',
      name: 'agy',
      workspace: 'gild',
      isAgent: true,
      provider: 'agy',
      status: 'working',
    );
    final moleWorking = _makeSession(
      address: 'mac-mini/t12m',
      name: 'mole',
      workspace: 'monitor',
      isAgent: false,
      provider: 'generic',
      status: 'working',
      machine: 'mac-mini',
    );
    final shellBlocked = _makeSession(
      address: 'box/t2h',
      name: 'zsh',
      workspace: 'ops',
      isAgent: false,
      provider: 'generic',
      status: 'blocked',
      machine: 'box',
    );

    final groups = groupPriorityThreads(
      rootSessions: [agyWorking, moleWorking, shellBlocked],
      doriInfo: null,
      includeDirect: false,
    );

    expect(groups.working.map((s) => s.address), ['t1']);
    expect(groups.needsYou, isEmpty);
    expect(groups.pinned, isEmpty);
    expect(groups.recent, isEmpty);
    expect(groups.terminals.map((s) => s.address), ['mac-mini/t12m', 'box/t2h']);
    expect(groups.agentTotal, 1);
    expect(groups.total, 3);
    expect(groups.ordered.map((s) => s.address), ['t1', 'mac-mini/t12m', 'box/t2h']);
  });

  test('buildMobileSpacesModel marks shell-only spaces without fake working/blocked agent dots', () {
    final moleOnly = _makeSession(
      address: 'mac-mini/t12m',
      name: 'mole',
      workspace: 'monitor',
      isAgent: false,
      status: 'working',
      machine: 'mac-mini',
    );
    final mixedAgent = _makeSession(
      address: 'mac-mini/t9a',
      name: 'agy',
      workspace: 'gild',
      isAgent: true,
      provider: 'agy',
      status: 'working',
      machine: 'mac-mini',
    );

    final model = buildMobileSpacesModel(
      machines: const [MachineInfo(name: 'mac-mini', label: 'mac-mini', status: 'ready')],
      sessions: [moleOnly, mixedAgent],
      localLabel: 'local',
    );
    final spaces = model.single.spaces;
    final monitorSpace = spaces.firstWhere((s) => s.name == 'monitor');
    final gildSpace = spaces.firstWhere((s) => s.name == 'gild');

    expect(monitorSpace.isShellOnly, isTrue);
    expect(monitorSpace.agentCount, 0);
    expect(monitorSpace.hasWorking, isFalse);
    expect(monitorSpace.hasBlocked, isFalse);

    expect(gildSpace.isShellOnly, isFalse);
    expect(gildSpace.agentCount, 1);
    expect(gildSpace.hasWorking, isTrue);
  });

  testWidgets('MachineMetricsBlock renders mo status telemetry cleanly', (tester) async {
    await tester.pumpWidget(
      MaterialApp(
        theme: buildHerdrTheme(Brightness.dark),
        home: const Scaffold(
          body: MachineMetricsBlock(
            metrics: {
              'source': 'mo',
              'healthScore': 97,
              'healthMsg': 'Excellent: Restart Recommended',
              'uptime': '35d 15h',
              'os': 'macOS 15.3',
              'cpuPct': 18.3,
              'cores': 12,
              'load': [1.4, 1.8, 1.6],
              'memUsed': 36000000000,
              'memTotal': 68719476736,
              'memPct': 52.4,
              'diskUsed': 221000000000,
              'diskTotal': 500000000000,
              'diskPct': 44.2,
              'netRxMbs': 0.12,
              'netTxMbs': 0.08,
              'topProcs': [
                {'name': 'mediaanalysisd', 'cpu': 70.0, 'mem': 1.0},
              ],
            },
          ),
        ),
      ),
    );

    expect(find.byKey(const Key('machine-metrics-block')), findsOneWidget);
    expect(find.text('mo status'), findsOneWidget);
    expect(find.text('97 · Excellent'), findsOneWidget);
    expect(find.text('CPU'), findsOneWidget);
    expect(find.text('RAM'), findsOneWidget);
    expect(find.text('DISK'), findsOneWidget);
    expect(find.textContaining('가동 35d 15h'), findsOneWidget);
    expect(find.text('mediaanalysisd 70% · 1%M'), findsOneWidget);
  });

  testWidgets('MachineMetricsBlock renders multiple disks, TB sizes, SWAP, GPU, and thermal telemetry', (tester) async {
    await tester.pumpWidget(
      MaterialApp(
        theme: buildHerdrTheme(Brightness.dark),
        home: const Scaffold(
          body: MachineMetricsBlock(
            metrics: {
              'source': 'mo',
              'platform': 'darwin',
              'healthScore': 87,
              'healthMsg': 'Excellent',
              'uptime': '31d 5h',
              'cpuModel': 'Apple M5 Pro',
              'os': 'macOS 27.0.1',
              'cpuPct': 31.5,
              'cores': 18,
              'gpu': [
                {'name': 'Apple M5 Pro', 'cores': 20, 'usage': -1},
              ],
              'memUsed': 52525875200,
              'memTotal': 68719476736,
              'memPct': 76.4,
              'swapUsed': 26288128000,
              'swapTotal': 27917287424,
              'disks': [
                {'mount': '/', 'used': 563383717888, 'total': 994610155520, 'usedPct': 56.6, 'fstype': 'apfs', 'external': false},
                {'mount': '/Volumes/gameWorkspace', 'used': 321312784384, 'total': 2048391450624, 'usedPct': 15.7, 'fstype': 'apfs', 'external': true},
              ],
              'thermal': {'cpuTemp': 66.0, 'fanRpm': 3836, 'sysPowerW': 19.0},
              'tailscaleIp': '100.64.0.11',
            },
          ),
        ),
      ),
    );

    expect(find.byKey(const Key('machine-disks-section')), findsOneWidget);
    expect(find.text('저장 공간 (2)'), findsOneWidget);
    expect(find.text('OS (/)'), findsOneWidget);
    expect(find.text('gameWorkspace'), findsOneWidget);
    expect(find.text('SWAP'), findsOneWidget);
    expect(find.textContaining('TB'), findsOneWidget);
    expect(find.textContaining('TS 100.64.0.11'), findsOneWidget);
  });

  testWidgets('Phone layout omits redundant top-left sidebar button and drawer while iPad keeps permanent sidebar', (tester) async {
    SharedPreferences.setMockInitialValues(<String, Object>{});
    tester.view.physicalSize = const Size(390, 844);
    tester.view.devicePixelRatio = 1.0;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);

    final ctrl = HerdrAppController(initialDemoMode: true);
    addTearDown(ctrl.dispose);
    await ctrl.init(enablePolling: false);
    await tester.pumpWidget(
      MaterialApp(
        theme: buildHerdrTheme(Brightness.dark),
        home: HerdrHomeScreen(controller: ctrl),
      ),
    );
    await tester.pumpAndSettle();

    expect(find.byKey(const Key('mobile-open-sidebar-btn')), findsNothing);
    final scaffold = tester.widget<Scaffold>(find.byType(Scaffold).first);
    expect(scaffold.drawer, isNull);
    expect(scaffold.drawerEnableOpenDragGesture, isFalse);

    // Tablet/iPad keeps permanent left sidebar + toggle button
    tester.view.physicalSize = const Size(1024, 768);
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('pad-toggle-sidebar-btn')), findsOneWidget);
    expect(find.byKey(const Key('drawer-tab-spaces')), findsOneWidget);
    expect(find.byKey(const Key('drawer-tab-sessions')), findsOneWidget);
  });
}
