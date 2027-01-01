import 'dart:convert';
import 'dart:io';
import 'dart:math' as math;
import 'dart:ui' as ui;

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import '../app_controller.dart';
import '../theme.dart';
import 'media_studio_viewer.dart';

enum MarkupTool { select, pen, box, arrow }

class MarkupStroke {
  MarkupStroke({
    required this.tool,
    required this.color,
    required this.strokeWidthNorm,
    required this.points,
    this.note = '',
  });

  final MarkupTool tool;
  final Color color;
  /// Stroke width normalized against the image's shortest dimension.
  final double strokeWidthNorm;
  /// Normalized coordinates in `[0.0, 1.0]` relative to the image bounds.
  final List<Offset> points;
  String note;

  MarkupStroke copy() => MarkupStroke(
        tool: tool,
        color: color,
        strokeWidthNorm: strokeWidthNorm,
        points: List<Offset>.from(points),
        note: note,
      );
}

/// Computes normalized `[x, y, w, h]` bounding box in `[0..1]` for structured Agent AX output.
List<double> normalizedBboxOf(MarkupStroke stroke) {
  if (stroke.points.isEmpty) return const [0, 0, 0, 0];
  var minX = 1.0, minY = 1.0, maxX = 0.0, maxY = 0.0;
  for (final pt in stroke.points) {
    if (pt.dx < minX) minX = pt.dx;
    if (pt.dy < minY) minY = pt.dy;
    if (pt.dx > maxX) maxX = pt.dx;
    if (pt.dy > maxY) maxY = pt.dy;
  }
  double r3(double v) => (v.clamp(0.0, 1.0) * 1000).round() / 1000;
  return [r3(minX), r3(minY), r3(maxX - minX), r3(maxY - minY)];
}

List<Map<String, dynamic>> exportMarkupPins(List<MarkupStroke> strokes) => [
      for (var i = 0; i < strokes.length; i++)
        <String, dynamic>{
          'id': i + 1,
          'tool': strokes[i].tool.name,
          'bbox': normalizedBboxOf(strokes[i]),
          'note': strokes[i].note.trim(),
        },
    ];

/// Computes the exact `BoxFit.contain` destination rectangle of an image inside [canvasSize],
/// optionally transformed by [zoom] and [pan].
Rect computeContainedImageRect(Size canvasSize, Size imageSize, {double zoom = 1.0, Offset pan = Offset.zero}) {
  if (canvasSize.width <= 0 || canvasSize.height <= 0 || imageSize.width <= 0 || imageSize.height <= 0) {
    return Rect.zero;
  }
  final scale = math.min(canvasSize.width / imageSize.width, canvasSize.height / imageSize.height) * zoom;
  final drawW = imageSize.width * scale;
  final drawH = imageSize.height * scale;
  return Rect.fromLTWH(
    (canvasSize.width - drawW) / 2 + pan.dx,
    (canvasSize.height - drawH) / 2 + pan.dy,
    drawW,
    drawH,
  );
}

/// Converts a local pointer position inside [canvasSize] to normalized `[0..1]` image coordinates,
/// or returns `null` if outside the rendered image rectangle.
Offset? localPointToNormalizedImage(Offset local, Rect imageRect) {
  if (imageRect.width <= 0 || imageRect.height <= 0 || !imageRect.contains(local)) return null;
  return Offset(
    ((local.dx - imageRect.left) / imageRect.width).clamp(0.0, 1.0),
    ((local.dy - imageRect.top) / imageRect.height).clamp(0.0, 1.0),
  );
}

/// Computes proportional stroke width from normalized image-space units so preview and full-res
/// export cover the exact same fraction of the image regardless of viewport or export resolution.
double computeProportionalStrokeWidth(double strokeWidthNorm, Rect dst) {
  final minDim = math.max(1.0, math.min(dst.width, dst.height));
  return strokeWidthNorm * minDim;
}

void _drawArrowHead(Canvas canvas, Offset p0, Offset p1, Paint paint, double sw) {
  final ang = math.atan2(p1.dy - p0.dy, p1.dx - p0.dx);
  final len = math.max(10.0, sw * 3.0);
  final head = Path()
    ..moveTo(p1.dx - len * math.cos(ang - 0.45), p1.dy - len * math.sin(ang - 0.45))
    ..lineTo(p1.dx, p1.dy)
    ..lineTo(p1.dx - len * math.cos(ang + 0.45), p1.dy - len * math.sin(ang + 0.45));
  canvas.drawPath(head, paint);
}

void _drawPinBadge(Canvas canvas, Offset anchor, int num, Color color, double radius) {
  canvas.drawCircle(anchor, radius, Paint()..color = color);
  final tp = TextPainter(
    text: TextSpan(
      text: '$num',
      style: TextStyle(color: Colors.white, fontSize: radius * 1.15, fontWeight: FontWeight.w800),
    ),
    textDirection: TextDirection.ltr,
  )..layout();
  tp.paint(canvas, Offset(anchor.dx - tp.width / 2, anchor.dy - tp.height / 2));
}

