import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:herdr_chat_mobile/src/app_controller.dart';
import 'package:herdr_chat_mobile/src/home_screen.dart';
import 'package:herdr_chat_mobile/src/models.dart';
import 'package:herdr_chat_mobile/src/theme.dart';
import 'package:herdr_chat_mobile/src/viewport_layout.dart';
import 'package:herdr_chat_mobile/src/widgets/answer_card.dart';
import 'package:herdr_chat_mobile/src/widgets/chat_feed_view.dart';
import 'package:herdr_chat_mobile/src/widgets/composer_bar.dart';
import 'package:herdr_chat_mobile/src/widgets/dag_inspector_tab.dart';
import 'package:herdr_chat_mobile/src/widgets/markdown_view.dart';
import 'package:herdr_chat_mobile/src/widgets/sessions_drawer.dart';

void main() {
  setUp(() {
    SharedPreferences.setMockInitialValues(<String, Object>{});
  });

  test('Gild Obsidian preset is #1 dark preset with exact Crafted tokens and legacy alias normalization', () {
    expect(kDesktopThemePresets.first.id, 'gild-obsidian');
    expect(kDesktopThemePresets.first.label, 'Gild Obsidian');
    expect(kDesktopThemePresets.first.brightness, Brightness.dark);

    final pal = findThemePreset('gild-obsidian')!.palette;
    expect(pal.bg, const Color(0xFF0C0D10));
    expect(pal.chrome, const Color(0xFF111216));
    expect(pal.raised, const Color(0xFF15171C));
    expect(pal.border, const Color(0xFF21232B));
    expect(pal.fg, const Color(0xFFF2F3F5));
    expect(HerdrPalette.dark.bg, pal.bg);
    expect(normalizeThemePresetId('gild-crafted'), 'gild-obsidian');
  });

  test('Grok Paper Light and Optical Glass Dark presets are registered alongside OS auto-follow', () {
    final paper = findThemePreset('gild-paper-light');
    final optical = findThemePreset('gild-optical-dark');
    expect(paper, isNotNull);
    expect(paper!.brightness, Brightness.light);
    expect(paper.palette.bg, const Color(0xFFFFFFFF));
    expect(paper.palette.chrome, const Color(0xFFF2F6F8));
    expect(paper.palette.fg, const Color(0xFF131413));
    expect(HerdrPalette.light.bg, paper.palette.bg);
    expect(optical, isNotNull);
    expect(optical!.brightness, Brightness.dark);
    expect(optical.palette.bg, const Color(0xFF0E1014));
  });

  testWidgets('DagInspectorTab renders Grok Bot stage frames cleanly in Light & Dark at 280pt with 0 overflows', (tester) async {
    final c = HerdrAppController(initialDemoMode: true);
    await c.init(enablePolling: false);
    addTearDown(c.dispose);
    for (final brightness in [Brightness.light, Brightness.dark]) {
      await tester.pumpWidget(MaterialApp(
        theme: buildHerdrTheme(brightness),
        home: Scaffold(
          body: SizedBox(
            width: 280,
            height: 760,
            child: DagInspectorTab(controller: c, onCloseDrawer: () {}),
          ),
        ),
      ));
      await tester.pumpAndSettle();
      expect(tester.takeException(), isNull);
    }
  });

  testWidgets('MarkdownBlockView uses monochrome inline code (not purple) and understated blue links even on warm presets', (tester) async {
    final starship = buildHerdrTheme(Brightness.dark, presetId: 'starship');
    final starshipPalette = findThemePreset('starship')!.palette;

    await tester.pumpWidget(MaterialApp(
      theme: starship,
      home: const Scaffold(
        body: MarkdownBlockView(
          text: 'Check `gildd` binary and [release notes](https://example.com/notes).',
        ),
      ),
    ));
    await tester.pumpAndSettle();

    final richWidgets = tester.widgetList<RichText>(
      find.descendant(of: find.byType(MarkdownBlockView), matching: find.byType(RichText)),
    );
    TextSpan? codeSpan;
    for (final rt in richWidgets) {
      rt.text.visitChildren((span) {
        if (span is TextSpan && span.text == 'gildd') {
          codeSpan = span;
          return false;
        }
        return true;
      });
    }
    expect(codeSpan, isNotNull);
    expect(codeSpan!.style?.color, starshipPalette.fg);
    expect(codeSpan!.style?.color, isNot(starshipPalette.purple));
    expect(codeSpan!.style?.backgroundColor, starshipPalette.raised);

    final linkText = tester.widget<Text>(find.text('release notes'));
    expect(linkText.style?.color, const Color(0xFF93C5FD));
    expect(linkText.style?.color, isNot(starshipPalette.accent));
  });

  testWidgets('ComposerBar removes standalone @ and / buttons while typing @ and / still opens autocomplete', (tester) async {
    final c = HerdrAppController(initialDemoMode: true);
    await c.init(enablePolling: false);
    addTearDown(c.dispose);
    c.slashCommands = const [
      {'name': '/plan', 'description': 'Create work plan'},
    ];
    c.workspaceFiles = const ['lib/main.dart'];
    c.inspector = const NativeInspectorState(
      provider: 'agy',
      model: 'Gemini Neon (High)',
      cycleMode: 'Auto',
      ctxPct: 34,
    );

    tester.view.devicePixelRatio = 1.0;
    tester.view.physicalSize = const Size(390, 844);
    addTearDown(tester.view.reset);

    await tester.pumpWidget(MaterialApp(
      theme: buildHerdrTheme(Brightness.dark),
      home: Scaffold(
        body: ComposerBar(controller: c),
      ),
    ));
    await tester.pumpAndSettle();

    expect(find.byKey(const Key('composer-plus-btn')), findsOneWidget);
    expect(find.byKey(const Key('composer-inline-context')), findsNothing);
    expect(find.byKey(const Key('composer-mode-cycle-pill')), findsNothing);
    expect(find.byKey(const Key('composer-expand-btn')), findsNothing);
    expect(find.descendant(of: find.byType(ComposerBar), matching: find.text('@')), findsNothing);
    expect(find.descendant(of: find.byType(ComposerBar), matching: find.text('/')), findsNothing);

    // Typing @ still opens mention autocomplete (Direct bot + files)
    await tester.enterText(find.byKey(const Key('chat-composer-input')), '@');
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('composer-mention-dori')), findsOneWidget);
    expect(find.text('lib/main.dart'), findsOneWidget);

    // Typing / still opens slash command autocomplete
    await tester.enterText(find.byKey(const Key('chat-composer-input')), '/pl');
    await tester.pumpAndSettle();
    expect(find.text('/plan'), findsOneWidget);

    // Cover screen composer also omits @ and / buttons
    const coverVp = ViewportSpec(
      tier: ViewportTier.cover,
      width: 300,
      height: 310,
      keyboardVisible: false,
    );
    await tester.pumpWidget(MaterialApp(
      theme: buildHerdrTheme(Brightness.dark),
      home: Scaffold(
        body: ComposerBar(controller: c, viewport: coverVp),
      ),
    ));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('cover-single-row-composer')), findsOneWidget);
    expect(find.descendant(of: find.byKey(const Key('cover-single-row-composer')), matching: find.text('@')), findsNothing);
    expect(find.descendant(of: find.byKey(const Key('cover-single-row-composer')), matching: find.text('/')), findsNothing);
    await tester.pump(const Duration(milliseconds: 500));
  });

  testWidgets('MobileTodoStrip hides automatically when all todos are completed', (tester) async {
    final c = HerdrAppController(initialDemoMode: true);
    await c.init(enablePolling: false);
    addTearDown(c.dispose);

    c.inspector = const NativeInspectorState(
      provider: 'agy',
      model: 'Gemini Neon (High)',
      todoDone: 7,
      todoTotal: 7,
      todos: [
        {'title': 'Build', 'status': 'done'},
        {'title': 'Verify', 'status': 'completed'},
      ],
    );
    c.channels.bump(c.channels.feed);

    await tester.pumpWidget(MaterialApp(
      theme: buildHerdrTheme(Brightness.dark),
      home: Scaffold(body: ChatFeedView(controller: c)),
    ));
    await tester.pumpAndSettle();

    expect(find.byKey(const Key('mobile-todo-strip')), findsNothing);
    expect(find.textContaining('모든 작업 완료'), findsNothing);
  });

  testWidgets('SessionsDrawer renders NEEDS YOU pinned section with 1-tap jump to blocked session', (tester) async {
    final c = HerdrAppController(initialDemoMode: true);
    await c.init(enablePolling: false);
    addTearDown(c.dispose);

    await tester.pumpWidget(MaterialApp(
      theme: buildHerdrTheme(Brightness.dark),
      home: Scaffold(
        body: SessionsDrawer(controller: c, isPermanent: true),
      ),
    ));
    await tester.pumpAndSettle();

    expect(find.byKey(const Key('drawer-needs-you-section')), findsOneWidget);
    expect(find.text('NEEDS YOU'), findsOneWidget);
    expect(find.byKey(const Key('drawer-needs-you-badge')), findsOneWidget);
    expect(find.byKey(const Key('drawer-needs-you-workstation-a/t5')), findsOneWidget);
    expect(find.byKey(const Key('drawer-machines-footer')), findsOneWidget);
    expect(find.byType(SegmentedButton<ThemeMode>), findsNothing);
    expect(find.byType(FilterChip), findsNothing);

    await tester.tap(find.byKey(const Key('drawer-needs-you-workstation-a/t5')));
    await tester.pumpAndSettle();
    expect(c.activeAddress, 'workstation-a/t5');
  });

  testWidgets('iPad renders Desktop 1:1 full-height 3-column shell without global AppBar or 34px INSPECT rail', (tester) async {
    final c = HerdrAppController(initialDemoMode: true);
    await c.init(enablePolling: false);
    addTearDown(c.dispose);

    tester.view.devicePixelRatio = 1.0;
    tester.view.physicalSize = const Size(1024, 768);
    addTearDown(tester.view.reset);

    await tester.pumpWidget(MaterialApp(
      theme: buildHerdrTheme(Brightness.dark),
      home: HerdrHomeScreen(controller: c),
    ));
    await tester.pumpAndSettle();

    expect(find.byKey(const Key('pad-main-header')), findsOneWidget);
    expect(find.byType(AppBar), findsNothing);
    expect(find.byKey(const Key('pad-collapsed-inspector-rail')), findsNothing);
    expect(find.byKey(const Key('open-inspector-drawer-btn')), findsOneWidget);

    await tester.tap(find.byKey(const Key('open-inspector-drawer-btn')));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('tools-tab-content')), findsOneWidget);
    expect(tester.takeException(), isNull);
  });

  testWidgets('NeedsAnswerCard renders Crafted amber left hairline and monochrome primary CTA', (tester) async {
    final c = HerdrAppController(initialDemoMode: true);
    await c.init(enablePolling: false);
    addTearDown(c.dispose);
    await c.selectSession('workstation-a/t5');

    await tester.pumpWidget(MaterialApp(
      theme: buildHerdrTheme(Brightness.dark),
      home: Scaffold(body: NeedsAnswerCard(controller: c)),
    ));
    await tester.pumpAndSettle();

    expect(find.byKey(const Key('needs-answer-card')), findsOneWidget);
    final primaryOpt = find.byKey(const Key('answer-option-1'));
    expect(primaryOpt, findsOneWidget);
    final primaryBox = tester.widget<Container>(
      find.descendant(of: primaryOpt, matching: find.byType(Container)).first,
    );
    expect((primaryBox.decoration as BoxDecoration?)?.color, HerdrPalette.dark.monoPrimaryBg);
    final primaryLabel = tester.widget<Text>(
      find.descendant(of: primaryOpt, matching: find.byType(Text)).at(1),
    );
    expect(primaryLabel.style?.color, HerdrPalette.dark.monoPrimaryFg);
    expect(primaryLabel.maxLines, isNull);
    expect(primaryLabel.softWrap, isTrue);
  });
}
