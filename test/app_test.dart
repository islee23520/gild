import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:herdr_chat_mobile/main.dart';
import 'package:herdr_chat_mobile/src/app_controller.dart';
import 'package:herdr_chat_mobile/src/widgets/markdown_view.dart';

void main() {
  setUp(() {
    SharedPreferences.setMockInitialValues(<String, Object>{});
  });

  test('parseMarkdownBlocks parses headings, code fences, GFM tables, and bullet lists', () {
    final blocks = parseMarkdownBlocks(
      '### Title\n\n```dart\nfinal x = 1;\n```\n\n| Col A | Col B |\n| --- | --- |\n| 1 | 2 |\n\n- item one\n- item two\n',
    );
    expect(blocks.length, 4);
    expect(blocks[0], isA<MdHeading>());
    expect(blocks[1], isA<MdCode>());
    expect(blocks[2], isA<MdTable>());
    expect(blocks[3], isA<MdList>());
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

  testWidgets('Unified bottom statusbar renders in both Chat and Terminal modes and Send dispatches message', (tester) async {
    tester.view.physicalSize = const Size(1280, 900);
    tester.view.devicePixelRatio = 1.0;
    addTearDown(tester.view.resetPhysicalSize);

    final ctrl = HerdrAppController(initialDemoMode: true);
    await ctrl.init(enablePolling: false);
    addTearDown(ctrl.dispose);

    await tester.pumpWidget(HerdrChatMobileApp(controller: ctrl));
    await tester.pumpAndSettle();

    expect(find.byKey(const Key('unified-bottom-statusbar')), findsOneWidget);
    expect(find.text('Gemini Carbon (High)'), findsWidgets);
    expect(find.text('⚡ ULW'), findsOneWidget);

    // Flip to Terminal mode and verify bottom statusbar stays visible at the bottom
    await tester.tap(find.text('Term'));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('native-terminal-screen')), findsOneWidget);
    expect(find.byKey(const Key('unified-bottom-statusbar')), findsOneWidget);

    // Flip back to Chat mode and send a message
    await tester.tap(find.text('Chat'));
    await tester.pumpAndSettle();
    await tester.enterText(find.byKey(const Key('chat-composer-input')), '모바일 전송 테스트');
    await tester.pump();
    await tester.tap(find.byKey(const Key('chat-send-button')));
    await tester.pumpAndSettle();
    expect(find.text('모바일 전송 테스트'), findsOneWidget);
  });

  testWidgets('Blocked session renders NEEDS ANSWER card and Direct Bot isolates Slack threads with real names', (tester) async {
    tester.view.physicalSize = const Size(1280, 900);
    tester.view.devicePixelRatio = 1.0;
    addTearDown(tester.view.resetPhysicalSize);

    final ctrl = HerdrAppController(initialDemoMode: true);
    await ctrl.init(enablePolling: false);
    addTearDown(ctrl.dispose);

    await tester.pumpWidget(HerdrChatMobileApp(controller: ctrl));
    await tester.pumpAndSettle();

    // Switch to blocked session -> NEEDS ANSWER card appears
    await ctrl.selectSession('workstation-a/t5');
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('needs-answer-card')), findsOneWidget);
    expect(find.textContaining('배포 타겟 환경을 선택해 주세요'), findsOneWidget);

    // Switch to Direct Bot -> right inspector shows Slack Hub with #release-ops
    await ctrl.selectSession('dori://local');
    await tester.pumpAndSettle();
    expect(find.textContaining('#release-ops'), findsWidgets);
  });
}
