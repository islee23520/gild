import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import '../markdown_parser.dart';
import '../theme.dart';

export '../markdown_parser.dart';

final _inlineTokenRe = RegExp(r'(`[^`]+`|\*\*[^*]+\*\*|\[[^\]]+\]\([^)]+\))');

List<InlineSpan> _buildInlineSpans(String text, TextStyle base, HerdrPalette p) {
  final spans = <InlineSpan>[];
  var start = 0;
  for (final m in _inlineTokenRe.allMatches(text)) {
    if (m.start > start) spans.add(TextSpan(text: text.substring(start, m.start), style: base));
    final tok = m.group(0)!;
    if (tok.startsWith('`')) {
      spans.add(TextSpan(
        text: tok.substring(1, tok.length - 1),
        style: base.copyWith(fontFamily: 'monospace', color: p.purple, backgroundColor: p.chrome.withValues(alpha: 0.7)),
      ));
    } else if (tok.startsWith('**')) {
      spans.add(TextSpan(text: tok.substring(2, tok.length - 2), style: base.copyWith(fontWeight: FontWeight.w700)));
    } else {
      final idx = tok.indexOf('](');
      spans.add(TextSpan(text: idx > 1 ? tok.substring(1, idx) : tok, style: base.copyWith(color: p.accent, decoration: TextDecoration.underline)));
    }
    start = m.end;
  }
  if (start < text.length) spans.add(TextSpan(text: text.substring(start), style: base));
  return spans;
}

class MarkdownBlockView extends StatelessWidget {
  const MarkdownBlockView({super.key, required this.text});
  final String text;

  @override
  Widget build(BuildContext context) {
    final p = HerdrPalette.of(context);
    final blocks = parseMarkdownBlocks(text);
    final baseStyle = TextStyle(color: p.fg, fontSize: 14, height: 1.45);
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        for (final b in blocks)
          switch (b) {
            MdHeading(:final level, :final text) => Padding(
                padding: const EdgeInsets.only(top: 6, bottom: 4),
                child: Text(text, style: baseStyle.copyWith(fontSize: level == 1 ? 18 : (level == 2 ? 16 : 14.5), fontWeight: FontWeight.w700)),
              ),
            MdCode(:final lang, :final code) => Container(
                width: double.infinity,
                margin: const EdgeInsets.symmetric(vertical: 4),
                decoration: BoxDecoration(color: p.chrome, borderRadius: BorderRadius.circular(8), border: Border.all(color: p.border)),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Container(
                      padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 4),
                      decoration: BoxDecoration(border: Border(bottom: BorderSide(color: p.border.withValues(alpha: 0.6)))),
                      child: Row(
                        children: [
                          Text(lang.isEmpty ? 'code' : lang, style: TextStyle(color: p.muted, fontSize: 11, fontFamily: 'monospace')),
                          const Spacer(),
                          InkWell(
                            onTap: () {
                              Clipboard.setData(ClipboardData(text: code));
                              HapticFeedback.selectionClick();
                              ScaffoldMessenger.of(context).showSnackBar(const SnackBar(content: Text('코드가 복사되었습니다'), duration: Duration(seconds: 1)));
                            },
                            child: Text('복사', style: TextStyle(color: p.accent, fontSize: 11, fontWeight: FontWeight.w600)),
                          ),
                        ],
                      ),
                    ),
                    SingleChildScrollView(
                      scrollDirection: Axis.horizontal,
                      padding: const EdgeInsets.all(10),
                      child: SelectableText(code, style: TextStyle(color: p.fg, fontSize: 12.5, fontFamily: 'monospace', height: 1.4)),
                    ),
                  ],
                ),
              ),
            MdTable(:final headers, :final rows) => headers.isEmpty
                ? const SizedBox.shrink()
                : Container(
                margin: const EdgeInsets.symmetric(vertical: 6),
                decoration: BoxDecoration(border: Border.all(color: p.border), borderRadius: BorderRadius.circular(8)),
                child: SingleChildScrollView(
                  scrollDirection: Axis.horizontal,
                  child: DataTable(
                    headingRowHeight: 34,
                    dataRowMinHeight: 32,
                    dataRowMaxHeight: 48,
                    columnSpacing: 16,
                    columns: [for (final h in headers) DataColumn(label: Text(h, style: TextStyle(color: p.fg, fontWeight: FontWeight.w700, fontSize: 12.5)))],
                    rows: [
                      for (final r in rows)
                        DataRow(cells: [for (var ci = 0; ci < headers.length; ci += 1) DataCell(Text(ci < r.length ? r[ci] : '', style: TextStyle(color: p.fg, fontSize: 12.5)))]),
                    ],
                  ),
                ),
              ),
            MdQuote(:final text) => Container(
                margin: const EdgeInsets.symmetric(vertical: 4),
                padding: const EdgeInsets.only(left: 10, top: 4, bottom: 4),
                decoration: BoxDecoration(border: Border(left: BorderSide(color: p.accent, width: 3))),
                child: Text(text, style: baseStyle.copyWith(color: p.muted)),
              ),
            MdList(:final items) => Padding(
                padding: const EdgeInsets.symmetric(vertical: 3),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    for (final item in items)
                      Padding(
                        padding: const EdgeInsets.symmetric(vertical: 2),
                        child: Row(
                          crossAxisAlignment: CrossAxisAlignment.start,
                          children: [
                            Text('• ', style: baseStyle.copyWith(color: p.accent, fontWeight: FontWeight.w700)),
                            Expanded(child: SelectableText.rich(TextSpan(children: _buildInlineSpans(item, baseStyle, p)))),
                          ],
                        ),
                      ),
                  ],
                ),
              ),
            MdParagraph(:final text) => Padding(
                padding: const EdgeInsets.symmetric(vertical: 2),
                child: SelectableText.rich(TextSpan(children: _buildInlineSpans(text, baseStyle, p))),
              ),
          },
      ],
    );
  }
}
