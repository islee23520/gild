import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:herdr_chat_mobile/main.dart';
import 'package:herdr_chat_mobile/src/app_controller.dart';
import 'package:herdr_chat_mobile/src/models.dart';
import 'package:herdr_chat_mobile/src/ui_regions.dart';

void main() {
  setUp(() {
    SharedPreferences.setMockInitialValues(<String, Object>{});
  });

  test('resolveTopBarLocation formats machine/space, direct bot, leading # normalization, and local hostName', () {
    final localWithHost = resolveLocalMachineLabel(const [
      MachineInfo(name: null, hostName: 'relay-hub', label: 'relay-hub (local)', status: 'ready'),
      MachineInfo(name: 'workstation-a', label: 'workstation-a', status: 'ready'),
    ]);
    expect(localWithHost, 'relay-hub');
    expect(
      resolveLocalMachineLabel(const [MachineInfo(name: null, label: 'This machine (demo)', status: 'ready')]),
      'local',
    );

    final remoteSpace = resolveTopBarLocation(
      session: const TerminalSession(
        address: 'workstation-a/t5',
        machine: 'workstation-a',
        name: 'OmO Worker',
        workspace: '##core-service',
        provider: 'omo',
        isAgent: true,
      ),
      localLabel: localWithHost,
    );
    expect(remoteSpace.kind, TopBarLocationKind.space);
    expect(remoteSpace.isRemote, isTrue);
    expect(remoteSpace.machineLabel, 'workstation-a');
    expect(remoteSpace.spaceDisplay, '#core-service');
    expect(remoteSpace.text, '[workstation-a] / #core-service');

    final localSpace = resolveTopBarLocation(
      session: const TerminalSession(
        address: 't1',
        name: 'Antigravity',
        workspace: 'herdr-chat-mobile',
        provider: 'agy',
        isAgent: true,
      ),
      localLabel: localWithHost,
    );
    expect(localSpace.isRemote, isFalse);
    expect(localSpace.text, '[relay-hub] / #herdr-chat-mobile');

    final doriLoc = resolveTopBarLocation(
      session: const DoriInfo(address: 'dori://local', label: 'Direct Bot').toSession(),
      doriInfo: const DoriInfo(address: 'dori://local', label: 'Direct Bot'),
      localLabel: localWithHost,
    );
    expect(doriLoc.kind, TopBarLocationKind.dori);
    expect(doriLoc.text, 'Direct Bot · relay-hub');
  });

  test('UI region helpers enforce bareAddress, flat-list machine labels, composer To visibility, and generic fallback', () {
    const remoteRoot = TerminalSession(
      address: 'workstation-a/t5',
      machine: 'workstation-a',
      name: 'OmO Worker',
      workspace: 'core-service',
      provider: 'omo',
      status: 'working',
      isAgent: true,
    );
    const subLane = TerminalSession(
      address: 'workstation-a/t6',
      machine: 'workstation-a',
      name: 'Codex Reviewer',
      workspace: 'core-service',
      provider: 'codex',
      status: 'idle',
      isAgent: true,
      isSubAgent: true,
      parent: 'workstation-a/t5',
    );
    const shell = TerminalSession(
      address: 't9',
      name: 'bash',
      workspace: 'ops-shell',
      provider: 'generic',
      status: 'idle',
      isAgent: false,
    );

    expect(bareAddress('workstation-a/t5'), 't5');
    expect(formatSessionSubLabel(remoteRoot), 'OmO Worker · t5');
    expect(formatFlatListMachine(remoteRoot, localLabel: 'relay-hub'), 'workstation-a');
    expect(formatFlatListMachine(shell, localLabel: 'relay-hub'), 'relay-hub');

    expect(shouldShowComposerTargetBar(session: remoteRoot), isFalse);
    expect(shouldShowComposerTargetBar(session: subLane), isTrue);
    expect(shouldShowComposerTargetBar(session: null), isTrue);

    expect(formatGenericStatusBarText(shell), 'bash · idle');
    expect(formatGenericStatusBarText(null), '활성 터미널 없음');
  });

  testWidgets('7-Region layout renders [machine]/#space topbar, short-ID feedbar, goal bar, flat machine chips, and non-duplicated statusbar', (tester) async {
    tester.view.physicalSize = const Size(430, 932);
    tester.view.devicePixelRatio = 1.0;
    addTearDown(tester.view.resetPhysicalSize);

    final ctrl = HerdrAppController(initialDemoMode: true);
    await ctrl.init(enablePolling: false);
    addTearDown(ctrl.dispose);

    await tester.pumpWidget(HerdrChatMobileApp(controller: ctrl));
    await tester.pumpAndSettle();

    expect(tester.widget<MaterialApp>(find.byType(MaterialApp)).title, 'Direct Bot');

    // Region 1: Top AppBar displays [local] / #herdr-chat-mobile
    expect(find.byKey(const Key('top-location-chip')), findsOneWidget);
    expect(find.descendant(of: find.byKey(const Key('top-loc-machine')), matching: find.text('local'), matchRoot: true), findsOneWidget);
    expect(tester.widget<Text>(find.byKey(const Key('top-loc-space'))).data, '#herdr-chat-mobile');

    // Region 2: FeedBar displays active session name + short ID (no machine/space duplication)
    expect(find.byKey(const Key('session-feed-bar')), findsOneWidget);
    expect(tester.widget<Text>(find.byKey(const Key('feed-bar-short-id'))).data, 't1');

    // Region 3 owns activeTodoPreview + GOAL badge; Region 6 omits goal/todo prose
    final goalBar = find.byKey(const Key('session-goal-bar'));
    expect(goalBar, findsOneWidget);
    expect(find.descendant(of: goalBar, matching: find.text('Verify Android APK & iOS native build')), findsOneWidget);
    expect(find.descendant(of: goalBar, matching: find.text('GOAL G001 3/5')), findsOneWidget);

    final statusBar = find.byKey(const Key('unified-bottom-statusbar'));
    expect(find.descendant(of: statusBar, matching: find.textContaining('goal G001')), findsNothing);
    expect(find.descendant(of: statusBar, matching: find.textContaining('Verify Android APK')), findsNothing);

    // Region 4 flat quick strip carries machine chips for every root entry
    final quickStrip = find.byKey(const Key('mobile-quick-workspace-strip'));
    expect(find.descendant(of: quickStrip, matching: find.text('workstation-a')), findsOneWidget);

    // Region 5 hides To bar on standard root agent, shows it on sub-agent and Dori
    expect(find.byKey(const Key('composer-target-bar')), findsNothing);
    await ctrl.selectSession('t2');
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('composer-target-bar')), findsOneWidget);

    // Switch to remote session -> Region 1 updates to [workstation-a] / #core-service, Region 2 short ID is bare t5
    await ctrl.selectSession('workstation-a/t5');
    await tester.pumpAndSettle();
    expect(find.descendant(of: find.byKey(const Key('top-loc-machine')), matching: find.text('workstation-a'), matchRoot: true), findsOneWidget);
    expect(tester.widget<Text>(find.byKey(const Key('top-loc-space'))).data, '#core-service');
    expect(tester.widget<Text>(find.byKey(const Key('feed-bar-short-id'))).data, 't5');
    expect(find.byKey(const Key('composer-target-bar')), findsNothing);

    // Switch to Direct Bot -> Region 1 renders {Bot} · {machine}, Region 5 shows To bar
    await ctrl.selectSession('dori://local');
    await tester.pumpAndSettle();
    expect(tester.widget<Text>(find.byKey(const Key('top-loc-bot'))).data, 'Direct Bot');
    expect(tester.widget<Text>(find.byKey(const Key('top-loc-machine'))).data, 'local');
    expect(find.byKey(const Key('composer-target-bar')), findsOneWidget);
  });
}
