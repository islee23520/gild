import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:herdr_chat_mobile/src/app_controller.dart';
import 'package:herdr_chat_mobile/src/composer_layout.dart';
import 'package:herdr_chat_mobile/src/demo_transport.dart';
import 'package:herdr_chat_mobile/src/home_screen.dart';
import 'package:herdr_chat_mobile/src/models.dart';
import 'package:herdr_chat_mobile/src/theme.dart';
import 'package:herdr_chat_mobile/src/widgets/composer_bar.dart';

class _SpySendTransport extends DemoHerdrTransport {
  final List<Map<String, dynamic>> sentMessages = [];

  @override
  Future<Map<String, dynamic>> postJson(GatewayProfile profile, String path, Map<String, dynamic> body) async {
    if (path == '/api/send') {
      sentMessages.add(Map<String, dynamic>.from(body));
    }
    return super.postJson(profile, path, body);
  }
}

void main() {
  setUp(() {
    SharedPreferences.setMockInitialValues(<String, Object>{});
  });

  testWidgets('Minor chat feed scroll (< 72px) keeps composer focused while sustained drag (>= 72px) unfocuses cleanly', (tester) async {
    tester.view.devicePixelRatio = 1.0;
    tester.view.physicalSize = const Size(390, 844);
    addTearDown(tester.view.reset);

    final c = HerdrAppController(initialDemoMode: true);
    await c.init(enablePolling: false);
    addTearDown(c.dispose);

    c.turns = [
      for (var i = 0; i < 24; i++)
        ChatTurn(role: i.isEven ? 'user' : 'agent', text: 'Turn #$i\nSecond line of message $i'),
    ];
    c.turnsAddress = c.activeAddress;
    c.channels.bump(c.channels.feed);

    await tester.pumpWidget(MaterialApp(
      theme: buildHerdrTheme(Brightness.dark),
      home: HerdrHomeScreen(controller: c),
    ));
    await tester.pumpAndSettle();

    final inputFinder = find.byKey(const Key('chat-composer-input'));
    await tester.tap(inputFinder);
    await tester.pumpAndSettle();

    final tf = tester.widget<TextField>(inputFinder);
    expect(tf.focusNode!.hasFocus, isTrue);

    final listFinder = find.descendant(
      of: find.byKey(const Key('chat-pinch-surface')),
      matching: find.byType(ListView),
    );
    final listWidget = tester.widget<ListView>(listFinder);
    expect(listWidget.keyboardDismissBehavior, ScrollViewKeyboardDismissBehavior.manual);

    // Minor accidental scroll (25px actual scroll after touch slop) MUST NOT unfocus composer
    final dragCenter = tester.getCenter(listFinder);
    final minorGesture = await tester.startGesture(dragCenter);
    await minorGesture.moveBy(const Offset(0, 20)); // clear touch slop
    await tester.pump();
    await minorGesture.moveBy(const Offset(0, 25)); // 25px < 72px threshold
    await tester.pump();
    await minorGesture.up();
    await tester.pumpAndSettle();
    expect(tf.focusNode!.hasFocus, isTrue);

    // Stray tap on feed area MUST NOT dismiss composer either
    await tester.tapAt(dragCenter);
    await tester.pumpAndSettle();
    expect(tf.focusNode!.hasFocus, isTrue);

    // Intentional sustained vertical drag (>= 72px, e.g. 140px) DOES unfocus cleanly
    final dismissGesture = await tester.startGesture(dragCenter);
    await dismissGesture.moveBy(const Offset(0, 20)); // clear touch slop
    await tester.pump();
    await dismissGesture.moveBy(const Offset(0, 70));
    await tester.pump();
    await dismissGesture.moveBy(const Offset(0, 70)); // 140px >= 72px threshold
    await tester.pump();
    await dismissGesture.up();
    await tester.pumpAndSettle();
    expect(tf.focusNode!.hasFocus, isFalse);
  });

  testWidgets('Tapping padding inside ComposerBar does NOT drop focus on chat-composer-input', (tester) async {
    tester.view.devicePixelRatio = 1.0;
    tester.view.physicalSize = const Size(390, 844);
    addTearDown(tester.view.reset);

    final c = HerdrAppController(initialDemoMode: true);
    await c.init(enablePolling: false);
    addTearDown(c.dispose);

    var outerTapped = false;
    await tester.pumpWidget(MaterialApp(
      theme: buildHerdrTheme(Brightness.dark),
      home: GestureDetector(
        behavior: HitTestBehavior.translucent,
        onTap: () {
          outerTapped = true;
          FocusManager.instance.primaryFocus?.unfocus();
        },
        child: Scaffold(
          body: Align(
            alignment: Alignment.bottomCenter,
            child: ComposerBar(controller: c),
          ),
        ),
      ),
    ));
    await tester.pumpAndSettle();

    final inputFinder = find.byKey(const Key('chat-composer-input'));
    await tester.tap(inputFinder);
    await tester.pumpAndSettle();

    final tf = tester.widget<TextField>(inputFinder);
    expect(tf.focusNode!.hasFocus, isTrue);

    // Tap outer padding of ComposerBar (bottom-left edge, outside TextField and buttons)
    final barRect = tester.getRect(find.byType(ComposerBar));
    await tester.tapAt(Offset(barRect.left + 4, barRect.bottom - 3));
    await tester.pumpAndSettle();

    expect(outerTapped, isFalse);
    expect(tf.focusNode!.hasFocus, isTrue);
  });

  testWidgets('onSubmitted immediately sends even when Korean IME composition committed on the exact same frame', (tester) async {
    tester.view.devicePixelRatio = 1.0;
    tester.view.physicalSize = const Size(390, 844);
    addTearDown(tester.view.reset);

    final spy = _SpySendTransport();
    final c = HerdrAppController(demoTransport: spy, initialDemoMode: true);
    await c.init(enablePolling: false);
    addTearDown(c.dispose);

    c.setEnterToSend(true);

    await tester.pumpWidget(MaterialApp(
      theme: buildHerdrTheme(Brightness.dark),
      home: Scaffold(
        body: Align(
          alignment: Alignment.bottomCenter,
          child: ComposerBar(controller: c),
        ),
      ),
    ));
    await tester.pumpAndSettle();

    final inputFinder = find.byKey(const Key('chat-composer-input'));
    final tf = tester.widget<TextField>(inputFinder);
    // enterToSend && !_expandedEditor uses TextInputType.text + TextInputAction.send
    expect(tf.keyboardType, TextInputType.text);
    expect(tf.textInputAction, TextInputAction.send);

    await tester.tap(inputFinder);
    await tester.pump();

    // 1. Simulate Korean IME actively composing final Hangul syllable
    tf.controller!.value = const TextEditingValue(
      text: '안녕하세',
      selection: TextSelection.collapsed(offset: 4),
      composing: TextRange(start: 3, end: 4),
    );
    await tester.pump();

    // 2. On the exact same frame: IME commits composition (_composingCommittedThisFrame = true)
    //    AND fires keyboard Send action (TextInputAction.send -> onSubmitted)
    tf.controller!.value = const TextEditingValue(
      text: '안녕하세요',
      selection: TextSelection.collapsed(offset: 5),
      composing: TextRange.empty,
    );
    await tester.testTextInput.receiveAction(TextInputAction.send);
    await tester.pumpAndSettle();

    expect(spy.sentMessages.length, 1);
    expect(spy.sentMessages.first['text'], '안녕하세요');
    expect(tf.controller!.text, isEmpty);

    // Turning off enterToSend switches back to multiline + newline
    c.setEnterToSend(false);
    await tester.pumpWidget(MaterialApp(
      theme: buildHerdrTheme(Brightness.dark),
      home: Scaffold(
        body: Align(
          alignment: Alignment.bottomCenter,
          child: ComposerBar(controller: c),
        ),
      ),
    ));
    await tester.pumpAndSettle();
    final newlineTf = tester.widget<TextField>(inputFinder);
    expect(newlineTf.keyboardType, TextInputType.multiline);
    expect(newlineTf.textInputAction, TextInputAction.newline);
  });

  testWidgets('First tap on chat-send-button sends even after unsynced activeAddress switch and Hangul composing, and slim->expanded preserves focus', (tester) async {
    tester.view.devicePixelRatio = 1.0;
    tester.view.physicalSize = const Size(390, 844);
    addTearDown(tester.view.reset);

    final spy = _SpySendTransport();
    final c = HerdrAppController(demoTransport: spy, initialDemoMode: true);
    await c.init(enablePolling: false);
    addTearDown(c.dispose);

    // Active session t1 is 'working' in demo mode
    expect(c.activeAddress, 't1');
    expect(c.activeSession?.status, 'working');

    await tester.pumpWidget(MaterialApp(
      theme: buildHerdrTheme(Brightness.dark),
      home: Scaffold(
        body: Align(
          alignment: Alignment.bottomCenter,
          child: ComposerBar(controller: c),
        ),
      ),
    ));
    await tester.pumpAndSettle();

    final inputFinder = find.byKey(const Key('chat-composer-input'));
    final tf = tester.widget<TextField>(inputFinder);

    // While working with empty text, stop button is shown
    expect(find.byKey(const Key('chat-stop-agent-button')), findsOneWidget);
    expect(find.byKey(const Key('chat-send-button')), findsNothing);

    // Typing a single Hangul jamo while composing immediately reveals chat-send-button with >= 44x44 hit box
    await tester.tap(inputFinder);
    await tester.pump();
    tf.controller!.value = const TextEditingValue(
      text: 'ㅎ',
      selection: TextSelection.collapsed(offset: 1),
      composing: TextRange(start: 0, end: 1),
    );
    await tester.pump();
    expect(find.byKey(const Key('chat-stop-agent-button')), findsNothing);
    expect(find.byKey(const Key('chat-send-button')), findsOneWidget);

    final sendSize = tester.getSize(find.byKey(const Key('chat-send-button')));
    expect(sendSize.width, greaterThanOrEqualTo(44.0));
    expect(sendSize.height, greaterThanOrEqualTo(44.0));

    // Switch activeAddress right before tapping send WITHOUT firing composer sync channel
    final otherSession = c.terminals.firstWhere((s) => s.address != 't1' && !s.isDori);
    c.activeAddress = otherSession.address;

    tf.controller!.value = const TextEditingValue(
      text: '바로전송',
      selection: TextSelection.collapsed(offset: 4),
      composing: TextRange(start: 3, end: 4),
    );
    await tester.pump();

    // Very first tap on chat-send-button MUST send immediately to the newly active address
    await tester.tap(find.byKey(const Key('chat-send-button')));
    await tester.pumpAndSettle();

    expect(spy.sentMessages.length, 1);
    expect(spy.sentMessages.first['address'], otherSession.address);
    expect(spy.sentMessages.first['text'], '바로전송');
    expect(tf.controller!.text, isEmpty);

    // Slim -> expanded composer transition when typing past kMobileSlimComposerMaxLen preserves focus
    await tester.tap(inputFinder);
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('slim-single-row-composer')), findsOneWidget);
    expect(tf.focusNode!.hasFocus, isTrue);

    final longText = '가' * (kMobileSlimComposerMaxLen + 5);
    await tester.enterText(inputFinder, longText);
    await tester.pumpAndSettle();

    expect(find.byKey(const Key('slim-single-row-composer')), findsNothing);
    final afterTf = tester.widget<TextField>(inputFinder);
    expect(afterTf.focusNode!.hasFocus, isTrue);
    expect(afterTf.controller!.text, longText);
    await tester.pump(const Duration(milliseconds: 450));
  });

  testWidgets('R4-M01: boundary-crossing drag ~60px keeps focus without double-counting while >= 72px dismisses focus', (tester) async {
    tester.view.devicePixelRatio = 1.0;
    tester.view.physicalSize = const Size(390, 844);
    addTearDown(tester.view.reset);

    final c = HerdrAppController(initialDemoMode: true);
    await c.init(enablePolling: false);
    addTearDown(c.dispose);

    c.turns = [
      for (var i = 0; i < 24; i++)
        ChatTurn(role: i.isEven ? 'user' : 'agent', text: 'Turn #$i\nSecond line of message $i'),
    ];
    c.turnsAddress = c.activeAddress;
    c.channels.bump(c.channels.feed);

    await tester.pumpWidget(MaterialApp(
      theme: buildHerdrTheme(Brightness.dark),
      home: HerdrHomeScreen(controller: c),
    ));
    await tester.pumpAndSettle();

    final inputFinder = find.byKey(const Key('chat-composer-input'));
    final listFinder = find.descendant(
      of: find.byKey(const Key('chat-pinch-surface')),
      matching: find.byType(ListView),
    );
    final listWidget = tester.widget<ListView>(listFinder);
    final scrollCtrl = listWidget.controller!;

    await tester.tap(inputFinder);
    await tester.pumpAndSettle();
    final tf = tester.widget<TextField>(inputFinder);
    expect(tf.focusNode!.hasFocus, isTrue);

    // Position 30px above bottom so a 60px total upward drag (-20px + -40px) crosses 0.0
    // on the second move, emitting both ScrollUpdateNotification and OverscrollNotification
    // with the same DragUpdateDetails. Without deduplication this would count 20+40+40 = 100px >= 72px.
    scrollCtrl.jumpTo(30.0);
    await tester.pumpAndSettle();
    expect(scrollCtrl.offset, closeTo(30.0, 0.5));

    final dragCenter = tester.getCenter(listFinder);
    final underThreshold = await tester.startGesture(dragCenter);
    await underThreshold.moveBy(const Offset(0, -20)); // clears touch slop; offset ~10px, accum 20px
    await tester.pump();
    expect(scrollCtrl.offset, greaterThan(0.0));
    await underThreshold.moveBy(const Offset(0, -40)); // crosses 0.0 boundary; total 60px < 72px
    await tester.pump();
    await underThreshold.up();
    await tester.pumpAndSettle();

    expect(scrollCtrl.offset, closeTo(0.0, 0.5));
    expect(tf.focusNode!.hasFocus, isTrue);

    // Boundary-crossing drag of 80px total (-20px + -60px >= 72px threshold) MUST dismiss focus.
    scrollCtrl.jumpTo(30.0);
    await tester.pumpAndSettle();
    expect(tf.focusNode!.hasFocus, isTrue);

    final overThreshold = await tester.startGesture(dragCenter);
    await overThreshold.moveBy(const Offset(0, -20)); // clears touch slop; accum 20px
    await tester.pump();
    await overThreshold.moveBy(const Offset(0, -60)); // crosses 0.0 boundary; total 80px >= 72px
    await tester.pump();
    await overThreshold.up();
    await tester.pumpAndSettle();

    expect(scrollCtrl.offset, closeTo(0.0, 0.5));
    expect(tf.focusNode!.hasFocus, isFalse);
  });

  testWidgets('R4-M02: hardware Enter does not send while IME composing is active, and sends immediately once committed', (tester) async {
    tester.view.devicePixelRatio = 1.0;
    tester.view.physicalSize = const Size(390, 844);
    addTearDown(tester.view.reset);

    final spy = _SpySendTransport();
    final c = HerdrAppController(demoTransport: spy, initialDemoMode: true);
    await c.init(enablePolling: false);
    addTearDown(c.dispose);

    c.setEnterToSend(true);

    await tester.pumpWidget(MaterialApp(
      theme: buildHerdrTheme(Brightness.dark),
      home: Scaffold(
        body: Align(
          alignment: Alignment.bottomCenter,
          child: ComposerBar(controller: c),
        ),
      ),
    ));
    await tester.pumpAndSettle();

    final inputFinder = find.byKey(const Key('chat-composer-input'));
    final tf = tester.widget<TextField>(inputFinder);
    await tester.tap(inputFinder);
    await tester.pumpAndSettle();
    expect(tf.focusNode!.hasFocus, isTrue);

    // (b) Hardware Enter while IME composition is actively open MUST NOT send prematurely
    tf.controller!.value = const TextEditingValue(
      text: '안녕하세',
      selection: TextSelection.collapsed(offset: 4),
      composing: TextRange(start: 3, end: 4),
    );
    await tester.pump();
    await tester.sendKeyEvent(LogicalKeyboardKey.enter);
    await tester.pump();
    expect(spy.sentMessages, isEmpty);
    expect(tf.controller!.text, '안녕하세');

    // (a) Hardware Enter when text is already committed (composing == TextRange.empty),
    //     even on the exact same frame composition ended, MUST send immediately
    tf.controller!.value = const TextEditingValue(
      text: '안녕하세요',
      selection: TextSelection.collapsed(offset: 5),
      composing: TextRange.empty,
    );
    await tester.sendKeyEvent(LogicalKeyboardKey.enter);
    await tester.pumpAndSettle();
    expect(spy.sentMessages.length, 1);
    expect(spy.sentMessages.first['text'], '안녕하세요');
    expect(tf.controller!.text, isEmpty);

    // Plain committed text + hardware Enter also sends immediately
    tf.controller!.value = const TextEditingValue(
      text: 'hardware enter ok',
      selection: TextSelection.collapsed(offset: 17),
      composing: TextRange.empty,
    );
    await tester.pump();
    await tester.sendKeyEvent(LogicalKeyboardKey.enter);
    await tester.pumpAndSettle();
    expect(spy.sentMessages.length, 2);
    expect(spy.sentMessages.last['text'], 'hardware enter ok');
    expect(tf.controller!.text, isEmpty);
  });
}
