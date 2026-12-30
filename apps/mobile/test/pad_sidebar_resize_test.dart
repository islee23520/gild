import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:herdr_chat_mobile/src/app_controller.dart';
import 'package:herdr_chat_mobile/src/home_screen.dart';
import 'package:herdr_chat_mobile/src/theme.dart';
import 'package:herdr_chat_mobile/src/widgets/chat_feed_view.dart';
import 'package:herdr_chat_mobile/src/widgets/sessions_drawer.dart';
import 'package:herdr_chat_mobile/src/widgets/terminal_view.dart';

void main() {
  setUp(() {
    SharedPreferences.setMockInitialValues(<String, Object>{});
  });

  Future<HerdrAppController> createDemoController() async {
    final c = HerdrAppController(initialDemoMode: true);
    addTearDown(c.dispose);
    await c.init(enablePolling: false);
    return c;
  }

  testWidgets('Dragging pad-sidebar-resize-handle updates width 272 -> 360 and persists pad_sidebar_width', (tester) async {
    final c = await createDemoController();
    tester.view.devicePixelRatio = 1.0;
    tester.view.physicalSize = const Size(1200, 800);
    addTearDown(tester.view.reset);

    await tester.pumpWidget(MaterialApp(
      theme: buildHerdrTheme(Brightness.dark),
      home: HerdrHomeScreen(controller: c),
    ));
    await tester.pumpAndSettle();

    final sidebarFinder = find.byKey(const Key('pad-sessions-sidebar'));
    final handleFinder = find.byKey(const Key('pad-sidebar-resize-handle'));
    expect(sidebarFinder, findsOneWidget);
    expect(handleFinder, findsOneWidget);
    expect(tester.getSize(sidebarFinder).width, closeTo(272.0, 0.5));
    expect(tester.getSize(handleFinder).width, inInclusiveRange(12.0, 16.0));
    expect(tester.getCenter(handleFinder).dx, closeTo(272.0, 0.5));

    await tester.drag(handleFinder, const Offset(88.0, 0.0));
    await tester.pumpAndSettle();

    expect(tester.getSize(sidebarFinder).width, closeTo(360.0, 1.0));
    expect(tester.getCenter(handleFinder).dx, closeTo(360.0, 1.0));

    final prefs = await SharedPreferences.getInstance();
    expect(prefs.getDouble(kPadSidebarWidthPrefsKey), closeTo(360.0, 1.0));
    expect(tester.takeException(), isNull);
  });

  testWidgets('Split View / orientation narrowing clamps effectiveWidth without overwriting preferredWidth, and restoring widens back to 360pt', (tester) async {
    expect(
      computeEffectivePadSidebarWidth(preferredWidth: 360.0, screenWidth: 600.0, rightInspectorWidth: 0.0),
      closeTo(280.0, 0.01),
    );
    expect(
      computeEffectivePadSidebarWidth(preferredWidth: 360.0, screenWidth: 768.0, rightInspectorWidth: 300.0),
      closeTo(180.0, 0.01),
    );
    expect(
      computeEffectivePadSidebarWidth(preferredWidth: 400.0, screenWidth: 1024.0, rightInspectorWidth: 336.0),
      closeTo(368.0, 0.01),
    );
    expect(
      computeEffectivePadSidebarWidth(preferredWidth: 360.0, screenWidth: 1200.0, rightInspectorWidth: 0.0),
      closeTo(360.0, 0.01),
    );

    SharedPreferences.setMockInitialValues(<String, Object>{
      kPadSidebarWidthPrefsKey: 360.0,
    });
    final c = await createDemoController();
    tester.view.devicePixelRatio = 1.0;
    tester.view.physicalSize = const Size(1200, 800);
    addTearDown(tester.view.reset);

    await tester.pumpWidget(MaterialApp(
      theme: buildHerdrTheme(Brightness.dark),
      home: HerdrHomeScreen(controller: c),
    ));
    await tester.pumpAndSettle();

    final sidebarFinder = find.byKey(const Key('pad-sessions-sidebar'));
    expect(tester.getSize(sidebarFinder).width, closeTo(360.0, 0.5));

    // Narrow to 768pt portrait tablet: right inspector opens as overlay endDrawer so sidebar is NOT crushed
    tester.view.physicalSize = const Size(768, 1024);
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('open-inspector-drawer-btn')));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('tools-horizontal-swipe-zone')), findsOneWidget);
    expect(tester.getSize(sidebarFinder).width, closeTo(360.0, 0.5));
    expect(tester.takeException(), isNull);
    // Close endDrawer before switching back to landscape
    await tester.tapAt(const Offset(40, 40));
    await tester.pumpAndSettle();

    final prefsNarrow = await SharedPreferences.getInstance();
    expect(prefsNarrow.getDouble(kPadSidebarWidthPrefsKey), closeTo(360.0, 0.5));

    // Expand back to 1200pt landscape (wideDesktop inspector closed by default) -> restores 360pt
    tester.view.physicalSize = const Size(1200, 800);
    await tester.pumpAndSettle();
    expect(tester.getSize(sidebarFinder).width, closeTo(360.0, 0.5));
    expect(tester.takeException(), isNull);

    // Standalone check at 600pt Split View pane width clamps to 280pt without mutating notifier
    final notifier = ValueNotifier<double>(360.0);
    addTearDown(notifier.dispose);
    await tester.pumpWidget(MaterialApp(
      theme: buildHerdrTheme(Brightness.dark),
      home: Scaffold(
        body: SizedBox(
          width: 600,
          height: 700,
          child: Row(
            children: [
              SessionsDrawer(controller: c, isPermanent: true, widthNotifier: notifier, screenWidth: 600),
              const Expanded(child: SizedBox()),
            ],
          ),
        ),
      ),
    ));
    await tester.pumpAndSettle();
    expect(tester.getSize(find.byKey(const Key('pad-sessions-sidebar'))).width, closeTo(280.0, 0.5));
    expect(notifier.value, closeTo(360.0, 0.01));
    expect(tester.takeException(), isNull);
  });

  testWidgets('Dragging below 150pt auto-hides sidebar without persisting <150pt and reopen restores >=180pt', (tester) async {
    SharedPreferences.setMockInitialValues(<String, Object>{
      kPadSidebarWidthPrefsKey: 320.0,
    });
    final c = await createDemoController();
    tester.view.devicePixelRatio = 1.0;
    tester.view.physicalSize = const Size(1200, 800);
    addTearDown(tester.view.reset);

    await tester.pumpWidget(MaterialApp(
      theme: buildHerdrTheme(Brightness.dark),
      home: HerdrHomeScreen(controller: c),
    ));
    await tester.pumpAndSettle();

    final sidebarFinder = find.byKey(const Key('pad-sessions-sidebar'));
    final handleFinder = find.byKey(const Key('pad-sidebar-resize-handle'));
    expect(tester.getSize(sidebarFinder).width, closeTo(320.0, 0.5));

    // Drag from 320pt down to 120pt (-200pt) -> auto-hides and reveals top quick strip
    await tester.drag(handleFinder, const Offset(-200.0, 0.0));
    await tester.pumpAndSettle();

    expect(sidebarFinder, findsNothing);
    expect(find.byKey(const Key('pad-top-quick-strip')), findsOneWidget);

    final prefs = await SharedPreferences.getInstance();
    expect(prefs.getDouble(kPadSidebarWidthPrefsKey), closeTo(320.0, 0.5));

    // Reopen via pad-toggle-sidebar-btn -> restores saved 320pt (>=180pt)
    await tester.tap(find.byKey(const Key('pad-toggle-sidebar-btn')));
    await tester.pumpAndSettle();
    expect(sidebarFinder, findsOneWidget);
    expect(find.byKey(const Key('pad-top-quick-strip')), findsNothing);
    expect(tester.getSize(sidebarFinder).width, closeTo(320.0, 0.5));
    expect(tester.takeException(), isNull);
  });

  testWidgets('Opening both left (400pt) and right sidebars at 1024x768 & 1080x768 has 0 overflows and dragging triggers 0 feed/PTY rebuilds', (tester) async {
    SharedPreferences.setMockInitialValues(<String, Object>{
      kPadSidebarWidthPrefsKey: 400.0,
    });
    final c = await createDemoController();
    tester.view.devicePixelRatio = 1.0;
    tester.view.physicalSize = const Size(1024, 768);
    addTearDown(tester.view.reset);

    await tester.pumpWidget(MaterialApp(
      theme: buildHerdrTheme(Brightness.dark),
      home: HerdrHomeScreen(controller: c),
    ));
    await tester.pumpAndSettle();

    // Open right inspector at 1024x768 (300pt inspector + 400pt left sidebar -> 324pt canvas)
    await tester.tap(find.byKey(const Key('open-inspector-drawer-btn')));
    await tester.pumpAndSettle();
    expect(tester.getSize(find.byKey(const Key('pad-sessions-sidebar'))).width, closeTo(400.0, 0.5));
    expect(find.byKey(const Key('tools-horizontal-swipe-zone')), findsOneWidget);
    expect(tester.takeException(), isNull);

    // Resize to 1080x768 (wideDesktop: 336pt right inspector + 400pt left sidebar -> 344pt canvas)
    tester.view.physicalSize = const Size(1080, 768);
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('open-inspector-drawer-btn')));
    await tester.pumpAndSettle();
    expect(tester.getSize(find.byKey(const Key('pad-sessions-sidebar'))).width, closeTo(400.0, 0.5));
    expect(find.byKey(const Key('tools-horizontal-swipe-zone')), findsOneWidget);
    expect(tester.takeException(), isNull);

    // Measure feed/PTY rebuilds strictly during continuous drag updates
    var feedPtyRebuilds = 0;
    final prevHook = debugOnRebuildDirtyWidget;
    debugOnRebuildDirtyWidget = (Element element, bool builtOnce) {
      if (element.widget is ChatFeedView || element.widget is NativeTerminalView) {
        feedPtyRebuilds += 1;
      }
      prevHook?.call(element, builtOnce);
    };
    try {
      final handleCenter = tester.getCenter(find.byKey(const Key('pad-sidebar-resize-handle')));
      final gesture = await tester.startGesture(handleCenter);
      await gesture.moveBy(const Offset(-40, 0));
      await tester.pump();
      await gesture.moveBy(const Offset(-40, 0));
      await tester.pump();
      await gesture.moveBy(const Offset(50, 0));
      await tester.pump();
      await gesture.up();
      await tester.pumpAndSettle();
    } finally {
      debugOnRebuildDirtyWidget = prevHook;
    }

    expect(feedPtyRebuilds, 0);
    expect(tester.getSize(find.byKey(const Key('pad-sessions-sidebar'))).width, closeTo(370.0, 1.0));
    expect(tester.takeException(), isNull);
  });

  test('theme.dart WCAG 2.1 contrast helper guarantees >= 4.5:1 for onPrimary, onSecondary, and onError across dark, light, and all presets', () {
    expect(contrastRatio(Colors.black, Colors.white), closeTo(21.0, 0.05));
    expect(contrastRatio(const Color(0xFF888888), const Color(0xFF888888)), closeTo(1.0, 0.001));

    // Fallback check when neither custom ink meets 4.5:1
    final midGray = const Color(0xFF777777);
    final picked = pickAccessibleForeground(midGray, const Color(0xFF555555), const Color(0xFF999999));
    expect(contrastRatio(midGray, picked), greaterThanOrEqualTo(4.5));

    final themes = <String, ThemeData>{
      'dark': buildHerdrTheme(Brightness.dark),
      'light': buildHerdrTheme(Brightness.light),
      for (final preset in kDesktopThemePresets) preset.id: buildHerdrTheme(preset.brightness, presetId: preset.id),
    };

    for (final entry in themes.entries) {
      final cs = entry.value.colorScheme;
      expect(contrastRatio(cs.primary, cs.onPrimary), greaterThanOrEqualTo(4.5), reason: '${entry.key} onPrimary');
      expect(contrastRatio(cs.secondary, cs.onSecondary), greaterThanOrEqualTo(4.5), reason: '${entry.key} onSecondary');
      expect(contrastRatio(cs.error, cs.onError), greaterThanOrEqualTo(4.5), reason: '${entry.key} onError');
    }
  });
}
