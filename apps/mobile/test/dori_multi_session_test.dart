import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:herdr_chat_mobile/src/app_controller.dart';
import 'package:herdr_chat_mobile/src/models.dart';
import 'package:herdr_chat_mobile/src/theme.dart';
import 'package:herdr_chat_mobile/src/widgets/chat_feed_view.dart';
import 'package:herdr_chat_mobile/src/widgets/composer_banners.dart';
import 'package:herdr_chat_mobile/src/widgets/dori_inline_thread_card.dart';
import 'package:herdr_chat_mobile/src/widgets/dori_slack_hub.dart';
import 'package:herdr_chat_mobile/src/widgets/dori_threads_inbox.dart';
import 'package:herdr_chat_mobile/src/widgets/feed_chrome.dart';

void main() {
  setUp(() {
    SharedPreferences.setMockInitialValues(<String, Object>{});
  });

  testWidgets('Dori multi-session keeps top bar clean (3 tabs), renders ordered vertical Thread Inbox, and supports discuss/external/fork', (tester) async {
    final c = HerdrAppController(initialDemoMode: true);
    addTearDown(c.dispose);
    await c.init(enablePolling: false);

    final th = DoriSlackThread.fromJson({
      'key': 'slack-team|C01|1700.1',
      'source': 'slack-team',
      'channel': 'C01',
      'channelName': '#ops',
      'thread': '1700.1',
      'topic': 'Login check',
      'externalCount': 2,
      'followupCount': 1,
      'lastPreview': 'Check session TTL',
      'linkedLane': {
        'key': 'ops-lane',
        'title': 'Ops worker',
        'address': 'host-a/t12',
        'status': 'working',
      },
    });
    expect(th.hasLinkedLane, isTrue);
    expect(th.linkedLaneAddress, 'host-a/t12');

    c.doriThreads = [th];

    await tester.pumpWidget(MaterialApp(
      theme: buildHerdrTheme(Brightness.dark),
      home: Scaffold(
        body: Column(
          children: [
            DoriThreadFilterBar(controller: c),
            Expanded(child: DoriThreadsInbox(controller: c)),
          ],
        ),
      ),
    ));
    await tester.pumpAndSettle();

    // Top bar has strictly 3 clean tabs (no horizontal thread pills clutter)
    expect(find.byKey(const Key('dori-filter-direct-tab')), findsOneWidget);
    expect(find.byKey(const Key('dori-filter-threads-tab')), findsOneWidget);
    expect(find.byKey(const Key('dori-filter-all-tab')), findsOneWidget);
    expect(find.byKey(const Key('dori-filter-thread-0')), findsNothing);

    // Vertical ordered Thread Inbox renders recent & channel sort toggles and numbered cards
    expect(find.byKey(const Key('dori-threads-inbox')), findsOneWidget);
    expect(find.byKey(const Key('dori-inbox-sort-recent')), findsOneWidget);
    expect(find.byKey(const Key('dori-inbox-sort-channel')), findsOneWidget);
    expect(find.byKey(const Key('dori-inbox-card-0')), findsOneWidget);
    expect(find.text('HC · ops-lane'), findsOneWidget);

    await tester.tap(find.byKey(const Key('dori-inbox-sort-channel')));
    await tester.pumpAndSettle();
    expect(find.text('#ops · slack-team (1)'), findsOneWidget);

    await tester.tap(find.byKey(const Key('dori-inbox-fork-0')));
    await tester.pumpAndSettle();
    expect(c.doriThreadKey, 'slack-team|C01|1700.1');
    expect(c.doriReplyMode, 'fork');
    expect(c.doriReplyExternal, isFalse);

    // Hub drawer still exposes 3 tabs + ComposerRoutingBanner renders 3 modes + linked worker chip
    await tester.pumpWidget(MaterialApp(
      theme: buildHerdrTheme(Brightness.dark),
      home: Scaffold(
        body: Column(
          children: [
            ComposerRoutingBanner(controller: c, session: c.doriInfo?.toSession(), lockedThread: th),
            Expanded(child: DoriSlackHubView(controller: c, onCloseDrawer: () {})),
          ],
        ),
      ),
    ));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('dori-banner-mode-discuss')), findsOneWidget);
    expect(find.byKey(const Key('dori-banner-mode-external')), findsOneWidget);
    expect(find.byKey(const Key('dori-banner-mode-fork')), findsOneWidget);
    expect(find.byKey(const Key('dori-banner-open-lane')), findsOneWidget);

    await tester.tap(find.byKey(const Key('dori-banner-mode-external')));
    await tester.pumpAndSettle();
    expect(c.doriReplyMode, 'external');
    expect(c.doriReplyExternal, isTrue);
    expect(tester.takeException(), isNull);
  });

  testWidgets('GoNow Direct renders Slack threads inline with expandable nested comment replies without leaving Direct', (tester) async {
    final c = HerdrAppController(initialDemoMode: true);
    addTearDown(c.dispose);
    await c.init(enablePolling: false);

    final doriAddr = c.doriInfo?.address ?? 'dori://local';
    c.activeAddress = doriAddr;
    c.turnsAddress = doriAddr;
    c.doriSourceFilter = 'direct';
    c.doriThreadKey = null;
    c.doriThreads = [
      DoriSlackThread.fromJson({
        'key': 'slack-team|D01|1700.1',
        'source': 'slack-team',
        'channel': 'D01',
        'channelName': 'DM @kim',
        'thread': '1700.1',
        'topic': '쿠키 만료 8시간 맞나요?',
        'linkedLane': {
          'key': 'cookie-lane',
          'title': 'Cookie worker',
          'address': 'host-a/t4',
          'status': 'working',
        },
      }),
    ];
    c.turns = const [
      ChatTurn(role: 'user', text: '오늘 일정 알려줘', at: '2026-12-28T10:00:00Z'),
      ChatTurn(
        role: 'user',
        text: '쿠키 만료 8시간 맞나요?',
        at: '2026-12-28T10:05:00Z',
        source: 'slack-team',
        channel: 'D01',
        channelName: 'DM @kim',
        thread: '1700.1',
        threadKey: 'slack-team|D01|1700.1',
        sender: 'kim',
        external: true,
      ),
      ChatTurn(
        role: 'agent',
        text: '네 8시간 유지로 확인했습니다.',
        at: '2026-12-28T10:06:00Z',
        source: 'slack-team',
        channel: 'D01',
        channelName: 'DM @kim',
        thread: '1700.1',
        threadKey: 'slack-team|D01|1700.1',
        external: true,
      ),
      ChatTurn(
        role: 'user',
        text: '[외부메신저 참고 | slack-team · D01 · 1700.1]\n내부 Redis TTL도 같이 점검해줘',
        at: '2026-12-28T10:07:00Z',
        threadKey: 'slack-team|D01|1700.1',
      ),
    ];

    final entries = buildDirectTimelineEntries(c.turns, c.doriThreads);
    expect(entries.length, 2);
    expect(entries[0].turn?.text, '오늘 일정 알려줘');
    expect(entries[1].isInlineThread, isTrue);
    expect(entries[1].inlineThread!.replies.length, 2);

    await tester.pumpWidget(MaterialApp(
      theme: buildHerdrTheme(Brightness.dark),
      home: Scaffold(body: ChatFeedView(controller: c)),
    ));
    await tester.pumpAndSettle();

    // Parent card + collapsed reply count strip visible inline right inside Direct!
    expect(find.byKey(const ValueKey('dori-inline-thread-1')), findsOneWidget);
    expect(find.text('댓글 2개'), findsOneWidget);
    expect(find.byKey(const ValueKey('dori-inline-reply-1-0')), findsNothing);

    // Tap to expand nested comments inline
    await tester.tap(find.byKey(const ValueKey('dori-inline-toggle-1')));
    await tester.pumpAndSettle();
    expect(find.byKey(const ValueKey('dori-inline-reply-1-0')), findsOneWidget);
    expect(find.byKey(const ValueKey('dori-inline-reply-1-1')), findsOneWidget);

    // Tapping inline reply keeps doriSourceFilter == 'direct' and locks composer to the thread
    await tester.tap(find.byKey(const ValueKey('dori-inline-reply-ext-1')));
    await tester.pumpAndSettle();
    expect(c.doriSourceFilter, 'direct');
    expect(c.doriThreadKey, isNull);
    expect(c.doriInlineReplyKey, 'slack-team|D01|1700.1');
    expect(c.doriReplyMode, 'external');
    expect(c.activeDoriReplyThread?.key, 'slack-team|D01|1700.1');
    expect(tester.takeException(), isNull);
  });
}
