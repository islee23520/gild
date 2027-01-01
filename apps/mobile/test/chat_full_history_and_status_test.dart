import 'dart:async';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:herdr_chat_mobile/src/api_client.dart';
import 'package:herdr_chat_mobile/src/app_controller.dart';
import 'package:herdr_chat_mobile/src/models.dart';
import 'package:herdr_chat_mobile/src/state_diff.dart';
import 'package:herdr_chat_mobile/src/theme.dart';
import 'package:herdr_chat_mobile/src/widgets/chat_feed_view.dart';

void main() {
  setUp(() {
    SharedPreferences.setMockInitialValues(<String, Object>{});
  });

  group('mergeNativeTurnsMonotonic', () {
    ChatTurn turn(String role, String text, {String at = ''}) =>
        ChatTurn(role: role, text: text, at: at);

    test('preserves older loaded prefix when subsequent poll returns shorter tail window', () {
      final t1 = turn('user', 'Turn 1 first question', at: '2027-01-01T00:01:00Z');
      final t2 = turn('agent', 'Turn 2 first answer', at: '2027-01-01T00:02:00Z');
      final t3 = turn('user', 'Turn 3 with detailed body ${'x' * 70} tailA', at: '2027-01-01T00:03:00Z');
      final t4 = turn('agent', 'Turn 4 reply', at: '2027-01-01T00:04:00Z');
      final t5 = turn('user', 'Turn 5 brand new message', at: '2027-01-01T00:05:00Z');

      final merged = mergeNativeTurnsMonotonic(
        previous: [t1, t2, t3, t4],
        incoming: [t3, t4, t5],
        sameConversation: true,
      );

      expect(merged.length, 5);
      expect(merged[0].text, 'Turn 1 first question');
      expect(merged[1].text, 'Turn 2 first answer');
      expect(merged[2].text, t3.text);
      expect(merged[4].text, 'Turn 5 brand new message');

      // Full-text anchor key must NOT collide on identical 80-char prefixes with different tails
      final prefix80 = 'A' * 85;
      final distinctA = turn('user', '${prefix80}tail-one', at: '2027-01-01T00:10:00Z');
      final distinctB = turn('user', '${prefix80}tail-two', at: '2027-01-01T00:10:00Z');
      final noCollision = mergeNativeTurnsMonotonic(
        previous: [t1, distinctA],
        incoming: [distinctB],
        sameConversation: true,
      );
      expect(noCollision.map((t) => t.text).toList(), [distinctB.text]);
    });

    test('matches unified bidirectional lossless idempotent algorithm (F3)', () {
      final a = turn('user', 'A', at: '2027-01-01T00:01:00Z');
      final b = turn('agent', 'B', at: '2027-01-01T00:02:00Z');
      final c = turn('user', 'C', at: '2027-01-01T00:03:00Z');
      final d = turn('agent', 'D', at: '2027-01-01T00:04:00Z');
      final e = turn('user', 'E', at: '2027-01-01T00:05:00Z');
      final x = turn('user', 'X', at: '2027-01-01T00:06:00Z');
      final y = turn('agent', 'Y', at: '2027-01-01T00:07:00Z');

      // ABCD + ABC -> ABCD
      expect(
        mergeNativeTurnsMonotonic(previous: [a, b, c, d], incoming: [a, b, c]).map((t) => t.text).toList(),
        ['A', 'B', 'C', 'D'],
      );

      // ABCD + BC -> ABCD (preserves both older prefix A and newer suffix D)
      expect(
        mergeNativeTurnsMonotonic(previous: [a, b, c, d], incoming: [b, c]).map((t) => t.text).toList(),
        ['A', 'B', 'C', 'D'],
      );

      // BCD + ABC -> ABCD (backward overlap)
      expect(
        mergeNativeTurnsMonotonic(previous: [b, c, d], incoming: [a, b, c]).map((t) => t.text).toList(),
        ['A', 'B', 'C', 'D'],
      );

      // ABABAB repeated polls stay 6 turns forever (idempotent)
      var rep = [a, b, a, b, a, b];
      for (var i = 0; i < 5; i++) {
        rep = mergeNativeTurnsMonotonic(previous: rep, incoming: [a, b, a, b, a, b]);
      }
      expect(rep.map((t) => t.text).toList(), ['A', 'B', 'A', 'B', 'A', 'B']);

      // ABCD + ABCDEA -> ABCDEA (prev is contiguous sub-window of next)
      expect(
        mergeNativeTurnsMonotonic(previous: [a, b, c, d], incoming: [a, b, c, d, e, a]).map((t) => t.text).toList(),
        ['A', 'B', 'C', 'D', 'E', 'A'],
      );

      // ABCD + BCDE -> ABCDE (forward overlap)
      expect(
        mergeNativeTurnsMonotonic(previous: [a, b, c, d], incoming: [b, c, d, e]).map((t) => t.text).toList(),
        ['A', 'B', 'C', 'D', 'E'],
      );

      // ABCD + XY -> XY (disjoint)
      expect(
        mergeNativeTurnsMonotonic(previous: [a, b, c, d], incoming: [x, y]).map((t) => t.text).toList(),
        ['X', 'Y'],
      );

      // Streaming last-agent-turn growth preserves older loaded prefix and updates tail turn
      final dStreaming = turn('agent', 'D partial...', at: '2027-01-01T00:04:00Z');
      final dComplete = turn('agent', 'D partial... complete!', at: '2027-01-01T00:04:00Z');
      expect(
        mergeNativeTurnsMonotonic(
          previous: [a, b, c, dStreaming],
          incoming: [c, dComplete],
        ).map((t) => t.text).toList(),
        ['A', 'B', 'C', 'D partial... complete!'],
      );
    });

    test('never treats empty convId as wildcard continuity across generations or missing identity (F2)', () {
      final a = turn('user', 'A', at: '2027-01-01T00:01:00Z');
      final b = turn('agent', 'B', at: '2027-01-01T00:02:00Z');
      final c = turn('user', 'C', at: '2027-01-01T00:03:00Z');

      // Different non-empty convIds -> never merge (including empty incoming)
      expect(
        mergeNativeTurnsMonotonic(
          previous: [a, b],
          incoming: [b, c],
          prevConvId: 'conv-1',
          nextConvId: 'conv-2',
        ).map((t) => t.text).toList(),
        ['B', 'C'],
      );
      expect(
        mergeNativeTurnsMonotonic(
          previous: [a, b],
          incoming: const [],
          prevConvId: 'conv-1',
          nextConvId: 'conv-2',
        ),
        isEmpty,
      );

      // Non-empty prevConvId -> empty nextConvId with non-empty incoming -> never merge
      expect(
        mergeNativeTurnsMonotonic(
          previous: [a, b],
          incoming: [b, c],
          prevConvId: 'conv-1',
          nextConvId: '',
        ).map((t) => t.text).toList(),
        ['B', 'C'],
      );

      // Non-empty prevConvId -> empty nextConvId with empty incoming within same session -> transient empty keeps prev
      expect(
        mergeNativeTurnsMonotonic(
          previous: [a, b],
          incoming: const [],
          prevConvId: 'conv-1',
          nextConvId: '',
          sameSessionGeneration: true,
        ).map((t) => t.text).toList(),
        ['A', 'B'],
      );

      // Both empty convIds across different session generation -> never merge
      expect(
        mergeNativeTurnsMonotonic(
          previous: [a, b],
          incoming: [b, c],
          prevConvId: '',
          nextConvId: '',
          sameSessionGeneration: false,
        ).map((t) => t.text).toList(),
        ['B', 'C'],
      );
      expect(
        mergeNativeTurnsMonotonic(
          previous: [a, b],
          incoming: const [],
          prevConvId: '',
          nextConvId: '',
          sameSessionGeneration: false,
        ),
        isEmpty,
      );

      // Both empty convIds within SAME session generation -> allowed to merge
      expect(
        mergeNativeTurnsMonotonic(
          previous: [a, b],
          incoming: [b, c],
          prevConvId: '',
          nextConvId: '',
          sameSessionGeneration: true,
        ).map((t) => t.text).toList(),
        ['A', 'B', 'C'],
      );
    });

    test('prevents transient empty or strict-prefix stale poll from dropping recent messages', () {
      final t1 = turn('user', 'hello', at: '2027-01-01T00:01:00Z');
      final t2 = turn('agent', 'working on it', at: '2027-01-01T00:02:00Z');
      final t3 = turn('agent', 'newest delivered reply', at: '2027-01-01T00:03:00Z');

      final afterEmpty = mergeNativeTurnsMonotonic(
        previous: [t1, t2, t3],
        incoming: const [],
        sameConversation: true,
      );
      expect(afterEmpty.map((t) => t.text).toList(), ['hello', 'working on it', 'newest delivered reply']);

      final afterStrictPrefix = mergeNativeTurnsMonotonic(
        previous: [t1, t2, t3],
        incoming: [t1, t2],
        sameConversation: true,
      );
      expect(afterStrictPrefix.map((t) => t.text).toList(), ['hello', 'working on it', 'newest delivered reply']);

      // When incoming prepends older history but lags behind newest turn in previous
      final t0 = turn('user', 'turn zero', at: '2027-01-01T00:00:00Z');
      final afterPrependLag = mergeNativeTurnsMonotonic(
        previous: [t1, t2, t3],
        incoming: [t0, t1, t2],
        sameConversation: true,
      );
      expect(afterPrependLag.map((t) => t.text).toList(), [
        'turn zero',
        'hello',
        'working on it',
        'newest delivered reply',
      ]);
    });

    test('replaces cleanly when conversation changes (sameConversation: false)', () {
      final prev = [
        turn('user', 'old conv turn 1', at: '2027-01-01T00:01:00Z'),
        turn('agent', 'old conv reply', at: '2027-01-01T00:02:00Z'),
      ];
      final fresh = [
        turn('user', 'new conv turn 1', at: '2027-01-01T01:00:00Z'),
      ];

      final merged = mergeNativeTurnsMonotonic(
        previous: prev,
        incoming: fresh,
        sameConversation: false,
      );
      expect(merged.map((t) => t.text).toList(), ['new conv turn 1']);

      final cleared = mergeNativeTurnsMonotonic(
        previous: prev,
        incoming: const [],
        sameConversation: false,
      );
      expect(cleared, isEmpty);
    });

    test('R2-03: handles multi-turn and single-turn streaming growth and stale-prefix regression without dropping content', () {
      final a = turn('user', 'A', at: '2027-01-01T00:01:00Z');
      final b = turn('agent', 'B', at: '2027-01-01T00:02:00Z');
      final c = turn('user', 'C', at: '2027-01-01T00:03:00Z');
      final dNext = turn('user', 'D follow-up', at: '2027-01-01T00:05:00Z');
      final partial = const ChatTurn(
        role: 'agent',
        text: 'partial',
        at: '2027-01-01T00:04:00Z',
        invocationId: 'inv-42',
      );
      final partialComplete = const ChatTurn(
        role: 'agent',
        text: 'partial complete',
        at: '2027-01-01T00:04:00Z',
        invocationId: 'inv-42',
      );

      // Multi-turn stale-prefix regression: [A, B, C, "partial complete"] + [C, "partial"] -> keeps "partial complete"
      expect(
        mergeNativeTurnsMonotonic(
          previous: [a, b, c, partialComplete],
          incoming: [c, partial],
        ).map((t) => t.text).toList(),
        ['A', 'B', 'C', 'partial complete'],
      );

      // Single-turn stale-prefix regression: [A, B, C, "partial complete"] + ["partial"] -> keeps [A, B, C, "partial complete"]
      expect(
        mergeNativeTurnsMonotonic(
          previous: [a, b, c, partialComplete],
          incoming: [partial],
        ).map((t) => t.text).toList(),
        ['A', 'B', 'C', 'partial complete'],
      );

      // Stale-prefix regression followed by a new turn keeps longer reply AND appends new turn
      expect(
        mergeNativeTurnsMonotonic(
          previous: [a, b, c, partialComplete],
          incoming: [c, partial, dNext],
        ).map((t) => t.text).toList(),
        ['A', 'B', 'C', 'partial complete', 'D follow-up'],
      );

      // Multi-turn streaming growth: [A, B, C, "partial"] + [C, "partial complete"] -> upgrades to "partial complete"
      expect(
        mergeNativeTurnsMonotonic(
          previous: [a, b, c, partial],
          incoming: [c, partialComplete],
        ).map((t) => t.text).toList(),
        ['A', 'B', 'C', 'partial complete'],
      );

      // Single-turn streaming growth: [A, B, C, "partial"] + ["partial complete"] -> upgrades to "partial complete"
      expect(
        mergeNativeTurnsMonotonic(
          previous: [a, b, c, partial],
          incoming: [partialComplete],
        ).map((t) => t.text).toList(),
        ['A', 'B', 'C', 'partial complete'],
      );

      // Work-item count growth and regression with identical text and invocationId
      final partialWork1 = const ChatTurn(
        role: 'agent',
        text: 'working',
        at: '2027-01-01T00:04:00Z',
        invocationId: 'inv-work',
        work: [WorkItem(name: 'read', summary: 'a.dart', category: 'file')],
      );
      final partialWork2 = const ChatTurn(
        role: 'agent',
        text: 'working',
        at: '2027-01-01T00:04:00Z',
        invocationId: 'inv-work',
        work: [
          WorkItem(name: 'read', summary: 'a.dart', category: 'file'),
          WorkItem(name: 'edit', summary: 'b.dart', category: 'file'),
        ],
      );
      expect(
        mergeNativeTurnsMonotonic(
          previous: [a, partialWork1],
          incoming: [partialWork2],
        ).last.work.length,
        2,
      );
      expect(
        mergeNativeTurnsMonotonic(
          previous: [a, partialWork2],
          incoming: [partialWork1],
        ).last.work.length,
        2,
      );
    });

    test('R3-01: general offset-alignment merges backward prepend and interior sub-window with streaming regression', () {
      final a = turn('user', 'A', at: '2027-01-01T00:01:00Z');
      final b = turn('agent', 'B', at: '2027-01-01T00:02:00Z');
      final c = turn('user', 'C', at: '2027-01-01T00:03:00Z');
      final e = turn('user', 'E', at: '2027-01-01T00:05:00Z');
      final f = turn('agent', 'F', at: '2027-01-01T00:06:00Z');
      final partial = const ChatTurn(
        role: 'agent',
        text: 'partial',
        at: '2027-01-01T00:04:00Z',
        invocationId: 'inv-r3',
      );
      final partialComplete = const ChatTurn(
        role: 'agent',
        text: 'partial complete',
        at: '2027-01-01T00:04:00Z',
        invocationId: 'inv-r3',
      );

      // Backward prepend with streaming regression: [C, "partial complete"] + [A, B, C, "partial"] -> [A, B, C, "partial complete"]
      expect(
        mergeNativeTurnsMonotonic(
          previous: [c, partialComplete],
          incoming: [a, b, c, partial],
        ).map((t) => t.text).toList(),
        ['A', 'B', 'C', 'partial complete'],
      );

      // Interior sub-window with streaming regression: [A, B, C, "partial complete", E, F] + [C, "partial"] -> preserves all 6 turns
      expect(
        mergeNativeTurnsMonotonic(
          previous: [a, b, c, partialComplete, e, f],
          incoming: [c, partial],
        ).map((t) => t.text).toList(),
        ['A', 'B', 'C', 'partial complete', 'E', 'F'],
      );

      // Prefix sub-window with streaming regression: [A, B, C, "partial complete", E, F] + [A, B, C, "partial"] -> preserves all 6 turns
      expect(
        mergeNativeTurnsMonotonic(
          previous: [a, b, c, partialComplete, e, f],
          incoming: [a, b, c, partial],
        ).map((t) => t.text).toList(),
        ['A', 'B', 'C', 'partial complete', 'E', 'F'],
      );
    });

    test('R4-01: context-anchored timestamp transitions merge both directions while rejecting unanchored different-timestamp turns', () {
      final a = turn('user', 'A', at: '2027-01-01T00:01:00Z');
      final b = turn('agent', 'B', at: '2027-01-01T00:02:00Z');
      final c = turn('user', 'C', at: '2027-01-01T00:03:00Z');
      const workItem = WorkItem(name: 'read', summary: 'app_controller.dart', category: 'file');
      final toolAtT3 = const ChatTurn(
        role: 'agent',
        text: '',
        at: '2027-01-01T00:03:30Z',
        work: [workItem],
      );
      final replyAtT5 = const ChatTurn(
        role: 'agent',
        text: 'Final reply',
        at: '2027-01-01T00:05:00Z',
        work: [workItem],
      );

      // Growth direction with exact context anchor C: [A, B, C, tool@t3] + [C, reply@t5] -> [A, B, C, reply@t5]
      final grown = mergeNativeTurnsMonotonic(
        previous: [a, b, c, toolAtT3],
        incoming: [c, replyAtT5],
      );
      expect(grown.map((t) => t.text).toList(), ['A', 'B', 'C', 'Final reply']);
      expect(grown.last.at, '2027-01-01T00:05:00Z');
      expect(grown.last.work.length, 1);

      // Regression direction with exact context anchor C: [A, B, C, reply@t5] + [C, tool@t3] -> [A, B, C, reply@t5]
      final regressed = mergeNativeTurnsMonotonic(
        previous: [a, b, c, replyAtT5],
        incoming: [c, toolAtT3],
      );
      expect(regressed.map((t) => t.text).toList(), ['A', 'B', 'C', 'Final reply']);
      expect(regressed.last.at, '2027-01-01T00:05:00Z');
      expect(regressed.last.work.length, 1);

      // Unanchored single-turn different-timestamp pairs must NOT spuriously align across unrelated turns
      final unanchoredGrowth = mergeNativeTurnsMonotonic(
        previous: [a, b, c, toolAtT3],
        incoming: [replyAtT5],
      );
      expect(unanchoredGrowth.map((t) => t.text).toList(), ['Final reply']);

      final unanchoredSingle = mergeNativeTurnsMonotonic(
        previous: [toolAtT3],
        incoming: [replyAtT5],
      );
      expect(unanchoredSingle.map((t) => t.text).toList(), ['Final reply']);
      expect(unanchoredSingle.single.at, '2027-01-01T00:05:00Z');

      final unanchoredSingleReverse = mergeNativeTurnsMonotonic(
        previous: [replyAtT5],
        incoming: [toolAtT3],
      );
      expect(unanchoredSingleReverse.map((t) => t.text).toList(), ['']);
      expect(unanchoredSingleReverse.single.at, '2027-01-01T00:03:30Z');

      // Mismatched non-empty invocationIds must NEVER align even with an exact context anchor
      final toolInv1 = const ChatTurn(
        role: 'agent',
        text: '',
        at: '2027-01-01T00:03:30Z',
        invocationId: 'inv-1',
        work: [workItem],
      );
      final replyInv2 = const ChatTurn(
        role: 'agent',
        text: 'Final reply',
        at: '2027-01-01T00:05:00Z',
        invocationId: 'inv-2',
        work: [workItem],
      );
      final mismatchedInv = mergeNativeTurnsMonotonic(
        previous: [a, b, c, toolInv1],
        incoming: [c, replyInv2],
      );
      expect(mismatchedInv.map((t) => t.text).toList(), ['C', 'Final reply']);
    });

    test('R5-02: rolling 32-tool cap mutation preserves surrounding history', () {
      List<WorkItem> mkWork(int n, String name) => [
            for (var i = 0; i < n; i++) WorkItem(name: name, summary: '$name-$i', category: 'cmd'),
          ];
      final prev = [
        const ChatTurn(role: 'user', text: 'u1', at: 't1'),
        const ChatTurn(role: 'agent', text: 'a1', at: 't2'),
        const ChatTurn(role: 'user', text: 'u2', at: 't3'),
        ChatTurn(role: 'agent', text: '', at: 't4', workSummary: '32 commands', work: mkWork(32, 'exec')),
      ];
      final next = [
        const ChatTurn(role: 'user', text: 'u2', at: 't3'),
        ChatTurn(
          role: 'agent',
          text: '',
          at: 't4',
          workSummary: '1 edit · 31 commands',
          work: [...mkWork(31, 'exec'), const WorkItem(name: 'edit', summary: 'a.dart', category: 'edit')],
        ),
      ];
      final merged = mergeNativeTurnsMonotonic(previous: prev, incoming: next);
      expect(merged.length, 4);
      expect(merged.first.text, 'u1');
      expect(merged.last.workSummary, '1 edit · 31 commands');
    });
  });

  test('chatFeedSignature reflects pagination metadata updates', () {
    final turns = const [ChatTurn(role: 'agent', text: 'reply')];
    final sig1 = chatFeedSignature(
      turns: turns,
      rawScreen: '',
      pendingPrompt: null,
      doriThreads: const [],
      inspector: null,
      totalTurns: 10,
      hasMoreOlder: true,
      loadingOlderHistory: false,
    );
    final sig2 = chatFeedSignature(
      turns: turns,
      rawScreen: '',
      pendingPrompt: null,
      doriThreads: const [],
      inspector: null,
      totalTurns: 10,
      hasMoreOlder: true,
      loadingOlderHistory: true,
    );
    final sig3 = chatFeedSignature(
      turns: turns,
      rawScreen: '',
      pendingPrompt: null,
      doriThreads: const [],
      inspector: null,
      totalTurns: 10,
      hasMoreOlder: false,
      loadingOlderHistory: false,
    );
    expect(sig1, isNot(sig2));
    expect(sig1, isNot(sig3));
    expect(sig2, isNot(sig3));
  });

  testWidgets('ChatFeedView renders load-older banner, taps 처음부터 보기 with maxTurns=all, and preserves newest message', (tester) async {
    tester.view.physicalSize = const Size(430, 932);
    tester.view.devicePixelRatio = 1.0;
    addTearDown(tester.view.resetPhysicalSize);

    final transport = _PaginatedChatTransport();
    final ctrl = HerdrAppController(liveTransport: transport, initialDemoMode: false);
    addTearDown(ctrl.dispose);
    await ctrl.init(enablePolling: false);

    expect(ctrl.turns.length, 2);
    expect(ctrl.totalChatTurns, 6);
    expect(ctrl.hasMoreOlderTurns, isTrue);

    await tester.pumpWidget(
      MaterialApp(
        theme: buildHerdrTheme(Brightness.light),
        home: Scaffold(body: ChatFeedView(controller: ctrl)),
      ),
    );
    await tester.pumpAndSettle();

    expect(find.byKey(const Key('chat-load-older-bar')), findsOneWidget);
    expect(find.text('이전 대화 더 불러오기 (+4)'), findsOneWidget);
    expect(find.byKey(const Key('chat-load-all-btn')), findsOneWidget);
    expect(find.text('처음부터 보기'), findsOneWidget);

    // Tap "처음부터 보기" -> sends maxTurns=all and loads turns #1..#6 without losing newest #6
    await tester.tap(find.byKey(const Key('chat-load-all-btn')));
    await tester.pumpAndSettle();

    expect(transport.chatQueries.any((q) => q.contains('maxTurns=all')), isTrue);
    expect(ctrl.turns.length, 6);
    expect(ctrl.turns.first.text, '#1 첫 번째 질문');
    expect(ctrl.turns.last.text, '#6 최신 응답');
    expect(ctrl.hasMoreOlderTurns, isFalse);
    expect(find.byKey(const Key('chat-load-older-bar')), findsNothing);
    expect(find.text('#6 최신 응답'), findsOneWidget);

    // Transient empty poll and shorter tail poll must NOT drop turn #1 or turn #6
    transport.returnEmptyOnce = true;
    await ctrl.refreshActiveChat(force: true);
    await tester.pumpAndSettle();
    expect(ctrl.turns.length, 6);
    expect(ctrl.turns.first.text, '#1 첫 번째 질문');
    expect(ctrl.turns.last.text, '#6 최신 응답');

    transport.forceShortWindowOnce = true;
    await ctrl.refreshActiveChat(force: true);
    await tester.pumpAndSettle();
    expect(ctrl.turns.length, 6);
    expect(ctrl.turns.first.text, '#1 첫 번째 질문');
    expect(ctrl.turns.last.text, '#6 최신 응답');
  });

  testWidgets('ChatFeedView renders ✓ 작업 완료 badge when status is done and hides it when status is working', (tester) async {
    tester.view.physicalSize = const Size(430, 932);
    tester.view.devicePixelRatio = 1.0;
    addTearDown(tester.view.resetPhysicalSize);

    final transport = _PaginatedChatTransport()..sessionStatus = 'done';
    final ctrl = HerdrAppController(liveTransport: transport, initialDemoMode: false);
    addTearDown(ctrl.dispose);
    await ctrl.init(enablePolling: false);

    await tester.pumpWidget(
      MaterialApp(
        theme: buildHerdrTheme(Brightness.light),
        home: Scaffold(body: ChatFeedView(controller: ctrl)),
      ),
    );
    await tester.pumpAndSettle();

    expect(ctrl.activeSession?.status, 'done');
    expect(find.byKey(const Key('chat-turn-completed-badge')), findsOneWidget);
    expect(find.text('✓ 작업 완료'), findsOneWidget);
    expect(find.byKey(const Key('live-typing-bubble')), findsNothing);

    // Transition to working -> hides completed badge, shows live working bubble
    transport.sessionStatus = 'working';
    await ctrl.refreshActiveChat(force: true);
    await tester.pumpAndSettle();

    expect(ctrl.activeSession?.status, 'working');
    expect(find.byKey(const Key('chat-turn-completed-badge')), findsNothing);
    expect(find.byKey(const Key('live-typing-bubble')), findsOneWidget);

    // Transition back to done with pendingPrompt -> badge stays hidden until prompt resolved
    transport.sessionStatus = 'done';
    transport.pendingPromptPayload = const {
      'kind': 'ask_question',
      'title': '확인 필요',
      'options': [
        {'index': 1, 'label': '진행', 'recommended': true},
      ],
    };
    await ctrl.refreshActiveChat(force: true);
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('chat-turn-completed-badge')), findsNothing);
  });

  testWidgets('F5: partial byte-tail probe (1/1, hasMoreOlder=true) keeps banner without 0개 and loads Turn #1 on 처음부터 보기', (tester) async {
    tester.view.physicalSize = const Size(430, 932);
    tester.view.devicePixelRatio = 1.0;
    addTearDown(tester.view.resetPhysicalSize);

    final transport = _PaginatedChatTransport()..partialByteTailMode = true;
    final ctrl = HerdrAppController(liveTransport: transport, initialDemoMode: false);
    addTearDown(ctrl.dispose);
    await ctrl.init(enablePolling: false);

    expect(ctrl.turns.length, 1);
    expect(ctrl.totalChatTurns, 1);
    expect(ctrl.hasMoreOlderTurns, isTrue);

    await tester.pumpWidget(
      MaterialApp(
        theme: buildHerdrTheme(Brightness.light),
        home: Scaffold(body: ChatFeedView(controller: ctrl)),
      ),
    );
    await tester.pumpAndSettle();

    expect(find.byKey(const Key('chat-load-older-bar')), findsOneWidget);
    expect(find.byKey(const Key('chat-load-older-more-btn')), findsOneWidget);
    expect(find.text('이전 대화 더 불러오기'), findsOneWidget);
    expect(find.textContaining('0개'), findsNothing);
    expect(find.textContaining('+0'), findsNothing);
    expect(find.byKey(const Key('chat-load-all-btn')), findsOneWidget);
    expect(find.text('처음부터 보기'), findsOneWidget);

    await tester.tap(find.byKey(const Key('chat-load-all-btn')));
    await tester.pumpAndSettle();

    expect(transport.chatQueries.any((q) => q.contains('maxTurns=all')), isTrue);
    expect(ctrl.turns.length, 6);
    expect(ctrl.turns.first.text, '#1 첫 번째 질문');
    expect(ctrl.turns.last.text, '#6 최신 응답');
    expect(ctrl.hasMoreOlderTurns, isFalse);
    expect(find.byKey(const Key('chat-load-older-bar')), findsNothing);
  });

  group('F2 session isolation, gateway scoping, close eviction, and async finally guard', () {
    test('switching active gateway clears caches & pagination limits and discards stale in-flight chat response', () async {
      final transport = _IsolationTestTransport();
      final gwA = const GatewayProfile(name: 'GW-A', baseUrl: 'https://gw-a.example.test', token: 'tok-a');
      final gwB = const GatewayProfile(name: 'GW-B', baseUrl: 'https://gw-b.example.test', token: 'tok-b');
      final ctrl = HerdrAppController(liveTransport: transport, initialDemoMode: false);
      addTearDown(ctrl.dispose);

      expect(await ctrl.connectGateway(gwA, useDemo: false), isTrue);
      expect(ctrl.activeAddress, 't1');
      expect(ctrl.turns.map((t) => t.text).toList(), ['gwA-turn-1', 'gwA-turn-2']);

      // Set pagination limit maxTurns=all on GW-A
      await ctrl.loadOlderChatHistory(loadAll: true);
      expect(transport.chatQueriesFor(gwA.cleanBaseUrl).any((q) => q.contains('maxTurns=all')), isTrue);

      // Start a slow in-flight chat fetch on GW-A
      final slowGwAGate = Completer<Map<String, dynamic>>();
      transport.holdNextChatFor(gwA.cleanBaseUrl, 't1', slowGwAGate);
      final staleFuture = ctrl.refreshActiveChat(force: true);
      await Future<void>.delayed(Duration.zero);

      // Switch to GW-B while GW-A's chat response is still in-flight
      expect(await ctrl.connectGateway(gwB, useDemo: false), isTrue);
      expect(ctrl.activeAddress, 't1');
      expect(ctrl.turns.map((t) => t.text).toList(), ['gwB-turn-1']);
      // GW-A's maxTurns=all pagination limit must NOT bleed into GW-B
      expect(transport.chatQueriesFor(gwB.cleanBaseUrl).any((q) => q.contains('maxTurns=all')), isFalse);

      // Complete GW-A's delayed response -> must be strictly discarded
      slowGwAGate.complete(transport.buildChatResponse(
        convId: 'conv-gw-a',
        turns: const [
          {'role': 'agent', 'text': 'STALE-GWA-LEAK', 'at': '2027-01-01T00:09:00Z'},
        ],
      ));
      await staleFuture;
      expect(ctrl.turns.map((t) => t.text).toList(), ['gwB-turn-1']);
    });

    test('closing an active session evicts its feed from cache and does not re-insert it on reset', () async {
      final transport = _IsolationTestTransport();
      final gwA = const GatewayProfile(name: 'GW-A', baseUrl: 'https://gw-a.example.test', token: 'tok-a');
      final ctrl = HerdrAppController(liveTransport: transport, initialDemoMode: false);
      addTearDown(ctrl.dispose);

      expect(await ctrl.connectGateway(gwA, useDemo: false), isTrue);
      expect(ctrl.activeAddress, 't1');
      expect(ctrl.turns.map((t) => t.text).toList(), ['gwA-turn-1', 'gwA-turn-2']);

      // Close active session t1 -> moves to t2 and must keep t1 evicted
      expect(await ctrl.closeSession('t1'), isTrue);
      expect(ctrl.activeAddress, 't2');

      // New session spawns at recycled address t1; block its first /api/chat to prove cache was NOT re-inserted
      transport.respawnT1OnGwA(
        provider: 'codex',
        cwd: '/repo-a',
        convId: '',
        turns: const [
          {'role': 'user', 'text': 'brand-new-t1-turn', 'at': '2027-01-01T01:00:00Z'},
        ],
      );
      await ctrl.refreshStateOnly(forceSync: true);
      final holdNewT1 = Completer<Map<String, dynamic>>();
      transport.holdNextChatFor(gwA.cleanBaseUrl, 't1', holdNewT1);

      final selFuture = ctrl.selectSession('t1');
      await Future<void>.delayed(Duration.zero);

      // Must be loading with empty turns — NOT serving the closed session's cached feed
      expect(ctrl.activeAddress, 't1');
      expect(ctrl.turns, isEmpty);
      expect(ctrl.chatLoading, isTrue);

      holdNewT1.complete(transport.buildChatResponse(
        convId: '',
        turns: const [
          {'role': 'user', 'text': 'brand-new-t1-turn', 'at': '2027-01-01T01:00:00Z'},
        ],
      ));
      await selFuture;
      expect(ctrl.turns.map((t) => t.text).toList(), ['brand-new-t1-turn']);
    });

    test('empty convId does not merge snapshots when same address is recycled to a new session generation', () async {
      final transport = _IsolationTestTransport();
      final gwA = const GatewayProfile(name: 'GW-A', baseUrl: 'https://gw-a.example.test', token: 'tok-a');
      transport.respawnT1OnGwA(
        provider: 'codex',
        cwd: '/repo-gen-1',
        convId: '',
        turns: const [
          {'role': 'user', 'text': 'gen1-A', 'at': '2027-01-01T00:01:00Z'},
          {'role': 'agent', 'text': 'shared-B', 'at': '2027-01-01T00:02:00Z'},
        ],
      );
      final ctrl = HerdrAppController(liveTransport: transport, initialDemoMode: false);
      addTearDown(ctrl.dispose);

      expect(await ctrl.connectGateway(gwA, useDemo: false), isTrue);
      expect(ctrl.turns.map((t) => t.text).toList(), ['gen1-A', 'shared-B']);

      // Address t1 is recycled to a different cwd/provider with empty convId
      transport.respawnT1OnGwA(
        provider: 'claude',
        cwd: '/repo-gen-2',
        convId: '',
        turns: const [
          {'role': 'agent', 'text': 'shared-B', 'at': '2027-01-01T00:02:00Z'},
          {'role': 'user', 'text': 'gen2-C', 'at': '2027-01-01T00:03:00Z'},
        ],
      );
      await ctrl.refreshStateOnly(forceSync: true);
      await ctrl.refreshActiveChat(force: true);

      expect(ctrl.turns.map((t) => t.text).toList(), ['shared-B', 'gen2-C']);
    });

    test('older superseded loadOlderChatHistory finally does not clear newer session loadingOlderHistory', () async {
      final transport = _IsolationTestTransport();
      final gwA = const GatewayProfile(name: 'GW-A', baseUrl: 'https://gw-a.example.test', token: 'tok-a');
      final ctrl = HerdrAppController(liveTransport: transport, initialDemoMode: false);
      addTearDown(ctrl.dispose);

      expect(await ctrl.connectGateway(gwA, useDemo: false), isTrue);
      expect(ctrl.activeAddress, 't1');

      // Start slow loadOlderChatHistory on t1
      final t1OlderGate = Completer<Map<String, dynamic>>();
      transport.holdNextChatFor(gwA.cleanBaseUrl, 't1', t1OlderGate);
      final t1OlderFuture = ctrl.loadOlderChatHistory();
      await Future<void>.delayed(Duration.zero);
      expect(ctrl.loadingOlderHistory, isTrue);

      // Switch to t2 while t1's older-history request is still pending
      await ctrl.selectSession('t2');
      expect(ctrl.activeAddress, 't2');
      expect(ctrl.loadingOlderHistory, isFalse);

      // Start slow loadOlderChatHistory on t2
      final t2OlderGate = Completer<Map<String, dynamic>>();
      transport.holdNextChatFor(gwA.cleanBaseUrl, 't2', t2OlderGate);
      final t2OlderFuture = ctrl.loadOlderChatHistory();
      await Future<void>.delayed(Duration.zero);
      expect(ctrl.loadingOlderHistory, isTrue);

      // Now t1's superseded request finishes and runs its finally block
      t1OlderGate.complete(transport.buildChatResponse(
        convId: 'conv-gw-a',
        turns: const [
          {'role': 'user', 'text': 'old-t1-turn', 'at': '2027-01-01T00:00:00Z'},
        ],
      ));
      await t1OlderFuture;

      // t2's active loadingOlderHistory MUST remain true!
      expect(ctrl.activeAddress, 't2');
      expect(ctrl.loadingOlderHistory, isTrue);

      // Completing t2's request clears loadingOlderHistory cleanly
      t2OlderGate.complete(transport.buildChatResponse(
        convId: 'conv-gw-a-t2',
        turns: const [
          {'role': 'user', 'text': 't2-older-turn', 'at': '2027-01-01T00:00:00Z'},
          {'role': 'agent', 'text': 'gwA-t2-turn-1', 'at': '2027-01-01T00:01:00Z'},
        ],
      ));
      await t2OlderFuture;
      expect(ctrl.loadingOlderHistory, isFalse);
      expect(ctrl.turns.map((t) => t.text).toList(), ['t2-older-turn', 'gwA-t2-turn-1']);
    });

    test('R2-02: same-address, same-provider, same-cwd conversation switch evicts pending sends, pagination limit, and cached feed (native & raw fallback)', () async {
      final transport = _IsolationTestTransport();
      final gwA = const GatewayProfile(name: 'GW-A', baseUrl: 'https://gw-a.example.test', token: 'tok-a');
      final ctrl = HerdrAppController(liveTransport: transport, initialDemoMode: false);
      addTearDown(ctrl.dispose);

      // 1. Load Conversation A on t1 (codex, /repo-a)
      expect(await ctrl.connectGateway(gwA, useDemo: false), isTrue);
      expect(ctrl.activeAddress, 't1');
      expect(ctrl.turns.map((t) => t.text).toList(), ['gwA-turn-1', 'gwA-turn-2']);

      // Expand pagination limit to maxTurns=all in Conv A (populates _chatTurnLimits & _feedCache)
      await ctrl.loadOlderChatHistory(loadAll: true);
      expect(transport.chatQueriesFor(gwA.cleanBaseUrl).last, contains('maxTurns=all'));

      // Send optimistic message in Conv A (stays pending because server hasn't echoed it yet)
      expect(await ctrl.sendMessage('convA-optimistic-pending', 't1'), isTrue);
      expect(ctrl.turns.map((t) => t.text).toList(), ['gwA-turn-1', 'gwA-turn-2', 'convA-optimistic-pending']);
      expect(ctrl.hasPendingReply('t1'), isTrue);

      // 2. Switch to Conversation B (native) on the EXACT SAME address, provider, and cwd
      transport.setT1ChatPayload(
        convId: 'conv-gw-a-B',
        usingNative: true,
        turns: const [
          {'role': 'user', 'text': 'convB-turn-1', 'at': '2027-01-01T02:00:00Z'},
        ],
        totalTurns: 1,
        hasMoreOlder: false,
      );
      await ctrl.refreshActiveChat(force: true);

      // Conv B must NOT inherit Conv A's optimistic pending message or prior turns
      expect(ctrl.turns.map((t) => t.text).toList(), ['convB-turn-1']);
      expect(ctrl.totalChatTurns, 1);
      expect(ctrl.hasMoreOlderTurns, isFalse);
      expect(ctrl.hasPendingReply('t1'), isFalse);

      // Next poll in Conv B must NOT inherit Conv A's maxTurns=all pagination limit
      final queryCountBeforeNextPoll = transport.chatQueriesFor(gwA.cleanBaseUrl).length;
      await ctrl.refreshActiveChat(force: true);
      final convBQueries = transport.chatQueriesFor(gwA.cleanBaseUrl).sublist(queryCountBeforeNextPoll);
      expect(convBQueries, isNotEmpty);
      expect(convBQueries.any((q) => q.contains('maxTurns=all')), isFalse);

      // Switch to t2 and back to t1 with held chat fetch -> cache must serve Conv B, NEVER Conv A
      await ctrl.selectSession('t2');
      final holdBackToB = Completer<Map<String, dynamic>>();
      transport.holdNextChatFor(gwA.cleanBaseUrl, 't1', holdBackToB);
      final backFuture = ctrl.selectSession('t1');
      await Future<void>.delayed(Duration.zero);
      expect(ctrl.turns.map((t) => t.text).toList(), ['convB-turn-1']);
      holdBackToB.complete(transport.buildChatResponse(
        convId: 'conv-gw-a-B',
        turns: const [
          {'role': 'user', 'text': 'convB-turn-1', 'at': '2027-01-01T02:00:00Z'},
        ],
        totalTurns: 1,
        hasMoreOlder: false,
      ));
      await backFuture;

      // 3. Re-arm expanded pagination + optimistic message in Conv B, then switch to Conv C via raw-output fallback (!usingNative)
      await ctrl.loadOlderChatHistory(loadAll: true);
      expect(transport.chatQueriesFor(gwA.cleanBaseUrl).last, contains('maxTurns=all'));
      expect(await ctrl.sendMessage('convB-optimistic-pending', 't1'), isTrue);
      expect(ctrl.turns.map((t) => t.text).toList(), ['convB-turn-1', 'convB-optimistic-pending']);

      transport.setT1ChatPayload(
        convId: 'conv-gw-a-C-raw',
        usingNative: false,
        turns: const [
          {'role': 'output', 'text': 'convC-raw-screen-output', 'at': ''},
        ],
        totalTurns: 1,
        hasMoreOlder: false,
      );
      await ctrl.refreshActiveChat(force: true);

      // Raw-output fallback from Conv C must NOT retain Conv B's native turns, optimistic message, pagination limit, or cache
      expect(ctrl.turns.map((t) => t.text).toList(), ['convC-raw-screen-output']);
      expect(ctrl.hasPendingReply('t1'), isFalse);

      final queriesBeforeRawPoll = transport.chatQueriesFor(gwA.cleanBaseUrl).length;
      await ctrl.refreshActiveChat(force: true);
      final convCQueries = transport.chatQueriesFor(gwA.cleanBaseUrl).sublist(queriesBeforeRawPoll);
      expect(convCQueries, isNotEmpty);
      expect(convCQueries.any((q) => q.contains('maxTurns=all')), isFalse);

      // Switching away and back to t1 while chat is held must NOT resurrect Conv B from _feedCache
      await ctrl.selectSession('t2');
      final holdBackToC = Completer<Map<String, dynamic>>();
      transport.holdNextChatFor(gwA.cleanBaseUrl, 't1', holdBackToC);
      final backToCFuture = ctrl.selectSession('t1');
      await Future<void>.delayed(Duration.zero);
      expect(ctrl.turns, isEmpty);
      expect(ctrl.chatLoading, isTrue);
      holdBackToC.complete(transport.buildChatResponse(
        convId: 'conv-gw-a-C-raw',
        usingNative: false,
        turns: const [
          {'role': 'output', 'text': 'convC-raw-screen-output', 'at': ''},
        ],
        totalTurns: 1,
        hasMoreOlder: false,
      ));
      await backToCFuture;
      expect(ctrl.turns.map((t) => t.text).toList(), ['convC-raw-screen-output']);
    });

    test('R2-02: unobserved replacement session with new fgPid/createdMs on same machine/provider/cwd evicts cache, pending sends, and pagination', () async {
      final transport = _IsolationTestTransport();
      final gwA = const GatewayProfile(name: 'GW-A', baseUrl: 'https://gw-a.example.test', token: 'tok-a');
      final ctrl = HerdrAppController(liveTransport: transport, initialDemoMode: false);
      addTearDown(ctrl.dispose);

      expect(await ctrl.connectGateway(gwA, useDemo: false), isTrue);
      expect(ctrl.activeAddress, 't1');
      await ctrl.loadOlderChatHistory(loadAll: true);
      expect(await ctrl.sendMessage('old-proc-optimistic', 't1'), isTrue);
      expect(ctrl.turns.map((t) => t.text).toList(), ['gwA-turn-1', 'gwA-turn-2', 'old-proc-optimistic']);

      // In-place replacement on t1: exact same machine, provider, cwd — only fgPid/createdMs changed, NO unobserved gap
      transport.replaceT1Process(
        fgPid: 9999,
        createdMs: 1798799999000,
        convId: '',
        turns: const [
          {'role': 'user', 'text': 'replacement-proc-turn-1', 'at': '2027-01-01T04:00:00Z'},
        ],
      );
      await ctrl.refreshStateOnly(forceSync: true);
      await ctrl.refreshActiveChat(force: true);

      expect(ctrl.turns.map((t) => t.text).toList(), ['replacement-proc-turn-1']);
      expect(ctrl.hasPendingReply('t1'), isFalse);
      expect(transport.chatQueriesFor(gwA.cleanBaseUrl).last.contains('maxTurns=all'), isFalse);
    });

    test('R3-03: chat-before-state ordering detects fgPid replacement and dropped-PID (fgPid: 0) raw output without refreshStateOnly', () async {
      final transport = _IsolationTestTransport();
      final gwA = const GatewayProfile(name: 'GW-A', baseUrl: 'https://gw-a.example.test', token: 'tok-a');
      final ctrl = HerdrAppController(liveTransport: transport, initialDemoMode: false);
      addTearDown(ctrl.dispose);

      // 1. Conv A active on t1 (fgPid: 1001, createdMs: 1798700001000) with loaded native turns + maxTurns=all + optimistic send
      expect(await ctrl.connectGateway(gwA, useDemo: false), isTrue);
      expect(ctrl.activeAddress, 't1');
      expect(ctrl.turns.map((t) => t.text).toList(), ['gwA-turn-1', 'gwA-turn-2']);
      await ctrl.loadOlderChatHistory(loadAll: true);
      expect(transport.chatQueriesFor(gwA.cleanBaseUrl).last, contains('maxTurns=all'));
      expect(await ctrl.sendMessage('convA-pending-msg', 't1'), isTrue);
      expect(ctrl.turns.map((t) => t.text).toList(), ['gwA-turn-1', 'gwA-turn-2', 'convA-pending-msg']);
      expect(ctrl.hasPendingReply('t1'), isTrue);

      // Genuine transient raw fallback on SAME fgPid (1001) still retains native turns
      transport.setT1ChatPayload(
        convId: '',
        usingNative: false,
        turns: const [
          {'role': 'output', 'text': 'transient-same-pid-raw', 'at': ''},
        ],
        totalTurns: 1,
        hasMoreOlder: false,
        terminalMeta: {'status': 'working', 'fgPid': 1001, 'createdMs': 1798700001000},
      );
      await ctrl.refreshActiveChat(force: true);
      expect(ctrl.turns.map((t) => t.text).toList(), ['gwA-turn-1', 'gwA-turn-2', 'convA-pending-msg']);
      expect(ctrl.hasPendingReply('t1'), isTrue);

      // 2. Replacement process starts on t1 with fgPid: 9999 returning raw output on /api/chat WITHOUT calling refreshStateOnly()
      transport.setT1ChatPayload(
        convId: '',
        usingNative: false,
        turns: const [
          {'role': 'output', 'text': 'new-proc-9999-raw-output', 'at': ''},
        ],
        totalTurns: 1,
        hasMoreOlder: false,
        terminalMeta: {'status': 'done', 'fgPid': 9999, 'createdMs': 1798700001000},
      );
      await ctrl.refreshActiveChat(force: true);

      expect(ctrl.turns.map((t) => t.text).toList(), ['new-proc-9999-raw-output']);
      expect(ctrl.hasPendingReply('t1'), isFalse);

      // Next poll must NOT carry Conv A's maxTurns=all pagination limit
      final qCountAfter9999 = transport.chatQueriesFor(gwA.cleanBaseUrl).length;
      await ctrl.refreshActiveChat(force: true);
      final after9999Queries = transport.chatQueriesFor(gwA.cleanBaseUrl).sublist(qCountAfter9999);
      expect(after9999Queries, isNotEmpty);
      expect(after9999Queries.any((q) => q.contains('maxTurns=all')), isFalse);

      // 3. Seed native turns on fgPid: 9999 + maxTurns=all + optimistic send, then drop fgPid to explicit 0 WITHOUT refreshStateOnly()
      transport.setT1ChatPayload(
        convId: 'conv-9999',
        usingNative: true,
        turns: const [
          {'role': 'user', 'text': 'proc9999-turn-1', 'at': '2027-01-01T05:00:00Z'},
          {'role': 'agent', 'text': 'proc9999-turn-2', 'at': '2027-01-01T05:01:00Z'},
        ],
        totalTurns: 4,
        hasMoreOlder: true,
        terminalMeta: {'status': 'done', 'foreground': {'pid': 9999}, 'createdMs': 1798700001000},
      );
      await ctrl.refreshActiveChat(force: true);
      expect(ctrl.turns.map((t) => t.text).toList(), ['proc9999-turn-1', 'proc9999-turn-2']);
      await ctrl.loadOlderChatHistory(loadAll: true);
      expect(transport.chatQueriesFor(gwA.cleanBaseUrl).last, contains('maxTurns=all'));
      expect(await ctrl.sendMessage('proc9999-pending-msg', 't1'), isTrue);
      expect(ctrl.hasPendingReply('t1'), isTrue);

      // Explicit fgPid: 0 (dropped PID) with raw output -> must immediately evict native turns, pending sends, and pagination
      transport.setT1ChatPayload(
        convId: '',
        usingNative: false,
        turns: const [
          {'role': 'output', 'text': 'shell-after-exit-fgpid-0', 'at': ''},
        ],
        totalTurns: 1,
        hasMoreOlder: false,
        terminalMeta: {'status': 'idle', 'fgPid': 0, 'createdMs': 1798700001000},
      );
      await ctrl.refreshActiveChat(force: true);

      expect(ctrl.turns.map((t) => t.text).toList(), ['shell-after-exit-fgpid-0']);
      expect(ctrl.hasPendingReply('t1'), isFalse);

      final qCountAfterDrop = transport.chatQueriesFor(gwA.cleanBaseUrl).length;
      await ctrl.refreshActiveChat(force: true);
      final afterDropQueries = transport.chatQueriesFor(gwA.cleanBaseUrl).sublist(qCountAfterDrop);
      expect(afterDropQueries, isNotEmpty);
      expect(afterDropQueries.any((q) => q.contains('maxTurns=all')), isFalse);
    });
  });
}

