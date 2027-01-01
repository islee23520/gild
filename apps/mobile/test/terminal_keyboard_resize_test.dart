import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:herdr_chat_mobile/src/app_controller.dart';
import 'package:herdr_chat_mobile/src/demo_transport.dart';
import 'package:herdr_chat_mobile/src/models.dart';
import 'package:herdr_chat_mobile/src/theme.dart';
import 'package:herdr_chat_mobile/src/viewport_layout.dart';
import 'package:herdr_chat_mobile/src/widgets/terminal_direct_input.dart';
import 'package:herdr_chat_mobile/src/widgets/terminal_keybar.dart';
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

      // Open Direct Input explicitly, then let initial keyboard-open viewport (height=300) settle and reflow.
      await tester.tap(find.byKey(const Key('terminal-direct-kbd-toggle')));
      await tester.pump(const Duration(milliseconds: 400));
      expect(tester.widget<TerminalDirectInput>(find.byType(TerminalDirectInput)).enabled, isTrue);
      final termViewBefore = tester.widget<TerminalView>(find.byType(TerminalView));
      final rowsKeyboardOpen = termViewBefore.terminal.viewHeight;
      expect(rowsKeyboardOpen, lessThan(20));

      // Dismiss soft keyboard while Direct Input was enabled (width unchanged, height expands 300 -> 700).
      kbNotifier.value = 0.0;
      heightNotifier.value = 700.0;
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 150));

      final termViewAfter = tester.widget<TerminalView>(find.byType(TerminalView));
      final rowsKeyboardClosed = termViewAfter.terminal.viewHeight;
      expect(rowsKeyboardClosed, greaterThan(rowsKeyboardOpen + 10));
      expect(tester.widget<TerminalDirectInput>(find.byType(TerminalDirectInput)).enabled, isFalse);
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

  testWidgets(
    'NativeTerminalView never pops up soft keyboard on entry, viewport tap, or vertical scroll',
    (tester) async {
      final textInputMethods = <String>[];
      tester.binding.defaultBinaryMessenger.setMockMethodCallHandler(
        SystemChannels.textInput,
        (call) async {
          textInputMethods.add(call.method);
          return null;
        },
      );
      addTearDown(() {
        tester.binding.defaultBinaryMessenger.setMockMethodCallHandler(SystemChannels.textInput, null);
      });

      final controller = HerdrAppController(initialDemoMode: true);
      await controller.init(enablePolling: false);
      addTearDown(controller.dispose);

      await tester.pumpWidget(
        MaterialApp(
          theme: buildHerdrTheme(Brightness.dark),
          home: Scaffold(body: NativeTerminalView(controller: controller)),
        ),
      );
      await tester.pumpAndSettle();

      final directWidget = tester.widget<TerminalDirectInput>(find.byType(TerminalDirectInput));
      final directState = tester.state<TerminalDirectInputState>(find.byType(TerminalDirectInput));
      expect(directWidget.enabled, isFalse);
      expect(directState.hasInputConnection, isFalse);
      expect(textInputMethods.where((m) => m == 'TextInput.setClient' || m == 'TextInput.show'), isEmpty);

      // Tap viewport, scroll vertically, and tap again to simulate reading & stopping a fling.
      final termFinder = find.byType(TerminalView);
      await tester.tap(termFinder);
      await tester.pump();
      await tester.drag(termFinder, const Offset(0, 140));
      await tester.pump();
      await tester.tap(termFinder);
      await tester.pumpAndSettle();

      expect(tester.widget<TerminalDirectInput>(find.byType(TerminalDirectInput)).enabled, isFalse);
      expect(directState.hasInputConnection, isFalse);
      expect(tester.widget<OvisTerminalKeyBar>(find.byType(OvisTerminalKeyBar)).directInputOpen, isFalse);
      expect(textInputMethods.where((m) => m == 'TextInput.setClient' || m == 'TextInput.show'), isEmpty);
    },
  );

  testWidgets(
    'Direct keybar button explicitly toggles soft keyboard and syncs highlight on external OS dismiss',
    (tester) async {
      int? lastClientId;
      final methods = <String>[];
      tester.binding.defaultBinaryMessenger.setMockMethodCallHandler(
        SystemChannels.textInput,
        (call) async {
          methods.add(call.method);
          if (call.method == 'TextInput.setClient' && call.arguments is List && (call.arguments as List).isNotEmpty) {
            lastClientId = (call.arguments as List).first as int?;
          }
          return null;
        },
      );
      addTearDown(() {
        tester.binding.defaultBinaryMessenger.setMockMethodCallHandler(SystemChannels.textInput, null);
      });

      final controller = HerdrAppController(initialDemoMode: true);
      await controller.init(enablePolling: false);
      final kbNotifier = ValueNotifier<double>(0.0);
      addTearDown(() {
        kbNotifier.dispose();
        controller.dispose();
      });

      await tester.pumpWidget(
        MaterialApp(
          theme: buildHerdrTheme(Brightness.dark),
          home: Scaffold(
            body: ValueListenableBuilder<double>(
              valueListenable: kbNotifier,
              builder: (_, kb, _) => NativeTerminalView(
                controller: controller,
                viewport: _phoneSpec(kbHeight: kb),
              ),
            ),
          ),
        ),
      );
      await tester.pumpAndSettle();

      final directState = tester.state<TerminalDirectInputState>(find.byType(TerminalDirectInput));
      expect(directState.hasInputConnection, isFalse);
      expect(tester.widget<OvisTerminalKeyBar>(find.byType(OvisTerminalKeyBar)).directInputOpen, isFalse);

      // Explicit tap on 직접 opens soft keyboard and highlights button.
      await tester.tap(find.byKey(const Key('terminal-direct-kbd-toggle')));
      await tester.pump();
      expect(directState.hasInputConnection, isTrue);
      expect(tester.widget<OvisTerminalKeyBar>(find.byType(OvisTerminalKeyBar)).directInputOpen, isTrue);
      expect(lastClientId, isNotNull);

      // External OS keyboard dismiss via onConnectionClosed syncs directInputOpen back to false.
      await tester.binding.defaultBinaryMessenger.handlePlatformMessage(
        'flutter/textinput',
        const JSONMethodCodec().encodeMethodCall(
          MethodCall('TextInputClient.onConnectionClosed', <dynamic>[lastClientId]),
        ),
        (_) {},
      );
      await tester.pump();
      expect(directState.hasInputConnection, isFalse);
      expect(tester.widget<OvisTerminalKeyBar>(find.byType(OvisTerminalKeyBar)).directInputOpen, isFalse);

      // Re-opening via 직접 works cleanly even though focusNode kept hardware-keyboard focus.
      await tester.tap(find.byKey(const Key('terminal-direct-kbd-toggle')));
      await tester.pump();
      kbNotifier.value = 280.0;
      await tester.pump();
      expect(directState.hasInputConnection, isTrue);
      expect(tester.widget<OvisTerminalKeyBar>(find.byType(OvisTerminalKeyBar)).directInputOpen, isTrue);

      // Viewport keyboard visibility dropping to false closes connection and clears button highlight.
      kbNotifier.value = 0.0;
      await tester.pump();
      expect(directState.hasInputConnection, isFalse);
      expect(tester.widget<OvisTerminalKeyBar>(find.byType(OvisTerminalKeyBar)).directInputOpen, isFalse);

      // Explicit toggle on -> off hides soft keyboard cleanly.
      await tester.tap(find.byKey(const Key('terminal-direct-kbd-toggle')));
      await tester.pump();
      expect(directState.hasInputConnection, isTrue);
      methods.clear();
      await tester.tap(find.byKey(const Key('terminal-direct-kbd-toggle')));
      await tester.pump();
      expect(directState.hasInputConnection, isFalse);
      expect(tester.widget<OvisTerminalKeyBar>(find.byType(OvisTerminalKeyBar)).directInputOpen, isFalse);
      expect(methods, contains('TextInput.hide'));
    },
  );

  testWidgets(
    'TerminalDirectInput routes physical hardware keys when soft keyboard is closed and toggles soft connection cleanly',
    (tester) async {
      final textInputMethods = <String>[];
      tester.binding.defaultBinaryMessenger.setMockMethodCallHandler(
        SystemChannels.textInput,
        (call) async {
          textInputMethods.add(call.method);
          return null;
        },
      );
      addTearDown(() {
        tester.binding.defaultBinaryMessenger.setMockMethodCallHandler(SystemChannels.textInput, null);
      });

      final focus = FocusNode();
      final composing = ValueNotifier<String>('');
      final outputs = <String>[];
      final key = GlobalKey<TerminalDirectInputState>();
      addTearDown(() {
        focus.dispose();
        composing.dispose();
      });

      Widget buildHost({required bool enabled}) => MaterialApp(
            home: Scaffold(
              body: TerminalDirectInput(
                key: key,
                enabled: enabled,
                autofocus: true,
                focusNode: focus,
                composingNotifier: composing,
                onOutput: outputs.add,
                child: const SizedBox.expand(),
              ),
            ),
          );

      await tester.pumpWidget(buildHost(enabled: false));
      await tester.pump();

      expect(focus.hasFocus, isTrue);
      expect(key.currentState!.hasInputConnection, isFalse);
      expect(textInputMethods.where((m) => m == 'TextInput.setClient' || m == 'TextInput.show'), isEmpty);

      // Hardware printable keys, Enter, Backspace, ArrowUp, and Ctrl+C all dispatch with zero TextInput attach.
      await tester.sendKeyEvent(LogicalKeyboardKey.keyL);
      await tester.sendKeyEvent(LogicalKeyboardKey.keyS);
      await tester.sendKeyEvent(LogicalKeyboardKey.enter);
      await tester.sendKeyEvent(LogicalKeyboardKey.backspace);
      await tester.sendKeyEvent(LogicalKeyboardKey.arrowUp);
      await tester.sendKeyDownEvent(LogicalKeyboardKey.controlLeft);
      await tester.sendKeyEvent(LogicalKeyboardKey.keyC);
      await tester.sendKeyUpEvent(LogicalKeyboardKey.controlLeft);
      await tester.pump();

      expect(outputs, ['l', 's', '\r', '\x7f', '\x1b[A', '\x03']);
      expect(key.currentState!.hasInputConnection, isFalse);
      expect(textInputMethods.where((m) => m == 'TextInput.setClient' || m == 'TextInput.show'), isEmpty);

      // Flipping enabled false -> true while focusNode already has focus attaches soft keyboard cleanly.
      await tester.pumpWidget(buildHost(enabled: true));
      await tester.pump();
      expect(key.currentState!.hasInputConnection, isTrue);

      // Flipping enabled true -> false closes soft keyboard while preserving hardware keyboard focus.
      await tester.pumpWidget(buildHost(enabled: false));
      await tester.pump();
      expect(key.currentState!.hasInputConnection, isFalse);
      expect(focus.hasFocus, isTrue);

      outputs.clear();
      await tester.sendKeyEvent(LogicalKeyboardKey.enter);
      await tester.pump();
      expect(outputs, ['\r']);
    },
  );

  testWidgets(
    'Keybar buttons (Enter, arrows) dispatch normally while soft keyboard is closed',
    (tester) async {
      final calls = <(String, List<String>)>[];
      final transport = _SpyKeybarTransport(calls);
      final controller = HerdrAppController(initialDemoMode: true, demoTransport: transport);
      await controller.init(enablePolling: false);
      addTearDown(controller.dispose);
      controller.terminals = const [
        TerminalSession(address: 'host-a/t1', machine: 'host-a', name: 'term', workspace: 'ws', provider: 'agy', isAgent: true),
      ];
      controller.activeAddress = 'host-a/t1';

      await tester.pumpWidget(
        MaterialApp(
          theme: buildHerdrTheme(Brightness.dark),
          home: Scaffold(body: NativeTerminalView(controller: controller)),
        ),
      );
      await tester.pumpAndSettle();

      final directState = tester.state<TerminalDirectInputState>(find.byType(TerminalDirectInput));
      expect(directState.hasInputConnection, isFalse);

      await tester.tap(find.byKey(const Key('terminal-send-enter')));
      await tester.pumpAndSettle();

      expect(calls, isNotEmpty);
      expect(calls.first.$1, 'host-a/t1');
      expect(calls.first.$2, ['enter']);
      expect(directState.hasInputConnection, isFalse);
    },
  );

  testWidgets(
    'Closing IME input bar restores hardware-only focus to terminal without tapping viewport or showing soft keyboard',
    (tester) async {
      final textInputMethods = <String>[];
      tester.binding.defaultBinaryMessenger.setMockMethodCallHandler(
        SystemChannels.textInput,
        (call) async {
          textInputMethods.add(call.method);
          return null;
        },
      );
      addTearDown(() {
        tester.binding.defaultBinaryMessenger.setMockMethodCallHandler(SystemChannels.textInput, null);
      });

      final calls = <(String, List<String>)>[];
      final transport = _SpyKeybarTransport(calls);
      final controller = HerdrAppController(initialDemoMode: true, demoTransport: transport);
      await controller.init(enablePolling: false);
      addTearDown(controller.dispose);
      controller.terminals = const [
        TerminalSession(address: 'host-a/t1', machine: 'host-a', name: 'term', workspace: 'ws', provider: 'agy', isAgent: true),
      ];
      controller.activeAddress = 'host-a/t1';

      await tester.pumpWidget(
        MaterialApp(
          theme: buildHerdrTheme(Brightness.dark),
          home: Scaffold(body: NativeTerminalView(controller: controller)),
        ),
      );
      await tester.pumpAndSettle();

      TerminalDirectInput directWidget() => tester.widget<TerminalDirectInput>(find.byType(TerminalDirectInput));
      final directState = tester.state<TerminalDirectInputState>(find.byType(TerminalDirectInput));

      // Initial state: Direct Input disabled, zero soft keyboard attach/show, hardware focus active.
      expect(directWidget().enabled, isFalse);
      expect(directWidget().hardwareKeyboard, isTrue);
      expect(directState.hasInputConnection, isFalse);
      expect(textInputMethods.where((m) => m == 'TextInput.setClient' || m == 'TextInput.show'), isEmpty);

      // 1. Open IME input bar via keybar toggle -> unfocuses terminal direct primary focus.
      await tester.tap(find.byKey(const Key('terminal-kbd-toggle')));
      await tester.pumpAndSettle();
      expect(find.byKey(const Key('terminal-ime-input-bar')), findsOneWidget);
      expect(directWidget().hardwareKeyboard, isFalse);
      expect(directWidget().focusNode.hasPrimaryFocus, isFalse);

      // Close IME input bar via keybar toggle -> restores hardware-only focus with zero Direct TextInput.show.
      textInputMethods.clear();
      calls.clear();
      await tester.tap(find.byKey(const Key('terminal-kbd-toggle')));
      await tester.pumpAndSettle();

      expect(find.byKey(const Key('terminal-ime-input-bar')), findsNothing);
      expect(directWidget().enabled, isFalse);
      expect(directWidget().hardwareKeyboard, isTrue);
      expect(directWidget().focusNode.hasPrimaryFocus, isTrue);
      expect(directWidget().focusNode.hasFocus, isTrue);
      expect(directState.hasInputConnection, isFalse);
      expect(textInputMethods.where((m) => m == 'TextInput.setClient' || m == 'TextInput.show'), isEmpty);

      // Without tapping the terminal viewport, physical hardware keys route directly to terminal output.
      final handledX1 = await tester.sendKeyEvent(LogicalKeyboardKey.keyX);
      final handledUp1 = await tester.sendKeyEvent(LogicalKeyboardKey.arrowUp);
      final handledEnter1 = await tester.sendKeyEvent(LogicalKeyboardKey.enter);
      await tester.pump(const Duration(milliseconds: 300));

      expect(handledX1, isTrue);
      expect(handledUp1, isTrue);
      expect(handledEnter1, isTrue);
      expect(calls.map((e) => e.$1).toSet(), {'host-a/t1'});
      expect(calls.expand((e) => e.$2).toList(), ['up', 'enter']);
      expect(directState.hasInputConnection, isFalse);
      expect(textInputMethods.where((m) => m == 'TextInput.setClient' || m == 'TextInput.show'), isEmpty);

      // 2. Re-open IME input bar and close via IME bar's own close button.
      await tester.tap(find.byKey(const Key('terminal-kbd-toggle')));
      await tester.pumpAndSettle();
      expect(find.byKey(const Key('terminal-ime-input-bar')), findsOneWidget);
      expect(directWidget().focusNode.hasPrimaryFocus, isFalse);

      textInputMethods.clear();
      calls.clear();
      final imeCloseBtn = find.descendant(
        of: find.byKey(const Key('terminal-ime-input-bar')),
        matching: find.byIcon(Icons.keyboard_hide_rounded),
      );
      expect(imeCloseBtn, findsOneWidget);
      await tester.tap(imeCloseBtn);
      await tester.pumpAndSettle();

      expect(find.byKey(const Key('terminal-ime-input-bar')), findsNothing);
      expect(directWidget().enabled, isFalse);
      expect(directWidget().hardwareKeyboard, isTrue);
      expect(directWidget().focusNode.hasPrimaryFocus, isTrue);
      expect(directWidget().focusNode.hasFocus, isTrue);
      expect(directState.hasInputConnection, isFalse);
      expect(textInputMethods.where((m) => m == 'TextInput.setClient' || m == 'TextInput.show'), isEmpty);

      // Without tapping the terminal viewport, physical hardware keys route directly to terminal output.
      final handledX2 = await tester.sendKeyEvent(LogicalKeyboardKey.keyX);
      final handledUp2 = await tester.sendKeyEvent(LogicalKeyboardKey.arrowUp);
      final handledEnter2 = await tester.sendKeyEvent(LogicalKeyboardKey.enter);
      await tester.pump(const Duration(milliseconds: 300));

      expect(handledX2, isTrue);
      expect(handledUp2, isTrue);
      expect(handledEnter2, isTrue);
      expect(calls.map((e) => e.$1).toSet(), {'host-a/t1'});
      expect(calls.expand((e) => e.$2).toList(), ['up', 'enter']);
      expect(directState.hasInputConnection, isFalse);
      expect(textInputMethods.where((m) => m == 'TextInput.setClient' || m == 'TextInput.show'), isEmpty);
    },
  );
}

class _SpyKeybarTransport extends DemoHerdrTransport {
  _SpyKeybarTransport(this.calls);
  final List<(String, List<String>)> calls;

  @override
  Future<Map<String, dynamic>> postJson(GatewayProfile profile, String path, Map<String, dynamic> body) async {
    if (path == '/api/keys') {
      final addr = '${body['address'] ?? ''}';
      final keys = (body['keys'] as List? ?? const []).map((e) => '$e').toList();
      calls.add((addr, keys));
    }
    return super.postJson(profile, path, body);
  }
}
