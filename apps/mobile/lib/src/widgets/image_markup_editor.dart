import 'dart:convert';
import 'dart:io';
import 'dart:math' as math;
import 'dart:ui' as ui;

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import '../app_controller.dart';
import '../theme.dart';
import 'media_studio_viewer.dart';

enum MarkupTool { pen, box }

class MarkupStroke {
  MarkupStroke({
    required this.tool,
    required this.color,
    required this.strokeWidthNorm,
    required this.points,
  });

  final MarkupTool tool;
  final Color color;
  /// Stroke width normalized against the image's shortest dimension.
  final double strokeWidthNorm;
  /// Normalized coordinates in `[0.0, 1.0]` relative to the image bounds.
  final List<Offset> points;

  MarkupStroke copy() => MarkupStroke(
        tool: tool,
        color: color,
        strokeWidthNorm: strokeWidthNorm,
        points: List<Offset>.from(points),
      );
}

/// Computes the exact `BoxFit.contain` destination rectangle of an image inside [canvasSize].
Rect computeContainedImageRect(Size canvasSize, Size imageSize) {
  if (canvasSize.width <= 0 || canvasSize.height <= 0 || imageSize.width <= 0 || imageSize.height <= 0) {
    return Rect.zero;
  }
  final scale = math.min(canvasSize.width / imageSize.width, canvasSize.height / imageSize.height);
  final drawW = imageSize.width * scale;
  final drawH = imageSize.height * scale;
  return Rect.fromLTWH(
    (canvasSize.width - drawW) / 2,
    (canvasSize.height - drawH) / 2,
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

void _paintStrokesOnCanvas(Canvas canvas, Rect dst, List<MarkupStroke> strokes, {required bool maskOnly}) {
  for (final st in strokes) {
    if (st.points.isEmpty) continue;
    final sw = computeProportionalStrokeWidth(st.strokeWidthNorm, dst);
    final strokePaint = Paint()
      ..color = maskOnly ? Colors.white : st.color
      ..style = PaintingStyle.stroke
      ..strokeWidth = sw
      ..strokeCap = StrokeCap.round
      ..strokeJoin = StrokeJoin.round;

    if (st.tool == MarkupTool.box) {
      final p0 = Offset(dst.left + st.points.first.dx * dst.width, dst.top + st.points.first.dy * dst.height);
      final p1 = Offset(dst.left + st.points.last.dx * dst.width, dst.top + st.points.last.dy * dst.height);
      final rect = Rect.fromPoints(p0, p1);
      final fillPaint = Paint()
        ..color = maskOnly ? Colors.white : st.color.withValues(alpha: 0.18)
        ..style = PaintingStyle.fill;
      canvas.drawRect(rect, fillPaint);
      if (!maskOnly) canvas.drawRect(rect, strokePaint);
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
  _MarkupCanvasPainter({required this.image, required this.strokes});

  final ui.Image image;
  final List<MarkupStroke> strokes;

  @override
  void paint(Canvas canvas, Size size) {
    final imgSize = Size(image.width.toDouble(), image.height.toDouble());
    final dst = computeContainedImageRect(size, imgSize);
    if (dst.isEmpty) return;
    canvas.drawImageRect(
      image,
      Rect.fromLTWH(0, 0, imgSize.width, imgSize.height),
      dst,
      Paint()..filterQuality = FilterQuality.medium,
    );
    _paintStrokesOnCanvas(canvas, dst, strokes, maskOnly: false);
  }

  @override
  bool shouldRepaint(covariant _MarkupCanvasPainter oldDelegate) => true;
}

/// 100% native in-app photo markup editor (zero WebView, zero external redirect, full E2EE v2 support).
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
    Color(0xFFF43F5E),
    Color(0xFFF59E0B),
    Color(0xFF38BDF8),
    Color(0xFFFFFFFF),
  ];
  static const List<({String label, double norm})> _kSizes = [
    (label: 'S', norm: 0.006),
    (label: 'M', norm: 0.014),
    (label: 'L', norm: 0.026),
  ];
  static const List<String> _kTags = ['영역 수정', '색감/조명', '텍스트/레이아웃', '제거/정리'];

  ui.Image? _image;
  bool _loading = true;
  bool _submitting = false;
  MarkupStroke? _activeStroke;
  String? _error;
  MarkupTool _tool = MarkupTool.pen;
  Color _color = _kPalette.first;
  int _sizeIdx = 1;
  String _activeTag = '';
  final List<MarkupStroke> _strokes = <MarkupStroke>[];
  final TextEditingController _noteCtrl = TextEditingController();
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
    super.dispose();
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
    return computeContainedImageRect(_canvasSize, Size(img.width.toDouble(), img.height.toDouble()));
  }

  void _onPanStart(DragStartDetails d) {
    if (_submitting) return;
    final norm = localPointToNormalizedImage(d.localPosition, _currentImageRect);
    if (norm == null) {
      _activeStroke = null;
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
    });
  }

  void _onPanUpdate(DragUpdateDetails d) {
    final cur = _activeStroke;
    if (_submitting || cur == null || !_strokes.contains(cur)) return;
    final rect = _currentImageRect;
    if (rect.isEmpty) return;
    final norm = Offset(
      ((d.localPosition.dx - rect.left) / rect.width).clamp(0.0, 1.0),
      ((d.localPosition.dy - rect.top) / rect.height).clamp(0.0, 1.0),
    );
    setState(() {
      if (cur.tool == MarkupTool.box) {
        if (cur.points.length == 1) {
          cur.points.add(norm);
        } else {
          cur.points[1] = norm;
        }
      } else {
        cur.points.add(norm);
      }
    });
  }

  void _onPanEnd() {
    final cur = _activeStroke;
    if (cur == null) return;
    setState(() {
      if (isDegenerateMarkupBox(cur)) _strokes.remove(cur);
      _activeStroke = null;
    });
  }

  void _onPanCancel() {
    final cur = _activeStroke;
    if (cur == null) return;
    setState(() {
      _strokes.remove(cur);
      _activeStroke = null;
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
      borderRadius: BorderRadius.circular(7),
      child: Container(
        height: 28,
        padding: const EdgeInsets.symmetric(horizontal: 8),
        decoration: BoxDecoration(
          color: active ? p.accent.withValues(alpha: 0.18) : p.surface,
          borderRadius: BorderRadius.circular(7),
          border: Border.all(color: active ? p.accent : p.hairline),
        ),
        child: Row(
          mainAxisSize: MainAxisSize.min,
          children: [
            Icon(icon, size: 14, color: active ? p.accent : p.muted),
            const SizedBox(width: 4),
            Text(label, style: TextStyle(color: active ? p.accent : p.fg, fontSize: 11, fontWeight: FontWeight.w600)),
          ],
        ),
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final p = HerdrPalette.of(context);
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
                _toolBtn(p, key: const Key('markup-tool-pen'), icon: Icons.edit_rounded, label: '펜', active: _tool == MarkupTool.pen, onTap: _submitting ? null : () => setState(() => _tool = MarkupTool.pen)),
                const SizedBox(width: 6),
                _toolBtn(p, key: const Key('markup-tool-box'), icon: Icons.crop_square_rounded, label: '사각형', active: _tool == MarkupTool.box, onTap: _submitting ? null : () => setState(() => _tool = MarkupTool.box)),
                const SizedBox(width: 10),
                for (final col in _kPalette)
                  Padding(
                    padding: const EdgeInsets.only(right: 5),
                    child: InkWell(
                      onTap: _submitting ? null : () => setState(() => _color = col),
                      customBorder: const CircleBorder(),
                      child: Container(
                        width: 20,
                        height: 20,
                        decoration: BoxDecoration(
                          color: col,
                          shape: BoxShape.circle,
                          border: Border.all(color: _color == col ? p.fg : p.hairline, width: _color == col ? 2.2 : 1),
                        ),
                      ),
                    ),
                  ),
                const SizedBox(width: 6),
                for (var i = 0; i < _kSizes.length; i++)
                  Padding(
                    padding: const EdgeInsets.only(right: 4),
                    child: InkWell(
                      onTap: _submitting ? null : () => setState(() => _sizeIdx = i),
                      borderRadius: BorderRadius.circular(5),
                      child: Container(
                        width: 24,
                        height: 24,
                        alignment: Alignment.center,
                        decoration: BoxDecoration(
                          color: _sizeIdx == i ? p.accent.withValues(alpha: 0.18) : p.surface,
                          borderRadius: BorderRadius.circular(5),
                          border: Border.all(color: _sizeIdx == i ? p.accent : p.hairline),
                        ),
                        child: Text(_kSizes[i].label, style: TextStyle(color: _sizeIdx == i ? p.accent : p.muted, fontSize: 10, fontWeight: FontWeight.w700)),
                      ),
                    ),
                  ),
                const SizedBox(width: 6),
                IconButton(
                  key: const Key('markup-undo-btn'),
                  tooltip: '실행 취소',
                  visualDensity: VisualDensity.compact,
                  onPressed: (_submitting || _activeStroke != null || _strokes.isEmpty)
                      ? null
                      : () => setState(() {
                            _activeStroke = null;
                            _strokes.removeLast();
                          }),
                  icon: Icon(Icons.undo_rounded, size: 17, color: (_submitting || _activeStroke != null || _strokes.isEmpty) ? p.dim : p.fg),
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
                          }),
                  icon: Icon(Icons.delete_outline_rounded, size: 17, color: (_submitting || _activeStroke != null || _strokes.isEmpty) ? p.dim : p.red),
                ),
              ],
            ),
          ),
        ),
        Expanded(
          child: Container(
            color: const Color(0xFF0B0E14),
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
                            onPanStart: _onPanStart,
                            onPanUpdate: _onPanUpdate,
                            onPanEnd: (_) => _onPanEnd(),
                            onPanCancel: _onPanCancel,
                            child: CustomPaint(
                              size: _canvasSize,
                              painter: _MarkupCanvasPainter(image: _image!, strokes: _strokes),
                            ),
                          );
                        },
                      ),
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
                        child: ChoiceChip(
                          label: Text(tag, style: TextStyle(fontSize: 11, color: _activeTag == tag ? p.bg : p.fg)),
                          selected: _activeTag == tag,
                          selectedColor: p.accent,
                          backgroundColor: p.surface,
                          visualDensity: VisualDensity.compact,
                          materialTapTargetSize: MaterialTapTargetSize.shrinkWrap,
                          onSelected: _submitting ? null : (on) => setState(() => _activeTag = on ? tag : ''),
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
