import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:herdr_chat_mobile/src/app_controller.dart';
import 'package:herdr_chat_mobile/src/theme.dart';
import 'package:herdr_chat_mobile/src/viewport_layout.dart';
import 'package:herdr_chat_mobile/src/widgets/terminal_direct_input.dart';
import 'package:herdr_chat_mobile/src/widgets/terminal_view.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:xterm/xterm.dart';

ViewportSpec _phoneSpec({required double kbHeight}) => ViewportSpec(
      tier: ViewportTier.phone,
      width: 390,
      height: 844,
      keyboardVisible: kbHeight > 0,
    );

void main() {
  setUp(() {
    SharedPreferences.setMockInitialValues(<String, Object>{});
  });

  testWidgets(
    'NativeTerminalView reflows terminal rows when mobile keyboard closes in Direct Input mode (viewport signal)',
    (tester) async {
      tester.view.devicePixelRatio = 1.0;
      tester.view.physicalSize = const Size(390, 844);
      addTearDown(tester.view.reset);

      final controller = HerdrAppController(initialDemoMode: true);
      await controller.init(enablePolling: false);
      controller.setTerminalFitWidth(false);

      final heightNotifier = ValueNotifier<double>(300.0);
      final kbNotifier = ValueNotifier<double>(280.0);
      addTearDown(() {
        heightNotifier.dispose();
        kbNotifier.dispose();
        controller.dispose();
      });

      await tester.pumpWidget(
        MaterialApp(
          theme: buildHerdrTheme(Brightness.dark),
          home: Scaffold(
            resizeToAvoidBottomInset: false,
            body: ValueListenableBuilder<double>(
              valueListenable: kbNotifier,
              builder: (_, kb, _) => ValueListenableBuilder<double>(
                valueListenable: heightNotifier,
                builder: (_, h, _) => SizedBox(
                  width: 390,
                  height: h,
                  child: NativeTerminalView(
                    controller: controller,
                    viewport: _phoneSpec(kbHeight: kb),
                  ),
                ),
              ),
            ),
          ),
        ),
      );

      // Let initial keyboard-open viewport (height=300) settle and reflow.
      await tester.pump(const Duration(milliseconds: 400));
      final termViewBefore = tester.widget<TerminalView>(find.byType(TerminalView));
      final rowsKeyboardOpen = termViewBefore.terminal.viewHeight;
      expect(rowsKeyboardOpen, lessThan(20));

      // Dismiss soft keyboard while Direct Input remains enabled (width unchanged, height expands 300 -> 700).
      kbNotifier.value = 0.0;
      heightNotifier.value = 700.0;
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 150));

      final termViewAfter = tester.widget<TerminalView>(find.byType(TerminalView));
      final rowsKeyboardClosed = termViewAfter.terminal.viewHeight;
      expect(rowsKeyboardClosed, greaterThan(rowsKeyboardOpen + 10));
      expect(tester.takeException(), isNull);
    },
  );

  testWidgets(
    'NativeTerminalView reflows on height-only expansion even when Scaffold strips MediaQuery.viewInsets',
    (tester) async {
      tester.view.devicePixelRatio = 1.0;
      tester.view.physicalSize = const Size(390, 844);
      addTearDown(tester.view.reset);

      final controller = HerdrAppController(initialDemoMode: true);
      await controller.init(enablePolling: false);
      controller.setTerminalFitWidth(false);

      final heightNotifier = ValueNotifier<double>(300.0);
      addTearDown(() {
        heightNotifier.dispose();
        controller.dispose();
      });

      await tester.pumpWidget(
        MaterialApp(
          theme: buildHerdrTheme(Brightness.dark),
          home: Scaffold(
            body: ValueListenableBuilder<double>(
              valueListenable: heightNotifier,
              builder: (_, h, _) => SizedBox(
                width: 390,
                height: h,
                child: NativeTerminalView(controller: controller),
              ),
            ),
          ),
        ),
      );

      await tester.pump(const Duration(milliseconds: 400));
      final rowsBefore = tester.widget<TerminalView>(find.byType(TerminalView)).terminal.viewHeight;
      expect(rowsBefore, lessThan(20));

      heightNotifier.value = 700.0;
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 400));

      final rowsAfter = tester.widget<TerminalView>(find.byType(TerminalView)).terminal.viewHeight;
      expect(rowsAfter, greaterThan(rowsBefore + 10));
      expect(tester.takeException(), isNull);
    },
  );

  testWidgets(
    'NativeTerminalView repaints cleanly in Fit mode when keyboard closes',
    (tester) async {
      tester.view.devicePixelRatio = 1.0;
      tester.view.physicalSize = const Size(390, 844);
      addTearDown(tester.view.reset);

      final controller = HerdrAppController(initialDemoMode: true);
      await controller.init(enablePolling: false);
      controller.setTerminalFitWidth(true);

      final heightNotifier = ValueNotifier<double>(300.0);
      final kbNotifier = ValueNotifier<double>(280.0);
      addTearDown(() {
        heightNotifier.dispose();
        kbNotifier.dispose();
        controller.dispose();
      });

      await tester.pumpWidget(
        MaterialApp(
          theme: buildHerdrTheme(Brightness.dark),
          home: Scaffold(
            resizeToAvoidBottomInset: false,
            body: ValueListenableBuilder<double>(
              valueListenable: kbNotifier,
              builder: (_, kb, _) => ValueListenableBuilder<double>(
                valueListenable: heightNotifier,
                builder: (_, h, _) => SizedBox(
                  width: 390,
                  height: h,
                  child: NativeTerminalView(
                    controller: controller,
                    viewport: _phoneSpec(kbHeight: kb),
                  ),
                ),
              ),
            ),
          ),
        ),
      );

      await tester.pump(const Duration(milliseconds: 200));
      await tester.pump();
      await tester.pump();
      final termState = tester.state<TerminalViewState>(find.byType(TerminalView));
      final renderTerm = termState.renderTerminal;
      expect(renderTerm.debugNeedsPaint, isFalse);
      final beforeHeight = tester.getSize(find.byKey(const Key('native-terminal-screen'))).height;

      // Dismiss keyboard -> didUpdateWidget schedules _onSoftKeyboardDismissed -> post-frame calls
      // _forceTerminalCanvasRepaint -> post-frame marks xterm's RenderTerminal repaint boundary dirty.
      kbNotifier.value = 0.0;
      heightNotifier.value = 700.0;
      await tester.pump();
      await tester.pump();
      expect(renderTerm.debugNeedsPaint, isTrue);

      await tester.pump();
      expect(renderTerm.debugNeedsPaint, isFalse);
      final afterHeight = tester.getSize(find.byKey(const Key('native-terminal-screen'))).height;
      expect(afterHeight, greaterThan(beforeHeight + 300));
      expect(tester.takeException(), isNull);
    },
  );

  testWidgets(
    'TerminalDirectInput notifies onKeyboardClosed when platform closes input connection',
    (tester) async {
      var closedCount = 0;
      int? lastClientId;
      tester.binding.defaultBinaryMessenger.setMockMethodCallHandler(
        SystemChannels.textInput,
        (call) async {
          if (call.method == 'TextInput.setClient' && call.arguments is List && (call.arguments as List).isNotEmpty) {
            lastClientId = (call.arguments as List).first as int?;
          }
          return null;
        },
      );
      addTearDown(() {
        tester.binding.defaultBinaryMessenger.setMockMethodCallHandler(SystemChannels.textInput, null);
      });

      final focus = FocusNode();
      final composing = ValueNotifier<String>('');
      addTearDown(() {
        focus.dispose();
        composing.dispose();
      });

      await tester.pumpWidget(
        MaterialApp(
          home: Scaffold(
            body: TerminalDirectInput(
              enabled: true,
              autofocus: true,
              focusNode: focus,
              composingNotifier: composing,
              onOutput: (_) {},
              onKeyboardClosed: () => closedCount += 1,
              child: const SizedBox(width: 200, height: 200),
            ),
          ),
        ),
      );
      await tester.pump();

      final state = tester.state<TerminalDirectInputState>(find.byType(TerminalDirectInput));
      expect(state.hasInputConnection, isTrue);
      expect(lastClientId, isNotNull);

      // Simulate Android/iOS OS keyboard dismissal closing the TextInputClient connection.
      await tester.binding.defaultBinaryMessenger.handlePlatformMessage(
        'flutter/textinput',
        const JSONMethodCodec().encodeMethodCall(
          MethodCall('TextInputClient.onConnectionClosed', <dynamic>[lastClientId]),
        ),
        (_) {},
      );
      await tester.pump();
      expect(closedCount, 1);
      expect(state.hasInputConnection, isFalse);
    },
  );
}
