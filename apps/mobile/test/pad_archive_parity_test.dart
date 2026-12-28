import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:herdr_chat_mobile/src/app_controller.dart';
import 'package:herdr_chat_mobile/src/home_screen.dart';
import 'package:herdr_chat_mobile/src/theme.dart';

void main() {
  setUp(() {
    SharedPreferences.setMockInitialValues(<String, Object>{});
  });

  testWidgets('iPad sidebar keeps archived entries out of Spaces and Agents tabs, showing them only in Sessions tab', (tester) async {
    final c = HerdrAppController(initialDemoMode: true);
    addTearDown(c.dispose);
    await c.init(enablePolling: false);

    tester.view.devicePixelRatio = 1.0;
    tester.view.physicalSize = const Size(1200, 800);
    addTearDown(tester.view.reset);

    await tester.pumpWidget(MaterialApp(
      theme: buildHerdrTheme(Brightness.dark),
      home: HerdrHomeScreen(controller: c),
    ));
    await tester.pumpAndSettle();

    expect(c.rootSessions, isNotEmpty);
    await c.toggleArchiveSession(c.rootSessions.first);
    await tester.pumpAndSettle();
    expect(c.sidebarState.archived, isNotEmpty);

    // Spaces tab (default): no archived section leaked
    expect(find.textContaining('ARCHIVED'), findsNothing);
    expect(find.byKey(const Key('drawer-other-archived-toggle')), findsNothing);

    // Agents tab: still no archived section leaked
    await tester.tap(find.byKey(const Key('drawer-tab-agents')));
    await tester.pumpAndSettle();
    expect(find.textContaining('ARCHIVED'), findsNothing);
    expect(find.byKey(const Key('drawer-other-archived-toggle')), findsNothing);

    // Sessions tab: non-fleet archived entry appears here without leaking into Spaces/Agents
    await tester.tap(find.byKey(const Key('drawer-tab-sessions')));
    await tester.pumpAndSettle();
    final sidebarScroll = find.descendant(
      of: find.byKey(const Key('pad-sessions-sidebar')),
      matching: find.byWidgetPredicate((w) => w is Scrollable && w.axisDirection == AxisDirection.down),
    );
    await tester.scrollUntilVisible(
      find.byKey(const Key('drawer-other-archived-toggle')),
      240,
      scrollable: sidebarScroll.first,
    );
    expect(find.byKey(const Key('drawer-other-archived-toggle')), findsOneWidget);
    expect(find.text('보관된 스페이스 (1)'), findsOneWidget);
    expect(tester.takeException(), isNull);
  });
}
