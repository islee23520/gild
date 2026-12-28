import 'dart:async';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:xterm/xterm.dart';
import '../theme.dart';

/// Pure word-boundary finder on a single line of text so long-press selects
/// the full token (URL, file path, identifier, or Korean word) cleanly.
(int, int) findWordBoundsOnLine(String lineText, int col) {
  if (lineText.isEmpty) return (0, 0);
  final clamped = col.clamp(0, lineText.length - 1);
  bool isSpace(int code) => code == 0x20 || code == 0x09 || code == 0x00;

  if (isSpace(lineText.codeUnitAt(clamped))) {
    // If user long-pressed whitespace, select the trimmed line content if any.
    var s = 0;
    while (s < lineText.length && isSpace(lineText.codeUnitAt(s))) {
      s++;
    }
    var e = lineText.length - 1;
    while (e > s && isSpace(lineText.codeUnitAt(e))) {
      e--;
    }
    return s <= e ? (s, e + 1) : (clamped, (clamped + 1).clamp(0, lineText.length));
  }

  var start = clamped;
  while (start > 0 && !isSpace(lineText.codeUnitAt(start - 1))) {
    start--;
  }
  var end = clamped;
  while (end + 1 < lineText.length && !isSpace(lineText.codeUnitAt(end + 1))) {
    end++;
  }
  return (start, end + 1);
}

/// Selects the word (or trimmed line) under [cell] on [terminal] via [controller].
void selectWordAtCell(Terminal terminal, TerminalController controller, CellOffset cell) {
  final lineCount = terminal.buffer.lines.length;
  if (lineCount <= 0) return;
  final row = cell.y.clamp(0, lineCount - 1);
  final line = terminal.buffer.lines[row];
  final lineText = line.getText();
  final (startCol, endCol) = findWordBoundsOnLine(lineText, cell.x);
  final maxX = terminal.viewWidth > 0 ? terminal.viewWidth : lineText.length;
  final a = terminal.buffer.createAnchor(startCol.clamp(0, maxX), row);
  final b = terminal.buffer.createAnchor(endCol.clamp(0, maxX), row);
  controller.setSelection(a, b);
}

/// Selects all non-empty lines currently in the terminal buffer.
void selectAllTerminalText(Terminal terminal, TerminalController controller) {
  final lineCount = terminal.buffer.lines.length;
  if (lineCount <= 0) return;
  var firstRow = 0;
  var lastRow = lineCount - 1;
  while (lastRow > 0 && terminal.buffer.lines[lastRow].getText().trim().isEmpty) {
    lastRow--;
  }
  while (firstRow < lastRow && terminal.buffer.lines[firstRow].getText().trim().isEmpty) {
    firstRow++;
  }
  final endCol = terminal.buffer.lines[lastRow].getText().trimRight().length.clamp(1, terminal.viewWidth.clamp(1, 512));
  controller.setSelection(
    terminal.buffer.createAnchor(0, firstRow),
    terminal.buffer.createAnchor(endCol, lastRow),
  );
}

/// Native mobile draggable Start/End teardrop handles layered in the exact
/// `TerminalView` coordinate space so dragging handles smoothly adjusts
/// selection ranges across lines, even inside Fit/Zoom mode.
class TerminalSelectionHandlesLayer extends StatefulWidget {
  const TerminalSelectionHandlesLayer({
    super.key,
    required this.terminal,
    required this.termCtrl,
    required this.termViewKey,
    required this.scrollController,
    required this.cellWidth,
    required this.cellHeight,
    required this.canvasWidth,
    required this.canvasHeight,
    required this.selectionMode,
    required this.onHandleDragChanged,
  });

  final Terminal terminal;
  final TerminalController termCtrl;
  final GlobalKey<TerminalViewState> termViewKey;
  final ScrollController scrollController;
  final double cellWidth;
  final double cellHeight;
  final double canvasWidth;
  final double canvasHeight;
  final bool selectionMode;
  final ValueChanged<bool> onHandleDragChanged;

  @override
  State<TerminalSelectionHandlesLayer> createState() => _TerminalSelectionHandlesLayerState();
}

class _TerminalSelectionHandlesLayerState extends State<TerminalSelectionHandlesLayer> {
  CellOffset? _fixedAnchor;
  Timer? _autoScrollTimer;
  double _autoScrollDelta = 0;
  Offset? _lastDragLocal;
  bool _draggingStart = false;

  @override
  void dispose() {
    _autoScrollTimer?.cancel();
    super.dispose();
  }

  dynamic _rt() {
    try {
      return widget.termViewKey.currentState?.renderTerminal;
    } catch (_) {
      return null;
    }
  }

  CellOffset _offsetToCell(Offset local) {
    final rt = _rt();
    if (rt != null) return rt.getCellOffset(local) as CellOffset;
    final scrollPx = widget.scrollController.hasClients ? widget.scrollController.offset : 0.0;
    final col = ((local.dx - 8.0) / widget.cellWidth).floor().clamp(0, (widget.terminal.viewWidth - 1).clamp(0, 512));
    final row = ((local.dy - 6.0 + scrollPx) / widget.cellHeight).floor().clamp(0, (widget.terminal.buffer.lines.length - 1).clamp(0, 100000));
    return CellOffset(col, row);
  }

