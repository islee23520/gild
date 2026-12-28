import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:herdr_chat_mobile/src/agent_summon.dart';
import 'package:herdr_chat_mobile/src/app_controller.dart';
import 'package:herdr_chat_mobile/src/herdr_sidebar_model.dart';
import 'package:herdr_chat_mobile/src/keyboard_shortcuts.dart';
import 'package:herdr_chat_mobile/src/models.dart';
import 'package:herdr_chat_mobile/src/theme.dart';
import 'package:herdr_chat_mobile/src/widgets/answer_card.dart';
import 'package:herdr_chat_mobile/src/widgets/right_inspector_drawer.dart';

void main() {
  test('parseCrossAgentSummon resolves #workspace, #address, and @address excluding non-agents', () {
    final sessions = [
      const TerminalSession(address: 't1', name: 'gild', workspace: 'gild', provider: 'agy', isAgent: true, status: 'working'),
      const TerminalSession(address: 'macbook/t2', machine: 'macbook', name: 'cura', workspace: 'cura-platform', provider: 'agy', isAgent: true, status: 'idle'),
      const TerminalSession(address: 't3', name: 'mo', workspace: 'gild', provider: 'generic', isAgent: false, status: 'idle'),
    ];
    final byWs = parseCrossAgentSummon('#macbook/cura-platform 상태 알려줘', sessions, activeAddress: 't1');
    expect(byWs, isNotNull);
    expect(byWs!.targetAddress, 'macbook/t2');
    expect(byWs.prompt, '상태 알려줘');

    final byAt = parseCrossAgentSummon('@macbook/t2 빌드 확인', sessions, activeAddress: 't1');
    expect(byAt, isNotNull);
    expect(byAt!.targetAddress, 'macbook/t2');

    expect(parseCrossAgentSummon('#t1 자기호출', sessions, activeAddress: 't1'), isNull);
    expect(parseCrossAgentSummon('#t3 비에이전트', sessions, activeAddress: 't1'), isNull);
    expect(parseCrossAgentSummon('@lib/main.dart 확인해줘', sessions, activeAddress: 't1'), isNull);
  });

  test('buildMobileAgentsModel excludes non-agent terminals', () {
    final sessions = [
      const TerminalSession(address: 't1', name: 'agy', workspace: 'gild', provider: 'agy', isAgent: true, status: 'working'),
      const TerminalSession(address: 't2', name: 'mo', workspace: 'gild', provider: 'generic', isAgent: false, status: 'idle'),
    ];
    final groups = buildMobileAgentsModel(sessions: sessions, stableOrder: true);
    final all = groups.expand((g) => g.items).toList();
    expect(all.length, 1);
    expect(all.first.address, 't1');
  });

  testWidgets('NeedsAnswerCard renders multi-question Q 1/2 stepper and submits', (tester) async {
    SharedPreferences.setMockInitialValues(<String, Object>{});
    final ctrl = HerdrAppController(initialDemoMode: true);
    await ctrl.init(enablePolling: false);
    addTearDown(ctrl.dispose);
    ctrl.pendingPrompt = PendingPrompt.fromJson({
      'kind': 'questions',
      'title': '첫 번째 질문입니다',
      'questions': [
        {
          'question': '첫 번째 질문입니다',
          'multi': false,
          'options': [
            {'index': 1, 'label': '옵션 A', 'recommended': true, 'keys': ['1', 'enter']},
            {'index': 2, 'label': '옵션 B', 'recommended': false, 'keys': ['2', 'enter']},
          ],
        },
        {
          'question': '두 번째 질문입니다',
          'multi': false,
          'options': [
            {'index': 1, 'label': '옵션 C', 'recommended': true, 'keys': ['1', 'enter']},
            {'index': 2, 'label': '옵션 D', 'recommended': false, 'keys': ['2', 'enter']},
          ],
        },
      ],
    });

    await tester.pumpWidget(MaterialApp(home: Scaffold(body: NeedsAnswerCard(controller: ctrl))));
    expect(find.byKey(const Key('answer-question-step-badge')), findsOneWidget);
    expect(find.text('Q 1/2'), findsOneWidget);
    expect(find.text('첫 번째 질문입니다'), findsOneWidget);

    await tester.tap(find.byKey(const Key('answer-option-1')));
    await tester.pump();
    expect(find.text('Q 2/2'), findsOneWidget);
    expect(find.text('두 번째 질문입니다'), findsOneWidget);

    await tester.tap(find.byKey(const Key('answer-option-2')));
    await tester.pump();
    // Last single-select question auto-submits and optimistically dismisses immediately
    expect(find.byKey(const Key('answer-option-2')), findsNothing);
    await tester.pumpAndSettle(const Duration(seconds: 2));
    expect(ctrl.pendingPrompt, isNull);
  });

  testWidgets('Desktop-parity keyboard shortcuts dispatch on Mobile/iPad', (tester) async {
    final fired = <String>[];
    final bindings = buildDesktopParityShortcutBindings(
      onToggleThread: () => fired.add('toggle-thread'),
      onAgentPrev: () => fired.add('agent-prev'),
      onAgentNext: () => fired.add('agent-next'),
      onSpacePrev: () => fired.add('space-prev'),
      onSpaceNext: () => fired.add('space-next'),
      onTabPrev: () => fired.add('tab-prev'),
      onTabNext: () => fired.add('tab-next'),
      onSelectTabIndex: (i) => fired.add('tab-$i'),
      onFocusInput: () => fired.add('focus-input'),
      onResume: () => fired.add('resume'),
      onLatest: () => fired.add('latest'),
      onNewChat: () => fired.add('new-chat'),
      onToggleVoice: () => fired.add('voice'),
      onToggleSidebar: () => fired.add('sidebar'),
      onShowHelp: () => fired.add('help'),
    );

    await tester.pumpWidget(
      MaterialApp(
        home: CallbackShortcuts(
          bindings: bindings,
          child: const Focus(autofocus: true, child: Scaffold(body: SizedBox.expand())),
        ),
      ),
    );
    await tester.pump();

    await tester.sendKeyDownEvent(LogicalKeyboardKey.controlLeft);
    await tester.sendKeyDownEvent(LogicalKeyboardKey.shiftLeft);
    await tester.sendKeyEvent(LogicalKeyboardKey.backslash);
    await tester.sendKeyUpEvent(LogicalKeyboardKey.shiftLeft);
    await tester.sendKeyUpEvent(LogicalKeyboardKey.controlLeft);

    await tester.sendKeyDownEvent(LogicalKeyboardKey.altLeft);
    await tester.sendKeyEvent(LogicalKeyboardKey.digit2);
    await tester.sendKeyUpEvent(LogicalKeyboardKey.altLeft);

    await tester.sendKeyDownEvent(LogicalKeyboardKey.controlLeft);
    await tester.sendKeyDownEvent(LogicalKeyboardKey.shiftLeft);
    await tester.sendKeyEvent(LogicalKeyboardKey.keyI);
    await tester.sendKeyUpEvent(LogicalKeyboardKey.shiftLeft);
    await tester.sendKeyUpEvent(LogicalKeyboardKey.controlLeft);

    await tester.sendKeyDownEvent(LogicalKeyboardKey.altLeft);
    await tester.sendKeyDownEvent(LogicalKeyboardKey.shiftLeft);
    await tester.sendKeyEvent(LogicalKeyboardKey.arrowDown);
    await tester.sendKeyUpEvent(LogicalKeyboardKey.shiftLeft);
    await tester.sendKeyUpEvent(LogicalKeyboardKey.altLeft);

    expect(fired, containsAll(['toggle-thread', 'tab-1', 'focus-input', 'agent-next']));
  });

  testWidgets('RightInspectorDrawer Tools tab scopes tools to active workspace, embeds NativeTerminalView, and expands', (tester) async {
    SharedPreferences.setMockInitialValues(<String, Object>{});
    final c = HerdrAppController(initialDemoMode: true);
    await c.init(enablePolling: false);
    addTearDown(c.dispose);
    final activeWs = c.activeSession?.workspace ?? 'herdr-chat-mobile';
    final activeMach = c.activeSession?.machine;
    c.terminals = [
      ...c.terminals,
      TerminalSession(address: 't99', machine: activeMach, name: 'mo', workspace: activeWs, provider: 'generic', isAgent: false, status: 'idle'),
      const TerminalSession(address: 'remote-x/t77', machine: 'remote-x', name: 'htop', workspace: 'unrelated-ws', provider: 'generic', isAgent: false, status: 'idle'),
    ];
    c.setInspectorTab(InspectorTab.tools);

    await tester.pumpWidget(
      MaterialApp(
        theme: buildHerdrTheme(Brightness.dark),
        home: Scaffold(body: RightInspectorDrawer(controller: c, isPermanent: true)),
      ),
    );
    await tester.pumpAndSettle();

    expect(find.byKey(const Key('inspector-tools-list')), findsOneWidget);
    expect(find.byKey(const ValueKey('inspector-tool-row-t99')), findsOneWidget);
    expect(find.byKey(const ValueKey('inspector-tool-row-remote-x/t77')), findsNothing);
    expect(find.byKey(const ValueKey('inspector-tool-native-term-t99')), findsOneWidget);
    expect(find.byKey(const Key('native-terminal-screen')), findsOneWidget);

    await tester.tap(find.byKey(const ValueKey('inspector-tool-row-t99')));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('inspector-tool-expand-btn')));
    await tester.pumpAndSettle();
    expect(c.activeAddress, 't99');
    expect(c.activeViewMode, ChatViewMode.terminal);
  });
}
