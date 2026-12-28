import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:herdr_chat_mobile/src/app_controller.dart';
import 'package:herdr_chat_mobile/src/input_keys.dart';
import 'package:herdr_chat_mobile/src/theme.dart';
import 'package:herdr_chat_mobile/src/widgets/composer_bar.dart';
import 'package:herdr_chat_mobile/src/widgets/keybar_settings_sheet.dart';
import 'package:herdr_chat_mobile/src/widgets/mobile_settings_view.dart';
import 'package:herdr_chat_mobile/src/widgets/terminal_keybar.dart';

void main() {
  setUp(() {
    SharedPreferences.setMockInitialValues(<String, Object>{});
  });

  test('shouldSubmitComposerEnter and terminal sequence fallback cover IME and PTY disconnect safely', () {
    expect(shouldSubmitComposerEnter(enterToSend: false, isShift: false, isCtrl: false, isMeta: false), isFalse);
    expect(shouldSubmitComposerEnter(enterToSend: false, isShift: true, isCtrl: false, isMeta: false), isFalse);
    expect(shouldSubmitComposerEnter(enterToSend: false, isShift: false, isCtrl: true, isMeta: false), isTrue);
    expect(shouldSubmitComposerEnter(enterToSend: false, isShift: false, isCtrl: false, isMeta: true), isTrue);

    expect(shouldSubmitComposerEnter(enterToSend: true, isShift: false, isCtrl: false, isMeta: false), isTrue);
    expect(shouldSubmitComposerEnter(enterToSend: true, isShift: true, isCtrl: false, isMeta: false), isFalse);
    expect(shouldSubmitComposerEnter(enterToSend: true, isShift: false, isCtrl: false, isMeta: false, isComposing: true), isFalse);
    expect(shouldSubmitComposerEnter(enterToSend: true, isShift: false, isCtrl: true, isMeta: false, isComposing: true), isFalse);

    expect(resolveHcKeyForTerminalSeq('\x1b[Z'), 'shift-tab');
    expect(resolveHcKeyForTerminalSeq('\x1b[A'), 'up');
    expect(resolveHcKeyForTerminalSeq('\x1b[5~'), 'pageup');
    expect(resolveHcKeyForTerminalSeq('\x12'), 'ctrl-r');
    expect(resolveHcKeyForTerminalSeq('\x1b[99~'), isNull);
    expect(isControlOrEscapeSeq('\x1b[99~'), isTrue);
    expect(isControlOrEscapeSeq('plain'), isFalse);
  });

  test('normalizeAuxKeyIds and detectAuxPresetId handle presets, dedup, and fallback cleanly', () {
    expect(detectAuxPresetId(kDefaultAuxKeyIds), 'agent');
    expect(detectAuxPresetId(kAuxKeyPresets['dev']!), 'dev');
    expect(detectAuxPresetId(kAuxKeyPresets['compact']!), 'compact');
    expect(normalizeAuxKeyIds(['esc', 'esc', 'bogus', 'ctrl_c']), ['esc', 'ctrl_c']);
    expect(detectAuxPresetId(['esc', 'ctrl_c']), 'custom');
    expect(normalizeAuxKeyIds(const []), kDefaultAuxKeyIds);
  });

  testWidgets('ComposerBar defaults to button-only send, handles IME guard, Shift+Enter newline, and quick aux bar', (tester) async {
    final c = HerdrAppController(initialDemoMode: true);
    await c.init(enablePolling: false);
    addTearDown(c.dispose);
    final beforeTurns = c.turns.length;

    await tester.pumpWidget(MaterialApp(
      theme: buildHerdrTheme(Brightness.dark),
      home: Scaffold(
        body: ListenableBuilder(
          listenable: c.channels.composer,
          builder: (_, _) => ComposerBar(controller: c),
        ),
      ),
    ));
    await tester.pump();

    expect(c.enterToSend, isFalse);
    final tf1 = tester.widget<TextField>(find.byKey(const Key('chat-composer-input')));
    expect(tf1.textInputAction, TextInputAction.newline);
    expect(find.byKey(const Key('composer-quick-aux-bar')), findsNothing);

    await tester.enterText(find.byKey(const Key('chat-composer-input')), 'hello line 1');
    await tester.sendKeyEvent(LogicalKeyboardKey.enter);
    await tester.pump();
    expect(c.turns.length, beforeTurns);

    await tester.tap(find.byKey(const Key('chat-send-button')));
    await tester.pumpAndSettle();
    expect(c.turns.length, beforeTurns + 1);

    c.setEnterToSend(true);
    c.setShowComposerAuxBar(true);
    await tester.pump();
    final tf2 = tester.widget<TextField>(find.byKey(const Key('chat-composer-input')));
    expect(tf2.textInputAction, TextInputAction.send);
    expect(find.byKey(const Key('composer-quick-aux-bar')), findsOneWidget);
    expect(find.byKey(const Key('composer-aux-shift_tab')), findsOneWidget);

    // IME composing active: Enter MUST NOT submit unfinished Korean syllable
    tf2.controller!.value = const TextEditingValue(
      text: '안녕',
      selection: TextSelection.collapsed(offset: 2),
      composing: TextRange(start: 1, end: 2),
    );
    await tester.pump();
    await tester.sendKeyEvent(LogicalKeyboardKey.enter);
    await tester.pump();
    expect(c.turns.length, beforeTurns + 1);

    // Shift+Enter when enterToSend=true inserts newline and does NOT submit
    tf2.controller!.value = const TextEditingValue(text: 'lineA', selection: TextSelection.collapsed(offset: 5));
    await tester.pump();
    await tester.sendKeyDownEvent(LogicalKeyboardKey.shiftLeft);
    await tester.sendKeyEvent(LogicalKeyboardKey.enter);
    await tester.sendKeyUpEvent(LogicalKeyboardKey.shiftLeft);
    await tester.pump();
    expect(c.turns.length, beforeTurns + 1);
    expect(tf2.controller!.text, 'lineA\n');
    await tester.pump(const Duration(milliseconds: 500));
  });

  testWidgets('MobileSettingsView rebuilds via production ch.chrome channel and persists enterToSend & Dev keybar preset', (tester) async {
    final c = HerdrAppController(initialDemoMode: true);
    await c.init(enablePolling: false);
    addTearDown(c.dispose);

    await tester.pumpWidget(MaterialApp(
      theme: buildHerdrTheme(Brightness.dark),
      home: Scaffold(
        body: ListenableBuilder(
          listenable: c.channels.chrome,
          builder: (_, _) => MobileSettingsView(controller: c),
        ),
      ),
    ));
    await tester.pump();

    await tester.scrollUntilVisible(find.byKey(const Key('settings-enter-to-send')), 200);
    await tester.ensureVisible(find.byKey(const Key('settings-enter-to-send')));
    await tester.pumpAndSettle();
    expect(tester.widget<SwitchListTile>(find.byKey(const Key('settings-enter-to-send'))).value, isFalse);
    await tester.tap(find.byKey(const Key('settings-enter-to-send')));
    await tester.pumpAndSettle();
    expect(c.enterToSend, isTrue);
    expect(tester.widget<SwitchListTile>(find.byKey(const Key('settings-enter-to-send'))).value, isTrue);

    await tester.ensureVisible(find.text('편집'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('편집'));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('aux-preset-dev')));
    await tester.pumpAndSettle();
    expect(c.terminalAuxKeyIds, contains('pipe'));
    expect(c.terminalAuxKeyIds, contains('ctrl_r'));

    final c2 = HerdrAppController(initialDemoMode: true);
    await c2.init(enablePolling: false);
    addTearDown(c2.dispose);
    expect(c2.enterToSend, isTrue);
    expect(c2.terminalAuxKeyIds, contains('pipe'));

    await tester.pumpWidget(MaterialApp(
      theme: buildHerdrTheme(Brightness.dark),
      home: Scaffold(
        body: OvisTerminalKeyBar(
          ctrlArmed: false,
          ctrlLocked: false,
          altArmed: false,
          keyboardOpen: false,
          auxKeyIds: c2.terminalAuxKeyIds,
          onToggleCtrl: () {},
          onLockCtrl: () {},
          onToggleAlt: () {},
          onKey: (_) {},
          onPaste: () {},
          onToggleKeyboard: () {},
          onOpenKeySettings: () => showKeybarSettingsSheet(tester.element(find.byType(Scaffold)), c2),
        ),
      ),
    ));
    await tester.pump();
    expect(find.byKey(const Key('aux-key-pipe')), findsOneWidget);
    expect(find.byKey(const Key('terminal-aux-settings-btn')), findsOneWidget);
  });
}