class _PaginatedChatTransport extends DemoHerdrTransport {
  final List<String> chatQueries = <String>[];
  String sessionStatus = 'done';
  bool returnEmptyOnce = false;
  bool forceShortWindowOnce = false;
  bool partialByteTailMode = false;
  Map<String, dynamic>? pendingPromptPayload;

  static const List<Map<String, dynamic>> _allTurns = [
    {'role': 'user', 'text': '#1 첫 번째 질문', 'at': '2027-01-01T00:01:00Z'},
    {'role': 'agent', 'text': '#2 첫 번째 답변', 'at': '2027-01-01T00:02:00Z'},
    {'role': 'user', 'text': '#3 두 번째 질문', 'at': '2027-01-01T00:03:00Z'},
    {'role': 'agent', 'text': '#4 두 번째 답변', 'at': '2027-01-01T00:04:00Z'},
    {'role': 'user', 'text': '#5 마지막 질문', 'at': '2027-01-01T00:05:00Z'},
    {'role': 'agent', 'text': '#6 최신 응답', 'at': '2027-01-01T00:06:00Z'},
  ];

  @override
  Future<Map<String, dynamic>> getJson(GatewayProfile profile, String pathWithQuery) async {
    final base = await super.getJson(profile, pathWithQuery);
    if (pathWithQuery.startsWith('/api/state')) {
      final rawTerms = (base['terminals'] as List?) ?? const [];
      final updated = [
        for (final item in rawTerms)
          if (item is Map && item['address'] == 't1')
            {...Map<String, dynamic>.from(item), 'status': sessionStatus}
          else
            item,
      ];
      return {...base, 'terminals': updated};
    }
    if (pathWithQuery.startsWith('/api/chat')) {
      chatQueries.add(pathWithQuery);
      final uri = Uri.parse('http://local$pathWithQuery');
      final maxTurnsRaw = uri.queryParameters['maxTurns'];
      final term = Map<String, dynamic>.from((base['terminal'] as Map?) ?? const {});
      term['status'] = sessionStatus;
      final nat = Map<String, dynamic>.from((base['native'] as Map?) ?? const {});
      nat['convId'] = 'conv-paginated-1';

      if (returnEmptyOnce) {
        returnEmptyOnce = false;
        return {
          ...base,
          'usingNative': true,
          'terminal': term,
          'native': nat,
          'pendingPrompt': pendingPromptPayload,
          'turns': const <Map<String, dynamic>>[],
          'totalTurns': 0,
          'hasMoreOlder': false,
        };
      }

      final sendAll = !forceShortWindowOnce && maxTurnsRaw == 'all';
      forceShortWindowOnce = false;
      if (partialByteTailMode && !sendAll) {
        final singleTail = _allTurns.sublist(_allTurns.length - 1);
        return {
          ...base,
          'usingNative': true,
          'terminal': term,
          'native': {
            ...nat,
            'totalTurns': 1,
            'hasMoreOlder': true,
          },
          'pendingPrompt': pendingPromptPayload,
          'turns': singleTail,
          'totalTurns': 1,
          'hasMoreOlder': true,
        };
      }
      final slice = sendAll ? _allTurns : _allTurns.sublist(_allTurns.length - 2);
      return {
        ...base,
        'usingNative': true,
        'terminal': term,
        'native': {
          ...nat,
          'totalTurns': _allTurns.length,
          'hasMoreOlder': slice.length < _allTurns.length,
        },
        'pendingPrompt': pendingPromptPayload,
        'turns': slice,
        'totalTurns': _allTurns.length,
        'hasMoreOlder': slice.length < _allTurns.length,
      };
    }
    return base;
  }
}

