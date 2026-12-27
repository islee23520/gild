import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import '../theme.dart';

typedef MarkdownInlineSpanBuilder = List<InlineSpan> Function(
  BuildContext context,
  String text,
  TextStyle base,
  HerdrPalette palette,
);

final _statusTokenRe = RegExp(r'^(PASS|OK|FAIL|WARN)$', caseSensitive: false);
final _numericCellRe = RegExp(
  r'^[+-]?\d[\d,._:/%+-]*(?:\s*(?:ms|s|m|h|KB|MB|GB|TB|%|px|fps))?$',
  caseSensitive: false,
);

void copyMarkdownWithSnackBar(
  BuildContext context,
  String data,
  String message,
) {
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

Color? statusTokenDotColor(String rawCell, HerdrPalette p) {
  final m = _statusTokenRe.firstMatch(rawCell.trim());
  if (m == null) return null;
  return switch (m.group(1)!.toUpperCase()) {
    'PASS' || 'OK' => p.green,
    'FAIL' => p.red,
    'WARN' => p.yellow,
    _ => null,
  };
}

bool isNumericTableCell(String rawCell) {
  final trimmed = rawCell.trim();
  return trimmed.isNotEmpty && _numericCellRe.hasMatch(trimmed);
}

class HorizontalScrollFadeBox extends StatefulWidget {
  const HorizontalScrollFadeBox({
    super.key,
    required this.child,
    required this.fadeColor,
    this.initialHint = false,
    this.padding,
    this.fadeHintKey,
  });

  final Widget child;
  final Color fadeColor;
  final bool initialHint;
  final EdgeInsetsGeometry? padding;
  final Key? fadeHintKey;

  @override
  State<HorizontalScrollFadeBox> createState() =>
      _HorizontalScrollFadeBoxState();
}

class _HorizontalScrollFadeBoxState extends State<HorizontalScrollFadeBox> {
  final ScrollController _controller = ScrollController();
  late bool _showRightFade = widget.initialHint;

  @override
  void initState() {
    super.initState();
    _scheduleSync();
  }

  @override
  void didUpdateWidget(covariant HorizontalScrollFadeBox oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.initialHint != widget.initialHint && !_controller.hasClients) {
      _showRightFade = widget.initialHint;
    }
    _scheduleSync();
  }

  @override
  void dispose() {
    _controller.dispose();
    super.dispose();
  }

  void _scheduleSync() {
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (!mounted || !_controller.hasClients) return;
      _syncFromMetrics(_controller.position);
    });
  }

  void _syncFromMetrics(ScrollMetrics metrics) {
    final hasMoreRight =
        metrics.maxScrollExtent > 1.0 && (metrics.maxScrollExtent - metrics.pixels) > 2.0;
    if (hasMoreRight != _showRightFade && mounted) {
      setState(() => _showRightFade = hasMoreRight);
    }
  }

  @override
  Widget build(BuildContext context) {
    return Stack(
      children: [
        NotificationListener<ScrollNotification>(
          onNotification: (notification) {
            if (notification.metrics.axis == Axis.horizontal) {
              _syncFromMetrics(notification.metrics);
            }
            return false;
          },
          child: NotificationListener<ScrollMetricsNotification>(
            onNotification: (notification) {
              if (notification.metrics.axis == Axis.horizontal) {
                _syncFromMetrics(notification.metrics);
              }
              return false;
            },
            child: SingleChildScrollView(
              controller: _controller,
              scrollDirection: Axis.horizontal,
              padding: widget.padding,
              child: widget.child,
            ),
          ),
        ),
        if (_showRightFade)
          Positioned(
            top: 0,
            right: 0,
            bottom: 0,
            width: 28,
            child: IgnorePointer(
              child: DecoratedBox(
                key: widget.fadeHintKey,
                decoration: BoxDecoration(
                  gradient: LinearGradient(
                    begin: Alignment.centerLeft,
                    end: Alignment.centerRight,
                    colors: [
                      widget.fadeColor.withValues(alpha: 0.0),
                      widget.fadeColor.withValues(alpha: 0.90),
                    ],
                  ),
                ),
              ),
            ),
          ),
      ],
    );
  }
}

class CraftedMarkdownTable extends StatelessWidget {
  const CraftedMarkdownTable({
    super.key,
    required this.headers,
    required this.rows,
    required this.alignments,
    required this.palette,
    required this.buildInlineSpans,
    this.maxCellWidth = 260,
  });

  final List<String> headers;
  final List<List<String>> rows;
  final List<TextAlign> alignments;
  final HerdrPalette palette;
  final MarkdownInlineSpanBuilder buildInlineSpans;
  final double maxCellWidth;

