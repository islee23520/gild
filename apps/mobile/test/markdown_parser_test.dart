import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:herdr_chat_mobile/src/theme.dart';
import 'package:herdr_chat_mobile/src/widgets/markdown_view.dart';

void main() {
  test('parseMarkdownBlocks terminates on hashtag lines, bare #, and >4 hashes without ANR infinite loop', () {
    const cases = <String>[
      '#channel-name 채팅에 텍스트가 남는 버그 확인해줘',
      '#',
      '##   ',
      '##### Level 5 Heading',
      '###### Level 6 Heading',
      '####### Seven Hashes Not Heading',
      '앞 문단\n#workspace-tag 중간 해시태그\n뒷 문단',
      '\u3000- ideographic space bullet\n\u00a0* nbsp bullet',
    ];

    for (final sample in cases) {
      final blocks = parseMarkdownBlocks(sample);
      expect(blocks, isNotEmpty, reason: 'Failed on: $sample');
    }

    final hashtag = parseMarkdownBlocks('#channel-name 채팅 확인');
    expect(hashtag.length, 1);
    expect(hashtag.first, isA<MdParagraph>());
    expect((hashtag.first as MdParagraph).text, '#channel-name 채팅 확인');

    final h5 = parseMarkdownBlocks('##### Level 5 Heading');
    expect(h5.length, 1);
    expect(h5.first, isA<MdHeading>());
    expect((h5.first as MdHeading).level, 5);
  });

  test('parseMarkdownBlocks bounds very large messages without hanging', () {
    final huge = List.generate(400, (i) => 'Line $i: #tag-$i sample text').join('\n\n');
    final blocks = parseMarkdownBlocks(huge);
    expect(blocks, isNotEmpty);
    expect(blocks.length, lessThanOrEqualTo(161));
  });

  test('parseMarkdownBlocks truncates safely across UTF-16 surrogate boundaries', () {
    // 31999 BMP chars + 2-unit emoji straddling the 32000-char limit.
    final payload = '${'a' * 31999}🚀${'b' * 200}';
    final blocks = parseMarkdownBlocks(payload);
    expect(blocks, isNotEmpty);
    final combined = blocks.whereType<MdParagraph>().map((p) => p.text).join('\n');
    expect(combined, contains('긴 메시지 축약됨'));
    for (var i = 0; i < combined.length; i += 1) {
      final cu = combined.codeUnitAt(i);
      if (cu >= 0xD800 && cu <= 0xDBFF) {
        expect(i + 1 < combined.length, isTrue);
        final next = combined.codeUnitAt(i + 1);
        expect(next >= 0xDC00 && next <= 0xDFFF, isTrue);
      }
    }
  });

  test('parseMarkdownBlocks parses GFM tables with inline code pipes, escaped pipes, single-dash dividers, alignments, and ragged rows', () {
    const sample = '''
| Metric | Expression | Status | Score |
| :--- | :---: | - | ---: |
| Pipe code | `a | b` | OK | 99 |
| Escaped | c \\| d | **Bold** | 42 | extra-col |
| Short | only-two |
''';
    final blocks = parseMarkdownBlocks(sample);
    expect(blocks.length, 1);
    expect(blocks.first, isA<MdTable>());

    final table = blocks.first as MdTable;
    expect(table.headers, ['Metric', 'Expression', 'Status', 'Score']);
    expect(table.alignments, [
      TextAlign.left,
      TextAlign.center,
      TextAlign.left,
      TextAlign.right,
    ]);
    expect(table.rows.length, 3);
    expect(table.rows[0], ['Pipe code', '`a | b`', 'OK', '99']);
    expect(table.rows[1], ['Escaped', 'c | d', '**Bold**', '42']);
    expect(table.rows[2], ['Short', 'only-two', '', '']);
    expect(table.rawMarkdown, contains('| :--- |'.replaceFirst(':---', '---')));
    expect(table.rawMarkdown, contains(':---:'));
    expect(table.rawMarkdown, contains('---:'));
    expect(table.rawMarkdown, contains('`a | b`'));
    expect(table.rawMarkdown, contains(r'c \| d'));

    const singleCol = '| Key |\n|-|\n| val |';
    final singleBlocks = parseMarkdownBlocks(singleCol);
    expect(singleBlocks.length, 1);
    final singleTable = singleBlocks.first as MdTable;
    expect(singleTable.headers, ['Key']);
    expect(singleTable.rows, [
      ['val'],
    ]);
  });

  test('parseMarkdownBlocks converts Unicode box-drawing tables into MdTable and keeps box diagrams as MdStructure', () {
    const boxTable = '''
┌────────┬─────────┬───────┐
│ Module │ Status  │ Notes │
├────────┼─────────┼───────┤
│ core   │ passing │ fast  │
│ mobile │ ready   │ clean │
└────────┴─────────┴───────┘
''';
    final tableBlocks = parseMarkdownBlocks(boxTable);
    expect(tableBlocks.length, 1);
    expect(tableBlocks.first, isA<MdTable>());
    final table = tableBlocks.first as MdTable;
    expect(table.headers, ['Module', 'Status', 'Notes']);
    expect(table.rows, [
      ['core', 'passing', 'fast'],
      ['mobile', 'ready', 'clean'],
    ]);
    expect(table.rawMarkdown, contains('| Module | Status | Notes |'));

    const diagram = '''
┌────────┐     ┌────────┐
│ Client │ --> │ Relay  │
└────────┘     └────────┘
''';
    final diagramBlocks = parseMarkdownBlocks(diagram);
    expect(diagramBlocks.length, 1);
    expect(diagramBlocks.first, isA<MdStructure>());
    expect((diagramBlocks.first as MdStructure).kind, 'diagram');

    const tree = '''
├── lib/
│   ├── main.dart
│   └── src/
└── test/
    └── markdown_parser_test.dart
''';
    final treeBlocks = parseMarkdownBlocks(tree);
    expect(treeBlocks.length, 1);
    expect(treeBlocks.first, isA<MdStructure>());
    final structure = treeBlocks.first as MdStructure;
    expect(structure.kind, 'tree');
    expect(structure.text, contains('├── lib/'));
    expect(structure.text, contains('└── test/'));
  });

  test('parseMarkdownBlocks handles 4-backtick and tilde fences without premature close', () {
    const sample = '''
````markdown
Outer fence
```dart
final x = 1;
```
Still outer
````

~~~python
def greet():
    return "```not-close```"
~~~
''';
    final blocks = parseMarkdownBlocks(sample);
    expect(blocks.length, 2);
    expect(blocks[0], isA<MdCode>());
    final first = blocks[0] as MdCode;
    expect(first.lang, 'markdown');
    expect(first.code, contains('```dart'));
    expect(first.code, contains('Still outer'));

    expect(blocks[1], isA<MdCode>());
    final second = blocks[1] as MdCode;
    expect(second.lang, 'python');
    expect(second.code, contains('def greet():'));
  });

  test('parseMarkdownBlocks parses nested ordered/unordered/task lists, horizontal rules, and GitHub callouts', () {
    const sample = '''
1. First ordered
   - Nested bullet
     - [x] Completed task
     - [X] Uppercase done
     - [ ] Pending task
2. Second ordered

---

***

___

> [!WARNING]
> Do not **skip** verification steps.
> Check `logs` first.

> Regular *quoted* line
''';
    final blocks = parseMarkdownBlocks(sample);
    expect(blocks[0], isA<MdList>());
    final list = blocks[0] as MdList;
    expect(list.entries.length, 6);
    expect(list.items.length, 6);

    expect(list.entries[0].ordered, isTrue);
    expect(list.entries[0].ordinal, 1);
    expect(list.entries[0].indent, 0);
    expect(list.entries[0].checked, isNull);

    expect(list.entries[1].ordered, isFalse);
    expect(list.entries[1].indent, 1);

    expect(list.entries[2].indent, 2);
    expect(list.entries[2].checked, isTrue);
    expect(list.entries[2].text, 'Completed task');

    expect(list.entries[3].checked, isTrue);
    expect(list.entries[3].text, 'Uppercase done');

    expect(list.entries[4].checked, isFalse);
    expect(list.entries[4].text, 'Pending task');

    expect(list.entries[5].ordered, isTrue);
    expect(list.entries[5].ordinal, 2);
    expect(list.entries[5].indent, 0);

    expect(blocks[1], isA<MdHorizontalRule>());
    expect(blocks[2], isA<MdHorizontalRule>());
    expect(blocks[3], isA<MdHorizontalRule>());

    expect(blocks[4], isA<MdCallout>());
    final callout = blocks[4] as MdCallout;
    expect(callout.kind, 'WARNING');
    expect(callout.body, contains('Do not **skip** verification steps.'));
    expect(callout.body, contains('Check `logs` first.'));

    expect(blocks[5], isA<MdQuote>());
    expect((blocks[5] as MdQuote).text, 'Regular *quoted* line');
  });

  testWidgets('MarkdownBlockView renders hashtag lines, h5/h6, and malformed tables cleanly', (tester) async {
    await tester.pumpWidget(
      MaterialApp(
        theme: buildHerdrTheme(Brightness.dark),
        home: const Scaffold(
          body: SingleChildScrollView(
            child: MarkdownBlockView(
              text: '#workspace-name 안녕하세요\n\n##### 세부 항목\n\n| A | B |\n| --- | --- |\n| 1 | 2 |',
            ),
          ),
        ),
      ),
    );
    await tester.pumpAndSettle();

    expect(find.textContaining('#workspace-name 안녕하세요'), findsOneWidget);
    expect(find.text('세부 항목'), findsOneWidget);
  });

  for (final viewport in <(String, Size)>[
    ('phone 390x844', const Size(390, 844)),
    ('iPad 1024x768', const Size(1024, 768)),
  ]) {
    testWidgets(
      'MarkdownBlockView renders rich tables (>48px wrapped rows), links, copy actions, trees, lists, callouts on ${viewport.$1} with zero overflow',
      (tester) async {
        String? copiedClipboard;
        TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
            .setMockMethodCallHandler(SystemChannels.platform, (call) async {
          if (call.method == 'Clipboard.setData') {
            final args = call.arguments as Map<dynamic, dynamic>;
            copiedClipboard = args['text'] as String?;
          }
          return null;
        });

        addTearDown(() {
          TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
              .setMockMethodCallHandler(SystemChannels.platform, null);
          tester.view.resetPhysicalSize();
          tester.view.resetDevicePixelRatio();
        });

        tester.view.physicalSize = viewport.$2;
        tester.view.devicePixelRatio = 1.0;

        const richMarkdown = '''
## Heading with **bold** and `code`

> Quote with *italic*, ~~old~~, and [guide](https://example.com/guide)

| Column A | Column B | Column C | Column D |
| :--- | :---: | :---: | ---: |
| Line 1<br>Line 2<br>Line 3<br>Line 4<br>Line 5 wrapped extra long content to ensure height exceeds 48px | `a | b` | c \\| d | [docs](https://example.com) |
| **Strong** | *Em* | ~~Strike~~ | 100 |

┌──────┬───────┐
│ Host │ State │
├──────┼───────┤
│ node │ ready │
└──────┴───────┘

├── lib/
│   └── src/
└── test/

````markdown
```dart
final y = 2;
```
````

~~~sh
echo ok
~~~

1. Top ordered
   - Nested item
     - [x] Done task
     - [ ] Open task

---

> [!WARNING]
> Verify **all** checks before release.
''';

        await tester.pumpWidget(
          MaterialApp(
            theme: buildHerdrTheme(Brightness.dark),
            home: const Scaffold(
              body: SingleChildScrollView(
                padding: EdgeInsets.all(12),
                child: MarkdownBlockView(text: richMarkdown),
              ),
            ),
          ),
        );
        await tester.pumpAndSettle();

        expect(tester.takeException(), isNull);

        // Auto-height Table (replaced DataTable) with wrapped 5-line cell > 48px.
        expect(find.byType(DataTable), findsNothing);
        expect(find.byType(Table), findsNWidgets(2));
        expect(find.text('4열 · 2행'), findsOneWidget);
        expect(find.text('2열 · 1행'), findsOneWidget);

        final firstTableRect = tester.getRect(find.byType(Table).first);
        // Header + 5-line wrapped row + second row must comfortably exceed 120px total.
        expect(firstTableRect.height, greaterThan(120.0));
        final multilineCellFinder = find.textContaining('Line 1\nLine 2\nLine 3\nLine 4\nLine 5');
        expect(multilineCellFinder, findsOneWidget);
        expect(tester.getSize(multilineCellFinder).height, greaterThan(48.0));

        // Inline spans in heading & quote should not expose raw markdown delimiters.
        expect(find.textContaining('**bold**'), findsNothing);
        expect(find.textContaining('~~old~~'), findsNothing);

        // Structural tree card, checklist icons, horizontal rule Divider, and WARNING callout.
        expect(find.text('트리'), findsOneWidget);
        expect(find.byIcon(Icons.check_box), findsOneWidget);
        expect(find.byIcon(Icons.check_box_outline_blank), findsOneWidget);
        expect(find.byType(Divider), findsOneWidget);
        expect(find.text('WARNING'), findsOneWidget);
        expect(find.byIcon(Icons.warning_amber_rounded), findsOneWidget);

        // Tap-to-copy link in table cell copies URL and shows SnackBar.
        final docsLink = find.text('docs');
        expect(docsLink, findsOneWidget);
        await tester.ensureVisible(docsLink);
        await tester.pumpAndSettle();
        await tester.tap(docsLink);
        await tester.pump();
        expect(copiedClipboard, 'https://example.com');
        expect(find.text('링크가 복사되었습니다'), findsOneWidget);

        // Tap table copy button copies clean GFM rawMarkdown.
        final tableCaptionRow = find.ancestor(
          of: find.text('4열 · 2행'),
          matching: find.byType(Row),
        );
        final tableCopyBtn = find.descendant(
          of: tableCaptionRow,
          matching: find.text('복사'),
        );
        await tester.ensureVisible(tableCopyBtn);
        await tester.pumpAndSettle();
        await tester.tap(tableCopyBtn);
        await tester.pump();
        expect(copiedClipboard, contains('| Column A | Column B | Column C | Column D |'));
        expect(copiedClipboard, contains('`a | b`'));
        expect(copiedClipboard, contains(r'c \| d'));
        expect(find.text('표가 복사되었습니다'), findsOneWidget);

        expect(tester.takeException(), isNull);
      },
    );
  }

  testWidgets(
    'MarkdownBlockView mounts SelectionArea and keeps tap-to-copy links working',
    (tester) async {
      String? copiedClipboard;
      TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
          .setMockMethodCallHandler(SystemChannels.platform, (call) async {
        if (call.method == 'Clipboard.setData') {
          final args = call.arguments as Map<dynamic, dynamic>;
          copiedClipboard = args['text'] as String?;
        }
        return null;
      });
      addTearDown(() {
        TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
            .setMockMethodCallHandler(SystemChannels.platform, null);
      });

      const sample = '''
### Selection Check

Paragraph text with [release guide](https://example.com/release-guide) inside.

> Quoted line for drag selection

- First item
- Second item

| Area | Result |
| --- | ---: |
| core | PASS |
''';

      await tester.pumpWidget(
        MaterialApp(
          theme: buildHerdrTheme(Brightness.dark),
          home: const Scaffold(
            body: SingleChildScrollView(
              padding: EdgeInsets.all(12),
              child: MarkdownBlockView(text: sample),
            ),
          ),
        ),
      );
      await tester.pumpAndSettle();

      expect(
        find.descendant(
          of: find.byType(MarkdownBlockView),
          matching: find.byType(SelectionArea),
        ),
        findsOneWidget,
      );
      expect(find.byType(SelectableText), findsNothing);

      final link = find.text('release guide');
      expect(link, findsOneWidget);
      await tester.tap(link);
      await tester.pump();

      expect(copiedClipboard, 'https://example.com/release-guide');
      expect(find.text('링크가 복사되었습니다'), findsOneWidget);
      expect(tester.takeException(), isNull);
    },
  );

  for (final viewport in <(String, Size)>[
    ('phone 390x844', const Size(390, 844)),
    ('iPad 1024x768', const Size(1024, 768)),
  ]) {
    testWidgets(
      '4-column borderless table expands into fullscreen InteractiveViewer and closes cleanly on ${viewport.$1}',
      (tester) async {
        String? copiedClipboard;
        TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
            .setMockMethodCallHandler(SystemChannels.platform, (call) async {
          if (call.method == 'Clipboard.setData') {
            final args = call.arguments as Map<dynamic, dynamic>;
            copiedClipboard = args['text'] as String?;
          }
          return null;
        });

        addTearDown(() {
          TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
              .setMockMethodCallHandler(SystemChannels.platform, null);
          tester.view.resetPhysicalSize();
          tester.view.resetDevicePixelRatio();
        });

        tester.view.physicalSize = viewport.$2;
        tester.view.devicePixelRatio = 1.0;

        const wideTable = '''
| Module | Verification Description | Latency | Status |
| :--- | :--- | ---: | ---: |
| core/e2ee | 3-DH session ratchet and replay protection check | 1.4ms | PASS |
| apps/mobile | Borderless hairline table wrapping and zoom viewer | 2.1ms | OK |
| scripts/mirror | Neutrality hygiene gate before public mirror push | 0.8ms | WARN |
''';

        await tester.pumpWidget(
          MaterialApp(
            theme: buildHerdrTheme(Brightness.dark),
            home: const Scaffold(
              body: SingleChildScrollView(
                padding: EdgeInsets.all(12),
                child: MarkdownBlockView(text: wideTable),
              ),
            ),
          ),
        );
        await tester.pumpAndSettle();
        expect(tester.takeException(), isNull);

        expect(find.text('4열 · 3행'), findsOneWidget);
        if (viewport.$2.width <= 400) {
          expect(find.byKey(const ValueKey('md-table-scroll-fade')), findsOneWidget);
        }

        final captionRow = find.ancestor(
          of: find.text('4열 · 3행'),
          matching: find.byType(Row),
        );
        final expandBtn = find.descendant(
          of: captionRow,
          matching: find.text('확대'),
        );
        expect(expandBtn, findsOneWidget);

        await tester.tap(expandBtn);
        await tester.pumpAndSettle();

        final viewerFinder = find.byKey(const ValueKey('md-viewer-interactive'));
        expect(viewerFinder, findsOneWidget);
        final viewer = tester.widget<InteractiveViewer>(viewerFinder);
        expect(viewer.minScale, 0.7);
        expect(viewer.maxScale, 3.5);
        expect(tester.takeException(), isNull);

        await tester.tap(find.byKey(const ValueKey('md-viewer-copy-btn')));
        await tester.pump();
        expect(copiedClipboard, contains('| Module | Verification Description | Latency | Status |'));
        expect(find.text('표가 복사되었습니다'), findsOneWidget);

        await tester.tap(find.byKey(const ValueKey('md-viewer-close-btn')));
        await tester.pumpAndSettle();
        expect(find.byType(InteractiveViewer), findsNothing);
        expect(tester.takeException(), isNull);
      },
    );
  }

  testWidgets(
    'Status cells (PASS/FAIL/WARN/OK) and MdStructure tree render cleanly with copy and fullscreen expand controls',
    (tester) async {
      String? copiedClipboard;
      TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
          .setMockMethodCallHandler(SystemChannels.platform, (call) async {
        if (call.method == 'Clipboard.setData') {
          final args = call.arguments as Map<dynamic, dynamic>;
          copiedClipboard = args['text'] as String?;
        }
        return null;
      });

      addTearDown(() {
        TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
            .setMockMethodCallHandler(SystemChannels.platform, null);
        tester.view.resetPhysicalSize();
        tester.view.resetDevicePixelRatio();
      });

      tester.view.physicalSize = const Size(390, 844);
      tester.view.devicePixelRatio = 1.0;

      const sample = '''
| Check | Verdict |
| :--- | ---: |
| crypto | PASS |
| parser | FAIL |
| quota | WARN |
| sync | OK |

├── apps/mobile/lib/src/widgets/
│   ├── markdown_view.dart (borderless hairline tables + SelectionArea)
│   └── markdown_table_viewer.dart (interactive fullscreen zoom modal)
└── apps/mobile/test/
    └── markdown_parser_test.dart
''';

      await tester.pumpWidget(
        MaterialApp(
          theme: buildHerdrTheme(Brightness.dark),
          home: const Scaffold(
            body: SingleChildScrollView(
              padding: EdgeInsets.all(12),
              child: MarkdownBlockView(text: sample),
            ),
          ),
        ),
      );
      await tester.pumpAndSettle();
      expect(tester.takeException(), isNull);

      for (final token in ['PASS', 'FAIL', 'WARN', 'OK']) {
        expect(find.text(token), findsOneWidget);
        final dotFinder = find.byKey(ValueKey('md-status-dot-$token'));
        expect(dotFinder, findsOneWidget);
        expect(tester.getSize(dotFinder), const Size(6, 6));
      }

      // Tree structure renders with fade hint, copy, and fullscreen expand controls.
      expect(find.text('트리'), findsOneWidget);
      expect(find.byKey(const ValueKey('md-structure-scroll-fade')), findsOneWidget);

      final treeHeaderRow = find.ancestor(
        of: find.text('트리'),
        matching: find.byType(Row),
      );
      final treeCopyBtn = find.descendant(
        of: treeHeaderRow,
        matching: find.text('복사'),
      );
      final treeExpandBtn = find.descendant(
        of: treeHeaderRow,
        matching: find.text('확대'),
      );
      expect(treeCopyBtn, findsOneWidget);
      expect(treeExpandBtn, findsOneWidget);

      await tester.ensureVisible(treeCopyBtn);
      await tester.pumpAndSettle();
      await tester.tap(treeCopyBtn);
      await tester.pump();
      expect(copiedClipboard, contains('markdown_table_viewer.dart'));
      expect(find.text('구조가 복사되었습니다'), findsOneWidget);

      await tester.tap(treeExpandBtn);
      await tester.pumpAndSettle();
      expect(find.byType(InteractiveViewer), findsOneWidget);
      expect(find.text('트리 보기'), findsOneWidget);
      expect(tester.takeException(), isNull);

      await tester.tap(find.byKey(const ValueKey('md-viewer-close-btn')));
      await tester.pumpAndSettle();
      expect(find.byType(InteractiveViewer), findsNothing);
      expect(tester.takeException(), isNull);
    },
  );
}