  Offset _cellToOffset(CellOffset cell) {
    final rt = _rt();
    if (rt != null) return rt.getOffset(cell) as Offset;
    final scrollPx = widget.scrollController.hasClients ? widget.scrollController.offset : 0.0;
    return Offset(8.0 + cell.x * widget.cellWidth, 6.0 + cell.y * widget.cellHeight - scrollPx);
  }

  void _startHandleDrag({required bool isStart, required Offset localPos}) {
    final sel = widget.termCtrl.selection?.normalized;
    if (sel == null) return;
    _draggingStart = isStart;
    _fixedAnchor = isStart ? sel.end : sel.begin;
    _lastDragLocal = localPos;
    widget.onHandleDragChanged(true);
    HapticFeedback.selectionClick();
  }

  void _updateHandleDrag(Offset localPos) {
    final fixed = _fixedAnchor;
    if (fixed == null) return;
    _lastDragLocal = localPos;
    final moved = _offsetToCell(localPos);
    final a = widget.terminal.buffer.createAnchor(fixed.x, fixed.y);
    final b = widget.terminal.buffer.createAnchor(moved.x, moved.y);
    if (_draggingStart) {
      widget.termCtrl.setSelection(b, a);
    } else {
      widget.termCtrl.setSelection(a, b);
    }
    _updateEdgeAutoScroll(localPos.dy);
  }

  void _endHandleDrag() {
    _autoScrollTimer?.cancel();
    _autoScrollTimer = null;
    _autoScrollDelta = 0;
    _fixedAnchor = null;
    _lastDragLocal = null;
    widget.onHandleDragChanged(false);
  }

  void _updateEdgeAutoScroll(double localY) {
    const edge = 34.0;
    if (localY < edge) {
      _autoScrollDelta = -10.0;
    } else if (localY > widget.canvasHeight - edge) {
      _autoScrollDelta = 10.0;
    } else {
      _autoScrollDelta = 0;
      _autoScrollTimer?.cancel();
      _autoScrollTimer = null;
      return;
    }
    _autoScrollTimer ??= Timer.periodic(const Duration(milliseconds: 40), (_) {
      if (!mounted || !widget.scrollController.hasClients || _autoScrollDelta == 0) return;
      final pos = widget.scrollController.position;
      final next = (pos.pixels + _autoScrollDelta).clamp(pos.minScrollExtent, pos.maxScrollExtent);
      if ((next - pos.pixels).abs() > 0.2) {
        widget.scrollController.jumpTo(next);
        if (_lastDragLocal != null) _updateHandleDrag(_lastDragLocal!);
      }
    });
  }

  void _onDirectSelectStart(DragStartDetails d) {
    final cell = _offsetToCell(d.localPosition);
    _fixedAnchor = cell;
    _draggingStart = false;
    widget.onHandleDragChanged(true);
    HapticFeedback.selectionClick();
    final a = widget.terminal.buffer.createAnchor(cell.x, cell.y);
    final b = widget.terminal.buffer.createAnchor((cell.x + 1).clamp(0, widget.terminal.viewWidth), cell.y);
    widget.termCtrl.setSelection(a, b);
  }

  @override
  Widget build(BuildContext context) {
    final p = HerdrPalette.of(context);
    return AnimatedBuilder(
      animation: widget.termCtrl,
      builder: (context, _) {
        final sel = widget.termCtrl.selection?.normalized;
        final gestureLayer = Positioned.fill(
          child: GestureDetector(
            behavior: HitTestBehavior.translucent,
            onLongPressStart: (d) {
              HapticFeedback.mediumImpact();
              final cell = _offsetToCell(d.localPosition);
              selectWordAtCell(widget.terminal, widget.termCtrl, cell);
            },
            onTap: sel != null ? () => widget.termCtrl.clearSelection() : null,
            onPanStart: widget.selectionMode ? _onDirectSelectStart : null,
            onPanUpdate: widget.selectionMode ? (d) => _updateHandleDrag(d.localPosition) : null,
            onPanEnd: widget.selectionMode ? (_) => _endHandleDrag() : null,
            onPanCancel: widget.selectionMode ? _endHandleDrag : null,
          ),
        );

        // Fast path: when nothing is selected, do NOT listen to scrollController
        // so live PTY output / scrolling triggers zero selection overlay rebuilds.
        if (sel == null) {
          return Stack(clipBehavior: Clip.none, children: [gestureLayer]);
        }

        return AnimatedBuilder(
          animation: widget.scrollController,
          builder: (context, _) {
            final rt = _rt();
            final double ch = (rt != null && (rt.cellSize.height as num) > 1)
                ? (rt.cellSize.height as num).toDouble()
                : widget.cellHeight;
            final startOff = _cellToOffset(sel.begin);
            final endOff = _cellToOffset(sel.end);
            const hitSize = 44.0;

            Widget buildHandle({required Key key, required Offset anchor, required bool isStart}) {
              final top = anchor.dy + ch - 4;
              final left = isStart ? anchor.dx - hitSize + 10 : anchor.dx - 10;
              if (top < -hitSize || top > widget.canvasHeight + hitSize) {
                return const SizedBox.shrink();
              }
              return Positioned(
                left: left.clamp(-12.0, widget.canvasWidth - hitSize + 12),
                top: top.clamp(0.0, widget.canvasHeight - 16),
                width: hitSize,
                height: hitSize,
                child: GestureDetector(
                  key: key,
                  behavior: HitTestBehavior.opaque,
                  onPanStart: (_) => _startHandleDrag(isStart: isStart, localPos: Offset(anchor.dx, anchor.dy + ch * 0.5)),
                  onPanUpdate: (d) {
                    final base = _lastDragLocal ?? Offset(anchor.dx, anchor.dy + ch * 0.5);
                    _updateHandleDrag(base + d.delta);
                  },
                  onPanEnd: (_) => _endHandleDrag(),
                  onPanCancel: _endHandleDrag,
                  child: Align(
                    alignment: isStart ? Alignment.topRight : Alignment.topLeft,
                    child: Padding(
                      padding: EdgeInsets.only(top: 2, right: isStart ? 6 : 0, left: isStart ? 0 : 6),
                      child: _SelectionTeardrop(color: p.accent, isStart: isStart),
                    ),
                  ),
                ),
              );
            }

            return Stack(clipBehavior: Clip.none, children: [
              gestureLayer,
              buildHandle(key: const Key('terminal-sel-handle-start'), anchor: startOff, isStart: true),
              buildHandle(key: const Key('terminal-sel-handle-end'), anchor: endOff, isStart: false),
            ]);
          },
        );
      },
    );
  }
}