  @override
  Widget build(BuildContext context) {
    final p = palette;
    final colCount = headers.length;
    const tabular = [FontFeature.tabularFigures()];

    final headerStyle = TextStyle(
      color: p.muted,
      fontWeight: FontWeight.w600,
      fontSize: 11.5,
      height: 1.35,
      letterSpacing: 0.25,
      fontFeatures: tabular,
    );
    final cellStyle = TextStyle(
      color: p.fg,
      fontSize: 13.0,
      height: 1.45,
      fontFeatures: tabular,
    );

    TextAlign colAlign(int ci) =>
        ci < alignments.length ? alignments[ci] : TextAlign.left;

    Alignment toAlignment(TextAlign align) => switch (align) {
          TextAlign.right => Alignment.centerRight,
          TextAlign.center => Alignment.center,
          _ => Alignment.centerLeft,
        };

    Widget buildHeaderCell(String content, TextAlign align) {
      return Padding(
        padding: const EdgeInsets.symmetric(vertical: 9, horizontal: 8),
        child: ConstrainedBox(
          constraints: BoxConstraints(minWidth: 56, maxWidth: maxCellWidth),
          child: Text.rich(
            TextSpan(children: buildInlineSpans(context, content, headerStyle, p)),
            textAlign: align,
            softWrap: true,
          ),
        ),
      );
    }

    Widget buildBodyCell(String content, TextAlign align) {
      final dotColor = statusTokenDotColor(content, p);
      if (dotColor != null) {
        final token = content.trim();
        return Padding(
          padding: const EdgeInsets.symmetric(vertical: 9, horizontal: 8),
          child: ConstrainedBox(
            constraints: BoxConstraints(minWidth: 56, maxWidth: maxCellWidth),
            child: Align(
              alignment: toAlignment(align),
              widthFactor: 1.0,
              heightFactor: 1.0,
              child: Row(
                mainAxisSize: MainAxisSize.min,
                crossAxisAlignment: CrossAxisAlignment.center,
                children: [
                  Container(
                    key: ValueKey('md-status-dot-${token.toUpperCase()}'),
                    width: 6,
                    height: 6,
                    decoration: BoxDecoration(
                      color: dotColor,
                      shape: BoxShape.circle,
                    ),
                  ),
                  const SizedBox(width: 6),
                  Text(
                    token,
                    maxLines: 1,
                    softWrap: false,
                    style: cellStyle.copyWith(
                      fontFamily: 'monospace',
                      fontSize: 12.0,
                      fontWeight: FontWeight.w600,
                      letterSpacing: 0.3,
                      height: 1.35,
                    ),
                  ),
                ],
              ),
            ),
          ),
        );
      }

      final effectiveStyle = isNumericTableCell(content)
          ? cellStyle.copyWith(fontFamily: 'monospace', fontSize: 12.5)
          : cellStyle;

      return Padding(
        padding: const EdgeInsets.symmetric(vertical: 9, horizontal: 8),
        child: ConstrainedBox(
          constraints: BoxConstraints(minWidth: 56, maxWidth: maxCellWidth),
          child: Text.rich(
            TextSpan(children: buildInlineSpans(context, content, effectiveStyle, p)),
            textAlign: align,
            softWrap: true,
          ),
        ),
      );
    }

    return Table(
      defaultColumnWidth: const IntrinsicColumnWidth(),
      defaultVerticalAlignment: TableCellVerticalAlignment.top,
      children: [
        TableRow(
          decoration: BoxDecoration(
            border: Border(bottom: BorderSide(color: p.border, width: 1.0)),
          ),
          children: [
            for (var ci = 0; ci < colCount; ci += 1)
              buildHeaderCell(headers[ci], colAlign(ci)),
          ],
        ),
        for (var ri = 0; ri < rows.length; ri += 1)
          TableRow(
            decoration: BoxDecoration(
              border: Border(
                bottom: BorderSide(
                  color: p.border.withValues(alpha: 0.65),
                  width: 0.8,
                ),
              ),
            ),
            children: [
              for (var ci = 0; ci < colCount; ci += 1)
                buildBodyCell(
                  ci < rows[ri].length ? rows[ri][ci] : '',
                  colAlign(ci),
                ),
            ],
          ),
      ],
    );
  }
}

Future<void> showMarkdownBlockFullscreenViewer({
  required BuildContext context,
  required String title,
  String? subtitle,
  required String copyPayload,
  required String copySuccessMessage,
  required WidgetBuilder contentBuilder,
}) {
  return Navigator.of(context).push<void>(
    MaterialPageRoute<void>(
      fullscreenDialog: true,
      builder: (_) => _MarkdownFullscreenViewerPage(
        title: title,
        subtitle: subtitle,
        copyPayload: copyPayload,
        copySuccessMessage: copySuccessMessage,
        contentBuilder: contentBuilder,
      ),
    ),
  );
}

