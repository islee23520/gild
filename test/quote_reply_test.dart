import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:herdr_chat_mobile/src/app_controller.dart';
import 'package:herdr_chat_mobile/src/models.dart';
import 'package:herdr_chat_mobile/src/theme.dart';
import 'package:herdr_chat_mobile/src/widgets/chat_feed_view.dart';
import 'package:herdr_chat_mobile/src/widgets/composer_bar.dart';
import 'package:shared_preferences/shared_preferences.dart';

void main() {
  setUp(() {
    SharedPreferences.setMockInitialValues({});
  });

  test('QuotedReply clips multi-line snippets and formats outbound markdown', () {
    final q = QuotedReply.fromTurn(
      sender: 'Leo',
      role: 'AGY',
      text: '> prior\nLine one\nLine two\nLine three\nLine four\nLine five',
      address: 't1',
    );
    expect(q, isNotNull);
    expect(q!.snippet.split('\n').length, 4);
    expect(q.snippet.endsWith('…'), isTrue);
    expect(q.formatOutbound('이 부분 확인 부탁'), '> **Leo**: prior\n> Line one\n> Line two\n> Line three…\n\n이 부분 확인 부탁');
    expect(q.formatOutbound('/plan'), '/plan');
  });

  testWidgets('1-tap 인용 button opens quote banner, sends quoted reply, and clears banner', (tester) async {
    final ctrl = HerdrAppController(initialDemoMode: true);
    await ctrl.init(enablePolling: false);
    final agentIdx = ctrl.turns.indexWhere((t) => t.role != 'user' && t.text.trim().isNotEmpty);
    expect(agentIdx, greaterThanOrEqualTo(0));

    await tester.pumpWidget(MaterialApp(
      theme: buildHerdrTheme(Brightness.dark),
      home: Scaffold(
        body: Column(
          children: [
            Expanded(child: ChatFeedView(controller: ctrl)),
            ComposerBar(controller: ctrl),
          ],
        ),
      ),
    ));
    await tester.pumpAndSettle();

    final quoteBtn = find.byKey(ValueKey('msg-quote-btn-$agentIdx'));
    await tester.ensureVisible(quoteBtn);
    await tester.tap(quoteBtn);
    await tester.pumpAndSettle();

    expect(find.byKey(const Key('composer-quote-banner')), findsOneWidget);
    expect(ctrl.currentQuote, isNotNull);

    await tester.tap(find.byKey(const Key('composer-quote-clear')));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('composer-quote-banner')), findsNothing);
    expect(ctrl.currentQuote, isNull);

    await tester.tap(quoteBtn);
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('composer-quote-banner')), findsOneWidget);

    await tester.enterText(find.byKey(const Key('chat-composer-input')), '좋습니다 이대로 진행해요');
    await tester.pump();
    await tester.tap(find.byKey(const Key('chat-send-button')));
    await tester.pumpAndSettle();

    expect(find.byKey(const Key('composer-quote-banner')), findsNothing);
    expect(ctrl.currentQuote, isNull);
    expect(ctrl.turns.any((t) => t.role == 'user' && t.text.startsWith('> **') && t.text.contains('좋습니다 이대로 진행해요')), isTrue);
  });
}
