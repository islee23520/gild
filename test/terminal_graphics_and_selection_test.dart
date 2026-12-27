import 'dart:convert';
import 'dart:io' show zlib;
import 'dart:typed_data';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:herdr_chat_mobile/src/app_controller.dart';
import 'package:herdr_chat_mobile/src/terminal_graphics.dart';
import 'package:herdr_chat_mobile/src/widgets/terminal_selection_overlay.dart';
import 'package:herdr_chat_mobile/src/widgets/terminal_view.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:xterm/xterm.dart';

Uint8List _sample2x2Png() {
  final rgba = Uint8List.fromList([
    255, 0, 0, 255, 0, 255, 0, 255,
    0, 0, 255, 255, 255, 255, 0, 255,
  ]);
  return encodeRgbaToPng(rgba, 2, 2);
}

void main() {
  group('TerminalGraphicsParser', () {
    test('decodes single-chunk Kitty f=100 PNG and strips sequence from xterm text', () {
      final png = _sample2x2Png();
      final b64 = base64Encode(png);
      final parser = TerminalGraphicsParser();
      final res = parser.feed('before\x1b_Ga=T,f=100,i=7,c=20,r=8;$b64\x1b\\after');

      expect(res.cleanText, 'beforeafter');
      expect(res.images.length, 1);
      final img = res.images.first;
      expect(img.protocol, TerminalImageProtocol.kitty);
      expect(img.imageId, 7);
      expect(img.cols, 20);
      expect(img.rows, 8);
      expect(img.pixelWidth, 2);
      expect(img.pixelHeight, 2);
      expect(img.bytes, png);
    });

    test('reassembles multi-chunk Kitty transfer split mid-ESC across frames', () {
      final png = _sample2x2Png();
      final b64 = base64Encode(png);
      final mid = b64.length ~/ 2;
      final seq = 'hi\x1b_Ga=T,f=100,m=1;${b64.substring(0, mid)}\x1b\\\x1b_Gm=0;${b64.substring(mid)}\x1b\\done';
      final parser = TerminalGraphicsParser();

      final r1 = parser.feed(seq.substring(0, 10));
      final r2 = parser.feed(seq.substring(10, 45));
      final r3 = parser.feed(seq.substring(45));

      expect('${r1.cleanText}${r2.cleanText}${r3.cleanText}', 'hidone');
      final imgs = [...r1.images, ...r2.images, ...r3.images];
      expect(imgs.length, 1);
      expect(imgs.first.bytes, png);
    });

    test('encodes Kitty f=24 raw RGB + o=z zlib to valid PNG and replies to a=q queries', () {
      final rgb = Uint8List.fromList([10, 20, 30, 40, 50, 60]);
      final z = zlib.encode(rgb);
      final parser = TerminalGraphicsParser();

      final q = parser.feed('\x1b_Gi=31,s=1,v=1,a=q,t=d,f=24;AAAA\x1b\\');
      expect(q.queryReplies, ['\x1b_Gi=31;OK\x1b\\']);
      expect(q.images, isEmpty);

      final res = parser.feed('\x1b_Ga=T,f=24,s=2,v=1,o=z;${base64Encode(z)}\x1b\\');
      expect(res.images.length, 1);
      final dims = readPngDimensions(res.images.first.bytes!);
      expect(dims, (2, 1));
    });

    test('extracts Kitty t=f remote file path and handles a=d deletes', () {
      final parser = TerminalGraphicsParser();
      final pathB64 = base64Encode(utf8.encode('/tmp/omo-chart.png'));
      final res = parser.feed('\x1b_Ga=T,t=f,i=9;$pathB64\x1b\\');
      expect(res.images.length, 1);
      expect(res.images.first.remotePath, '/tmp/omo-chart.png');
      expect(res.images.first.label, 'omo-chart.png');

      final del = parser.feed('\x1b_Ga=d,d=i,i=9;\x1b\\');
      expect(del.deletes.length, 1);
      expect(del.deletes.first.imageId, 9);
    });

    test('decodes iTerm2 OSC 1337 inline image with BEL and ST terminators', () {
      final png = _sample2x2Png();
      final nameB64 = base64Encode(utf8.encode('plot.png'));
      final parser = TerminalGraphicsParser();

      final r1 = parser.feed('A\x1b]1337;File=name=$nameB64;inline=1;width=16:${base64Encode(png)}\x07B');
      expect(r1.cleanText, 'AB');
      expect(r1.images.length, 1);
      expect(r1.images.first.protocol, TerminalImageProtocol.iterm2);
      expect(r1.images.first.label, 'plot.png');
      expect(r1.images.first.cols, 16);
      expect(r1.images.first.bytes, png);
    });

    test('decodes Sixel DCS graphics into PNG with dimensions', () {
      final parser = TerminalGraphicsParser();
      final res = parser.feed('pre\x1bP0;1q#1;2;100;0;0!4~-!4~\x1b\\post');
      expect(res.cleanText, 'prepost');
      expect(res.images.length, 1);
      expect(res.images.first.protocol, TerminalImageProtocol.sixel);
      expect(res.images.first.pixelWidth, 4);
      expect(res.images.first.pixelHeight, 12);
      expect(readPngDimensions(res.images.first.bytes!), (4, 12));
    });
  });

  group('Terminal text selection helpers & widget parity', () {
    test('findWordBoundsOnLine selects contiguous tokens, paths, and Korean words', () {
      expect(findWordBoundsOnLine('hello /tmp/test.png world', 10), (6, 19));
      expect(findWordBoundsOnLine('터미널 선택 테스트', 5), (4, 6));
      expect(findWordBoundsOnLine('   abc   ', 0), (3, 6));
    });

    test('selectWordAtCell and selectAllTerminalText populate xterm TerminalController', () {
      final term = Terminal(maxLines: 100);
      final ctrl = TerminalController();
      term.write('first_token second_token\r\nthird_line');

      selectWordAtCell(term, ctrl, const CellOffset(15, 0));
      expect(ctrl.selection, isNotNull);
      expect(term.buffer.getText(ctrl.selection!).trim(), 'second_token');

      selectAllTerminalText(term, ctrl);
      expect(term.buffer.getText(ctrl.selection!), contains('first_token'));
      expect(term.buffer.getText(ctrl.selection!), contains('third_line'));
      ctrl.dispose();
    });

    testWidgets('NativeTerminalView renders inline Kitty image and native selection handles', (tester) async {
      SharedPreferences.setMockInitialValues({});
      final controller = HerdrAppController();
      await controller.init();
      controller.setViewMode(ChatViewMode.terminal);

      final pngB64 = base64Encode(_sample2x2Png());
      controller.rawScreen = 'alpha beta_word gamma\n\x1b_Ga=T,f=100,c=12,r=4;$pngB64\x1b\\\nbottom line';
      controller.turnsAddress = controller.activeAddress ?? '';

      await tester.pumpWidget(MaterialApp(
        home: Scaffold(body: NativeTerminalView(controller: controller)),
      ));
      await tester.pumpAndSettle();

      // Inline image badge & overlay should appear
      expect(find.byKey(const Key('terminal-images-badge')), findsOneWidget);
      expect(find.text('1'), findsWidgets);

      // Tap selection mode toggle -> drag to select -> handles + action bar appear
      await tester.tap(find.byKey(const Key('terminal-select-mode-toggle')));
      await tester.pump();

      final surface = find.byKey(const Key('native-terminal-screen'));
      final topLeft = tester.getTopLeft(surface);
      await tester.dragFrom(topLeft + const Offset(12, 11), const Offset(130, 0));
      await tester.pumpAndSettle();

      expect(find.byKey(const Key('terminal-sel-handle-start')), findsOneWidget);
      expect(find.byKey(const Key('terminal-sel-handle-end')), findsOneWidget);
      expect(find.byKey(const Key('terminal-selection-action-bar')), findsOneWidget);
      // Drag end handle right/down to expand range
      await tester.drag(find.byKey(const Key('terminal-sel-handle-end')), const Offset(40, 20));
      await tester.pumpAndSettle();
      expect(find.byKey(const Key('terminal-sel-copy')), findsOneWidget);

      // Tap Clear to dismiss selection cleanly
      await tester.tap(find.byKey(const Key('terminal-sel-clear')));
      await tester.pumpAndSettle();
      expect(find.byKey(const Key('terminal-selection-action-bar')), findsNothing);
      await tester.pumpWidget(const SizedBox.shrink());
      controller.dispose();
    });
  });
}
