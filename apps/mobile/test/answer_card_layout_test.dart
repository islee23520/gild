import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:herdr_chat_mobile/main.dart';
import 'package:herdr_chat_mobile/src/answer_card_layout.dart';
import 'package:herdr_chat_mobile/src/app_controller.dart';
import 'package:herdr_chat_mobile/src/models.dart';

void main() {
  test('computeMobileAnswerCardCaps bounds height proportionally on phone, keyboard, cover, and tablet', () {
    final phone = computeMobileAnswerCardCaps(viewportHeight: 844);
    expect(phone.cardMaxHeight, lessThanOrEqualTo(320));
    expect(phone.cardMaxHeight, greaterThanOrEqualTo(164));
    expect(phone.optionsMaxHeight, lessThan(phone.cardMaxHeight));

    final phoneKb = computeMobileAnswerCardCaps(
      viewportHeight: 844,
      bottomInset: 320,
      keyboardVisible: true,
      showingWriteIn: true,
    );
    // Above-keyboard space is 524dp -> card must stay <= 250dp leaving >50% for chat context
    expect(phoneKb.cardMaxHeight, lessThanOrEqualTo(250));

    final cover = computeMobileAnswerCardCaps(
      viewportHeight: 360,
      isCover: true,
    );
    expect(cover.cardMaxHeight, lessThanOrEqualTo(148));
  });

  test('resolveAnswerCardScrollTransition auto-collapses on scroll up and restores only auto-collapsed cards', () {
    final downToPeek = resolveAnswerCardScrollTransition(
      currentMode: AnswerCardDisplayMode.expanded,
      autoCollapsed: false,
      readingAboveBottom: true,
    );
    expect(downToPeek.changed, isTrue);
    expect(downToPeek.mode, AnswerCardDisplayMode.peek);
    expect(downToPeek.autoCollapsed, isTrue);

    final restoreAuto = resolveAnswerCardScrollTransition(
      currentMode: AnswerCardDisplayMode.peek,
      autoCollapsed: true,
      readingAboveBottom: false,
    );
    expect(restoreAuto.changed, isTrue);
    expect(restoreAuto.mode, AnswerCardDisplayMode.expanded);
    expect(restoreAuto.autoCollapsed, isFalse);

    final keepManualPeek = resolveAnswerCardScrollTransition(
      currentMode: AnswerCardDisplayMode.peek,
      autoCollapsed: false,
      readingAboveBottom: false,
    );
    expect(keepManualPeek.changed, isFalse);
    expect(keepManualPeek.mode, AnswerCardDisplayMode.peek);

    final keepComposer = resolveAnswerCardScrollTransition(
      currentMode: AnswerCardDisplayMode.composer,
      autoCollapsed: false,
      readingAboveBottom: true,
    );
    expect(keepComposer.changed, isFalse);
    expect(keepComposer.mode, AnswerCardDisplayMode.composer);
  });

  test('formatMobileAnswerPeekSummary formats multi-question and artifact approval labels', () {
    final qPrompt = PendingPrompt.fromJson({
      'kind': 'questions',
      'title': 'Q1',
      'questions': [
        {'question': '첫 질문', 'options': []},
        {'question': '둘째 질문', 'options': []},
      ],
    });
    expect(
      formatMobileAnswerPeekSummary(prompt: qPrompt, step: 1, questionCount: 2, answeredCount: 1),
      'Q2/2 (1/2 선택) · 둘째 질문',
    );

    final artPrompt = PendingPrompt.fromJson({
      'kind': 'artifact-approval',
      'title': 'Review',
      'pendingCount': 2,
      'artifact': {'name': 'design.md', 'path': '/tmp/design.md'},
    });
    expect(
      formatMobileAnswerPeekSummary(prompt: artPrompt, step: 0, questionCount: 0, answeredCount: 0),
      'design.md 외 1건 승인 대기',
    );
  });

  testWidgets('Phone & iPad slot-swap hides Composer while answer card is expanded/peek and supports 1-tap peek/chat toggle', (tester) async {
    SharedPreferences.setMockInitialValues(<String, Object>{});
    tester.view.physicalSize = const Size(430, 932);
    tester.view.devicePixelRatio = 1.0;
    addTearDown(tester.view.resetPhysicalSize);

    final ctrl = HerdrAppController(initialDemoMode: true);
    await ctrl.init(enablePolling: false);
    addTearDown(ctrl.dispose);

    await tester.pumpWidget(HerdrChatMobileApp(controller: ctrl));
    await tester.pumpAndSettle();

    // Switch to blocked demo session with pendingPrompt
    await ctrl.selectSession('workstation-a/t5');
    await tester.pumpAndSettle();

    // Expanded state: answer card visible, composer swapped out (no double-stacking)
    expect(find.byKey(const Key('needs-answer-card')), findsOneWidget);
    expect(find.byKey(const Key('needs-answer-peek-bar')), findsNothing);
    expect(find.byKey(const Key('chat-composer-input')), findsNothing);

    // Tap collapse button -> 1-line peek bar (~40dp), composer stays hidden so feed gets max space
    await tester.tap(find.byKey(const Key('answer-collapse-btn')));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('needs-answer-peek-bar')), findsOneWidget);
    expect(find.byKey(const Key('chat-composer-input')), findsNothing);
    final peekHeight = tester.getSize(find.byKey(const Key('needs-answer-peek-bar'))).height;
    expect(peekHeight, lessThanOrEqualTo(48));

    // Tap chat toggle on peek bar -> composer reappears cleanly under peek bar
    await tester.tap(find.byKey(const Key('answer-peek-composer-btn')));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('needs-answer-peek-bar')), findsOneWidget);
    expect(find.byKey(const Key('chat-composer-input')), findsOneWidget);

    // Tap expand button -> returns to expanded answer card and hides composer again
    await tester.tap(find.byKey(const Key('answer-peek-expand-btn')));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('needs-answer-peek-bar')), findsNothing);
    expect(find.byKey(const Key('chat-composer-input')), findsNothing);

    // Auto-collapse on scroll up and auto-expand on return to bottom
    ctrl.onChatFeedScrollContextChanged(readingAboveBottom: true);
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('needs-answer-peek-bar')), findsOneWidget);
    expect(ctrl.answerCardAutoCollapsed, isTrue);

    ctrl.onChatFeedScrollContextChanged(readingAboveBottom: false);
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('needs-answer-peek-bar')), findsNothing);
    expect(ctrl.answerCardAutoCollapsed, isFalse);
  });
}
