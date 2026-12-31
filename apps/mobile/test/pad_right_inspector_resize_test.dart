import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:herdr_chat_mobile/src/app_controller.dart';
import 'package:herdr_chat_mobile/src/demo_transport.dart';
import 'package:herdr_chat_mobile/src/home_screen.dart';
import 'package:herdr_chat_mobile/src/models.dart';
import 'package:herdr_chat_mobile/src/theme.dart';
import 'package:herdr_chat_mobile/src/widgets/chat_feed_view.dart';
import 'package:herdr_chat_mobile/src/widgets/pad_panel_resize.dart';
import 'package:herdr_chat_mobile/src/widgets/right_inspector_drawer.dart';
import 'package:herdr_chat_mobile/src/widgets/sessions_drawer.dart';
import 'package:herdr_chat_mobile/src/widgets/terminal_view.dart';

class _HeavyNarrowInspectorTransport extends DemoHerdrTransport {
  @override
  Future<Map<String, dynamic>> getJson(GatewayProfile profile, String pathWithQuery) async {
    final uri = Uri.parse('http://demo.local$pathWithQuery');
    if (uri.path == '/api/dags') {
      return {
        'runs': [
          {
            'key': 'stress-dag',
            'name': 'Eight-Way Parallel Verification DAG Run',
            'status': 'running',
            'total': 9,
            'counts': {'completed': 3, 'running': 4, 'failed': 2, 'pending': 0},
            'activity': {'phase': 'wave-1', 'tool': 'flutter_test'},
            'nodes': [
              for (var i = 0; i < 8; i++)
                {
                  'id': 'worker-node-$i',
                  'status': i < 3 ? 'completed' : (i < 6 ? 'running' : 'failed'),
                  'route': 'deep-high',
                  'elapsedSec': 12 + i,
                  'deps': const <String>[],
                },
              {
                'id': 'gate-merge',
                'status': 'running',
                'route': 'gate-reviewer',
                'elapsedSec': 4,
                'deps': const ['worker-node-0', 'worker-node-7'],
              },
            ],
          },
        ],
        'library': const <Map<String, dynamic>>[],
      };
    }
    if (uri.path == '/api/chat') {
      final base = await super.getJson(profile, pathWithQuery);
      final insp = Map<String, dynamic>.from((base['inspector'] as Map?) ?? const {});
      insp['artifacts'] = [
        {
          'name': 'comprehensive_visual_dashboard_report_final_v2.html',
          'path': '/workspace/artifacts/comprehensive_visual_dashboard_report_final_v2.html',
          'kind': 'file',
          'mtime': DateTime(2026, 12, 30, 22, 55).millisecondsSinceEpoch,
        },
        {
          'name': 'long_demo_recording_walkthrough.mp4',
          'path': '/workspace/artifacts/long_demo_recording_walkthrough.mp4',
          'kind': 'video',
          'mtime': DateTime(2026, 12, 30, 21, 10).millisecondsSinceEpoch,
        },
      ];
      return {...base, 'inspector': insp};
    }
    return super.getJson(profile, pathWithQuery);
  }
}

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

  test('computeEffectivePadPanelWidths protects 320pt canvas across mutual squeeze & priority modes', () {
    // Both fit comfortably inside 1200 - 320 = 880 budget
    final fits = computeEffectivePadPanelWidths(
      screenWidth: 1200,
      leftOpen: true,
      rightOpen: true,
      preferredLeft: 320,
      preferredRight: 420,
    );
    expect(fits.left, closeTo(320.0, 0.01));
    expect(fits.right, closeTo(420.0, 0.01));

    // Proportional squeeze when 420 + 400 = 820 > 760 (1080 - 320)
    final prop = computeEffectivePadPanelWidths(
      screenWidth: 1080,
      leftOpen: true,
      rightOpen: true,
      preferredLeft: 420,
      preferredRight: 400,
    );
    expect(prop.left + prop.right, closeTo(760.0, 0.01));
    expect(prop.left, greaterThanOrEqualTo(kPadSidebarMinWidth));
    expect(prop.right, greaterThanOrEqualTo(kPadInspectorMinWidth));

    // Right priority gives right panel its requested 500pt and squeezes left to 260pt (>= 180pt)
    final rightPri = computeEffectivePadPanelWidths(
      screenWidth: 1080,
      leftOpen: true,
      rightOpen: true,
      preferredLeft: 420,
      preferredRight: 500,
      prioritySide: PadResizeSide.right,
    );
    expect(rightPri.right, closeTo(500.0, 0.01));
    expect(rightPri.left, closeTo(260.0, 0.01));

    // Right priority still preserves left min width (180pt) when right asks for 640pt
    final rightCapped = computeEffectivePadPanelWidths(
      screenWidth: 1080,
      leftOpen: true,
      rightOpen: true,
      preferredLeft: 420,
      preferredRight: 640,
      prioritySide: PadResizeSide.right,
    );
    expect(rightCapped.right, closeTo(580.0, 0.01));
    expect(rightCapped.left, closeTo(180.0, 0.01));

    // Left priority preserves right min width (240pt)
    final leftPri = computeEffectivePadPanelWidths(
      screenWidth: 1080,
      leftOpen: true,
      rightOpen: true,
      preferredLeft: 480,
      preferredRight: 400,
      prioritySide: PadResizeSide.left,
    );
    expect(leftPri.left, closeTo(480.0, 0.01));
    expect(leftPri.right, closeTo(280.0, 0.01));
  });

  testWidgets('Dragging wideDesktop right inspector handle widens 336 -> 456, narrows -> 280, and persists pad_inspector_width', (tester) async {
    final c = await createDemoController();
    tester.view.devicePixelRatio = 1.0;
    tester.view.physicalSize = const Size(1280, 800);
    addTearDown(tester.view.reset);

    await tester.pumpWidget(MaterialApp(
      theme: buildHerdrTheme(Brightness.dark),
      home: HerdrHomeScreen(controller: c),
    ));
    await tester.pumpAndSettle();

    // Open permanent right inspector
    await tester.tap(find.byKey(const Key('open-inspector-drawer-btn')));
    await tester.pumpAndSettle();

    final inspectorFinder = find.byKey(const Key('pad-right-inspector'));
    final handleFinder = find.byKey(const Key('pad-right-inspector-resize-handle'));
    expect(inspectorFinder, findsOneWidget);
    expect(handleFinder, findsOneWidget);
    expect(tester.getSize(inspectorFinder).width, closeTo(kPadInspectorDefaultWidth, 0.5));
    expect(tester.getCenter(handleFinder).dx, closeTo(1280.0 - kPadInspectorDefaultWidth, 0.5));

    // Drag left (-120pt) -> widens 336 -> 456
    await tester.drag(handleFinder, const Offset(-120.0, 0.0));
    await tester.pumpAndSettle();

    expect(tester.getSize(inspectorFinder).width, closeTo(456.0, 1.0));
    expect(tester.getCenter(handleFinder).dx, closeTo(1280.0 - 456.0, 1.0));

    var prefs = await SharedPreferences.getInstance();
    expect(prefs.getDouble(kPadInspectorWidthPrefsKey), closeTo(456.0, 1.0));

    // Drag right (+176pt) -> narrows 456 -> 280
    await tester.drag(handleFinder, const Offset(176.0, 0.0));
    await tester.pumpAndSettle();

    expect(tester.getSize(inspectorFinder).width, closeTo(280.0, 1.0));
    prefs = await SharedPreferences.getInstance();
    expect(prefs.getDouble(kPadInspectorWidthPrefsKey), closeTo(280.0, 1.0));
    expect(tester.takeException(), isNull);
  });

  testWidgets('Dragging right inspector below 180pt auto-hides without overwriting saved width and reopen restores saved width', (tester) async {
    SharedPreferences.setMockInitialValues(<String, Object>{
      kPadInspectorWidthPrefsKey: 420.0,
    });
    final c = await createDemoController();
    tester.view.devicePixelRatio = 1.0;
    tester.view.physicalSize = const Size(1280, 800);
    addTearDown(tester.view.reset);

    await tester.pumpWidget(MaterialApp(
      theme: buildHerdrTheme(Brightness.dark),
      home: HerdrHomeScreen(controller: c),
    ));
    await tester.pumpAndSettle();

    await tester.tap(find.byKey(const Key('open-inspector-drawer-btn')));
    await tester.pumpAndSettle();

    final inspectorFinder = find.byKey(const Key('pad-right-inspector'));
    final handleFinder = find.byKey(const Key('pad-right-inspector-resize-handle'));
    expect(tester.getSize(inspectorFinder).width, closeTo(420.0, 0.5));

    // Drag right +270pt (420 -> 150 < 180) -> auto-hides
    await tester.drag(handleFinder, const Offset(270.0, 0.0));
    await tester.pumpAndSettle();

    expect(inspectorFinder, findsNothing);
    final prefs = await SharedPreferences.getInstance();
    expect(prefs.getDouble(kPadInspectorWidthPrefsKey), closeTo(420.0, 0.5));

    // Reopen restores 420pt
    await tester.tap(find.byKey(const Key('open-inspector-drawer-btn')));
    await tester.pumpAndSettle();
    expect(inspectorFinder, findsOneWidget);
    expect(tester.getSize(inspectorFinder).width, closeTo(420.0, 0.5));
    expect(tester.takeException(), isNull);
  });

  testWidgets('Tablet portrait endDrawer right inspector resizes via handle, persists width, and carries over to wideDesktop', (tester) async {
    final c = await createDemoController();
    tester.view.devicePixelRatio = 1.0;
    tester.view.physicalSize = const Size(820, 1180);
    addTearDown(tester.view.reset);

    await tester.pumpWidget(MaterialApp(
      theme: buildHerdrTheme(Brightness.dark),
      home: HerdrHomeScreen(controller: c),
    ));
    await tester.pumpAndSettle();

    // Open overlay endDrawer on portrait iPad
    await tester.tap(find.byKey(const Key('open-inspector-drawer-btn')));
    await tester.pumpAndSettle();

    final drawerFinder = find.byKey(const Key('pad-right-inspector-drawer'));
    final handleFinder = find.byKey(const Key('pad-right-inspector-resize-handle'));
    expect(drawerFinder, findsOneWidget);
    expect(handleFinder, findsOneWidget);
    expect(tester.getSize(drawerFinder).width, closeTo(kPadInspectorDefaultWidth, 0.5));

    // Drag left (-104pt) -> widens 336 -> 440
    await tester.drag(handleFinder, const Offset(-104.0, 0.0));
    await tester.pumpAndSettle();
    expect(tester.getSize(drawerFinder).width, closeTo(440.0, 1.5));

    final prefs = await SharedPreferences.getInstance();
    expect(prefs.getDouble(kPadInspectorWidthPrefsKey), closeTo(440.0, 1.5));

    // Close drawer, rotate to landscape wideDesktop (1200x800), open permanent inspector -> 440pt preserved
    await tester.tapAt(const Offset(40, 40));
    await tester.pumpAndSettle();
    tester.view.physicalSize = const Size(1200, 800);
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('open-inspector-drawer-btn')));
    await tester.pumpAndSettle();

    expect(tester.getSize(find.byKey(const Key('pad-right-inspector'))).width, closeTo(440.0, 1.5));
    expect(tester.takeException(), isNull);
  });

  testWidgets('Dragging right inspector handle at 1080x768 protects 320pt canvas, has 0 overflows, and triggers 0 feed/PTY/inspector rebuilds', (tester) async {
    SharedPreferences.setMockInitialValues(<String, Object>{
      kPadSidebarWidthPrefsKey: 400.0,
      kPadInspectorWidthPrefsKey: 336.0,
    });
    final c = await createDemoController();
    tester.view.devicePixelRatio = 1.0;
    tester.view.physicalSize = const Size(1080, 768);
    addTearDown(tester.view.reset);

    await tester.pumpWidget(MaterialApp(
      theme: buildHerdrTheme(Brightness.dark),
      home: HerdrHomeScreen(controller: c),
    ));
    await tester.pumpAndSettle();

    await tester.tap(find.byKey(const Key('open-inspector-drawer-btn')));
    await tester.pumpAndSettle();

    expect(tester.getSize(find.byKey(const Key('pad-sessions-sidebar'))).width, closeTo(400.0, 0.5));
    expect(tester.getSize(find.byKey(const Key('pad-right-inspector'))).width, closeTo(336.0, 0.5));

    var feedPtyInspectorRebuilds = 0;
    final prevHook = debugOnRebuildDirtyWidget;
    debugOnRebuildDirtyWidget = (Element element, bool builtOnce) {
      if (element.widget is ChatFeedView ||
          element.widget is NativeTerminalView ||
          element.widget is RightInspectorDrawer) {
        feedPtyInspectorRebuilds += 1;
      }
      prevHook?.call(element, builtOnce);
    };
    try {
      final handleCenter = tester.getCenter(find.byKey(const Key('pad-right-inspector-resize-handle')));
      final gesture = await tester.startGesture(handleCenter);
      // Widen right panel by 124pt (336 -> 460); left yields from 400 -> 300 so canvas stays 320pt
      await gesture.moveBy(const Offset(-62, 0));
      await tester.pump();
      await gesture.moveBy(const Offset(-62, 0));
      await tester.pump();
      await gesture.up();
      await tester.pumpAndSettle();
    } finally {
      debugOnRebuildDirtyWidget = prevHook;
    }

    expect(feedPtyInspectorRebuilds, 0);
    final rightW = tester.getSize(find.byKey(const Key('pad-right-inspector'))).width;
    final leftW = tester.getSize(find.byKey(const Key('pad-sessions-sidebar'))).width;
    expect(rightW, closeTo(460.0, 1.5));
    expect(leftW, closeTo(300.0, 1.5));
    expect(1080.0 - leftW - rightW, greaterThanOrEqualTo(kPadSidebarMinCanvasWidth - 1.0));
    expect(tester.takeException(), isNull);

    // Narrow right panel down to minimum 240pt -> renders cleanly with 0 overflow
    await tester.drag(find.byKey(const Key('pad-right-inspector-resize-handle')), const Offset(220.0, 0.0));
    await tester.pumpAndSettle();
    expect(tester.getSize(find.byKey(const Key('pad-right-inspector'))).width, closeTo(kPadInspectorMinWidth, 1.5));
    expect(tester.getSize(find.byKey(const Key('pad-sessions-sidebar'))).width, closeTo(400.0, 1.5));
    expect(tester.takeException(), isNull);
  });

  testWidgets('Tablet portrait endDrawer auto-closes below 180pt without overwriting saved width and renders all tabs cleanly at 240pt', (tester) async {
    SharedPreferences.setMockInitialValues(<String, Object>{
      kPadInspectorWidthPrefsKey: 380.0,
    });
    final c = await createDemoController();
    tester.view.devicePixelRatio = 1.0;
    tester.view.physicalSize = const Size(820, 1180);
    addTearDown(tester.view.reset);

    await tester.pumpWidget(MaterialApp(
      theme: buildHerdrTheme(Brightness.dark),
      home: HerdrHomeScreen(controller: c),
    ));
    await tester.pumpAndSettle();

    // Open overlay endDrawer -> starts at saved 380pt
    await tester.tap(find.byKey(const Key('open-inspector-drawer-btn')));
    await tester.pumpAndSettle();
    final drawerFinder = find.byKey(const Key('pad-right-inspector-drawer'));
    final handleFinder = find.byKey(const Key('pad-right-inspector-resize-handle'));
    expect(tester.getSize(drawerFinder).width, closeTo(380.0, 0.5));

    // Drag right +230pt (380 -> 150 < 180) -> auto-closes without overwriting 380pt
    await tester.drag(handleFinder, const Offset(230.0, 0.0));
    await tester.pumpAndSettle();
    expect(drawerFinder, findsNothing);

    final prefs = await SharedPreferences.getInstance();
    expect(prefs.getDouble(kPadInspectorWidthPrefsKey), closeTo(380.0, 0.5));

    // Reopen -> restores 380pt, then narrow to min 240pt and cycle tabs with 0 overflows
    await tester.tap(find.byKey(const Key('open-inspector-drawer-btn')));
    await tester.pumpAndSettle();
    expect(tester.getSize(drawerFinder).width, closeTo(380.0, 0.5));
    await tester.drag(handleFinder, const Offset(140.0, 0.0));
    await tester.pumpAndSettle();
    expect(tester.getSize(drawerFinder).width, closeTo(kPadInspectorMinWidth, 1.5));

    for (final tab in [
      InspectorTab.overview,
      InspectorTab.artifacts,
      InspectorTab.dag,
      InspectorTab.git,
      InspectorTab.todos,
      InspectorTab.subagents,
      InspectorTab.config,
      InspectorTab.browser,
    ]) {
      c.setInspectorTab(tab);
      await tester.pumpAndSettle();
      expect(tester.takeException(), isNull, reason: 'Overflow in tab ${tab.name} at 240pt');
    }
  });

  testWidgets('Pointer cancel after movement reverts both left and right handles without persisting or auto-hiding', (tester) async {
    SharedPreferences.setMockInitialValues(<String, Object>{
      kPadSidebarWidthPrefsKey: 300.0,
      kPadInspectorWidthPrefsKey: 360.0,
    });
    final c = await createDemoController();
    tester.view.devicePixelRatio = 1.0;
    tester.view.physicalSize = const Size(1280, 800);
    addTearDown(tester.view.reset);

    await tester.pumpWidget(MaterialApp(
      theme: buildHerdrTheme(Brightness.dark),
      home: HerdrHomeScreen(controller: c),
    ));
    await tester.pumpAndSettle();

    await tester.tap(find.byKey(const Key('open-inspector-drawer-btn')));
    await tester.pumpAndSettle();

    // Drag right handle well below auto-hide threshold, then cancel pointer
    final rightHandle = find.byKey(const Key('pad-right-inspector-resize-handle'));
    final rightGesture = await tester.startGesture(tester.getCenter(rightHandle));
    await rightGesture.moveBy(const Offset(240, 0));
    await tester.pump();
    await rightGesture.cancel();
    await tester.pumpAndSettle();

    expect(find.byKey(const Key('pad-right-inspector')), findsOneWidget);
    expect(tester.getSize(find.byKey(const Key('pad-right-inspector'))).width, closeTo(360.0, 0.5));
    var prefs = await SharedPreferences.getInstance();
    expect(prefs.getDouble(kPadInspectorWidthPrefsKey), closeTo(360.0, 0.5));

    // Drag left handle well below auto-hide threshold, then cancel pointer
    final leftHandle = find.byKey(const Key('pad-sidebar-resize-handle'));
    final leftGesture = await tester.startGesture(tester.getCenter(leftHandle));
    await leftGesture.moveBy(const Offset(-200, 0));
    await tester.pump();
    await leftGesture.cancel();
    await tester.pumpAndSettle();

    expect(find.byKey(const Key('pad-sessions-sidebar')), findsOneWidget);
    expect(tester.getSize(find.byKey(const Key('pad-sessions-sidebar'))).width, closeTo(300.0, 0.5));
    prefs = await SharedPreferences.getInstance();
    expect(prefs.getDouble(kPadSidebarWidthPrefsKey), closeTo(300.0, 0.5));
    expect(tester.takeException(), isNull);
  });

  testWidgets('Sustained drag in Terminal mode defers PTY reflow and causes 0 sidebar/feed/terminal/inspector rebuilds', (tester) async {
    SharedPreferences.setMockInitialValues(<String, Object>{
      kPadSidebarWidthPrefsKey: 272.0,
      kPadInspectorWidthPrefsKey: 336.0,
    });
    final c = await createDemoController();
    c.setViewMode(ChatViewMode.terminal);
    tester.view.devicePixelRatio = 1.0;
    tester.view.physicalSize = const Size(1280, 800);
    addTearDown(tester.view.reset);

    await tester.pumpWidget(MaterialApp(
      theme: buildHerdrTheme(Brightness.dark),
      home: HerdrHomeScreen(controller: c),
    ));
    await tester.pumpAndSettle();

    await tester.tap(find.byKey(const Key('open-inspector-drawer-btn')));
    await tester.pumpAndSettle();
    expect(find.byType(NativeTerminalView), findsOneWidget);

    var rebuildCount = 0;
    final prevHook = debugOnRebuildDirtyWidget;
    debugOnRebuildDirtyWidget = (Element element, bool builtOnce) {
      if (element.widget is ChatFeedView ||
          element.widget is NativeTerminalView ||
          element.widget is RightInspectorDrawer ||
          element.widget is SessionsDrawer) {
        rebuildCount += 1;
      }
      prevHook?.call(element, builtOnce);
    };
    try {
      final handleCenter = tester.getCenter(find.byKey(const Key('pad-right-inspector-resize-handle')));
      final gesture = await tester.startGesture(handleCenter);
      await gesture.moveBy(const Offset(-50, 0));
      await tester.pump(const Duration(milliseconds: 200));
      await gesture.moveBy(const Offset(-50, 0));
      // Hold past the 120ms/320ms terminal reflow debounce while still dragging
      await tester.pump(const Duration(milliseconds: 400));
      await gesture.up();
      await tester.pumpAndSettle();
    } finally {
      debugOnRebuildDirtyWidget = prevHook;
    }

    expect(rebuildCount, 0);
    expect(tester.getSize(find.byKey(const Key('pad-right-inspector'))).width, closeTo(436.0, 1.5));
    expect(tester.takeException(), isNull);
  });

  testWidgets('Populated 8-node parallel DAG wave and long artifact badges render at 240pt with 0 overflows', (tester) async {
    final c = HerdrAppController(demoTransport: _HeavyNarrowInspectorTransport(), initialDemoMode: true);
    addTearDown(c.dispose);
    await c.init(enablePolling: false);

    await tester.pumpWidget(MaterialApp(
      theme: buildHerdrTheme(Brightness.dark),
      home: Scaffold(
        body: SizedBox(
          width: kPadInspectorMinWidth,
          height: 800,
          child: ValueListenableBuilder<int>(
            valueListenable: c.channels.inspector,
            builder: (_, _, _) => RightInspectorDrawer(controller: c, isPermanent: true),
          ),
        ),
      ),
    ));
    await tester.pumpAndSettle();

    c.setInspectorTab(InspectorTab.dag);
    await c.refreshSidePanels();
    await tester.pumpAndSettle();
    expect(find.text('worker-node-0'), findsOneWidget);
    expect(find.byKey(const ValueKey('dag-wave-connector-1')), findsOneWidget);
    expect(tester.takeException(), isNull);

    c.setInspectorTab(InspectorTab.artifacts);
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('inspector-artifact-list')), findsOneWidget);
    expect(tester.takeException(), isNull);
  });

  testWidgets('Viewport transition that disposes right handle mid-drag restores pre-drag width cleanly', (tester) async {
    SharedPreferences.setMockInitialValues(<String, Object>{
      kPadInspectorWidthPrefsKey: 360.0,
    });
    final c = await createDemoController();
    tester.view.devicePixelRatio = 1.0;
    tester.view.physicalSize = const Size(1280, 800);
    addTearDown(tester.view.reset);

    await tester.pumpWidget(MaterialApp(
      theme: buildHerdrTheme(Brightness.dark),
      home: HerdrHomeScreen(controller: c),
    ));
    await tester.pumpAndSettle();

    await tester.tap(find.byKey(const Key('open-inspector-drawer-btn')));
    await tester.pumpAndSettle();

    final rightHandle = find.byKey(const Key('pad-right-inspector-resize-handle'));
    final gesture = await tester.startGesture(tester.getCenter(rightHandle));
    await gesture.moveBy(const Offset(-120, 0));
    await tester.pump();
    expect(tester.getSize(find.byKey(const Key('pad-right-inspector'))).width, closeTo(480.0, 1.5));

    // Rotate from wideDesktop -> tablet portrait mid-drag (disposes permanent handle),
    // then deliver a late PointerCancelEvent to verify no setState-after-dispose crash.
    tester.view.physicalSize = const Size(820, 1180);
    await tester.pumpAndSettle();
    await gesture.cancel();
    await tester.pumpAndSettle();

    // Rotate back to wideDesktop -> pre-drag width (360pt) is restored, not provisional 480pt
    tester.view.physicalSize = const Size(1280, 800);
    await tester.pumpAndSettle();
    expect(tester.getSize(find.byKey(const Key('pad-right-inspector'))).width, closeTo(360.0, 1.0));
    expect(tester.takeException(), isNull);
  });

  testWidgets('Overlapping two-pointer drags on both handles serialize cleanly and restore exact widths in both cancellation orders', (tester) async {
    for (final cancelLeftFirst in const [true, false]) {
      SharedPreferences.setMockInitialValues(<String, Object>{
        kPadSidebarWidthPrefsKey: 400.0,
        kPadInspectorWidthPrefsKey: 460.0,
      });
      final c = await createDemoController();
      tester.view.devicePixelRatio = 1.0;
      tester.view.physicalSize = const Size(1080, 800);
      addTearDown(tester.view.reset);

      await tester.pumpWidget(MaterialApp(
        theme: buildHerdrTheme(Brightness.dark),
        home: HerdrHomeScreen(key: ValueKey('two-ptr-$cancelLeftFirst'), controller: c),
      ));
      await tester.pumpAndSettle();

      await tester.tap(find.byKey(const Key('open-inspector-drawer-btn')));
      await tester.pumpAndSettle();

      final initialLeft = tester.getSize(find.byKey(const Key('pad-sessions-sidebar'))).width;
      final initialRight = tester.getSize(find.byKey(const Key('pad-right-inspector'))).width;

      final leftG = await tester.startGesture(tester.getCenter(find.byKey(const Key('pad-sidebar-resize-handle'))), pointer: 10);
      await leftG.moveBy(const Offset(-30, 0));
      await tester.pump();

      final rightG = await tester.startGesture(tester.getCenter(find.byKey(const Key('pad-right-inspector-resize-handle'))), pointer: 11);
      await rightG.moveBy(const Offset(40, 0));
      await tester.pump();

      if (cancelLeftFirst) {
        await leftG.cancel();
        await tester.pump();
        await rightG.cancel();
      } else {
        await rightG.cancel();
        await tester.pump();
        await leftG.cancel();
      }
      await tester.pumpAndSettle();

      expect(tester.getSize(find.byKey(const Key('pad-sessions-sidebar'))).width, closeTo(initialLeft, 0.5),
          reason: 'cancelLeftFirst=$cancelLeftFirst left width');
      expect(tester.getSize(find.byKey(const Key('pad-right-inspector'))).width, closeTo(initialRight, 0.5),
          reason: 'cancelLeftFirst=$cancelLeftFirst right width');
      expect(tester.takeException(), isNull);
    }
  });
}
