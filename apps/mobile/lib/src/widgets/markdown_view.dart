import 'package:flutter/material.dart';

import '../markdown_parser.dart';
import '../theme.dart';
import 'markdown_table_viewer.dart';

export '../markdown_parser.dart';
export 'markdown_table_viewer.dart' show showMarkdownBlockFullscreenViewer;

final _brTagRe = RegExp(r'<br\s*/?>', caseSensitive: false);
final _inlineTokenRe = RegExp(
  r'(`[^`\n]+`|\*\*[^*\n]+\*\*|~~[^~\n]+~~|\[[^\]]+\]\([^)\s]+\)|\*(?!\s)(?:[^\s*]|[^*\n]*[^\s*])\*)',
);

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
            fontSize: (base.fontSize ?? 14) - 0.8,
            color: p.fg,
            backgroundColor: p.raised,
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
      final linkColor = p.isDark ? const Color(0xFF93C5FD) : const Color(0xFF2563EB);
      spans.add(
        WidgetSpan(
          alignment: PlaceholderAlignment.baseline,
          baseline: TextBaseline.alphabetic,
          child: GestureDetector(
            behavior: HitTestBehavior.opaque,
            onTap: url.isEmpty
                ? null
                : () => copyMarkdownWithSnackBar(
                      context,
                      url,
                      '링크가 복사되었습니다',
                    ),
            child: Text(
              label,
              style: base.copyWith(
                color: linkColor,
                decoration: TextDecoration.underline,
                decorationColor: linkColor.withValues(alpha: 0.55),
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

bool _hasWideLine(String text, {int threshold = 34}) {
  for (final line in text.split('\n')) {
    if (line.length >= threshold) return true;
  }
  return false;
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
    return SelectionArea(
      child: SizedBox(
        width: double.infinity,
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            for (final b in blocks)
              switch (b) {
                MdHeading(:final level, :final text) =>
                  _buildHeading(context, level, text, baseStyle, p),
                MdCode(:final lang, :final code) =>
                  _buildCodeBlock(context, lang, code, p),
                MdStructure(:final text, :final kind) =>
                  _buildStructureBlock(context, text, kind, p),
                MdTable(:final headers, :final rows, :final alignments, :final rawMarkdown) =>
                  _buildTableBlock(context, headers, rows, alignments, rawMarkdown, p),
                MdQuote(:final text) => _buildQuoteBlock(context, text, baseStyle, p),
                MdHorizontalRule() => Padding(
                    padding: const EdgeInsets.symmetric(vertical: 8),
                    child: Divider(height: 1, thickness: 1, color: p.border),
                  ),
                MdCallout(:final kind, :final body) =>
                  _buildCalloutBlock(context, kind, body, baseStyle, p),
                MdList(:final entries) => _buildListBlock(context, entries, baseStyle, p),
                MdParagraph(:final text) => Padding(
                    padding: const EdgeInsets.symmetric(vertical: 2),
                    child: Text.rich(
                      TextSpan(children: _buildInlineSpans(context, text, baseStyle, p)),
                      textAlign: TextAlign.start,
                    ),
                  ),
              },
          ],
        ),
      ),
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
        textAlign: TextAlign.start,
      ),
    );
  }

  Widget _buildQuietAction({
    required HerdrPalette p,
    required String label,
    required VoidCallback onTap,
    IconData? icon,
  }) {
    return InkWell(
      borderRadius: BorderRadius.circular(4),
      onTap: onTap,
      child: Padding(
        padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 3),
        child: Row(
          mainAxisSize: MainAxisSize.min,
          children: [
            if (icon != null) ...[
              Icon(icon, size: 11.5, color: p.muted),
              const SizedBox(width: 3),
            ],
            Text(
              label,
              style: TextStyle(
                color: p.muted,
                fontSize: 11.5,
                fontWeight: FontWeight.w600,
              ),
            ),
          ],
        ),
      ),
    );
  }

  Widget _buildCodeBlock(
    BuildContext context,
    String lang,
    String code,
    HerdrPalette p,
  ) {
    return Container(
      width: double.infinity,
      margin: const EdgeInsets.symmetric(vertical: 5),
      decoration: BoxDecoration(
        color: p.chrome,
        borderRadius: BorderRadius.circular(10),
        border: Border.all(color: p.border),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          SelectionContainer.disabled(
            child: Container(
              padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 5),
              decoration: BoxDecoration(
                color: p.raised.withValues(alpha: 0.7),
                borderRadius: const BorderRadius.vertical(top: Radius.circular(9)),
                border: Border(
                  bottom: BorderSide(color: p.border.withValues(alpha: 0.7)),
                ),
              ),
              child: Row(
                children: [
                  Container(
                    padding: const EdgeInsets.symmetric(horizontal: 7, vertical: 1.5),
                    decoration: BoxDecoration(
                      color: p.quietWash,
                      borderRadius: BorderRadius.circular(999),
                    ),
                    child: Text(
                      lang.isEmpty ? 'code' : lang,
                      style: TextStyle(
                        color: p.muted,
                        fontSize: 10.5,
                        fontWeight: FontWeight.w600,
                        fontFamily: 'monospace',
                      ),
                    ),
                  ),
                  const Spacer(),
                  _buildQuietAction(
                    p: p,
                    label: '복사',
                    icon: Icons.content_copy_rounded,
                    onTap: () => copyMarkdownWithSnackBar(
                      context,
                      code,
                      '코드가 복사되었습니다',
                    ),
                  ),
                ],
              ),
            ),
          ),
          HorizontalScrollFadeBox(
            initialHint: _hasWideLine(code, threshold: 42),
            fadeColor: p.chrome,
            padding: const EdgeInsets.all(10),
            child: Text(
              code,
              softWrap: false,
              style: TextStyle(
                color: p.fg,
                fontSize: 12.5,
                fontFamily: 'monospace',
                height: 1.4,
              ),
            ),
          ),
        ],
      ),
    );
  }

  Widget _buildStructureBlock(
    BuildContext context,
    String text,
    String kind,
    HerdrPalette p,
  ) {
    final isTree = kind == 'tree';
    final label = isTree ? '트리' : '구조';
    final viewerTitle = isTree ? '트리 보기' : '구조 보기';
    final icon = isTree ? Icons.account_tree_outlined : Icons.schema_outlined;
    final lineCount = text.split('\n').length;

    return Container(
      width: double.infinity,
      margin: const EdgeInsets.symmetric(vertical: 6),
      decoration: BoxDecoration(
        color: p.chrome.withValues(alpha: 0.65),
        border: Border.symmetric(
          horizontal: BorderSide(color: p.border.withValues(alpha: 0.8), width: 1.0),
        ),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          SelectionContainer.disabled(
            child: Padding(
              padding: const EdgeInsets.fromLTRB(8, 5, 4, 3),
              child: Row(
                children: [
                  Icon(icon, size: 13, color: p.muted),
                  const SizedBox(width: 5),
                  Text(
                    label,
                    style: TextStyle(
                      color: p.muted,
                      fontSize: 11,
                      fontWeight: FontWeight.w600,
                    ),
                  ),
                  const Spacer(),
                  _buildQuietAction(
                    p: p,
                    label: '복사',
                    onTap: () => copyMarkdownWithSnackBar(
                      context,
                      text,
                      '구조가 복사되었습니다',
                    ),
                  ),
                  const SizedBox(width: 2),
                  _buildQuietAction(
                    p: p,
                    label: '확대',
                    icon: Icons.open_in_full_rounded,
                    onTap: () => showMarkdownBlockFullscreenViewer(
                      context: context,
                      title: viewerTitle,
                      subtitle: '$lineCount줄',
                      copyPayload: text,
                      copySuccessMessage: '구조가 복사되었습니다',
                      contentBuilder: (viewerContext) {
                        final vp = HerdrPalette.of(viewerContext);
                        return Text(
                          text,
                          softWrap: false,
                          style: TextStyle(
                            color: vp.fg,
                            fontSize: 13,
                            fontFamily: 'monospace',
                            height: 1.4,
                          ),
                        );
                      },
                    ),
                  ),
                ],
              ),
            ),
          ),
          HorizontalScrollFadeBox(
            initialHint: _hasWideLine(text),
            fadeColor: p.chrome,
            fadeHintKey: const ValueKey('md-structure-scroll-fade'),
            padding: const EdgeInsets.fromLTRB(10, 4, 10, 10),
            child: Text(
              text,
              softWrap: false,
              style: TextStyle(
                color: p.fg,
                fontSize: 12,
                fontFamily: 'monospace',
                height: 1.38,
              ),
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
    final metaLabel = '$colCount열 · ${rows.length}행';
    final copyPayload = rawMarkdown.isNotEmpty
        ? rawMarkdown
        : _fallbackTableMarkdown(headers, alignments, rows);

    return Padding(
      padding: const EdgeInsets.symmetric(vertical: 6),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          SelectionContainer.disabled(
            child: Padding(
              padding: const EdgeInsets.only(bottom: 4),
              child: Row(
                children: [
                  Text(
                    metaLabel,
                    style: TextStyle(
                      color: p.dim,
                      fontSize: 11,
                      fontWeight: FontWeight.w500,
                      fontFeatures: const [FontFeature.tabularFigures()],
                    ),
                  ),
                  const Spacer(),
                  _buildQuietAction(
                    p: p,
                    label: '복사',
                    onTap: () => copyMarkdownWithSnackBar(
                      context,
                      copyPayload,
                      '표가 복사되었습니다',
                    ),
                  ),
                  const SizedBox(width: 2),
                  _buildQuietAction(
                    p: p,
                    label: '확대',
                    icon: Icons.open_in_full_rounded,
                    onTap: () => showMarkdownBlockFullscreenViewer(
                      context: context,
                      title: '표 보기',
                      subtitle: metaLabel,
                      copyPayload: copyPayload,
                      copySuccessMessage: '표가 복사되었습니다',
                      contentBuilder: (viewerContext) => CraftedMarkdownTable(
                        headers: headers,
                        rows: rows,
                        alignments: alignments,
                        palette: HerdrPalette.of(viewerContext),
                        buildInlineSpans: _buildInlineSpans,
                        maxCellWidth: 320,
                      ),
                    ),
                  ),
                ],
              ),
            ),
          ),
          HorizontalScrollFadeBox(
            initialHint: colCount >= 4,
            fadeColor: p.bg,
            fadeHintKey: const ValueKey('md-table-scroll-fade'),
            child: CraftedMarkdownTable(
              headers: headers,
              rows: rows,
              alignments: alignments,
              palette: p,
              buildInlineSpans: _buildInlineSpans,
            ),
          ),
        ],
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
        border: Border(left: BorderSide(color: p.dim.withValues(alpha: 0.65), width: 2.5)),
      ),
      child: Text.rich(
        TextSpan(
          children: _buildInlineSpans(
            context,
            text,
            baseStyle.copyWith(color: p.muted),
            p,
          ),
        ),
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
                        item.checked!
                            ? Icons.check_box
                            : Icons.check_box_outline_blank,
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
                          color: p.dim,
                          fontWeight: FontWeight.w600,
                        ),
                      ),
                    )
                  else
                    Padding(
                      padding: const EdgeInsets.only(right: 6),
                      child: Text(
                        item.indent == 0 ? '•' : (item.indent == 1 ? '◦' : '▪'),
                        style: baseStyle.copyWith(
                          color: p.dim,
                          fontWeight: FontWeight.w600,
                        ),
                      ),
                    ),
                  Expanded(
                    child: Text.rich(
                      TextSpan(
                        children: _buildInlineSpans(
                          context,
                          item.text,
                          item.checked == true
                              ? baseStyle.copyWith(color: p.muted)
                              : baseStyle,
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
