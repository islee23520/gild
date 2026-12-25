import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:herdr_chat_mobile/src/app_controller.dart';
import 'package:herdr_chat_mobile/src/inbox_model.dart';
import 'package:herdr_chat_mobile/src/models.dart';
import 'package:herdr_chat_mobile/src/sidebar_state.dart';
import 'package:herdr_chat_mobile/src/theme.dart';
import 'package:herdr_chat_mobile/src/widgets/session_actions_sheet.dart';
import 'package:herdr_chat_mobile/src/widgets/turn_attachments.dart';

void main() {
  setUp(() {
    SharedPreferences.setMockInitialValues(<String, Object>{});
  });

  test('groupSessionsByProject and groupPriorityThreads share archive rules and keep blocked visible', () {
    const mainSess = TerminalSession(address: 't1', name: 'agy', workspace: 'app', cwd: '/work/app', provider: 'agy', isAgent: true, status: 'done');
    const wtSess = TerminalSession(address: 't2', name: 'codex', workspace: 'app-wt-feat', cwd: '/work/app-wt-feat', provider: 'codex', isAgent: true, status: 'working');
    const blockedSess = TerminalSession(address: 't3', name: 'agy', workspace: 'ops', cwd: '/work/ops', provider: 'agy', isAgent: true, status: 'blocked');

    final groups = groupSessionsByProject([mainSess, wtSess, blockedSess], {'item:t1', 'item:t3'});
    expect(groups.length, 2);
    expect(groups.first.label, 'ops');
    expect(groups.first.blockedCount, 1);
    expect(groups.last.label, 'app');
    expect(groups.last.sessions.map((s) => s.address).toList(), ['t2']);

    final inbox = groupPriorityThreads(rootSessions: [mainSess, wtSess, blockedSess], doriInfo: null, archivedKeys: {'item:t1', 'item:t3'});
    expect(inbox.needsYou.map((s) => s.address).toList(), ['t3']);
    expect(inbox.working.map((s) => s.address).toList(), ['t2']);
    expect(inbox.recent, isEmpty);
  });

  testWidgets('ConfirmCloseButton requires two taps like Desktop closeBtn and TurnAttachmentsStrip shows inline approve', (tester) async {
    var closed = 0;
    final ctrl = HerdrAppController(initialDemoMode: true);
    await ctrl.init(enablePolling: false);
    const turn = ChatTurn(
      role: 'agent',
      text: 'Plan ready for review',
      artifacts: [
        {'name': 'implementation_plan.md', 'path': '/tmp/implementation_plan.md', 'kind': 'doc', 'requestFeedback': true},
      ],
    );
    await tester.pumpWidget(MaterialApp(
      theme: buildHerdrTheme(Brightness.dark),
      home: Scaffold(
        body: Column(children: [
          TurnAttachmentsStrip(controller: ctrl, turn: turn),
          ConfirmCloseButton(onConfirm: () => closed += 1),
        ]),
      ),
    ));
    expect(find.text('implementation_plan.md'), findsOneWidget);
    expect(find.text('승인'), findsOneWidget);

    await tester.tap(find.byIcon(Icons.close_rounded));
    await tester.pump();
    expect(closed, 0);
    expect(find.text('닫기?'), findsOneWidget);

    await tester.tap(find.text('닫기?'));
    await tester.pump();
    expect(closed, 1);
    ctrl.dispose();
  });
}
