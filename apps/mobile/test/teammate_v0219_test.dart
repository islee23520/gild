import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:herdr_chat_mobile/main.dart';
import 'package:herdr_chat_mobile/src/app_controller.dart';
import 'package:herdr_chat_mobile/src/gonow_attribution.dart';
import 'package:herdr_chat_mobile/src/main_agent_icon.dart';
import 'package:herdr_chat_mobile/src/teammate_avatars.dart';
import 'package:herdr_chat_mobile/src/widgets/dori_avatar_badge.dart';
import 'package:herdr_chat_mobile/src/widgets/main_agent_icon_badge.dart';
import 'package:herdr_chat_mobile/src/widgets/right_inspector_drawer.dart';

void main() {
  setUp(() => SharedPreferences.setMockInitialValues(<String, Object>{}));

  test('kTeammateCast FNV-1a + fmix32 mapping is deterministic and matches Desktop seed hashing 1:1', () {
    expect(kTeammateCast.length, 8);
    final a = teammateForKey('t1a');
    final b = teammateForKey('t1a');
    expect(a.id, b.id);
    expect(fnv1a32('t1a'), 3145770005);
    expect(teammateForKey('t5s').id, 'sion');
    expect(teammateForKey('t150').id, 'yuna');
    expect(teammateForKey('t1hk').id, 'juno');
    expect(teammateForKey('t2m3').id, 'leo');
    expect(teammateForKey('t1gg').id, 'mina');
    final liveSet = {for (final k in ['t5s', 't150', 't1hk', 't2m3', 't1gg']) teammateForKey(k).id};
    expect(liveSet.length, 5);
    final ids = {for (final k in ['t1a', 't2b', 't3c', 't4d', 't5e', 't6f', 't7g', 't8h', 't9i', 't10j']) teammateForKey(k).id};
    expect(ids.length, greaterThanOrEqualTo(4));
  });

  test('parseDoriSummonCommand matches @dori, @도리, @direct and custom direct label', () {
    expect(parseDoriSummonCommand('@direct 배포 상태 확인해줘')?.prompt, '배포 상태 확인해줘');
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
    expect(resolveAdjacentToolsTab(InspectorTab.config, 1), InspectorTab.browser);
    expect(resolveAdjacentToolsTab(InspectorTab.browser, 1), isNull);
    expect(resolveAdjacentToolsTab(InspectorTab.diff, 1), InspectorTab.todos);
  });

  testWidgets('Tools tab switches sub-tabs on horizontal swipe & @dori summons Direct Bot inline in any agent session', (tester) async {
    tester.view.physicalSize = const Size(412, 915);
    tester.view.devicePixelRatio = 1.0;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);

    final ctrl = HerdrAppController(initialDemoMode: true);
    await ctrl.init(enablePolling: false);
    addTearDown(ctrl.dispose);

    await tester.pumpWidget(HerdrChatMobileApp(controller: ctrl));
    await tester.pumpAndSettle();

    // 1. Summon Direct Bot inline inside an agent session via @dori
    final activeAddr = ctrl.activeAddress!;
    expect(activeAddr.startsWith('dori://'), isFalse);
    await tester.enterText(find.byKey(const Key('chat-composer-input')), '@dori 현재 빌드 체크해줘');
    await tester.pump();
    await tester.tap(find.byKey(const Key('chat-send-button')));
    await tester.pumpAndSettle();
    expect(ctrl.summonedTurnsFor(activeAddr).length, 2);
    expect(ctrl.summonedTurnsFor(activeAddr)[0].attributionKind, 'user-call');
    expect(ctrl.summonedTurnsFor(activeAddr)[1].attributionKind, 'gonow-reply');
    expect(find.text('답변'), findsWidgets);
    expect(find.text('→ 담당 에이전트에 작업 요청'), findsOneWidget);

    // Delegate task to session agent & verify typed gonow-to-agent attribution
    await tester.tap(find.text('→ 담당 에이전트에 작업 요청'));
    await tester.pumpAndSettle();
    expect(ctrl.summonedTurnsFor(activeAddr).length, 3);
    expect(ctrl.summonedTurnsFor(activeAddr)[2].attributionKind, 'gonow-to-agent');
    expect(find.text('작업 요청'), findsOneWidget);

    // Unsummoned session stays clean
    expect(ctrl.summonedTurnsFor('workstation-a/t5'), isEmpty);

    // DoriAvatarBadge always renders official Gild default icon without Image.network
    final badge = tester.widgetList<MainAgentIconBadge>(find.byType(MainAgentIconBadge));
    expect(badge.any((b) => b.presetId == kDefaultMainAgentIcon), isTrue);
    expect(find.byWidgetPredicate((w) => w is Image && w.image is NetworkImage), findsNothing);

    // Attribution anti-spoofing, cross-room isolation, private DM filtering, and dedup
    final inv = ctrl.summonedTurnsFor(activeAddr).first.invocationId;
    ctrl.ingestGonowAttributionEvents(activeAddr, [
      {
        'id': '$inv:agent-result:1',
        'invocationId': inv,
        'sessionAddress': activeAddr,
        'kind': 'agent-to-gonow',
        'senderId': activeAddr,
        'recipientId': ctrl.doriInfo?.address ?? 'dori://local',
        'senderLabel': 'herdr-chat-mobile',
        'recipientLabel': 'Direct Bot',
        'replyToId': inv,
        'text': '<thought>internal</thought>\n테스트 수정 완료했습니다.',
        'at': DateTime.now().toIso8601String(),
      },
      // Duplicate ID must be deduplicated
      {
        'id': '$inv:agent-result:1',
        'invocationId': inv,
        'sessionAddress': activeAddr,
        'kind': 'agent-to-gonow',
        'senderId': activeAddr,
        'recipientId': ctrl.doriInfo?.address ?? 'dori://local',
        'text': '테스트 수정 완료했습니다.',
      },
      // Cross-room and private DM leaks must be rejected
      {
        'id': 'leak-room',
        'invocationId': inv,
        'sessionAddress': 'other-box/t99',
        'kind': 'gonow-reply',
        'senderId': 'dori://local',
        'recipientId': 'owner',
        'text': 'leak',
      },
      {
        'id': 'leak-dm',
        'invocationId': inv,
        'sessionAddress': activeAddr,
        'kind': 'gonow-reply',
        'senderId': 'dori://local',
        'recipientId': 'owner',
        'sourceKind': 'dm',
        'text': 'private dm',
      },
    ]);
    await tester.pumpAndSettle();
    expect(ctrl.summonedTurnsFor(activeAddr).length, 4);
    expect(ctrl.summonedTurnsFor(activeAddr).last.attributionKind, 'agent-to-gonow');
    expect(ctrl.summonedTurnsFor(activeAddr).last.text, '테스트 수정 완료했습니다.');
    expect(find.text('결과'), findsWidgets);

    // Reload controller -> persisted order & attribution survive refresh/reconnect
    final ctrlReloaded = HerdrAppController(initialDemoMode: true);
    addTearDown(ctrlReloaded.dispose);
    await ctrlReloaded.init(enablePolling: false);
    expect(
      ctrlReloaded.summonedTurnsFor(activeAddr).map((t) => t.attributionKind).toList(),
      ['user-call', 'gonow-reply', 'gonow-to-agent', 'agent-to-gonow'],
    );
    expect(sanitizePublicAttributionText('<thought>x</thought>\n공개 응답'), '공개 응답');
    expect(find.byType(DoriAvatarBadge), findsWidgets);

    // 2. Switch to Tools tab: horizontal drag must NOT hijack tab switching (so inner horizontal scroll works)
    await tester.tap(find.byKey(const Key('mobile-nav-changes')));
    await tester.pumpAndSettle();
    expect(ctrl.inspectorTab, InspectorTab.overview);
    expect(find.byKey(const Key('tools-horizontal-swipe-zone')), findsNothing);
    final contentRect = tester.getRect(find.byKey(const Key('tools-tab-content')));
    await tester.dragFrom(contentRect.center, const Offset(-140, 0));
    await tester.pumpAndSettle();
    expect(ctrl.inspectorTab, InspectorTab.overview);
    await tester.dragFrom(contentRect.center, const Offset(140, 0));
    await tester.pumpAndSettle();
    expect(ctrl.inspectorTab, InspectorTab.overview);

    // Tapping explicit Tools tab headers switches tabs reliably
    await tester.tap(find.textContaining('파일 ').first);
    await tester.pumpAndSettle();
    expect(ctrl.inspectorTab, InspectorTab.artifacts);
    await tester.tap(find.textContaining('Factory').first);
    await tester.pumpAndSettle();
    expect(ctrl.inspectorTab, InspectorTab.dag);
  });
}
