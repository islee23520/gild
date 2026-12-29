import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:herdr_chat_mobile/src/app_controller.dart';
import 'package:herdr_chat_mobile/src/dori_inbox_policy.dart';
import 'package:herdr_chat_mobile/src/models.dart';
import 'package:herdr_chat_mobile/src/theme.dart';
import 'package:herdr_chat_mobile/src/widgets/dori_threads_inbox.dart';

void main() {
  setUp(() {
    SharedPreferences.setMockInitialValues(<String, Object>{});
  });

  test('classifyDoriThread partitions needs_you vs auto-done and guards bot-only-auto against dual tags', () {
    final thPending = DoriSlackThread.fromJson({
      'key': 'slack|C01|1',
      'source': 'slack',
      'channel': 'C01',
      'channelName': '#ops',
      'thread': '1',
      'topic': '릴리스 승인 확인 부탁?',
      'externalCount': 1,
    });
    final thResolved = DoriSlackThread.fromJson({
      'key': 'slack|C01|2',
      'source': 'slack',
      'channel': 'C01',
      'channelName': '#ops',
      'thread': '2',
      'topic': '상태 확인',
      'externalCount': 2,
    });
    final thDual = DoriSlackThread.fromJson({
      'key': 'slack|C01|3',
      'source': 'slack',
      'channel': 'C01',
      'channelName': '#ops',
      'thread': '3',
      'topic': '@alice @direct-bot 검토 부탁',
      'externalCount': 1,
    });
    final turns = const [
      ChatTurn(role: 'user', text: '릴리스 승인 확인 부탁?', external: true, threadKey: 'slack|C01|1'),
      ChatTurn(role: 'user', text: '상태 확인', external: true, threadKey: 'slack|C01|2'),
      ChatTurn(role: 'agent', text: '모든 서비스 정상입니다.', external: true, threadKey: 'slack|C01|2'),
      ChatTurn(role: 'user', text: '@alice @direct-bot 확인해 주세요', external: true, threadKey: 'slack|C01|3'),
    ];

    final part = partitionDoriThreads([thPending, thResolved, thDual], turns, const DoriInboxState());
    expect(part.needsYou.map((e) => e.thread.key), ['slack|C01|1', 'slack|C01|3']);
    expect(part.done.map((e) => e.thread.key), ['slack|C01|2']);
    expect(part.needsYou.first.triage.needsDraft, isTrue);

    final dualUnderAuto = classifyDoriThread(
      thDual,
      [turns.last],
      const DoriInboxState(),
      policy: DoriReplyPolicy.botOnlyAuto,
    );
    expect(dualUnderAuto.dualTag, isTrue);
    expect(dualUnderAuto.autoEligible, isFalse);
    expect(dualUnderAuto.needsDraft, isTrue);

    final ro = classifyDoriThread(
      thPending,
      [turns.first],
      const DoriInboxState(),
      policy: DoriReplyPolicy.readOnly,
    );
    expect(ro.needsDraft, isFalse);
    expect(ro.draftText, isEmpty);

    // Parenthesized user mention must trigger dualTag (no bypass)
    final thParen = DoriSlackThread.fromJson({
      'key': 'slack|C01|4',
      'source': 'slack',
      'channel': 'C01',
      'channelName': '#ops',
      'thread': '4',
      'topic': '(@alice) @direct-bot 로그 공유합니다',
      'externalCount': 1,
    });
    final parenRes = classifyDoriThread(
      thParen,
      const [ChatTurn(role: 'user', text: '(@alice) @direct-bot 로그 공유합니다', external: true, threadKey: 'slack|C01|4')],
      const DoriInboxState(),
      policy: DoriReplyPolicy.botOnlyAuto,
    );
    expect(parenRes.dualTag, isTrue);
    expect(parenRes.autoEligible, isFalse);

    // Substring of botLabel (@direct) must not match Direct Bot
    final thPartial = DoriSlackThread.fromJson({
      'key': 'slack|C01|5',
      'source': 'slack',
      'channel': 'C01',
      'channelName': '#ops',
      'thread': '5',
      'topic': '@direct 오늘 작업 공유합니다',
      'externalCount': 1,
    });
    final partialRes = classifyDoriThread(
      thPartial,
      const [ChatTurn(role: 'user', text: '@direct 오늘 작업 공유합니다', external: true, threadKey: 'slack|C01|5')],
      const DoriInboxState(),
      policy: DoriReplyPolicy.botOnlyAuto,
    );
    expect(partialRes.botOnlyTag, isFalse);
    expect(partialRes.autoEligible, isFalse);

    // Bot asking owner without '?' still stays needsYou
    final botAskRes = classifyDoriThread(
      thPending,
      const [
        ChatTurn(role: 'user', text: '초안 검토', external: true, threadKey: 'slack|C01|1'),
        ChatTurn(role: 'agent', text: '이대로 보내도 될까요.', external: false, threadKey: 'slack|C01|1'),
      ],
      const DoriInboxState(),
    );
    expect(botAskRes.bucket, DoriThreadBucket.needsYou);
  });

  testWidgets('DoriThreadsInbox renders 3-tier policy toggle, Needs You / Done buckets, Done & Clear Done, and 1-click draft actions', (tester) async {
    final c = HerdrAppController(initialDemoMode: true);
    addTearDown(c.dispose);
    await c.init(enablePolling: false);

    final th1 = DoriSlackThread.fromJson({
      'key': 'slack|C01|10',
      'source': 'slack',
      'channel': 'C01',
      'channelName': '#ops',
      'thread': '10',
      'topic': '장애 복구 확인 부탁?',
      'externalCount': 1,
    });
    final th2 = DoriSlackThread.fromJson({
      'key': 'slack|C01|20',
      'source': 'slack',
      'channel': 'C01',
      'channelName': '#ops',
      'thread': '20',
      'topic': '빌드 로그 요청',
      'externalCount': 2,
    });
    c.doriThreads = [th1, th2];
    c.turns = const [
      ChatTurn(role: 'user', text: '장애 복구 확인 부탁?', external: true, threadKey: 'slack|C01|10'),
      ChatTurn(role: 'user', text: '빌드 로그 요청', external: true, threadKey: 'slack|C01|20'),
      ChatTurn(role: 'agent', text: '로그 전달 완료했습니다.', external: true, threadKey: 'slack|C01|20'),
    ];

    await tester.pumpWidget(
      ListenableBuilder(
        listenable: c,
        builder: (_, _) => MaterialApp(
          theme: buildHerdrTheme(Brightness.dark),
          home: Scaffold(body: DoriThreadsInbox(controller: c)),
        ),
      ),
    );
    await tester.pumpAndSettle();

    // Default policy is draftApprove; th1 in Needs You with draft actions, th2 auto-classified Done
    expect(c.doriReplyPolicy, DoriReplyPolicy.draftApprove);
    expect(find.byKey(const Key('dori-policy-readOnly')), findsOneWidget);
    expect(find.byKey(const Key('dori-policy-draftApprove')), findsOneWidget);
    expect(find.byKey(const Key('dori-policy-botOnlyAuto')), findsOneWidget);
    expect(find.text('확인 필요 (1)'), findsOneWidget);
    expect(find.text('처리됨 (1)'), findsOneWidget);
    expect(find.byKey(const Key('dori-inbox-approve-0')), findsOneWidget);
    expect(find.byKey(const Key('dori-inbox-edit-0')), findsOneWidget);

    // Switch to readOnly -> hides draft approve button
    await tester.tap(find.byKey(const Key('dori-policy-readOnly')));
    await tester.pumpAndSettle();
    expect(c.doriReplyPolicy, DoriReplyPolicy.readOnly);
    expect(find.byKey(const Key('dori-inbox-approve-0')), findsNothing);

    // Switch back to draftApprove & mark th1 done -> Inbox Zero!
    await tester.tap(find.byKey(const Key('dori-policy-draftApprove')));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('dori-inbox-done-0')));
    await tester.pumpAndSettle();
    expect(find.text('확인 필요 (0)'), findsOneWidget);
    expect(find.text('처리됨 (2)'), findsOneWidget);

    // Clear Done empties the Done bucket
    await tester.tap(find.byKey(const Key('dori-clear-done-btn')));
    await tester.pumpAndSettle();
    expect(find.text('처리됨 (0)'), findsOneWidget);
  });

  testWidgets('DoriThreadsInbox channel sort with 2+ channels renders unique card keys without duplicate-key errors', (tester) async {
    final c = HerdrAppController(initialDemoMode: true);
    addTearDown(c.dispose);
    await c.init(enablePolling: false);

    c.doriThreads = [
      DoriSlackThread.fromJson({
        'key': 'slack|C01|101',
        'source': 'slack',
        'channel': 'C01',
        'channelName': '#ops',
        'thread': '101',
        'topic': '운영 알림 확인?',
        'externalCount': 1,
      }),
      DoriSlackThread.fromJson({
        'key': 'slack|C02|202',
        'source': 'slack',
        'channel': 'C02',
        'channelName': '#dev',
        'thread': '202',
        'topic': 'PR 리뷰 부탁?',
        'externalCount': 1,
      }),
    ];
    c.turns = const [
      ChatTurn(role: 'user', text: '운영 알림 확인?', external: true, threadKey: 'slack|C01|101'),
      ChatTurn(role: 'user', text: 'PR 리뷰 부탁?', external: true, threadKey: 'slack|C02|202'),
    ];

    await tester.pumpWidget(
      ListenableBuilder(
        listenable: c,
        builder: (_, _) => MaterialApp(
          theme: buildHerdrTheme(Brightness.dark),
          home: Scaffold(body: DoriThreadsInbox(controller: c)),
        ),
      ),
    );
    await tester.pumpAndSettle();

    await tester.tap(find.byKey(const Key('dori-inbox-sort-channel')));
    await tester.pumpAndSettle();

    expect(find.byKey(const Key('dori-inbox-card-0')), findsOneWidget);
    expect(find.byKey(const Key('dori-inbox-card-1')), findsOneWidget);
  });

  test('sendOneClickDoriDraft & editDoriDraftInComposer work from non-dori session and readOnly blocks external reply', () async {
    final c = HerdrAppController(initialDemoMode: true);
    addTearDown(c.dispose);
    await c.init(enablePolling: false);

    final th = DoriSlackThread.fromJson({
      'key': 'slack|C01|301',
      'source': 'slack',
      'channel': 'C01',
      'channelName': '#ops',
      'thread': '301',
      'topic': '배포 확인?',
      'externalCount': 1,
    });
    c.doriThreads = [th];
    // Start on a non-dori session
    c.activeAddress = 'local/t1';
    expect(c.activeAddress, 'local/t1');

    // 1-click approve from non-dori session succeeds and marks done without hijacking doriThreadKey
    final sent = await c.sendOneClickDoriDraft(th, '확인했습니다.');
    expect(sent, isTrue);
    expect(c.doriInboxState.doneSigs[th.key], computeDoriThreadSig(th));

    // Edit draft switches to dori:// and populates dori draft (not local/t1)
    c.activeAddress = 'local/t1';
    c.editDoriDraftInComposer(th, '수정할 초안');
    expect(c.activeAddress?.startsWith('dori://'), isTrue);
    expect(c.currentDraft, '수정할 초안');

    // Switching to readOnly downgrades external mode and blocks external reply
    await c.setDoriReplyPolicy(DoriReplyPolicy.readOnly);
    expect(c.doriReplyMode, 'discuss');
    expect(c.doriReplyExternal, isFalse);
    c.setDoriThreadIsolation(th.key, replyMode: 'external');
    expect(c.doriReplyMode, 'discuss');
    expect(c.doriReplyExternal, isFalse);
    expect(await c.sendOneClickDoriDraft(th, '차단되어야 함'), isFalse);
  });
}
