import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:herdr_chat_mobile/src/app_controller.dart';
import 'package:herdr_chat_mobile/src/models.dart';
import 'package:herdr_chat_mobile/src/theme.dart';
import 'package:herdr_chat_mobile/src/widgets/composer_banners.dart';
import 'package:herdr_chat_mobile/src/widgets/dori_slack_hub.dart';
import 'package:herdr_chat_mobile/src/widgets/feed_chrome.dart';

void main() {
  setUp(() {
    SharedPreferences.setMockInitialValues(<String, Object>{});
  });

  testWidgets('Dori multi-session thread bar, hub tab, and 3-way routing banner support discuss/external/fork', (tester) async {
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

    var closed = false;
    await tester.pumpWidget(MaterialApp(
      theme: buildHerdrTheme(Brightness.dark),
      home: Scaffold(
        body: Column(
          children: [
            DoriThreadFilterBar(controller: c),
            Expanded(
              child: DoriSlackHubView(
                controller: c,
                onCloseDrawer: () => closed = true,
              ),
            ),
          ],
        ),
      ),
    ));
    await tester.pumpAndSettle();

    // Filter bar renders external thread chip
    expect(find.byKey(const Key('dori-filter-thread-0')), findsOneWidget);

    // Hub shows 3 tabs: 허브, 스레드 (1), HC 세션
    await tester.tap(find.byKey(const Key('dori-hub-tab-1')));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('dori-hub-thread-0')), findsOneWidget);
    expect(find.text('HC · ops-lane'), findsOneWidget);

    // Tapping HC 분기 isolates thread in fork mode
    await tester.tap(find.byKey(const Key('dori-hub-th-fork-0')));
    await tester.pumpAndSettle();
    expect(closed, isTrue);
    expect(c.doriThreadKey, 'slack-team|C01|1700.1');
    expect(c.doriReplyMode, 'fork');
    expect(c.doriReplyExternal, isFalse);

    // ComposerRoutingBanner renders 3 modes + linked worker jump chip
    await tester.pumpWidget(MaterialApp(
      theme: buildHerdrTheme(Brightness.dark),
      home: Scaffold(
        body: ComposerRoutingBanner(
          controller: c,
          session: c.doriInfo?.toSession(),
          lockedThread: th,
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
}