void _paintStrokesOnCanvas(
  Canvas canvas,
  Rect dst,
  List<MarkupStroke> strokes, {
  required bool maskOnly,
  int? selectedIndex,
}) {
  final pinRadius = (math.min(dst.width, dst.height) * 0.028).clamp(9.0, 18.0);
  for (var idx = 0; idx < strokes.length; idx++) {
    final st = strokes[idx];
    if (st.points.isEmpty) continue;
    final sw = computeProportionalStrokeWidth(st.strokeWidthNorm, dst);
    final strokePaint = Paint()
      ..color = maskOnly ? Colors.white : st.color
      ..style = PaintingStyle.stroke
      ..strokeWidth = st.tool == MarkupTool.pen ? sw : math.max(2.0, sw * 0.5)
      ..strokeCap = StrokeCap.round
      ..strokeJoin = StrokeJoin.round;

    Offset pinAnchor;
    if (st.tool == MarkupTool.box) {
      final p0 = Offset(dst.left + st.points.first.dx * dst.width, dst.top + st.points.first.dy * dst.height);
      final p1 = Offset(dst.left + st.points.last.dx * dst.width, dst.top + st.points.last.dy * dst.height);
      final rect = Rect.fromPoints(p0, p1);
      final fillPaint = Paint()
        ..color = maskOnly ? Colors.white : st.color.withValues(alpha: 0.18)
        ..style = PaintingStyle.fill;
      canvas.drawRect(rect, fillPaint);
      if (!maskOnly) canvas.drawRect(rect, strokePaint);
      pinAnchor = rect.topLeft;
      if (!maskOnly && selectedIndex == idx) {
        for (final corner in [rect.topLeft, rect.topRight, rect.bottomLeft, rect.bottomRight]) {
          final r = Rect.fromCenter(center: corner, width: 9, height: 9);
          canvas.drawRect(r, Paint()..color = Colors.white);
          canvas.drawRect(r, Paint()..color = st.color..style = PaintingStyle.stroke..strokeWidth = 1.6);
        }
      }
    } else if (st.tool == MarkupTool.arrow) {
      final p0 = Offset(dst.left + st.points.first.dx * dst.width, dst.top + st.points.first.dy * dst.height);
      final p1 = Offset(dst.left + st.points.last.dx * dst.width, dst.top + st.points.last.dy * dst.height);
      canvas.drawLine(p0, p1, strokePaint);
      _drawArrowHead(canvas, p0, p1, strokePaint, strokePaint.strokeWidth);
      pinAnchor = p0;
      if (!maskOnly && selectedIndex == idx) {
        for (final end in [p0, p1]) {
          final r = Rect.fromCenter(center: end, width: 9, height: 9);
          canvas.drawRect(r, Paint()..color = Colors.white);
          canvas.drawRect(r, Paint()..color = st.color..style = PaintingStyle.stroke..strokeWidth = 1.6);
        }
      }
    } else {
      final path = Path();
      final first = Offset(dst.left + st.points.first.dx * dst.width, dst.top + st.points.first.dy * dst.height);
      path.moveTo(first.dx, first.dy);
      if (st.points.length == 1) {
        path.lineTo(first.dx + 0.5, first.dy + 0.5);
      } else {
        for (var i = 1; i < st.points.length; i++) {
          path.lineTo(dst.left + st.points[i].dx * dst.width, dst.top + st.points[i].dy * dst.height);
        }
      }
      canvas.drawPath(path, strokePaint);
      pinAnchor = first;
    }

    if (!maskOnly) {
      _drawPinBadge(canvas, pinAnchor, idx + 1, st.color, pinRadius);
    }
  }
}

/// Renders an annotated PNG and a matching white-on-black binary mask PNG directly on-device
/// from an immutable deep copy of [strokes].
Future<({Uint8List annotatedPng, Uint8List maskPng})> renderMarkupExportPngs({
  required ui.Image image,
  required List<MarkupStroke> strokes,
  int maxDimension = 2048,
}) async {
  final snapshot = [for (final s in strokes) s.copy()];
  final srcW = image.width.toDouble();
  final srcH = image.height.toDouble();
  final scale = math.min(1.0, maxDimension / math.max(1.0, math.max(srcW, srcH)));
  final outW = math.max(1, (srcW * scale).round());
  final outH = math.max(1, (srcH * scale).round());
  final dst = Rect.fromLTWH(0, 0, outW.toDouble(), outH.toDouble());

  Future<Uint8List> encode({required bool maskOnly}) async {
    final rec = ui.PictureRecorder();
    final canvas = Canvas(rec, dst);
    if (maskOnly) {
      canvas.drawRect(dst, Paint()..color = Colors.black);
    } else {
      canvas.drawImageRect(image, Rect.fromLTWH(0, 0, srcW, srcH), dst, Paint()..filterQuality = FilterQuality.high);
    }
    _paintStrokesOnCanvas(canvas, dst, snapshot, maskOnly: maskOnly);
    final pic = rec.endRecording();
    ui.Image? rendered;
    try {
      rendered = await pic.toImage(outW, outH);
      final bd = await rendered.toByteData(format: ui.ImageByteFormat.png);
      if (bd == null) throw StateError('PNG encoding failed');
      return bd.buffer.asUint8List();
    } finally {
      rendered?.dispose();
      pic.dispose();
    }
  }

  final annotated = await encode(maskOnly: false);
  final mask = await encode(maskOnly: true);
  return (annotatedPng: annotated, maskPng: mask);
}

