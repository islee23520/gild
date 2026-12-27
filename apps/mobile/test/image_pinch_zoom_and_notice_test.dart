import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:herdr_chat_mobile/src/app_controller.dart';
import 'package:herdr_chat_mobile/src/models.dart';
import 'package:herdr_chat_mobile/src/system_notice.dart';
import 'package:herdr_chat_mobile/src/theme.dart';
import 'package:herdr_chat_mobile/src/widgets/artifact_preview_sheet.dart';
import 'package:herdr_chat_mobile/src/widgets/chat_feed_view.dart';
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

  testWidgets('Image dialog and artifact preview sheet expose pinch-zoom InteractiveViewer with scale enabled', (tester) async {
    SharedPreferences.setMockInitialValues({});
    final controller = HerdrAppController();
    await controller.init();

    await tester.pumpWidget(MaterialApp(
      home: Builder(
        builder: (ctx) => Scaffold(
          body: Column(children: [
            ElevatedButton(
              key: const Key('open-img-dlg'),
              onPressed: () => showImagePreviewDialog(ctx, controller, path: '/tmp/sample.png', title: 'sample.png'),
              child: const Text('dlg'),
            ),
            ElevatedButton(
              key: const Key('open-art-sheet'),
              onPressed: () => showArtifactPreviewSheet(ctx, controller, HerdrPalette.of(ctx), 'sample.png', '/tmp/sample.png', null),
              child: const Text('sheet'),
            ),
          ]),
        ),
      ),
    ));

    await tester.tap(find.byKey(const Key('open-img-dlg')));
    await tester.pumpAndSettle();
    final dlgViewer = tester.widget<InteractiveViewer>(find.byKey(const Key('image-pinch-viewer')));
    expect(dlgViewer.scaleEnabled, isTrue);
    expect(dlgViewer.panEnabled, isTrue);
    expect(dlgViewer.maxScale, greaterThanOrEqualTo(6.0));
    Navigator.of(tester.element(find.byKey(const Key('image-pinch-viewer')))).pop();
    await tester.pumpAndSettle();

    await tester.tap(find.byKey(const Key('open-art-sheet')));
    await tester.pumpAndSettle();
    final sheetViewer = tester.widget<InteractiveViewer>(find.byKey(const Key('sheet-image-pinch-viewer')));
    expect(sheetViewer.scaleEnabled, isTrue);
    expect(sheetViewer.maxScale, greaterThanOrEqualTo(6.0));

    await tester.pumpWidget(const SizedBox.shrink());
    controller.dispose();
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