class _IsolationTestTransport extends DemoHerdrTransport {
  final Map<String, List<String>> _queriesByGateway = <String, List<String>>{};
  final Map<String, Completer<Map<String, dynamic>>> _heldChats = <String, Completer<Map<String, dynamic>>>{};

  String _gwAT1Provider = 'codex';
  String _gwAT1Cwd = '/repo-a';
  String _gwAT1ConvId = 'conv-gw-a';
  int _gwAT1FgPid = 1001;
  int _gwAT1CreatedMs = 1798700001000;
  bool _gwAT1UsingNative = true;
  int? _gwAT1TotalTurns;
  bool _gwAT1HasMoreOlder = true;
  bool _gwAT1Alive = true;
  Map<String, dynamic>? _gwAT1ChatTerminalMeta;
  List<Map<String, dynamic>> _gwAT1Turns = const [
    {'role': 'user', 'text': 'gwA-turn-1', 'at': '2027-01-01T00:01:00Z'},
    {'role': 'agent', 'text': 'gwA-turn-2', 'at': '2027-01-01T00:02:00Z'},
  ];

  List<String> chatQueriesFor(String baseUrl) => List<String>.unmodifiable(_queriesByGateway[baseUrl] ?? const []);

  void holdNextChatFor(String baseUrl, String address, Completer<Map<String, dynamic>> completer) {
    _heldChats['$baseUrl|$address'] = completer;
  }