class _MarkupCanvasPainter extends CustomPainter {
  _MarkupCanvasPainter({
    required this.image,
    required this.strokes,
    required this.zoom,
    required this.pan,
    required this.selectedIndex,
  });

  final ui.Image image;
  final List<MarkupStroke> strokes;
  final double zoom;
  final Offset pan;
  final int? selectedIndex;

  @override
  void paint(Canvas canvas, Size size) {
    canvas.clipRect(Offset.zero & size);
    final imgSize = Size(image.width.toDouble(), image.height.toDouble());
    final dst = computeContainedImageRect(size, imgSize, zoom: zoom, pan: pan);
    if (dst.isEmpty) return;
    canvas.drawImageRect(
      image,
      Rect.fromLTWH(0, 0, imgSize.width, imgSize.height),
      dst,
      Paint()..filterQuality = FilterQuality.medium,
    );
    _paintStrokesOnCanvas(canvas, dst, strokes, maskOnly: false, selectedIndex: selectedIndex);
  }

  @override
  bool shouldRepaint(covariant _MarkupCanvasPainter oldDelegate) => true;
}

/// Returns true for box strokes whose normalized width OR height is degenerate (0D point or 1D line).
bool isDegenerateMarkupBox(MarkupStroke stroke) {
  if (stroke.tool != MarkupTool.box) return false;
  if (stroke.points.length < 2) return true;
  final p0 = stroke.points.first;
  final p1 = stroke.points[1];
  return (p0.dx - p1.dx).abs() < 0.003 || (p0.dy - p1.dy).abs() < 0.003;
}

class NativeImageMarkupEditor extends StatefulWidget {
  const NativeImageMarkupEditor({
    super.key,
    required this.controller,
    required this.path,
    required this.title,
    required this.origin,
    this.machine,
    this.machinePinned = false,
    this.onCompleted,
  });

  final HerdrAppController controller;
  final String path;
  final String title;
  final StudioOriginSnapshot origin;
  final String? machine;
  final bool machinePinned;
  final VoidCallback? onCompleted;

  @override
  State<NativeImageMarkupEditor> createState() => _NativeImageMarkupEditorState();
}

class _NativeImageMarkupEditorState extends State<NativeImageMarkupEditor> {
  static const List<Color> _kPalette = [
    Color(0xFF8C63F5),
    Color(0xFFF43F5E),
    Color(0xFFF59E0B),
    Color(0xFF38BDF8),
  ];
  static const List<({String label, double norm})> _kSizes = [
    (label: 'S', norm: 0.006),
    (label: 'M', norm: 0.014),
    (label: 'L', norm: 0.026),
  ];
  static const List<String> _kTags = ['영역 수정', '정렬/레이아웃', '색감/조명', '제거/정리'];

  ui.Image? _image;
  bool _loading = true;
  bool _submitting = false;
  MarkupStroke? _activeStroke;
  String? _error;
  MarkupTool _tool = MarkupTool.pen;
  Color _color = _kPalette.first;
  final int _sizeIdx = 1;
  String _activeTag = '';
  double _zoom = 1.0;
  Offset _pan = Offset.zero;
  double _gestureStartZoom = 1.0;
  Offset _gestureStartPan = Offset.zero;
  Offset _gestureStartFocal = Offset.zero;
  int? _selectedIdx;
  String _dragMode = 'none'; // none | draw | pan | move | nw | ne | sw | se | p0 | p1
  Offset _dragStartNorm = Offset.zero;
  List<Offset> _dragOrigPts = const [];
  final List<MarkupStroke> _strokes = <MarkupStroke>[];
  final TextEditingController _noteCtrl = TextEditingController();
  final TextEditingController _pinNoteCtrl = TextEditingController();
  Size _canvasSize = Size.zero;
  late final StudioOriginSnapshot _origin;
  late final String _sourceMachine;

  @override
  void initState() {
    super.initState();
    _origin = widget.origin;
    _sourceMachine = widget.machinePinned
        ? (widget.machine ?? '').trim()
        : ((widget.machine ?? '').trim().isNotEmpty ? widget.machine!.trim() : _origin.destMachine);
    _loadImage();
  }

  bool _isOriginCurrent() => _origin.matches(widget.controller);

  @override
  void dispose() {
    _image?.dispose();
    _noteCtrl.dispose();
    _pinNoteCtrl.dispose();
    super.dispose();
  }

  void _syncSelectedPinField() {
    final idx = _selectedIdx;
    final txt = (idx != null && idx >= 0 && idx < _strokes.length) ? _strokes[idx].note : '';
    if (_pinNoteCtrl.text != txt) {
      _pinNoteCtrl.value = TextEditingValue(text: txt, selection: TextSelection.collapsed(offset: txt.length));
    }
  }

  Future<ui.Image> _buildDemoPlaceholderImage() async {
    const w = 640, h = 400;
    final rec = ui.PictureRecorder();
    final canvas = Canvas(rec, const Rect.fromLTWH(0, 0, 640, 400));
    canvas.drawRect(const Rect.fromLTWH(0, 0, 640, 400), Paint()..color = const Color(0xFF1E2430));
    canvas.drawRRect(
      RRect.fromRectAndRadius(const Rect.fromLTWH(48, 48, 544, 304), const Radius.circular(18)),
      Paint()..color = const Color(0xFF283142),
    );
    final pic = rec.endRecording();
    try {
      return await pic.toImage(w, h);
    } finally {
      pic.dispose();
    }
  }

