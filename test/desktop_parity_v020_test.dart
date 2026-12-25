import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:herdr_chat_mobile/src/app_controller.dart';
import 'package:herdr_chat_mobile/src/models.dart';
import 'package:herdr_chat_mobile/src/sidebar_state.dart';
import 'package:herdr_chat_mobile/src/theme.dart';
import 'package:herdr_chat_mobile/src/widgets/turn_attachments.dart';

void main() {
  setUp(() {
    SharedPreferences.setMockInitialValues(<String, Object>{});
  });
  test('groupSessionsByProject groups worktrees, respects archive, and keeps blocked sessions visible', () {
    const mainSess = TerminalSession(address: 't1', name: 'agy', workspace: 'app', cwd: '/work/app', provider: 'agy', isAgent: true, status: 'done');
    const wtSess = TerminalSession(address: 't2', name: 'codex', workspace: 'app-wt-feat', cwd: '/work/app-wt-feat', provider: 'codex', isAgent: true, status: 'working');
    const blockedSess = TerminalSession(address: 't3', name: 'agy', workspace: 'ops', cwd: '/work/ops', provider: 'agy', isAgent: true, status: 'blocked');

    final groups = groupSessionsByProject([mainSess, wtSess, blockedSess], {'item:t1', 'item:t3'});
    expect(groups.length, 2);
    expect(groups.first.label, 'ops');
    expect(groups.first.blockedCount, 1);
    expect(groups.last.label, 'app');
    expect(groups.last.sessions.map((s) => s.address).toList(), ['t2']);
  });

  testWidgets('TurnAttachmentsStrip renders inline approve button for requestFeedback artifacts', (tester) async {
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
      home: Scaffold(body: TurnAttachmentsStrip(controller: ctrl, turn: turn)),
    ));
    expect(find.text('implementation_plan.md'), findsOneWidget);
    expect(find.text('승인'), findsOneWidget);
    ctrl.dispose();
  });
}
