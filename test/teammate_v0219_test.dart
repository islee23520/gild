import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:herdr_chat_mobile/main.dart';
import 'package:herdr_chat_mobile/src/app_controller.dart';
import 'package:herdr_chat_mobile/src/teammate_avatars.dart';
import 'package:herdr_chat_mobile/src/widgets/right_inspector_drawer.dart';

void main() {
  setUp(() => SharedPreferences.setMockInitialValues(<String, Object>{}));

  test('kTeammateCast FNV-1a mapping is deterministic and matches Desktop seed hashing', () {
    expect(kTeammateCast.length, 8);
    final a = teammateForKey('t1a');
    final b = teammateForKey('t1a');
    expect(a.id, b.id);
    expect(fnv1a32('t1a'), 3145770005);
    final ids = {for (final k in ['t1a', 't2b', 't3c', 't4d', 't5e', 't6f', 't7g', 't8h', 't9i', 't10j']) teammateForKey(k).id};
    expect(ids.length, greaterThanOrEqualTo(4));
  });

  test('parseDoriSummonCommand matches @Direct Bot, @dori, @도리 and custom direct label', () {
    expect(parseDoriSummonCommand('@Direct Bot 배포 상태 확인해줘')?.prompt, '배포 상태 확인해줘');
    expect(parseDoriSummonCommand('@dori check status')?.prompt, 'check status');
    expect(parseDoriSummonCommand('@도리 이거 같이 봐줘')?.prompt, '이거 같이 봐줘');
    expect(parseDoriSummonCommand('@MyBot check', doriLabel: 'MyBot')?.prompt, 'check');
    expect(parseDoriSummonCommand('@lib/main.dart 파일 확인'), isNull);
    expect(parseDoriSummonCommand('일반 메시지'), isNull);
  });

  test('resolveAdjacentToolsTab steps cleanly through all Tools tabs', () {
    expect(resolveAdjacentToolsTab(InspectorTab.overview, 1), InspectorTab.artifacts);
    expect(resolveAdjacentToolsTab(InspectorTab.overview, -1), isNull);
    expect(resolveAdjacentToolsTab(InspectorTab.artifacts, 1), InspectorTab.dag);
    expect(resolveAdjacentToolsTab(InspectorTab.config, 1), isNull);
    expect(resolveAdjacentToolsTab(InspectorTab.diff, 1), InspectorTab.todos);
  });

  testWidgets('Tools tab switches sub-tabs on horizontal swipe & @Direct Bot summons Direct Bot inline in any agent session', (tester) async {
    tester.view.physicalSize = const Size(412, 915);
    tester.view.devicePixelRatio = 1.0;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);

    final ctrl = HerdrAppController(initialDemoMode: true);
    await ctrl.init(enablePolling: false);
    addTearDown(ctrl.dispose);

    await tester.pumpWidget(HerdrChatMobileApp(controller: ctrl));
    await tester.pumpAndSettle();

    // 1. Summon Direct Bot inline inside an agent session via @Direct Bot
    final activeAddr = ctrl.activeAddress!;
    expect(activeAddr.startsWith('dori://'), isFalse);
    await tester.enterText(find.byKey(const Key('chat-composer-input')), '@Direct Bot 현재 빌드 체크해줘');
    await tester.tap(find.byKey(const Key('chat-send-button')));
    await tester.pumpAndSettle();
    expect(ctrl.summonedTurnsFor(activeAddr).length, 2);
    expect(find.textContaining('Direct 합류'), findsOneWidget);
    expect(find.text('→ 이 세션에 전달'), findsOneWidget);

    // 2. Switch to Tools tab and swipe LEFT -> moves from overview -> artifacts -> dag
    await tester.tap(find.byKey(const Key('mobile-nav-changes')));
    await tester.pumpAndSettle();
    expect(ctrl.inspectorTab, InspectorTab.overview);
    final swipeRect = tester.getRect(find.byKey(const Key('tools-horizontal-swipe-zone')));
    await tester.dragFrom(swipeRect.center, const Offset(-140, 0));
    await tester.pumpAndSettle();
    expect(ctrl.inspectorTab, InspectorTab.artifacts);
    await tester.dragFrom(swipeRect.center, const Offset(-140, 0));
    await tester.pumpAndSettle();
    expect(ctrl.inspectorTab, InspectorTab.dag);
    await tester.dragFrom(swipeRect.center, const Offset(140, 0));
    await tester.pumpAndSettle();
    expect(ctrl.inspectorTab, InspectorTab.artifacts);
  });
}
