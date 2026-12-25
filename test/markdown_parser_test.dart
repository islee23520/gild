import 'package:flutter/material.dart';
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
}
