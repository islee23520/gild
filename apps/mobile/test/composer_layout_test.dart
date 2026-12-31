import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:herdr_chat_mobile/src/app_controller.dart';
import 'package:herdr_chat_mobile/src/composer_layout.dart';
import 'package:herdr_chat_mobile/src/theme.dart';
import 'package:herdr_chat_mobile/src/widgets/composer_bar.dart';

void main() {
  test('shouldUseSlimMobileComposer and resolveMobileComposerMaxLines follow compact defaults', () {
    expect(
      shouldUseSlimMobileComposer(text: '', expandedEditor: false, callActive: false, menuOpen: false, isCover: false),
      isTrue,
    );
    expect(
      shouldUseSlimMobileComposer(text: '짧은 답장', expandedEditor: false, callActive: false, menuOpen: false, isCover: false),
      isTrue,
    );
    expect(
      shouldUseSlimMobileComposer(text: 'line1\nline2', expandedEditor: false, callActive: false, menuOpen: false, isCover: false),
      isFalse,
    );
    expect(
      shouldUseSlimMobileComposer(text: '', expandedEditor: true, callActive: false, menuOpen: false, isCover: false),
      isFalse,
    );

    expect(
      resolveMobileComposerMaxLines(isCover: true, isCompactLandscape: false, keyboardVisible: false, expandedEditor: false),
      2,
    );
    expect(
      resolveMobileComposerMaxLines(isCover: false, isCompactLandscape: false, keyboardVisible: true, expandedEditor: false),
      3,
    );
    expect(
      resolveMobileComposerMaxLines(isCover: false, isCompactLandscape: false, keyboardVisible: false, expandedEditor: false),
      4,
    );
    expect(
      resolveMobileComposerMaxLines(isCover: false, isCompactLandscape: false, keyboardVisible: false, expandedEditor: true),
      9,
    );
  });

  testWidgets('ComposerBar starts in 1-row slim mode, expands on multi-line or toggle, and collapses back cleanly', (tester) async {
    SharedPreferences.setMockInitialValues(<String, Object>{});
    tester.view.physicalSize = const Size(390, 844);
    tester.view.devicePixelRatio = 1.0;
    addTearDown(tester.view.resetPhysicalSize);

    final ctrl = HerdrAppController(initialDemoMode: true);
    await ctrl.init(enablePolling: false);
    addTearDown(ctrl.dispose);

    await tester.pumpWidget(
      MaterialApp(
        theme: buildHerdrTheme(Brightness.dark),
        home: Scaffold(body: Align(alignment: Alignment.bottomCenter, child: ComposerBar(controller: ctrl))),
      ),
    );
    await tester.pumpAndSettle();

    // Idle state: sleek 1-row slim composer
    expect(find.byKey(const Key('slim-single-row-composer')), findsOneWidget);
    final slimHeight = tester.getSize(find.byKey(const Key('slim-single-row-composer'))).height;
    expect(slimHeight, lessThanOrEqualTo(56));

    // Tap expand button -> switches to tall 2-row editor
    await tester.tap(find.byKey(const Key('composer-expand-btn')));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('slim-single-row-composer')), findsNothing);
    final expandedField = tester.widget<TextField>(find.byKey(const Key('chat-composer-input')));
    expect(expandedField.minLines, 3);
    expect(expandedField.maxLines, 9);

    // Tap expand button again -> collapses back to 1-row slim bar
    await tester.tap(find.byKey(const Key('composer-expand-btn')));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('slim-single-row-composer')), findsOneWidget);

    // Typing multi-line automatically opens 2-row composer, clearing snaps back to 1-row
    await tester.enterText(find.byKey(const Key('chat-composer-input')), '첫째 줄\n둘째 줄');
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('slim-single-row-composer')), findsNothing);

    await tester.enterText(find.byKey(const Key('chat-composer-input')), '');
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('slim-single-row-composer')), findsOneWidget);
  });
}