class _SelectionTeardrop extends StatelessWidget {
  const _SelectionTeardrop({required this.color, required this.isStart});
  final Color color;
  final bool isStart;

  @override
  Widget build(BuildContext context) {
    return Container(
      width: 18,
      height: 18,
      decoration: BoxDecoration(
        color: color,
        borderRadius: BorderRadius.only(
          topLeft: Radius.circular(isStart ? 10 : 2),
          topRight: Radius.circular(isStart ? 2 : 10),
          bottomLeft: const Radius.circular(10),
          bottomRight: const Radius.circular(10),
        ),
        border: Border.all(color: Colors.white.withValues(alpha: 0.9), width: 1.5),
        boxShadow: [BoxShadow(color: Colors.black.withValues(alpha: 0.35), blurRadius: 4, offset: const Offset(0, 1))],
      ),
    );
  }
}

/// Floating native action bar (`복사`, `인용`, `전체`, `×`) displayed whenever
/// terminal text is selected.
class TerminalSelectionActionBar extends StatelessWidget {
  const TerminalSelectionActionBar({
    super.key,
    required this.charCount,
    required this.onCopy,
    required this.onQuote,
    required this.onSelectAll,
    required this.onClear,
  });

  final int charCount;
  final VoidCallback onCopy;
  final VoidCallback onQuote;
  final VoidCallback onSelectAll;
  final VoidCallback onClear;

  @override
  Widget build(BuildContext context) {
    final p = HerdrPalette.of(context);
    Widget btn(Key key, IconData icon, String label, VoidCallback onTap, {bool primary = false}) {
      return InkWell(
        key: key,
        onTap: onTap,
        borderRadius: BorderRadius.circular(8),
        child: Container(
          padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 6),
          decoration: BoxDecoration(
            color: primary ? p.accent : Colors.transparent,
            borderRadius: BorderRadius.circular(8),
          ),
          child: Row(mainAxisSize: MainAxisSize.min, children: [
            Icon(icon, size: 14, color: primary ? Colors.white : p.fg),
            if (label.isNotEmpty) ...[
              const SizedBox(width: 4),
              Text(label, style: TextStyle(color: primary ? Colors.white : p.fg, fontSize: 12, fontWeight: FontWeight.w700)),
            ],
          ]),
        ),
      );
    }

    return Material(
      key: const Key('terminal-selection-action-bar'),
      color: p.chrome.withValues(alpha: 0.97),
      elevation: 6,
      borderRadius: BorderRadius.circular(12),
      child: Container(
        padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 4),
        decoration: BoxDecoration(
          borderRadius: BorderRadius.circular(12),
          border: Border.all(color: p.accent.withValues(alpha: 0.55)),
        ),
        child: Row(mainAxisSize: MainAxisSize.min, children: [
          btn(const Key('terminal-sel-copy'), Icons.copy_rounded, charCount > 0 ? '복사 ($charCount)' : '복사', charCount > 0 ? onCopy : () {}, primary: charCount > 0),
          const SizedBox(width: 4),
          btn(const Key('terminal-sel-quote'), Icons.format_quote_rounded, '인용', charCount > 0 ? onQuote : () {}),
          const SizedBox(width: 2),
          btn(const Key('terminal-sel-all'), Icons.select_all_rounded, '전체', onSelectAll),
          const SizedBox(width: 2),
          btn(const Key('terminal-sel-clear'), Icons.close_rounded, '', onClear),
        ]),
      ),
    );
  }
}
