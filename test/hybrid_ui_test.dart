import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:herdr_chat_mobile/main.dart';
import 'package:herdr_chat_mobile/src/app_controller.dart';
import 'package:herdr_chat_mobile/src/inbox_model.dart';
import 'package:herdr_chat_mobile/src/models.dart';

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

  testWidgets('Phone layout exposes 3-tab bottom dock, Priority Thread Inbox with Inline GitHub Card, and agent-native Connection Hub', (tester) async {
    tester.view.physicalSize = const Size(430, 932);
    tester.view.devicePixelRatio = 1.0;
    addTearDown(tester.view.resetPhysicalSize);

    final ctrl = HerdrAppController(initialDemoMode: true);
    await ctrl.init(enablePolling: false);
    addTearDown(ctrl.dispose);

    await tester.pumpWidget(HerdrChatMobileApp(controller: ctrl));
    await tester.pumpAndSettle();

    expect(find.byKey(const Key('mobile-bottom-nav')), findsOneWidget);
    expect(find.byKey(const Key('topbar-github-pill')), findsOneWidget);

    // Switch to Inbox tab -> renders Inline GitHub Card + priority sections
    await tester.tap(find.byKey(const Key('mobile-nav-inbox')));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('mobile-thread-inbox')), findsOneWidget);
    expect(find.byKey(const Key('inline-github-handoff-card')), findsOneWidget);
    expect(find.textContaining('응답 필요'), findsOneWidget);

    // Tapping a thread jumps straight back into the Thread tab
    await tester.tap(find.byKey(const ValueKey('inbox-thread-workstation-a/t5')));
    await tester.pumpAndSettle();
    expect(ctrl.activeAddress, 'workstation-a/t5');
    expect(find.byKey(const Key('needs-answer-card')), findsOneWidget);

    // Tapping Changes tab opens inline inspector without drawer wrestling
    await tester.tap(find.byKey(const Key('mobile-nav-changes')));
    await tester.pumpAndSettle();
    expect(find.textContaining('SWARM × DAG'), findsOneWidget);

    // Tapping topbar GitHub pill opens Agent-Native Connection Hub
    await tester.tap(find.byKey(const Key('topbar-github-pill')));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('gateway-github-login-btn')), findsOneWidget);
    expect(find.byKey(const Key('toggle-manual-relay-btn')), findsOneWidget);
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
}
