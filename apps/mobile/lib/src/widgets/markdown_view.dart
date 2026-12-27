import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import '../markdown_parser.dart';
import '../theme.dart';

export '../markdown_parser.dart';

final _brTagRe = RegExp(r'<br\s*/?>', caseSensitive: false);
final _inlineTokenRe = RegExp(
  r'(`[^`\n]+`|\*\*[^*\n]+\*\*|~~[^~\n]+~~|\[[^\]]+\]\([^)\s]+\)|\*(?!\s)(?:[^\s*]|[^*\n]*[^\s*])\*)',
);

void _copyWithSnackBar(BuildContext context, String data, String message) {
  Clipboard.setData(ClipboardData(text: data));
  HapticFeedback.selectionClick();
  final messenger = ScaffoldMessenger.maybeOf(context);
  if (messenger != null) {
    messenger.removeCurrentSnackBar();
    messenger.showSnackBar(
      SnackBar(content: Text(message), duration: const Duration(seconds: 1)),
    );
  }
}

List<InlineSpan> _buildInlineSpans(
  BuildContext context,
  String text,
  TextStyle base,
  HerdrPalette p,
) {
  final normalized = text.replaceAll(_brTagRe, '\n');
  final spans = <InlineSpan>[];
  var start = 0;
  for (final m in _inlineTokenRe.allMatches(normalized)) {
    if (m.start > start) {
      spans.add(TextSpan(text: normalized.substring(start, m.start), style: base));
    }
    final tok = m.group(0)!;
    if (tok.startsWith('`')) {
      spans.add(
        TextSpan(
          text: tok.substring(1, tok.length - 1),
          style: base.copyWith(
            fontFamily: 'monospace',
            color: p.purple,
            backgroundColor: p.chrome.withValues(alpha: 0.7),
          ),
        ),
      );
    } else if (tok.startsWith('**')) {
      spans.add(
        TextSpan(
          text: tok.substring(2, tok.length - 2),
          style: base.copyWith(fontWeight: FontWeight.w700),
        ),
      );
    } else if (tok.startsWith('~~')) {
      spans.add(
        TextSpan(
          text: tok.substring(2, tok.length - 2),
          style: base.copyWith(
            color: p.muted,
            decoration: TextDecoration.lineThrough,
            decorationColor: p.muted,
          ),
        ),
      );
    } else if (tok.startsWith('*')) {
      spans.add(
        TextSpan(
          text: tok.substring(1, tok.length - 1),
          style: base.copyWith(fontStyle: FontStyle.italic),
        ),
      );
    } else {
      final idx = tok.indexOf('](');
      final label = idx > 1 ? tok.substring(1, idx) : tok;
      final url = idx > 1 ? tok.substring(idx + 2, tok.length - 1) : '';
      spans.add(
        WidgetSpan(
          alignment: PlaceholderAlignment.baseline,
          baseline: TextBaseline.alphabetic,
          child: GestureDetector(
            behavior: HitTestBehavior.opaque,
            onTap: url.isEmpty
                ? null
                : () => _copyWithSnackBar(context, url, '링크가 복사되었습니다'),
            child: Text(
              label,
              style: base.copyWith(
                color: p.accent,
                decoration: TextDecoration.underline,
                decorationColor: p.accent,
              ),
            ),
          ),
        ),
      );
    }
    start = m.end;
  }
  if (start < normalized.length) {
    spans.add(TextSpan(text: normalized.substring(start), style: base));
  }
  return spans;
}

String _fallbackTableMarkdown(
  List<String> headers,
  List<TextAlign> alignments,
  List<List<String>> rows,
) {
  final out = <String>[
    '| ${headers.join(' | ')} |',
    '| ${List.generate(headers.length, (i) {
      final a = i < alignments.length ? alignments[i] : TextAlign.left;
      return switch (a) {
        TextAlign.center => ':---:',
        TextAlign.right => '---:',
        _ => '---',
      };
    }).join(' | ')} |',
  ];
  for (final r in rows) {
    final padded = List.generate(headers.length, (i) => i < r.length ? r[i] : '');
    out.add('| ${padded.join(' | ')} |');
  }
  return out.join('\n');
}

