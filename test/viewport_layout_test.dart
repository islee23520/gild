import 'dart:ui';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:herdr_chat_mobile/main.dart';
import 'package:herdr_chat_mobile/src/app_controller.dart';
import 'package:herdr_chat_mobile/src/home_screen.dart';
import 'package:herdr_chat_mobile/src/models.dart';
import 'package:herdr_chat_mobile/src/notifications.dart';
import 'package:herdr_chat_mobile/src/theme.dart';
import 'package:herdr_chat_mobile/src/viewport_layout.dart';
import 'package:herdr_chat_mobile/src/widgets/mobile_settings_view.dart';
import 'package:herdr_chat_mobile/src/widgets/turn_attachments.dart';

void main() {
  setUp(() {
    SharedPreferences.setMockInitialValues(<String, Object>{});
  });
  test('ViewportSpec.resolve classifies Z Flip cover, Flex half-folded, phone, landscape, tablet, and desktop', () {
    final cover = ViewportSpec.resolve(size: const Size(280, 290));
    expect(cover.tier, ViewportTier.cover);
    expect(cover.isCover, isTrue);
    expect(cover.isPad, isFalse);
    expect(cover.showBottomDockLabels, isFalse);
    expect(cover.compactTopToggle, isTrue);
    expect(cover.composerMaxLines, 2);

    final coverKb = ViewportSpec.resolve(size: const Size(280, 290), viewInsets: const EdgeInsets.only(bottom: 140));
    expect(coverKb.hideBottomDock, isTrue);

    final phone = ViewportSpec.resolve(size: const Size(390, 844));
    expect(phone.tier, ViewportTier.phone);
    expect(phone.isPad, isFalse);
    expect(phone.showBottomDockLabels, isTrue);
    expect(phone.compactTopToggle, isFalse);

    // Z Flip unfolded in landscape (880x360) must stay compactLandscape (NOT 3-pane tablet).
    final flipLandscape = ViewportSpec.resolve(size: const Size(880, 360));
    expect(flipLandscape.tier, ViewportTier.compactLandscape);
    expect(flipLandscape.isPad, isFalse);
    expect(flipLandscape.isCompactHeight, isTrue);
    expect(flipLandscape.showBottomDockLabels, isFalse);

    // Z Flip Flex Mode (90-degree half-folded horizontal hinge).
    const hinge = DisplayFeature(
      bounds: Rect.fromLTWH(0, 410, 390, 24),
      type: DisplayFeatureType.hinge,
      state: DisplayFeatureState.postureHalfOpened,
    );
    final flex = ViewportSpec.resolve(size: const Size(390, 844), displayFeatures: const [hinge]);
    expect(flex.tier, ViewportTier.flexHalf);
    expect(flex.isFlexHalf, isTrue);
    expect(flex.hingeBounds, hinge.bounds);
    expect(flex.flexHingeGap, 24);
    expect(flex.flexTopHeight, greaterThan(250));

    final tablet = ViewportSpec.resolve(size: const Size(900, 700));
    expect(tablet.tier, ViewportTier.tablet);
    expect(tablet.isPad, isTrue);
    expect(tablet.isWideDesktop, isFalse);

    final desktop = ViewportSpec.resolve(size: const Size(1280, 800));
    expect(desktop.tier, ViewportTier.wideDesktop);
    expect(desktop.isPad, isTrue);
    expect(desktop.isWideDesktop, isTrue);
  });

  testWidgets('HerdrHomeScreen adapts live across Z Flip cover -> main -> landscape -> tablet resizes without overflow', (tester) async {
    final c = HerdrAppController(initialDemoMode: true);
    addTearDown(c.dispose);
    await c.init(enablePolling: false);

    Widget buildApp({List<DisplayFeature> features = const []}) => MaterialApp(
      theme: buildHerdrTheme(Brightness.dark),
      home: Builder(
        builder: (ctx) => MediaQuery(
          data: MediaQuery.of(ctx).copyWith(displayFeatures: features),
          child: HerdrHomeScreen(controller: c),
        ),
      ),
    );

    tester.view.devicePixelRatio = 1.0;
    addTearDown(tester.view.reset);

    // 1. Z Flip Cover Screen (290x310)
    tester.view.physicalSize = const Size(290, 310);
    await tester.pumpWidget(buildApp());
    await tester.pumpAndSettle();
    expect(find.byKey(const ValueKey('phone-shell-cover')), findsOneWidget);
    expect(c.viewportSpec?.tier, ViewportTier.cover);
    expect(tester.takeException(), isNull);

    // 2. Unfold to Z Flip Main Screen (390x844)
    tester.view.physicalSize = const Size(390, 844);
    await tester.pumpAndSettle();
    expect(find.byKey(const ValueKey('phone-shell-phone')), findsOneWidget);
    expect(c.viewportSpec?.tier, ViewportTier.phone);
    expect(tester.takeException(), isNull);

    // 3. Rotate to Z Flip Landscape (880x360) -> compactLandscape (not tablet)
    tester.view.physicalSize = const Size(880, 360);
    await tester.pumpAndSettle();
    expect(find.byKey(const ValueKey('phone-shell-compactLandscape')), findsOneWidget);
    expect(c.viewportSpec?.tier, ViewportTier.compactLandscape);
    expect(tester.takeException(), isNull);

    // 4. Half-folded Flex Mode (390x844 + horizontal hinge)
    tester.view.physicalSize = const Size(390, 844);
    const hinge = DisplayFeature(
      bounds: Rect.fromLTWH(0, 412, 390, 20),
      type: DisplayFeatureType.hinge,
      state: DisplayFeatureState.postureHalfOpened,
    );
    await tester.pumpWidget(buildApp(features: const [hinge]));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('flip-flex-half-layout')), findsOneWidget);
    expect(c.viewportSpec?.tier, ViewportTier.flexHalf);
    expect(tester.takeException(), isNull);

    // 5. Expand to Tablet / Fold Unfolded (960x720) -> 3-pane Pad shell
    tester.view.physicalSize = const Size(960, 720);
    await tester.pumpWidget(buildApp());
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('open-inspector-drawer-btn')), findsOneWidget);
    expect(c.viewportSpec?.tier, ViewportTier.tablet);
    expect(tester.takeException(), isNull);
  });

  testWidgets('Desktop-parity 26 theme presets switch live and TurnAttachmentsStrip opens fullscreen image modal', (tester) async {
    expect(kDesktopThemePresets.length, greaterThanOrEqualTo(25));
    expect(findThemePreset('catppuccin')?.brightness, Brightness.dark);
    expect(findThemePreset('rose-pine')?.brightness, Brightness.light);

    final c = HerdrAppController(initialDemoMode: true);
    addTearDown(c.dispose);
    await c.init(enablePolling: false);

    await tester.pumpWidget(
      ValueListenableBuilder<int>(
        valueListenable: c.channels.theme,
        builder: (_, _, _) => MaterialApp(
          themeMode: c.themeMode,
          theme: buildHerdrTheme(Brightness.light, presetId: c.themePreset),
          darkTheme: buildHerdrTheme(Brightness.dark, presetId: c.themePreset),
          home: Scaffold(body: MobileSettingsView(controller: c)),
        ),
      ),
    );
    await tester.pumpAndSettle();

    await tester.tap(find.byKey(const Key('settings-theme-preset-catppuccin')));
    await tester.pumpAndSettle();
    expect(c.themePreset, 'catppuccin');
    expect(c.themeMode, ThemeMode.dark);

    await tester.tap(find.byKey(const Key('settings-theme-filter-light')));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('settings-theme-preset-rose-pine')));
    await tester.pumpAndSettle();
    expect(c.themePreset, 'rose-pine');
    expect(c.themeMode, ThemeMode.light);

    // Mobile Phone (412x915) -> full-bleed Dialog.fullscreen
    tester.view.devicePixelRatio = 1.0;
    tester.view.physicalSize = const Size(412, 915);
    addTearDown(tester.view.reset);

    const turn = ChatTurn(
      role: 'agent',
      text: 'Board image',
      media: [{'path': 'F:/work/board_01.png', 'name': 'board_01.png', 'machine': 'winbox'}],
    );
    await tester.pumpWidget(MaterialApp(
      theme: buildHerdrTheme(Brightness.dark),
      home: Scaffold(body: TurnAttachmentsStrip(controller: c, turn: turn)),
    ));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const ValueKey('turn-media-F:/work/board_01.png')));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('fullscreen-image-viewer-dialog')), findsOneWidget);
    await tester.tap(find.byKey(const Key('fullscreen-image-close-btn')));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('fullscreen-image-viewer-dialog')), findsNothing);

    // Desktop / Tablet (1280x800) -> bounded centered modal (<= 1040x760), NOT fullscreen
    tester.view.physicalSize = const Size(1280, 800);
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const ValueKey('turn-media-F:/work/board_01.png')));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('desktop-image-modal-dialog')), findsOneWidget);
    expect(find.byKey(const Key('fullscreen-image-viewer-dialog')), findsNothing);
    final modalRect = tester.getRect(find.byKey(const Key('desktop-image-modal-box')));
    expect(modalRect.width, lessThanOrEqualTo(1042));
    expect(modalRect.height, lessThanOrEqualTo(762));
    await tester.tap(find.byKey(const Key('desktop-image-close-btn')));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('desktop-image-modal-dialog')), findsNothing);
  });

  testWidgets('Z Flip 5 cover screen (374x360dp) with 190dp keyboard keeps single-row composer fully visible', (tester) async {
    final c = HerdrAppController(initialDemoMode: true);
    addTearDown(c.dispose);
    await c.init(enablePolling: false);

    tester.view.devicePixelRatio = 1.0;
    tester.view.physicalSize = const Size(374, 360);
    addTearDown(tester.view.reset);

    await tester.pumpWidget(MaterialApp(
      theme: buildHerdrTheme(Brightness.dark),
      home: Builder(
        builder: (ctx) => MediaQuery(
          data: MediaQuery.of(ctx).copyWith(viewInsets: const EdgeInsets.only(bottom: 190)),
          child: HerdrHomeScreen(controller: c),
        ),
      ),
    ));
    await tester.pumpAndSettle();

    expect(find.byKey(const Key('cover-single-row-composer')), findsOneWidget);
    expect(find.byKey(const Key('mobile-bottom-nav')), findsNothing);
    expect(find.byKey(const Key('mobile-compact-header')), findsNothing);

    final inputRect = tester.getRect(find.byKey(const Key('chat-composer-input')));
    final sendRect = tester.getRect(find.byKey(const Key('chat-send-button')));
    expect(inputRect.top, greaterThanOrEqualTo(0));
    expect(inputRect.bottom, lessThanOrEqualTo(170));
    expect(inputRect.width, greaterThanOrEqualTo(240));
    expect(inputRect.height, greaterThanOrEqualTo(20));
    expect(sendRect.bottom, lessThanOrEqualTo(170));
    expect(tester.takeException(), isNull);
  });

  testWidgets('Chat/terminal zoom, fit mode, theme preset, and alerts update live and persist across cold restart', (tester) async {
    final c1 = HerdrAppController(initialDemoMode: true);
    addTearDown(c1.dispose);
    await c1.init(enablePolling: false);

    await tester.pumpWidget(MaterialApp(
      theme: buildHerdrTheme(Brightness.dark),
      home: Scaffold(
        body: ListenableBuilder(
          listenable: c1.channels.chrome,
          builder: (_, _) => MobileSettingsView(controller: c1),
        ),
      ),
    ));
    await tester.pumpAndSettle();

    // Verify no leaked reference app names in settings UI
    expect(find.textContaining('Ovis'), findsNothing);
    expect(find.textContaining('오비스'), findsNothing);
    expect(find.textContaining('Doriterm'), findsNothing);
    expect(find.textContaining('Herdr'), findsNothing);
    expect(find.textContaining('허더'), findsNothing);

    await tester.scrollUntilVisible(find.byKey(const Key('settings-chat-zoom-inc')), 180);
    await tester.ensureVisible(find.byKey(const Key('settings-chat-zoom-inc')));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('settings-chat-zoom-inc')));
    await tester.tap(find.byKey(const Key('settings-chat-zoom-inc')));
    await tester.pumpAndSettle();
    expect(find.text('채팅 배율 (120%)'), findsOneWidget);

    await tester.scrollUntilVisible(find.byKey(const Key('settings-term-zoom-inc')), 140);
    await tester.ensureVisible(find.byKey(const Key('settings-term-zoom-inc')));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('settings-term-zoom-inc')));
    await tester.tap(find.byKey(const Key('settings-term-zoom-inc')));
    await tester.pumpAndSettle();
    expect(find.text('터미널 기본 글자 (14.0 px)'), findsOneWidget);

    await tester.scrollUntilVisible(find.byKey(const Key('settings-terminal-fit-width')), 140);
    await tester.ensureVisible(find.byKey(const Key('settings-terminal-fit-width')));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('settings-terminal-fit-width')));
    await tester.pumpAndSettle();
    expect(c1.terminalFitWidth, isTrue);

    c1.setTerminalFitZoom(1.75);
    c1.setThemePreset('nord');
    await c1.toggleAlerts();
    await tester.pumpAndSettle();

    // Cold restart: mount HerdrChatMobileApp BEFORE init() completes (exact main.dart sequence)
    final c2 = HerdrAppController(initialDemoMode: true);
    addTearDown(c2.dispose);
    await tester.pumpWidget(HerdrChatMobileApp(controller: c2));
    await c2.init(enablePolling: false);
    await tester.pumpAndSettle();

    expect(c2.themePreset, 'nord');
    expect(c2.themeMode, ThemeMode.dark);
    expect(c2.chatTextScale, closeTo(1.2, 0.01));
    expect(c2.terminalFontSize, closeTo(14.0, 0.05));
    expect(c2.terminalFitWidth, isTrue);
    expect(c2.terminalFitZoom, closeTo(1.75, 0.01));
    expect(c2.alertsEnabled, isFalse);

    final app = tester.widget<MaterialApp>(find.byType(MaterialApp));
    expect(app.themeMode, ThemeMode.dark);
  });

  testWidgets('Global Chat|Terminal toggle persists across session switch and cold restart without dropping auth', (tester) async {
    tester.view.devicePixelRatio = 1.0;
    tester.view.physicalSize = const Size(430, 932);
    addTearDown(tester.view.reset);

    final c1 = HerdrAppController(initialDemoMode: true);
    addTearDown(c1.dispose);
    await c1.init(enablePolling: false);

    // Connect a live-style profile with token and switch globally to Terminal mode
    const prof = GatewayProfile(name: 'Relay', baseUrl: 'https://relay.example.test', token: 'hcm_persist_tok_99');
    await c1.connectGateway(prof, useDemo: true);
    c1.setViewMode(ChatViewMode.terminal);
    expect(c1.globalViewMode, ChatViewMode.terminal);

    // Switching to another agent session MUST keep Terminal mode globally
    final agents = c1.rootSessions.where((s) => s.isAgent).toList();
    if (agents.length >= 2) {
      await c1.selectSession(agents[1].address);
      expect(c1.activeViewMode, ChatViewMode.terminal);
    }

    // Display pref change must NOT wipe saved profile token
    c1.setChatTextScale(1.15);
    await tester.pump();

    // Cold restart with main.dart sequence: await loadSavedPrefs() before runApp
    final c2 = HerdrAppController(initialDemoMode: true);
    addTearDown(c2.dispose);
    await c2.loadSavedPrefs();
    expect(c2.globalViewMode, ChatViewMode.terminal);
    expect(c2.activeProfile.cleanBaseUrl, 'https://relay.example.test');
    expect(c2.activeProfile.token, 'hcm_persist_tok_99');

    await tester.pumpWidget(HerdrChatMobileApp(controller: c2));
    await c2.init(enablePolling: false);
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('mobile-page-switcher')), findsOneWidget);

    // Even if latestAlert is populated, mobile shell must NEVER render an in-app alert banner
    c2.latestAlert = const AgentAlertEvent(id: 1, address: 't1', isBlocked: true, title: '승인 대기', body: 'test');
    c2.channels.bump(c2.channels.chrome);
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('foreground-alert-banner')), findsNothing);

    // Horizontal drag on chat body MUST NOT switch tabs (gesture zone is separated to chrome bars)
    c2.setViewMode(ChatViewMode.chat);
    await tester.pumpAndSettle();
    final bodyRect = tester.getRect(find.byKey(const Key('mobile-nav-swipe-body')));
    await tester.dragFrom(Offset(bodyRect.right - 40, bodyRect.center.dy), const Offset(-220, 0));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('chat-composer-input')), findsOneWidget);
  });

  testWidgets('Focusing ComposerBar automatically scrolls ChatFeedView to latest message and hides 최신 button', (tester) async {
    tester.view.devicePixelRatio = 1.0;
    tester.view.physicalSize = const Size(430, 760);
    addTearDown(tester.view.reset);

    final c = HerdrAppController(initialDemoMode: true);
    addTearDown(c.dispose);
    await c.init(enablePolling: false);

    // Populate enough turns to require vertical scrolling
    c.turns = [
      for (var i = 0; i < 24; i++)
        ChatTurn(role: i.isEven ? 'user' : 'agent', text: 'Message #$i\nLine 2 of turn $i\nLine 3 of turn $i'),
    ];
    c.turnsAddress = c.activeAddress;
    c.channels.bump(c.channels.feed);

    await tester.pumpWidget(HerdrChatMobileApp(controller: c));
    await tester.pumpAndSettle();

    // With reverse: true, offset 0.0 is ALWAYS the latest message at the bottom on frame 1!
    final listFinder = find.descendant(of: find.byKey(const Key('chat-pinch-surface')), matching: find.byType(ListView));
    final listState = tester.widget<ListView>(listFinder);
    final sc = listState.controller!;
    expect(listState.reverse, isTrue);
    expect(sc.offset, closeTo(0.0, 2.0));
    expect(find.textContaining('Message #23'), findsOneWidget);
    expect(sc.position.maxScrollExtent, greaterThan(300));

    // Scroll far up into older history so the 최신 button appears
    sc.jumpTo(sc.position.maxScrollExtent);
    await tester.pumpAndSettle();
    expect(find.text('최신'), findsOneWidget);

    // Tap composer input to focus -> must automatically scroll back to latest (offset 0.0) and hide 최신 button
    await tester.tap(find.byKey(const Key('chat-composer-input')));
    await tester.pumpAndSettle(const Duration(milliseconds: 350));
    expect(find.text('최신'), findsNothing);
    expect(sc.offset, closeTo(0.0, 2.0));
  });
}