  Future<Uint8List> _fetchRawImageBytes() async {
    final c = widget.controller;
    if (!_isOriginCurrent()) {
      throw StateError('활성 세션 또는 연결이 변경되었습니다');
    }
    final profile = _origin.profile;
    final apiPath = c.buildImageApiPath(widget.path, _sourceMachine.isNotEmpty ? _sourceMachine : null, machinePinned: true);
    if (c.isE2eeMediaActive) {
      return c.mediaCache.loadMedia(
        profile: profile,
        pathWithQuery: apiPath,
        fetcher: c.effectiveMediaFetcher,
      );
    }
    final uri = Uri.parse('${profile.cleanBaseUrl}$apiPath');
    final client = HttpClient()..connectionTimeout = const Duration(seconds: 15);
    try {
      final req = await client.getUrl(uri);
      final tok = profile.token.trim();
      if (tok.isNotEmpty) req.headers.set('Authorization', 'Bearer $tok');
      final res = await req.close().timeout(const Duration(seconds: 20));
      if (res.statusCode < 200 || res.statusCode >= 300) {
        throw HttpException('HTTP ${res.statusCode}', uri: uri);
      }
      final chunks = <int>[];
      await for (final part in res) {
        chunks.addAll(part);
      }
      return Uint8List.fromList(chunks);
    } finally {
      client.close(force: true);
    }
  }

  Future<void> _loadImage() async {
    if (!_isOriginCurrent()) {
      if (mounted) {
        setState(() {
          _loading = false;
          _error = '이미지 로드 전 활성 세션 또는 연결이 변경되었습니다';
        });
      }
      return;
    }
    setState(() {
      _loading = true;
      _error = null;
    });
    try {
      ui.Image decoded;
      if (_origin.demoMode) {
        decoded = await _buildDemoPlaceholderImage();
      } else {
        final bytes = await _fetchRawImageBytes();
        if (!mounted || !_isOriginCurrent()) {
          if (mounted) {
            setState(() {
              _loading = false;
              _error = '이미지 로드 중 활성 세션 또는 연결이 변경되었습니다';
            });
          }
          return;
        }
        final codec = await ui.instantiateImageCodec(bytes);
        try {
          final frame = await codec.getNextFrame();
          decoded = frame.image;
        } finally {
          codec.dispose();
        }
      }
      if (!mounted || !_isOriginCurrent()) {
        decoded.dispose();
        if (mounted) {
          setState(() {
            _loading = false;
            _error = '이미지 로드 중 활성 세션 또는 연결이 변경되었습니다';
          });
        }
        return;
      }
      _image?.dispose();
      setState(() {
        _image = decoded;
        _loading = false;
      });
    } catch (err) {
      if (!mounted) return;
      setState(() {
        _loading = false;
        _error = '$err';
      });
    }
  }

  Rect get _currentImageRect {
    final img = _image;
    if (img == null || _canvasSize.isEmpty) return Rect.zero;
    return computeContainedImageRect(_canvasSize, Size(img.width.toDouble(), img.height.toDouble()), zoom: _zoom, pan: _pan);
  }

  ({int index, String part})? _hitTest(Offset local) {
    final dst = _currentImageRect;
    if (dst.isEmpty) return null;
    const tol = 18.0;
    for (var i = _strokes.length - 1; i >= 0; i--) {
      final st = _strokes[i];
      if (st.points.length < 2) continue;
      final p0 = Offset(dst.left + st.points.first.dx * dst.width, dst.top + st.points.first.dy * dst.height);
      final p1 = Offset(dst.left + st.points.last.dx * dst.width, dst.top + st.points.last.dy * dst.height);
      if (st.tool == MarkupTool.box) {
        final r = Rect.fromPoints(p0, p1);
        final corners = [('nw', r.topLeft), ('ne', r.topRight), ('sw', r.bottomLeft), ('se', r.bottomRight)];
        for (final c in corners) {
          if ((local - c.$2).distance <= tol) return (index: i, part: c.$1);
        }
        if (r.inflate(8).contains(local)) return (index: i, part: 'move');
      } else if (st.tool == MarkupTool.arrow) {
        if ((local - p0).distance <= tol) return (index: i, part: 'p0');
        if ((local - p1).distance <= tol) return (index: i, part: 'p1');
        final d = p1 - p0;
        final l2 = d.dx * d.dx + d.dy * d.dy;
        final t = l2 > 0 ? (((local.dx - p0.dx) * d.dx + (local.dy - p0.dy) * d.dy) / l2).clamp(0.0, 1.0) : 0.0;
        final proj = Offset(p0.dx + t * d.dx, p0.dy + t * d.dy);
        if ((local - proj).distance <= tol) return (index: i, part: 'move');
      }
    }
    return null;
  }

  void _setZoom(double next) {
    setState(() {
      _zoom = next.clamp(1.0, 4.0);
      if (_zoom <= 1.01) _pan = Offset.zero;
    });
  }