  void setT1ChatPayload({
    required String convId,
    required List<Map<String, dynamic>> turns,
    bool usingNative = true,
    int? totalTurns,
    bool hasMoreOlder = false,
    Map<String, dynamic>? terminalMeta,
  }) {
    _gwAT1ConvId = convId;
    _gwAT1UsingNative = usingNative;
    _gwAT1Turns = turns;
    _gwAT1TotalTurns = totalTurns;
    _gwAT1HasMoreOlder = hasMoreOlder;
    _gwAT1ChatTerminalMeta = terminalMeta;
  }

  void replaceT1Process({
    required int fgPid,
    required int createdMs,
    required String convId,
    required List<Map<String, dynamic>> turns,
  }) {
    _gwAT1FgPid = fgPid;
    _gwAT1CreatedMs = createdMs;
    _gwAT1ConvId = convId;
    _gwAT1UsingNative = true;
    _gwAT1Turns = turns;
    _gwAT1TotalTurns = turns.length;
    _gwAT1HasMoreOlder = false;
  }

  void respawnT1OnGwA({
    required String provider,
    required String cwd,
    required String convId,
    required List<Map<String, dynamic>> turns,
  }) {
    _gwAT1Alive = true;
    _gwAT1Provider = provider;
    _gwAT1Cwd = cwd;
    _gwAT1ConvId = convId;
    _gwAT1UsingNative = true;
    _gwAT1Turns = turns;
    _gwAT1TotalTurns = null;
    _gwAT1HasMoreOlder = true;
  }