class _MarkdownFullscreenViewerPage extends StatefulWidget {
  const _MarkdownFullscreenViewerPage({
    required this.title,
    this.subtitle,
    required this.copyPayload,
    required this.copySuccessMessage,
    required this.contentBuilder,
  });

  final String title;
  final String? subtitle;
  final String copyPayload;
  final String copySuccessMessage;
  final WidgetBuilder contentBuilder;

  @override
  State<_MarkdownFullscreenViewerPage> createState() =>
      _MarkdownFullscreenViewerPageState();
}

class _MarkdownFullscreenViewerPageState
    extends State<_MarkdownFullscreenViewerPage> {
  final TransformationController _transformController =
      TransformationController();

  @override
  void dispose() {
    _transformController.dispose();
    super.dispose();
  }

  void _resetZoom() {
    _transformController.value = Matrix4.identity();
  }

  @override
  Widget build(BuildContext context) {
    final p = HerdrPalette.of(context);
    return Scaffold(
      backgroundColor: p.bg,
      body: SafeArea(
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Container(
              padding: const EdgeInsets.fromLTRB(16, 8, 8, 8),
              decoration: BoxDecoration(
                color: p.bg,
                border: Border(bottom: BorderSide(color: p.border, width: 1.0)),
              ),
              child: Row(
                children: [
                  Expanded(
                    child: Row(
                      children: [
                        Flexible(
                          child: Text(
                            widget.title,
                            maxLines: 1,
                            overflow: TextOverflow.ellipsis,
                            style: TextStyle(
                              color: p.fg,
                              fontSize: 15,
                              fontWeight: FontWeight.w600,
                            ),
                          ),
                        ),
                        if (widget.subtitle != null &&
                            widget.subtitle!.isNotEmpty) ...[
                          const SizedBox(width: 8),
                          Text(
                            widget.subtitle!,
                            maxLines: 1,
                            overflow: TextOverflow.ellipsis,
                            style: TextStyle(
                              color: p.muted,
                              fontSize: 12,
                              fontFeatures: const [FontFeature.tabularFigures()],
                            ),
                          ),
                        ],
                      ],
                    ),
                  ),
                  TextButton(
                    key: const ValueKey('md-viewer-copy-btn'),
                    onPressed: () => copyMarkdownWithSnackBar(
                      context,
                      widget.copyPayload,
                      widget.copySuccessMessage,
                    ),
                    style: TextButton.styleFrom(
                      foregroundColor: p.fg,
                      padding: const EdgeInsets.symmetric(
                        horizontal: 10,
                        vertical: 6,
                      ),
                      minimumSize: const Size(44, 36),
                      tapTargetSize: MaterialTapTargetSize.shrinkWrap,
                    ),
                    child: const Text(
                      '복사',
                      style: TextStyle(fontSize: 12.5, fontWeight: FontWeight.w600),
                    ),
                  ),
                  IconButton(
                    key: const ValueKey('md-viewer-close-btn'),
                    tooltip: '닫기',
                    onPressed: () => Navigator.of(context).maybePop(),
                    icon: Icon(Icons.close_rounded, size: 20, color: p.fg),
                  ),
                ],
              ),
            ),
            Expanded(
              child: InteractiveViewer(
                key: const ValueKey('md-viewer-interactive'),
                transformationController: _transformController,
                minScale: 0.7,
                maxScale: 3.5,
                constrained: false,
                boundaryMargin: const EdgeInsets.all(96),
                child: Padding(
                  padding: const EdgeInsets.all(16),
                  child: SelectionArea(
                    child: widget.contentBuilder(context),
                  ),
                ),
              ),
            ),
            Container(
              padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 8),
              decoration: BoxDecoration(
                color: p.bg,
                border: Border(
                  top: BorderSide(color: p.border.withValues(alpha: 0.7), width: 1.0),
                ),
              ),
              child: Row(
                children: [
                  Expanded(
                    child: Text(
                      '핀치로 확대·축소 · 드래그로 이동',
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: TextStyle(color: p.dim, fontSize: 11.5),
                    ),
                  ),
                  const SizedBox(width: 8),
                  InkWell(
                    key: const ValueKey('md-viewer-reset-btn'),
                    borderRadius: BorderRadius.circular(4),
                    onTap: _resetZoom,
                    child: Padding(
                      padding: const EdgeInsets.symmetric(
                        horizontal: 6,
                        vertical: 4,
                      ),
                      child: Text(
                        '배율 초기화',
                        style: TextStyle(
                          color: p.muted,
                          fontSize: 11.5,
                          fontWeight: FontWeight.w600,
                        ),
                      ),
                    ),
                  ),
                ],
              ),
            ),
          ],
        ),
      ),
    );
  }
}