  void _onScaleStart(ScaleStartDetails d) {
    if (_submitting) return;
    _gestureStartZoom = _zoom;
    _gestureStartPan = _pan;
    _gestureStartFocal = d.localFocalPoint;
    if (d.pointerCount >= 2) {
      _activeStroke = null;
      _dragMode = 'pinch';
      return;
    }
    final local = d.localFocalPoint;
    if (_tool == MarkupTool.select) {
      final hit = _hitTest(local);
      if (hit != null) {
        final rect = _currentImageRect;
        final norm = Offset(
          ((local.dx - rect.left) / rect.width).clamp(0.0, 1.0),
          ((local.dy - rect.top) / rect.height).clamp(0.0, 1.0),
        );
        setState(() {
          _selectedIdx = hit.index;
          _dragMode = hit.part;
          _dragStartNorm = norm;
          _dragOrigPts = List<Offset>.from(_strokes[hit.index].points);
          _syncSelectedPinField();
        });
      } else {
        setState(() {
          _selectedIdx = null;
          _dragMode = 'pan';
          _syncSelectedPinField();
        });
      }
      return;
    }
    final norm = localPointToNormalizedImage(local, _currentImageRect);
    if (norm == null) {
      _activeStroke = null;
      _dragMode = 'none';
      return;
    }
    final stroke = MarkupStroke(
      tool: _tool,
      color: _color,
      strokeWidthNorm: _kSizes[_sizeIdx].norm,
      points: [norm],
    );
    setState(() {
      _activeStroke = stroke;
      _strokes.add(stroke);
      _selectedIdx = _strokes.length - 1;
      _dragMode = 'draw';
      _syncSelectedPinField();
    });
  }

  void _onScaleUpdate(ScaleUpdateDetails d) {
    if (_submitting) return;
    if (_dragMode == 'pinch' || d.pointerCount >= 2) {
      setState(() {
        _zoom = (_gestureStartZoom * d.scale).clamp(1.0, 4.0);
        _pan = _zoom <= 1.01 ? Offset.zero : _gestureStartPan + (d.localFocalPoint - _gestureStartFocal);
      });
      return;
    }
    if (_dragMode == 'pan') {
      if (_zoom > 1.01) {
        setState(() => _pan = _gestureStartPan + (d.localFocalPoint - _gestureStartFocal));
      }
      return;
    }
    final rect = _currentImageRect;
    if (rect.isEmpty) return;
    final norm = Offset(
      ((d.localFocalPoint.dx - rect.left) / rect.width).clamp(0.0, 1.0),
      ((d.localFocalPoint.dy - rect.top) / rect.height).clamp(0.0, 1.0),
    );
    if (_dragMode == 'draw') {
      final cur = _activeStroke;
      if (cur == null || !_strokes.contains(cur)) return;
      setState(() {
        if (cur.tool == MarkupTool.box || cur.tool == MarkupTool.arrow) {
          if (cur.points.length == 1) {
            cur.points.add(norm);
          } else {
            cur.points[1] = norm;
          }
        } else {
          cur.points.add(norm);
        }
      });
      return;
    }
    final idx = _selectedIdx;
    if (idx == null || idx < 0 || idx >= _strokes.length || _dragOrigPts.length < 2) return;
    final st = _strokes[idx];
    setState(() {
      if (_dragMode == 'move') {
        final delta = norm - _dragStartNorm;
        st.points[0] = Offset((_dragOrigPts[0].dx + delta.dx).clamp(0.0, 1.0), (_dragOrigPts[0].dy + delta.dy).clamp(0.0, 1.0));
        st.points[1] = Offset((_dragOrigPts[1].dx + delta.dx).clamp(0.0, 1.0), (_dragOrigPts[1].dy + delta.dy).clamp(0.0, 1.0));
      } else if (_dragMode == 'p0') {
        st.points[0] = norm;
      } else if (_dragMode == 'p1') {
        st.points[1] = norm;
      } else {
        final minX = math.min(_dragOrigPts[0].dx, _dragOrigPts[1].dx);
        final maxX = math.max(_dragOrigPts[0].dx, _dragOrigPts[1].dx);
        final minY = math.min(_dragOrigPts[0].dy, _dragOrigPts[1].dy);
        final maxY = math.max(_dragOrigPts[0].dy, _dragOrigPts[1].dy);
        final x0 = _dragMode.contains('w') ? norm.dx : minX;
        final x1 = _dragMode.contains('e') ? norm.dx : maxX;
        final y0 = _dragMode.contains('n') ? norm.dy : minY;
        final y1 = _dragMode.contains('s') ? norm.dy : maxY;
        st.points[0] = Offset(x0, y0);
        st.points[1] = Offset(x1, y1);
      }
    });
  }

  void _onScaleEnd() {
    final cur = _activeStroke;
    setState(() {
      if (cur != null) {
        if (isDegenerateMarkupBox(cur) ||
            (cur.tool == MarkupTool.arrow && (cur.points.length < 2 || (cur.points[0] - cur.points[1]).distance < 0.006))) {
          _strokes.remove(cur);
          _selectedIdx = _strokes.isEmpty ? null : _strokes.length - 1;
          _syncSelectedPinField();
        }
        _activeStroke = null;
      }
      _dragMode = 'none';
    });
  }

