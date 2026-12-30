import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:herdr_chat_mobile/src/app_controller.dart';
import 'package:herdr_chat_mobile/src/models.dart';
import 'package:herdr_chat_mobile/src/system_notice.dart';
import 'package:herdr_chat_mobile/src/terminal_graphics.dart';
import 'package:herdr_chat_mobile/src/theme.dart';
import 'package:herdr_chat_mobile/src/widgets/artifact_preview_sheet.dart';
import 'package:herdr_chat_mobile/src/widgets/chat_feed_view.dart';
import 'package:herdr_chat_mobile/src/widgets/terminal_graphics_overlay.dart';
import 'package:shared_preferences/shared_preferences.dart';

void main() {
  test('classifySystemNoticeTurn demotes hc relay and omo-native hot-reload messages', () {
    final hc = classifySystemNoticeTurn('<hc from="host-a/t1bb">[참고 반영만] [omo-native hot-reload] v3.5.6 updated</hc>');
    expect(hc, isNotNull);
    expect(hc!.kind, 'system');
    expect(hc.sender, 'host-a/t1bb');

    final peer = classifySystemNoticeTurn('<hc from="worker/t2">Finished task cleanly.</hc>');
    expect(peer, isNotNull);
    expect(peer!.kind, 'relay');

    expect(classifySystemNoticeTurn('모바일에서 이미지 핀치 줌 가능하게 해줘'), isNull);
  });

  testWidgets('Image dialog, artifact preview sheet, and terminal gallery lock panning at 1.0x, unlock pan only when zoomed in, and isolate horizontal page swipes', (tester) async {
    SharedPreferences.setMockInitialValues({});
    final controller = HerdrAppController(initialDemoMode: true);
    await controller.init(enablePolling: false);
    addTearDown(controller.dispose);
    controller.inspector = const NativeInspectorState(
      provider: 'agy',
      artifacts: [
        {'path': '/tmp/img-1.png', 'name': 'img-1.png', 'kind': 'image', 'machine': 'host-a', 'mtimeMs': 2000},
        {'path': '/tmp/img-2.png', 'name': 'img-2.png', 'kind': 'image', 'machine': 'host-a', 'mtimeMs': 1000},
      ],
    );

    await tester.pumpWidget(MaterialApp(
      home: Builder(
        builder: (ctx) => Scaffold(
          body: Column(children: [
            ElevatedButton(
              key: const Key('open-img-dlg'),
              onPressed: () => showImagePreviewDialog(ctx, controller, path: '/tmp/img-1.png', title: 'img-1.png', machine: 'host-a'),
              child: const Text('dlg'),
            ),
            ElevatedButton(
              key: const Key('open-art-sheet'),
              onPressed: () => showArtifactPreviewSheet(ctx, controller, HerdrPalette.of(ctx), 'img-1.png', '/tmp/img-1.png', 'host-a'),
              child: const Text('sheet'),
            ),
            ElevatedButton(
              key: const Key('open-term-gallery'),
              onPressed: () => showTerminalImageGallery(
                ctx,
                controller: controller,
                images: [
                  TerminalInlineImage(uid: 'g1', protocol: TerminalImageProtocol.kitty, label: 'term-1.png', timestamp: DateTime(2026)),
                  TerminalInlineImage(uid: 'g2', protocol: TerminalImageProtocol.kitty, label: 'term-2.png', timestamp: DateTime(2026)),
                ],
              ),
              child: const Text('term'),
            ),
          ]),
        ),
      ),
    ));

    // 1. Fullscreen image dialog: pan is LOCKED at 1.0x so horizontal swipe changes page cleanly.
    await tester.tap(find.byKey(const Key('open-img-dlg')));
    await tester.pumpAndSettle();
    final dlgFinder = find.byKey(const Key('image-pinch-viewer'));
    var dlgViewer = tester.widget<InteractiveViewer>(dlgFinder);
    expect(dlgViewer.scaleEnabled, isTrue);
    expect(dlgViewer.panEnabled, isFalse);
    expect(dlgViewer.minScale, 1.0);
    expect(dlgViewer.maxScale, greaterThanOrEqualTo(6.0));
    expect(find.text('1/2'), findsOneWidget);

    // Swipe left at 1.0x -> moves to page 2/2 without panning image off-center.
    await tester.drag(dlgFinder, const Offset(-140, 0));
    await tester.pumpAndSettle();
    expect(find.text('2/2'), findsOneWidget);
    dlgViewer = tester.widget<InteractiveViewer>(dlgFinder);
    expect(dlgViewer.panEnabled, isFalse);

    // Double-tap zooms in -> panEnabled unlocks (true), and horizontal drag pans instead of changing page!
    final center = tester.getCenter(dlgFinder);
    await tester.tapAt(center);
    await tester.pump(const Duration(milliseconds: 60));
    await tester.tapAt(center);
    await tester.pumpAndSettle();
    dlgViewer = tester.widget<InteractiveViewer>(dlgFinder);
    expect(dlgViewer.panEnabled, isTrue);

    await tester.drag(dlgFinder, const Offset(-140, 0));
    await tester.pumpAndSettle();
    expect(find.text('2/2'), findsOneWidget); // Must NOT flip page while zoomed in!

    // Double-tap again resets to 1.0x -> panEnabled locks back to false.
    await tester.tapAt(center);
    await tester.pump(const Duration(milliseconds: 60));
    await tester.tapAt(center);
    await tester.pumpAndSettle();
    dlgViewer = tester.widget<InteractiveViewer>(dlgFinder);
    expect(dlgViewer.panEnabled, isFalse);

    Navigator.of(tester.element(dlgFinder)).pop();
    await tester.pumpAndSettle();

    // 2. Artifact preview sheet: pan is LOCKED at 1.0x, horizontal swipe on image switches item, double-tap unlocks pan.
    await tester.tap(find.byKey(const Key('open-art-sheet')));
    await tester.pumpAndSettle();
    final sheetFinder = find.byKey(const Key('sheet-image-pinch-viewer'));
    var sheetViewer = tester.widget<InteractiveViewer>(sheetFinder);
    expect(sheetViewer.scaleEnabled, isTrue);
    expect(sheetViewer.panEnabled, isFalse);
    expect(sheetViewer.maxScale, greaterThanOrEqualTo(6.0));
    expect(find.text('1/2'), findsOneWidget);

    await tester.drag(sheetFinder, const Offset(-140, 0));
    await tester.pumpAndSettle();
    expect(find.text('2/2'), findsOneWidget);

    final sheetCenter = tester.getCenter(sheetFinder);
    await tester.tapAt(sheetCenter);
    await tester.pump(const Duration(milliseconds: 60));
    await tester.tapAt(sheetCenter);
    await tester.pumpAndSettle();
    sheetViewer = tester.widget<InteractiveViewer>(sheetFinder);
    expect(sheetViewer.panEnabled, isTrue);

    await tester.drag(sheetFinder, const Offset(140, 0));
    await tester.pumpAndSettle();
    expect(find.text('2/2'), findsOneWidget); // Must NOT flip page while zoomed in!

    Navigator.of(tester.element(sheetFinder)).pop();
    await tester.pumpAndSettle();

    // 3. Terminal inline image gallery: pan is LOCKED at 1.0x, swipe navigates 1/2 -> 2/2, double-tap unlocks pan.
    await tester.tap(find.byKey(const Key('open-term-gallery')));
    await tester.pumpAndSettle();
    final termFinder = find.byKey(const Key('terminal-gallery-pinch-viewer'));
    var termViewer = tester.widget<InteractiveViewer>(termFinder);
    expect(termViewer.scaleEnabled, isTrue);
    expect(termViewer.panEnabled, isFalse);
    expect(find.text('1 / 2'), findsOneWidget);

    await tester.drag(termFinder, const Offset(-140, 0));
    await tester.pumpAndSettle();
    expect(find.text('2 / 2'), findsOneWidget);

    final termCenter = tester.getCenter(termFinder);
    await tester.tapAt(termCenter);
    await tester.pump(const Duration(milliseconds: 60));
    await tester.tapAt(termCenter);
    await tester.pumpAndSettle();
    termViewer = tester.widget<InteractiveViewer>(termFinder);
    expect(termViewer.panEnabled, isTrue);

    await tester.drag(termFinder, const Offset(140, 0));
    await tester.pumpAndSettle();
    expect(find.text('2 / 2'), findsOneWidget); // Must NOT flip page while zoomed in!

    await tester.pumpWidget(const SizedBox.shrink());
  });

  testWidgets('ChatFeedView renders <hc from> hot-reload as collapsible 1-line notice instead of user bubble', (tester) async {
    SharedPreferences.setMockInitialValues({});
    final controller = HerdrAppController();
    await controller.init();
    controller.turns = [
      ChatTurn(role: 'user', text: '<hc from="host-a/t1bb">[참고 반영만] [omo-native hot-reload] v3.5.6 updated</hc>'),
      ChatTurn(role: 'user', text: '실제 사용자 질문입니다'),
    ];
    controller.turnsAddress = controller.activeAddress ?? '';

    await tester.pumpWidget(MaterialApp(
      home: Scaffold(body: ChatFeedView(controller: controller)),
    ));
    await tester.pumpAndSettle();

    expect(find.byKey(const ValueKey('msg-sys-notice-0')), findsOneWidget);
    expect(find.byKey(const ValueKey('msg-user-bubble-0')), findsNothing);
    expect(find.byKey(const ValueKey('msg-user-bubble-1')), findsOneWidget);

    await tester.pumpWidget(const SizedBox.shrink());
    controller.dispose();
  });
}