({Color color, IconData icon}) _calloutStyle(String kind, HerdrPalette p) {
  return switch (kind.toUpperCase()) {
    'TIP' => (color: p.green, icon: Icons.lightbulb_outline),
    'IMPORTANT' => (color: p.purple, icon: Icons.priority_high_rounded),
    'WARNING' => (color: p.yellow, icon: Icons.warning_amber_rounded),
    'CAUTION' => (color: p.red, icon: Icons.error_outline),
    _ => (color: p.accent, icon: Icons.info_outline),
  };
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
            MdHeading(:final level, :final text) => _buildHeading(context, level, text, baseStyle, p),
            MdCode(:final lang, :final code) => _buildCodeBlock(context, lang, code, p),
            MdStructure(:final text, :final kind) => _buildStructureBlock(context, text, kind, p),
            MdTable(:final headers, :final rows, :final alignments, :final rawMarkdown) =>
              _buildTableBlock(context, headers, rows, alignments, rawMarkdown, p),
            MdQuote(:final text) => _buildQuoteBlock(context, text, baseStyle, p),
            MdHorizontalRule() => Padding(
                padding: const EdgeInsets.symmetric(vertical: 8),
                child: Divider(height: 1, thickness: 1, color: p.border),
              ),
            MdCallout(:final kind, :final body) => _buildCalloutBlock(context, kind, body, baseStyle, p),
            MdList(:final entries) => _buildListBlock(context, entries, baseStyle, p),
            MdParagraph(:final text) => Padding(
                padding: const EdgeInsets.symmetric(vertical: 2),
                child: Text.rich(
                  TextSpan(children: _buildInlineSpans(context, text, baseStyle, p)),
                ),
              ),
          },
      ],
    );
  }

  Widget _buildHeading(
    BuildContext context,
    int level,
    String text,
    TextStyle baseStyle,
    HerdrPalette p,
  ) {
    final fontSize = switch (level) {
      1 => 18.0,
      2 => 16.5,
      3 => 15.0,
      4 => 14.5,
      _ => 14.0,
    };
    final headingStyle = baseStyle.copyWith(
      fontSize: fontSize,
      fontWeight: FontWeight.w700,
      color: level >= 6 ? p.muted : p.fg,
    );
    return Padding(
      padding: const EdgeInsets.only(top: 6, bottom: 4),
      child: Text.rich(
        TextSpan(children: _buildInlineSpans(context, text, headingStyle, p)),
      ),
    );
  }

  Widget _buildCodeBlock(BuildContext context, String lang, String code, HerdrPalette p) {
    return Container(
      width: double.infinity,
      margin: const EdgeInsets.symmetric(vertical: 4),
      decoration: BoxDecoration(
        color: p.chrome,
        borderRadius: BorderRadius.circular(8),
        border: Border.all(color: p.border),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Container(
            padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 4),
            decoration: BoxDecoration(
              border: Border(bottom: BorderSide(color: p.border.withValues(alpha: 0.6))),
            ),
            child: Row(
              children: [
                Text(
                  lang.isEmpty ? 'code' : lang,
                  style: TextStyle(color: p.muted, fontSize: 11, fontFamily: 'monospace'),
                ),
                const Spacer(),
                InkWell(
                  onTap: () => _copyWithSnackBar(context, code, '코드가 복사되었습니다'),
                  child: Text(
                    '복사',
                    style: TextStyle(color: p.accent, fontSize: 11, fontWeight: FontWeight.w600),
                  ),
                ),
              ],
            ),
          ),
          SingleChildScrollView(
            scrollDirection: Axis.horizontal,
            padding: const EdgeInsets.all(10),
            child: SelectableText(
              code,
              style: TextStyle(color: p.fg, fontSize: 12.5, fontFamily: 'monospace', height: 1.4),
            ),
          ),
        ],
      ),
    );
  }

  Widget _buildStructureBlock(BuildContext context, String text, String kind, HerdrPalette p) {
    final isTree = kind == 'tree';
    final label = isTree ? '트리' : '구조';
    final icon = isTree ? Icons.account_tree_outlined : Icons.schema_outlined;
    return Container(
      width: double.infinity,
      margin: const EdgeInsets.symmetric(vertical: 5),
      decoration: BoxDecoration(
        color: p.chrome,
        borderRadius: BorderRadius.circular(8),
        border: Border.all(color: p.border),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Container(
            padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 4),
            decoration: BoxDecoration(
              color: p.raised.withValues(alpha: 0.65),
              border: Border(bottom: BorderSide(color: p.border.withValues(alpha: 0.7))),
            ),
            child: Row(
              children: [
                Icon(icon, size: 13, color: p.muted),
                const SizedBox(width: 5),
                Text(
                  label,
                  style: TextStyle(color: p.muted, fontSize: 11, fontWeight: FontWeight.w600),
                ),
                const Spacer(),
                InkWell(
                  onTap: () => _copyWithSnackBar(context, text, '구조가 복사되었습니다'),
                  child: Text(
                    '복사',
                    style: TextStyle(color: p.accent, fontSize: 11, fontWeight: FontWeight.w600),
                  ),
                ),
              ],
            ),
          ),
          SingleChildScrollView(
            scrollDirection: Axis.horizontal,
            padding: const EdgeInsets.all(10),
            child: SelectableText(
              text,
              style: TextStyle(color: p.fg, fontSize: 12, fontFamily: 'monospace', height: 1.35),
            ),
          ),
        ],
      ),
    );
  }

  Widget _buildTableBlock(
    BuildContext context,
    List<String> headers,
    List<List<String>> rows,
    List<TextAlign> alignments,
    String rawMarkdown,
    HerdrPalette p,
  ) {
    if (headers.isEmpty) return const SizedBox.shrink();
    final colCount = headers.length;
    final copyPayload =
        rawMarkdown.isNotEmpty ? rawMarkdown : _fallbackTableMarkdown(headers, alignments, rows);
    final headerStyle = TextStyle(
      color: p.fg,
      fontWeight: FontWeight.w700,
      fontSize: 12.5,
      height: 1.35,
    );
    final cellStyle = TextStyle(color: p.fg, fontSize: 12.5, height: 1.4);

    TextAlign colAlign(int ci) => ci < alignments.length ? alignments[ci] : TextAlign.left;

    Widget buildCell(String content, TextStyle style, TextAlign align) {
      return Padding(
        padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 8),
        child: ConstrainedBox(
          constraints: const BoxConstraints(minWidth: 56, maxWidth: 260),
          child: Text.rich(
            TextSpan(children: _buildInlineSpans(context, content, style, p)),
            textAlign: align,
            softWrap: true,
          ),
        ),
      );
    }

    return Container(
      width: double.infinity,
      margin: const EdgeInsets.symmetric(vertical: 6),
      decoration: BoxDecoration(
        color: p.bg,
        border: Border.all(color: p.border),
        borderRadius: BorderRadius.circular(8),
      ),
      child: ClipRRect(
        borderRadius: BorderRadius.circular(7),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Container(
              padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 5),
              decoration: BoxDecoration(
                color: p.chrome,
                border: Border(bottom: BorderSide(color: p.border)),
              ),
              child: Row(
                children: [
                  Text(
                    '$colCount열 · ${rows.length}행',
                    style: TextStyle(color: p.muted, fontSize: 11, fontWeight: FontWeight.w500),
                  ),
                  const Spacer(),
                  InkWell(
                    onTap: () => _copyWithSnackBar(context, copyPayload, '표가 복사되었습니다'),
                    child: Text(
                      '복사',
                      style: TextStyle(color: p.accent, fontSize: 11, fontWeight: FontWeight.w600),
                    ),
                  ),
                ],
              ),
            ),
            SingleChildScrollView(
              scrollDirection: Axis.horizontal,
              child: Table(
                defaultColumnWidth: const IntrinsicColumnWidth(),
                defaultVerticalAlignment: TableCellVerticalAlignment.top,
                border: TableBorder.symmetric(
                  inside: BorderSide(color: p.border.withValues(alpha: 0.55)),
                ),
                children: [
                  TableRow(
                    decoration: BoxDecoration(color: p.raised),
                    children: [
                      for (var ci = 0; ci < colCount; ci += 1)
                        buildCell(headers[ci], headerStyle, colAlign(ci)),
                    ],
                  ),
                  for (var ri = 0; ri < rows.length; ri += 1)
                    TableRow(
                      decoration: BoxDecoration(
                        color: ri.isOdd
                            ? p.chrome.withValues(alpha: 0.85)
                            : p.bg,
                      ),
                      children: [
                        for (var ci = 0; ci < colCount; ci += 1)
                          buildCell(
                            ci < rows[ri].length ? rows[ri][ci] : '',
                            cellStyle,
                            colAlign(ci),
                          ),
                      ],
                    ),
                ],
              ),
            ),
          ],
        ),
      ),
    );
  }

  Widget _buildQuoteBlock(
    BuildContext context,
    String text,
    TextStyle baseStyle,
    HerdrPalette p,
  ) {
    return Container(
      margin: const EdgeInsets.symmetric(vertical: 4),
      padding: const EdgeInsets.only(left: 10, top: 4, bottom: 4),
      decoration: BoxDecoration(
        border: Border(left: BorderSide(color: p.accent, width: 3)),
      ),
      child: Text.rich(
        TextSpan(children: _buildInlineSpans(context, text, baseStyle.copyWith(color: p.muted), p)),
      ),
    );
  }

  Widget _buildCalloutBlock(
    BuildContext context,
    String kind,
    String body,
    TextStyle baseStyle,
    HerdrPalette p,
  ) {
    final style = _calloutStyle(kind, p);
    final upper = kind.toUpperCase();
    return Container(
      width: double.infinity,
      margin: const EdgeInsets.symmetric(vertical: 5),
      child: ClipRRect(
        borderRadius: BorderRadius.circular(8),
        child: Container(
          padding: const EdgeInsets.fromLTRB(12, 8, 12, 8),
          decoration: BoxDecoration(
            color: style.color.withValues(alpha: 0.10),
            border: Border(left: BorderSide(color: style.color, width: 3.5)),
          ),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Row(
                mainAxisSize: MainAxisSize.min,
                children: [
                  Icon(style.icon, size: 15, color: style.color),
                  const SizedBox(width: 6),
                  Text(
                    upper,
                    style: TextStyle(
                      color: style.color,
                      fontSize: 12,
                      fontWeight: FontWeight.w700,
                      letterSpacing: 0.4,
                    ),
                  ),
                ],
              ),
              if (body.isNotEmpty) ...[
                const SizedBox(height: 4),
                Text.rich(
                  TextSpan(children: _buildInlineSpans(context, body, baseStyle, p)),
                ),
              ],
            ],
          ),
        ),
      ),
    );
  }

  Widget _buildListBlock(
    BuildContext context,
    List<MdListItem> entries,
    TextStyle baseStyle,
    HerdrPalette p,
  ) {
    return Padding(
      padding: const EdgeInsets.symmetric(vertical: 3),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          for (final item in entries)
            Padding(
              padding: EdgeInsets.only(
                left: item.indent * 14.0,
                top: 2,
                bottom: 2,
              ),
              child: Row(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  if (item.checked != null)
                    Padding(
                      padding: const EdgeInsets.only(top: 2, right: 6),
                      child: Icon(
                        item.checked! ? Icons.check_box : Icons.check_box_outline_blank,
                        size: 16,
                        color: item.checked! ? p.green : p.muted,
                      ),
                    )
                  else if (item.ordered)
                    Padding(
                      padding: const EdgeInsets.only(right: 6),
                      child: Text(
                        '${item.ordinal ?? 1}.',
                        style: baseStyle.copyWith(
                          color: p.accent,
                          fontWeight: FontWeight.w700,
                        ),
                      ),
                    )
                  else
                    Padding(
                      padding: const EdgeInsets.only(right: 6),
                      child: Text(
                        item.indent == 0 ? '•' : (item.indent == 1 ? '◦' : '▪'),
                        style: baseStyle.copyWith(
                          color: p.accent,
                          fontWeight: FontWeight.w700,
                        ),
                      ),
                    ),
                  Expanded(
                    child: Text.rich(
                      TextSpan(
                        children: _buildInlineSpans(
                          context,
                          item.text,
                          item.checked == true ? baseStyle.copyWith(color: p.muted) : baseStyle,
                          p,
                        ),
                      ),
                    ),
                  ),
                ],
              ),
            ),
        ],
      ),
    );
  }
}