  Map<String, dynamic> buildChatResponse({
    required String convId,
    required List<Map<String, dynamic>> turns,
    bool usingNative = true,
    int? totalTurns,
    bool hasMoreOlder = false,
    Map<String, dynamic>? terminalMeta,
  }) {
    final resolvedTotal = totalTurns ?? turns.length;
    return {
      'usingNative': usingNative,
      'terminal': terminalMeta ?? {'status': 'done'},
      'native': {
        'convId': convId,
        'totalTurns': resolvedTotal,
        'hasMoreOlder': hasMoreOlder,
      },
      'turns': turns,
      'totalTurns': resolvedTotal,
      'hasMoreOlder': hasMoreOlder,
      'rawScreen': '',
    };
  }

  @override
  Future<Map<String, dynamic>> getJson(GatewayProfile profile, String pathWithQuery) async {
    final gw = profile.cleanBaseUrl;
    if (pathWithQuery.startsWith('/api/health')) {
      return {'ok': true, 'authRequired': false};
    }
    if (pathWithQuery.startsWith('/api/state')) {
      final isB = gw.contains('gw-b');
      final terms = isB
          ? [
              {
                'address': 't1',
                'name': 'GW-B Agent',
                'workspace': 'repo-b',
                'cwd': '/repo-b',
                'provider': 'claude',
                'status': 'done',
                'isAgent': true,
              },
            ]
          : [
              if (_gwAT1Alive)
                {
                  'address': 't1',
                  'name': 'GW-A Agent 1',
                  'workspace': 'repo-a',
                  'cwd': _gwAT1Cwd,
                  'provider': _gwAT1Provider,
                  'fgPid': _gwAT1FgPid,
                  'createdMs': _gwAT1CreatedMs,
                  'status': 'done',
                  'isAgent': true,
                },
              {
                'address': 't2',
                'name': 'GW-A Agent 2',
                'workspace': 'repo-a-2',
                'cwd': '/repo-a-2',
                'provider': 'agy',
                'status': 'done',
                'isAgent': true,
              },
            ];
      return {
        'machines': [
          {'name': null, 'label': isB ? 'Host-B' : 'Host-A', 'status': 'ready'},
        ],
        'terminals': terms,
        'hostConnected': true,
      };
    }
    if (pathWithQuery.startsWith('/api/chat')) {
      _queriesByGateway.putIfAbsent(gw, () => <String>[]).add(pathWithQuery);
      final uri = Uri.parse('http://local$pathWithQuery');
      final addr = uri.queryParameters['address'] ?? '';
      final held = _heldChats.remove('$gw|$addr');
      if (held != null) return held.future;
      if (gw.contains('gw-b')) {
        return buildChatResponse(
          convId: 'conv-gw-b',
          turns: const [
            {'role': 'agent', 'text': 'gwB-turn-1', 'at': '2027-01-01T00:05:00Z'},
          ],
        );
      }
      if (addr == 't2') {
        return buildChatResponse(
          convId: 'conv-gw-a-t2',
          turns: const [
            {'role': 'agent', 'text': 'gwA-t2-turn-1', 'at': '2027-01-01T00:01:00Z'},
          ],
        );
      }
      return buildChatResponse(
        convId: _gwAT1ConvId,
        usingNative: _gwAT1UsingNative,
        turns: _gwAT1Turns,
        totalTurns: _gwAT1TotalTurns ?? (_gwAT1Turns.length + 2),
        hasMoreOlder: _gwAT1HasMoreOlder,
        terminalMeta: _gwAT1ChatTerminalMeta,
      );
    }
    return super.getJson(profile, pathWithQuery);
  }

  @override
  Future<Map<String, dynamic>> postJson(GatewayProfile profile, String path, Map<String, dynamic> body) async {
    if (path == '/api/send') return {'ok': true};
    if (path == '/api/session/close' && body['address'] == 't1') {
      _gwAT1Alive = false;
      return {'ok': true};
    }
    return super.postJson(profile, path, body);
  }
}