  bool get _canSave =>
      !_submitting && _activeStroke == null && _image != null && (_strokes.isNotEmpty || _noteCtrl.text.trim().isNotEmpty || _activeTag.isNotEmpty);

  Future<void> _submit() async {
    final img = _image;
    if (!_canSave || img == null) return;
    final c = widget.controller;
    if (!_isOriginCurrent()) {
      ScaffoldMessenger.maybeOf(context)?.showSnackBar(
        const SnackBar(content: Text('마크업을 시작한 세션과 현재 활성 세션이 달라 저장하지 않았습니다'), duration: Duration(seconds: 3)),
      );
      return;
    }
    final strokesSnapshot = [for (final s in _strokes) s.copy()];
    final pinsPayload = exportMarkupPins(strokesSnapshot);
    final noteText = _noteCtrl.text.trim();
    final tagText = _activeTag;

    setState(() {
      _submitting = true;
      _activeStroke = null;
    });
    try {
      final uploaded = <String>[];
      if (strokesSnapshot.isNotEmpty && !c.demoMode) {
        if (_origin.address.isEmpty || _origin.address.startsWith('dori://')) {
          throw StateError('활성 에이전트 세션이 없어 마크업 이미지를 업로드할 수 없습니다');
        }
        final exported = await renderMarkupExportPngs(image: img, strokes: strokesSnapshot);
        final stem = widget.title.replaceAll(RegExp(r'[^A-Za-z0-9._-]+'), '_');
        final stamp = DateTime.now().millisecondsSinceEpoch;
        for (final pair in [
          (exported.annotatedPng, '$stem-$stamp-review.png'),
          (exported.maskPng, '$stem-$stamp-review.mask.png'),
        ]) {
          if (!mounted || !_isOriginCurrent()) {
            throw StateError('업로드 중 활성 세션 또는 연결이 변경되었습니다');
          }
          final up = await c.uploadMediaBase64(_origin.address, pair.$2, base64Encode(pair.$1));
          if (up == null || up.trim().isEmpty) {
            throw StateError('마크업 이미지 업로드 실패 (${pair.$2})');
          }
          uploaded.add(up.trim());
        }
      }

      if (!mounted) return;
      if (!_isOriginCurrent()) {
        throw StateError('세션이 변경되어 드래프트를 업데이트하지 않았습니다');
      }

      final nextDraft = formatMobileStudioDraft(
        c.currentDraft,
        <String, dynamic>{
          'mode': 'image',
          'source': widget.path,
          'actionTag': tagText,
          'pins': pinsPayload,
          'note': noteText,
        },
        uploadedPaths: uploaded,
      );
      c.updateDraft(nextDraft);
      HapticFeedback.mediumImpact();
      ScaffoldMessenger.maybeOf(context)?.showSnackBar(
        const SnackBar(content: Text('마크업 피드백이 컴포저 드래프트에 추가되었습니다'), duration: Duration(seconds: 2)),
      );
      widget.onCompleted?.call();
    } catch (err) {
      if (mounted) {
        ScaffoldMessenger.maybeOf(context)?.showSnackBar(
          SnackBar(content: Text('마크업 저장 실패: $err'), duration: const Duration(seconds: 3)),
        );
      }
    } finally {
      if (mounted) setState(() => _submitting = false);
    }
  }

