import 'dart:math' as math;
import 'package:flutter/material.dart';
import '../main_agent_icon.dart';

class MainAgentIconBadge extends StatelessWidget {
  const MainAgentIconBadge({super.key, required this.presetId, this.size = 24});
  final String presetId;
  final double size;

  @override
  Widget build(BuildContext context) {
    final preset = mainAgentIconPresetOf(presetId);
    final radius = size >= 28 ? size * 0.26 : size * 0.28;
    return Container(
      width: size,
      height: size,
      decoration: BoxDecoration(
        color: preset.surfaceColor,
        borderRadius: BorderRadius.circular(radius),
        border: Border.all(color: preset.accentColor.withValues(alpha: 0.6), width: size >= 28 ? 1.2 : 1.0),
      ),
      child: CustomPaint(
        painter: _PresetGlyphPainter(preset.id, preset.accentColor),
      ),
    );
  }
}

class _PresetGlyphPainter extends CustomPainter {
  const _PresetGlyphPainter(this.presetId, this.color);
  final String presetId;
  final Color color;

  @override
  void paint(Canvas canvas, Size size) {
    final w = size.width;
    final h = size.height;
    final c = Offset(w / 2, h / 2);
    final stroke = Paint()
      ..color = color
      ..style = PaintingStyle.stroke
      ..strokeCap = StrokeCap.round
      ..strokeJoin = StrokeJoin.round
      ..strokeWidth = math.max(1.4, w * 0.095);
    final fill = Paint()..color = color;

    switch (presetId) {
      case 'agy':
        final r = w * 0.32;
        final inner = w * 0.11;
        final diamond = Path()
          ..moveTo(c.dx, c.dy - r)
          ..lineTo(c.dx + inner, c.dy - inner)
          ..lineTo(c.dx + r, c.dy)
          ..lineTo(c.dx + inner, c.dy + inner)
          ..lineTo(c.dx, c.dy + r)
          ..lineTo(c.dx - inner, c.dy + inner)
          ..lineTo(c.dx - r, c.dy)
          ..lineTo(c.dx - inner, c.dy - inner)
          ..close();
        canvas.drawPath(diamond, stroke);
        canvas.drawCircle(c, math.max(1.5, w * 0.075), fill);
        return;
      case 'codex':
        final rect = RRect.fromRectAndRadius(
          Rect.fromCenter(center: c, width: w * 0.64, height: h * 0.56),
          Radius.circular(w * 0.13),
        );
        canvas.drawRRect(rect, stroke);
        final chevron = Path()
          ..moveTo(w * 0.34, h * 0.41)
          ..lineTo(w * 0.47, h * 0.52)
          ..lineTo(w * 0.34, h * 0.62);
        canvas.drawPath(chevron, stroke);
        canvas.drawLine(Offset(w * 0.53, h * 0.62), Offset(w * 0.67, h * 0.62), stroke);
        return;
      case 'claude':
        final r = w * 0.3;
        final d = r * 0.72;
        canvas.drawLine(Offset(c.dx, c.dy - r), Offset(c.dx, c.dy + r), stroke);
        canvas.drawLine(Offset(c.dx - r, c.dy), Offset(c.dx + r, c.dy), stroke);
        canvas.drawLine(Offset(c.dx - d, c.dy - d), Offset(c.dx + d, c.dy + d), stroke);
        canvas.drawLine(Offset(c.dx + d, c.dy - d), Offset(c.dx - d, c.dy + d), stroke);
        canvas.drawCircle(c, math.max(1.6, w * 0.085), fill);
        return;
      case 'omo':
        final r = w * 0.175;
        canvas.drawCircle(Offset(c.dx - w * 0.145, c.dy), r, stroke);
        canvas.drawCircle(Offset(c.dx + w * 0.145, c.dy), r, stroke);
        canvas.drawCircle(c, math.max(1.5, w * 0.065), fill);
        return;
      default:
        final arcRect = Rect.fromCircle(center: Offset(c.dx - w * 0.03, c.dy), radius: w * 0.28);
        canvas.drawArc(arcRect, 0.62, math.pi * 1.62, false, stroke);
        canvas.drawLine(Offset(c.dx - w * 0.02, c.dy), Offset(w * 0.77, c.dy), stroke);
        final arrow = Path()
          ..moveTo(w * 0.65, h * 0.38)
          ..lineTo(w * 0.77, c.dy)
          ..lineTo(w * 0.65, h * 0.62);
        canvas.drawPath(arrow, stroke);
        canvas.drawCircle(Offset(w * 0.74, h * 0.28), math.max(1.5, w * 0.07), Paint()..color = const Color(0xFF4FD6BE));
    }
  }

  @override
  bool shouldRepaint(covariant _PresetGlyphPainter oldDelegate) =>
      oldDelegate.presetId != presetId || oldDelegate.color != color;
}
