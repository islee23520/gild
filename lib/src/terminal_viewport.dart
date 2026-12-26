import 'dart:math' as math;

const double kTerminalFontMin = 8.0;
const double kTerminalFontMax = 26.0;
const double kChatScaleMin = 0.8;
const double kChatScaleMax = 1.8;

/// Ovis-parity pinch font sizing (`pinchFontSize.ts`): scales smoothly from gesture start
/// and clamps within readable terminal bounds.
double computePinchFontSize(double startSize, double scale) {
  if (!scale.isFinite || scale <= 0) return startSize.clamp(kTerminalFontMin, kTerminalFontMax);
  final raw = (startSize * scale).clamp(kTerminalFontMin, kTerminalFontMax);
  return (raw * 2).roundToDouble() / 2.0;
}

/// Scales chat text cleanly during a two-finger pinch gesture.
double computePinchTextScale(double startScale, double scale) {
  if (!scale.isFinite || scale <= 0) return startScale.clamp(kChatScaleMin, kChatScaleMax);
  final raw = (startScale * scale).clamp(kChatScaleMin, kChatScaleMax);
  return (raw * 20).roundToDouble() / 20.0;
}

/// Computes the natural fit-width font size so a remote PTY grid (`cols`) fits `viewportWidth`.
double computeFitFontSize(double viewportWidth, int cols) {
  final safeCols = math.max(40, cols);
  if (viewportWidth <= 0) return 11.5;
  return (viewportWidth / (safeCols * 0.615)).clamp(8.5, 14.5);
}

/// Computes the canvas width needed for `cols` at `fontSize`. When > viewportWidth, horizontal
/// touch panning activates automatically (Ovis `canPanTerminalGrid`).
double computeTerminalCanvasWidth(double viewportWidth, int cols, double fontSize, {required bool fitWidth}) {
  if (fitWidth) return math.max(viewportWidth, 1.0);
  final gridPx = math.max(40, cols) * fontSize * 0.618;
  return gridPx.clamp(math.max(viewportWidth, 1.0), 3200.0);
}

/// Computes exact mobile PTY columns and rows for Reflow mode using measured monospace cell metrics.
({int cols, int rows}) computeMobileGridSize(double viewportW, double viewportH, double cellW, double cellH) {
  final safeW = math.max(120.0, viewportW - 16.0);
  final safeH = math.max(120.0, viewportH - 12.0);
  final cw = cellW > 1.0 ? cellW : 7.5;
  final ch = cellH > 1.0 ? cellH : 16.0;
  return (
    cols: (safeW / cw).floor().clamp(40, 140),
    rows: (safeH / ch).floor().clamp(14, 90),
  );
}

/// Formats an SGR 1006 mouse wheel escape sequence for alt-screen / TUI apps (Ovis parity).
/// `direction < 0` scrolls up (older lines, button 64); `direction > 0` scrolls down (button 65).
String encodeSgrWheel(int direction, {int col = 1, int row = 1}) {
  final btn = direction < 0 ? 64 : 65;
  final c = col.clamp(1, 240);
  final r = row.clamp(1, 100);
  return '\x1b[<$btn;$c;${r}M';
}

/// Applies sticky Ctrl / Alt modifiers to a single terminal character or escape sequence.
String applyStickyModifiers(String data, {required bool ctrl, required bool alt}) {
  if (data.isEmpty) return data;
  var out = data;
  if (ctrl && out.length == 1) {
    final code = out.toUpperCase().codeUnitAt(0);
    if (code >= 64 && code <= 95) out = String.fromCharCode(code - 64);
  }
  if (alt && !out.startsWith('\x1b')) out = '\x1b$out';
  return out;
}

/// Accumulates touch drag pixels into crisp integer terminal line steps (Ovis `wheelSteps`).
class TouchLineAccumulator {
  double _carry = 0;

  void reset() => _carry = 0;

  /// Returns signed whole-line steps to scroll (positive = finger moved down -> scroll up into history).
  int consume(double dyPixels, double lineHeightPx) {
    if (!dyPixels.isFinite || lineHeightPx <= 0) return 0;
    _carry += dyPixels;
    final steps = (_carry / lineHeightPx).truncate();
    if (steps != 0) _carry -= steps * lineHeightPx;
    return steps;
  }
}