  Widget _toolBtn(HerdrPalette p, {required Key key, required IconData icon, required String label, required bool active, required VoidCallback? onTap}) {
    return InkWell(
      key: key,
      onTap: onTap,
      borderRadius: BorderRadius.circular(99),
      child: Container(
        height: 28,
        padding: const EdgeInsets.symmetric(horizontal: 9),
        decoration: BoxDecoration(
          color: active ? p.accent : Colors.transparent,
          borderRadius: BorderRadius.circular(99),
        ),
        child: Row(
          mainAxisSize: MainAxisSize.min,
          children: [
            Icon(icon, size: 13.5, color: active ? Colors.white : p.muted),
            const SizedBox(width: 4),
            Text(label, style: TextStyle(color: active ? Colors.white : p.fg, fontSize: 11, fontWeight: FontWeight.w600)),
          ],
        ),
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final p = HerdrPalette.of(context);
    final selValid = _selectedIdx != null && _selectedIdx! >= 0 && _selectedIdx! < _strokes.length;
    return Column(
      key: const Key('native-image-markup-editor'),
      children: [
        Container(
          padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 6),
          decoration: BoxDecoration(color: p.chrome, border: Border(bottom: BorderSide(color: p.hairline))),
          child: SingleChildScrollView(
            scrollDirection: Axis.horizontal,
            child: Row(
              children: [
                Container(
                  padding: const EdgeInsets.all(2),
                  decoration: BoxDecoration(
                    color: p.surface,
                    borderRadius: BorderRadius.circular(99),
                    border: Border.all(color: p.hairline),
                  ),
                  child: Row(
                    mainAxisSize: MainAxisSize.min,
                    children: [
                      _toolBtn(p, key: const Key('markup-tool-select'), icon: Icons.near_me_rounded, label: '선택', active: _tool == MarkupTool.select, onTap: _submitting ? null : () => setState(() => _tool = MarkupTool.select)),
                      _toolBtn(p, key: const Key('markup-tool-box'), icon: Icons.crop_square_rounded, label: '사각형', active: _tool == MarkupTool.box, onTap: _submitting ? null : () => setState(() => _tool = MarkupTool.box)),
                      _toolBtn(p, key: const Key('markup-tool-arrow'), icon: Icons.north_east_rounded, label: '화살표', active: _tool == MarkupTool.arrow, onTap: _submitting ? null : () => setState(() => _tool = MarkupTool.arrow)),
                      _toolBtn(p, key: const Key('markup-tool-pen'), icon: Icons.edit_rounded, label: '펜', active: _tool == MarkupTool.pen, onTap: _submitting ? null : () => setState(() => _tool = MarkupTool.pen)),
                    ],
                  ),
                ),
                const SizedBox(width: 8),
                InkWell(
                  key: const Key('markup-zoom-out'),
                  onTap: () => _setZoom(_zoom / 1.25),
                  borderRadius: BorderRadius.circular(6),
                  child: Padding(padding: const EdgeInsets.all(4), child: Icon(Icons.remove_rounded, size: 15, color: p.muted)),
                ),
                InkWell(
                  key: const Key('markup-zoom-fit'),
                  onTap: () => _setZoom(1.0),
                  borderRadius: BorderRadius.circular(6),
                  child: Padding(
                    padding: const EdgeInsets.symmetric(horizontal: 5, vertical: 3),
                    child: Text('${(_zoom * 100).round()}%', style: TextStyle(color: p.fg, fontSize: 11, fontWeight: FontWeight.w600)),
                  ),
                ),
                InkWell(
                  key: const Key('markup-zoom-in'),
                  onTap: () => _setZoom(_zoom * 1.25),
                  borderRadius: BorderRadius.circular(6),
                  child: Padding(padding: const EdgeInsets.all(4), child: Icon(Icons.add_rounded, size: 15, color: p.muted)),
                ),
                const SizedBox(width: 6),
                for (final col in _kPalette)
                  Padding(
                    padding: const EdgeInsets.only(right: 5),
                    child: InkWell(
                      onTap: _submitting ? null : () => setState(() => _color = col),
                      customBorder: const CircleBorder(),
                      child: Container(
                        width: 18,
                        height: 18,
                        decoration: BoxDecoration(
                          color: col,
                          shape: BoxShape.circle,
                          border: Border.all(color: _color == col ? p.fg : p.hairline, width: _color == col ? 2 : 1),
                        ),
                      ),
                    ),
                  ),
                IconButton(
                  key: const Key('markup-undo-btn'),
                  tooltip: '실행 취소',
                  visualDensity: VisualDensity.compact,
                  onPressed: (_submitting || _activeStroke != null || _strokes.isEmpty)
                      ? null
                      : () => setState(() {
                            _activeStroke = null;
                            _strokes.removeLast();
                            _selectedIdx = _strokes.isEmpty ? null : _strokes.length - 1;
                            _syncSelectedPinField();
                          }),
                  icon: Icon(Icons.undo_rounded, size: 16, color: (_submitting || _activeStroke != null || _strokes.isEmpty) ? p.dim : p.fg),
                ),
                IconButton(
                  key: const Key('markup-clear-btn'),
                  tooltip: '모두 지우기',
                  visualDensity: VisualDensity.compact,
                  onPressed: (_submitting || _activeStroke != null || _strokes.isEmpty)
                      ? null
                      : () => setState(() {
                            _activeStroke = null;
                            _strokes.clear();
                            _selectedIdx = null;
                            _syncSelectedPinField();
                          }),
                  icon: Icon(Icons.delete_outline_rounded, size: 16, color: (_submitting || _activeStroke != null || _strokes.isEmpty) ? p.dim : p.red),
                ),
              ],
            ),
          ),
        ),
        Expanded(
          child: Container(
            color: const Color(0xFF111114),
            width: double.infinity,
            child: _loading
                ? const Center(child: CircularProgressIndicator(strokeWidth: 2))
                : _error != null
                    ? Center(
                        child: Padding(
                          padding: const EdgeInsets.all(20),
                          child: Column(
                            mainAxisSize: MainAxisSize.min,
                            children: [
                              Text('이미지를 불러오지 못했습니다', style: TextStyle(color: p.red, fontSize: 13, fontWeight: FontWeight.w600)),
                              const SizedBox(height: 6),
                              Text(_error!, maxLines: 3, overflow: TextOverflow.ellipsis, textAlign: TextAlign.center, style: TextStyle(color: p.dim, fontSize: 11)),
                              const SizedBox(height: 10),
                              OutlinedButton.icon(onPressed: _loadImage, icon: const Icon(Icons.refresh_rounded, size: 15), label: const Text('다시 시도')),
                            ],
                          ),
                        ),
                      )
                    : LayoutBuilder(
                        builder: (context, constraints) {
                          _canvasSize = Size(constraints.maxWidth, constraints.maxHeight);
                          return GestureDetector(
                            key: const Key('markup-draw-surface'),
                            behavior: HitTestBehavior.opaque,
                            onScaleStart: _onScaleStart,
                            onScaleUpdate: _onScaleUpdate,
                            onScaleEnd: (_) => _onScaleEnd(),
                            child: CustomPaint(
                              size: _canvasSize,
                              painter: _MarkupCanvasPainter(
                                image: _image!,
                                strokes: _strokes,
                                zoom: _zoom,
                                pan: _pan,
                                selectedIndex: _selectedIdx,
                              ),
                            ),
                          );
                        },
                      ),
          ),
        ),
        if (selValid)
          Container(
            padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 6),
            decoration: BoxDecoration(color: p.surface, border: Border(top: BorderSide(color: p.hairline))),
            child: Row(
              children: [
                Container(
                  width: 20,
                  height: 20,
                  alignment: Alignment.center,
                  decoration: BoxDecoration(color: _strokes[_selectedIdx!].color, shape: BoxShape.circle),
                  child: Text('${_selectedIdx! + 1}', style: const TextStyle(color: Colors.white, fontSize: 10.5, fontWeight: FontWeight.w800)),
                ),
                const SizedBox(width: 8),
                Expanded(
                  child: TextField(
                    key: const Key('markup-pin-note-input'),
                    controller: _pinNoteCtrl,
                    enabled: !_submitting,
                    onChanged: (v) => _strokes[_selectedIdx!].note = v,
                    style: TextStyle(color: p.fg, fontSize: 12),
                    decoration: InputDecoration(
                      hintText: '#${_selectedIdx! + 1} 핀 수정 지시 입력…',
                      hintStyle: TextStyle(color: p.dim, fontSize: 11.5),
                      isDense: true,
                      border: InputBorder.none,
                      contentPadding: const EdgeInsets.symmetric(vertical: 4),
                    ),
                  ),
                ),
                IconButton(
                  key: const Key('markup-delete-pin-btn'),
                  visualDensity: VisualDensity.compact,
                  tooltip: '선택 핀 삭제',
                  onPressed: _submitting
                      ? null
                      : () => setState(() {
                            _strokes.removeAt(_selectedIdx!);
                            _selectedIdx = _strokes.isEmpty ? null : math.min(_selectedIdx!, _strokes.length - 1);
                            _syncSelectedPinField();
                          }),
                  icon: Icon(Icons.close_rounded, size: 16, color: p.red),
                ),
              ],
            ),
          ),
        Container(
          padding: const EdgeInsets.fromLTRB(10, 8, 10, 10),
          decoration: BoxDecoration(color: p.chrome, border: Border(top: BorderSide(color: p.hairline))),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              SingleChildScrollView(
                scrollDirection: Axis.horizontal,
                child: Row(
                  children: [
                    for (final tag in _kTags)
                      Padding(
                        padding: const EdgeInsets.only(right: 6),
                        child: InkWell(
                          onTap: _submitting ? null : () => setState(() => _activeTag = _activeTag == tag ? '' : tag),
                          borderRadius: BorderRadius.circular(99),
                          child: Container(
                            padding: const EdgeInsets.symmetric(horizontal: 9, vertical: 4),
                            decoration: BoxDecoration(
                              color: _activeTag == tag ? p.accent.withValues(alpha: 0.16) : Colors.transparent,
                              borderRadius: BorderRadius.circular(99),
                              border: Border.all(color: _activeTag == tag ? p.accent : p.hairline),
                            ),
                            child: Text(tag, style: TextStyle(fontSize: 11, fontWeight: FontWeight.w600, color: _activeTag == tag ? p.accent : p.muted)),
                          ),
                        ),
                      ),
                  ],
                ),
              ),
              const SizedBox(height: 6),
              Row(
                children: [
                  Expanded(
                    child: TextField(
                      key: const Key('markup-note-input'),
                      controller: _noteCtrl,
                      enabled: !_submitting,
                      onChanged: (_) => setState(() {}),
                      style: TextStyle(color: p.fg, fontSize: 12.5),
                      decoration: InputDecoration(
                        hintText: '수정·편집 제안을 입력하세요…',
                        hintStyle: TextStyle(color: p.dim, fontSize: 12),
                        isDense: true,
                        filled: true,
                        fillColor: p.surface,
                        contentPadding: const EdgeInsets.symmetric(horizontal: 10, vertical: 8),
                        border: OutlineInputBorder(borderRadius: BorderRadius.circular(8), borderSide: BorderSide(color: p.hairline)),
                        enabledBorder: OutlineInputBorder(borderRadius: BorderRadius.circular(8), borderSide: BorderSide(color: p.hairline)),
                      ),
                    ),
                  ),
                  const SizedBox(width: 8),
                  FilledButton(
                    key: const Key('markup-save-btn'),
                    onPressed: _canSave ? _submit : null,
                    style: FilledButton.styleFrom(
                      backgroundColor: p.accent,
                      foregroundColor: Colors.white,
                      padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 9),
                      minimumSize: const Size(0, 34),
                    ),
                    child: _submitting
                        ? const SizedBox(width: 14, height: 14, child: CircularProgressIndicator(strokeWidth: 2, color: Colors.white))
                        : const Text('드래프트에 추가', style: TextStyle(fontSize: 12, fontWeight: FontWeight.w700)),
                  ),
                ],
              ),
            ],
          ),
        ),
      ],
    );
  }
}
