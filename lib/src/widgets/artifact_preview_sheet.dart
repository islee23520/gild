import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import '../app_controller.dart';
import '../theme.dart';
import '../viewport_layout.dart';
import 'markdown_view.dart';

void showImagePreviewDialog(
  BuildContext context,
  HerdrAppController controller, {
  required String path,
  required String title,
  String? machine,
}) {
  final p = HerdrPalette.of(context);
  final vp = ViewportSpec.of(context);
  final effMachine = (machine != null && machine.trim().isNotEmpty) ? machine.trim() : controller.activeSession?.machine;
  final qp = Uri(queryParameters: {'path': path, if (effMachine != null && effMachine.isNotEmpty) 'machine': effMachine}).query;
  final url = '${controller.activeProfile.cleanBaseUrl}/api/image?$qp';
  final tok = controller.activeProfile.token.trim();
  final headers = tok.isNotEmpty ? {'Authorization': 'Bearer $tok'} : const <String, String>{};
  showDialog<void>(
    context: context,
    useSafeArea: vp.isPad,
    barrierDismissible: true,
    barrierColor: vp.isPad ? Colors.black54 : Colors.black,
    builder: (ctx) => _AdaptiveImageViewerDialog(
      url: url,
      path: path,
      title: title,
      headers: headers,
      demoMode: controller.demoMode,
      palette: p,
      isDesktopModal: vp.isPad,
    ),
  );
}

class _AdaptiveImageViewerDialog extends StatefulWidget {
  const _AdaptiveImageViewerDialog({
    required this.url,
    required this.path,
    required this.title,
    required this.headers,
    required this.demoMode,
    required this.palette,
    required this.isDesktopModal,
  });

  final String url;
  final String path;
  final String title;
  final Map<String, String> headers;
  final bool demoMode;
  final HerdrPalette palette;
  final bool isDesktopModal;

  @override
  State<_AdaptiveImageViewerDialog> createState() => _AdaptiveImageViewerDialogState();
}

class _AdaptiveImageViewerDialogState extends State<_AdaptiveImageViewerDialog> {
  final TransformationController _tx = TransformationController();
  double _scale = 1.0;

  @override
  void dispose() {
    _tx.dispose();
    super.dispose();
  }

  void _toggleDoubleTapZoom(Offset tapPos, Size viewport) {
    if (_scale > 1.25) {
      _tx.value = Matrix4.identity();
      setState(() => _scale = 1.0);
      return;
    }
    const next = 2.5;
    final dx = (viewport.width / 2 - tapPos.dx) * (next - 1);
    final dy = (viewport.height / 2 - tapPos.dy) * (next - 1);
    _tx.value = Matrix4.identity()
      ..translateByDouble(dx, dy, 0, 1)
      ..scaleByDouble(next, next, 1, 1);
    setState(() => _scale = next);
  }

  void _resetZoom() {
    _tx.value = Matrix4.identity();
    setState(() => _scale = 1.0);
  }

  void _stepScale(double factor) {
    final next = (_scale * factor).clamp(0.8, 6.0);
    _tx.value = Matrix4.diagonal3Values(next, next, 1.0);
    setState(() => _scale = next);
  }

  Widget _buildImageCanvas(HerdrPalette p) => LayoutBuilder(
        builder: (context, constraints) {
          final vp = Size(constraints.maxWidth, constraints.maxHeight);
          if (widget.demoMode) {
            return Center(
              child: Column(
                mainAxisSize: MainAxisSize.min,
                children: [
                  Icon(Icons.image_outlined, size: 72, color: p.muted),
                  const SizedBox(height: 10),
                  Text(widget.title, style: TextStyle(color: p.muted, fontSize: 13)),
                ],
              ),
            );
          }
          return GestureDetector(
            onDoubleTapDown: (d) => _toggleDoubleTapZoom(d.localPosition, vp),
            child: InteractiveViewer(
              transformationController: _tx,
              minScale: 0.8,
              maxScale: 6.0,
              boundaryMargin: const EdgeInsets.all(48),
              onInteractionUpdate: (_) {
                final s = _tx.value.getMaxScaleOnAxis();
                if ((s - _scale).abs() > 0.05) setState(() => _scale = s);
              },
              child: SizedBox(
                width: constraints.maxWidth,
                height: constraints.maxHeight,
                child: Image.network(
                  widget.url,
                  headers: widget.headers,
                  fit: BoxFit.contain,
                  width: constraints.maxWidth,
                  height: constraints.maxHeight,
                  loadingBuilder: (_, child, progress) {
                    if (progress == null) return child;
                    final frac = progress.expectedTotalBytes != null && progress.expectedTotalBytes! > 0
                        ? progress.cumulativeBytesLoaded / progress.expectedTotalBytes!
                        : null;
                    return Center(child: CircularProgressIndicator(value: frac, color: p.accent, strokeWidth: 2.5));
                  },
                  errorBuilder: (_, _, _) => Center(
                    child: Padding(
                      padding: const EdgeInsets.all(24),
                      child: Text('이미지를 불러올 수 없습니다 (오프라인 또는 권한 확인)', textAlign: TextAlign.center, style: TextStyle(color: p.red, fontSize: 13)),
                    ),
                  ),
                ),
              ),
            ),
          );
        },
      );

  @override
  Widget build(BuildContext context) {
    final p = widget.palette;
    if (widget.isDesktopModal) {
      final sz = MediaQuery.sizeOf(context);
      final modalW = (sz.width * 0.84).clamp(540.0, 1040.0);
      final modalH = (sz.height * 0.84).clamp(420.0, 760.0);
      return Dialog(
        key: const Key('desktop-image-modal-dialog'),
        backgroundColor: p.chrome,
        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(14), side: BorderSide(color: p.border)),
        clipBehavior: Clip.antiAlias,
        child: SizedBox(
          key: const Key('desktop-image-modal-box'),
          width: modalW,
          height: modalH,
          child: Column(
            children: [
              Container(
                height: 44,
                padding: const EdgeInsets.fromLTRB(14, 0, 8, 0),
                decoration: BoxDecoration(color: p.chrome, border: Border(bottom: BorderSide(color: p.border))),
                child: Row(
                  children: [
                    Icon(Icons.image_outlined, size: 16, color: p.accent),
                    const SizedBox(width: 8),
                    Expanded(child: Text(widget.title, maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(color: p.fg, fontSize: 13, fontWeight: FontWeight.w600))),
                    IconButton(tooltip: '축소', icon: Icon(Icons.remove_rounded, size: 17, color: p.muted), onPressed: () => _stepScale(1 / 1.25)),
                    Text('${(_scale * 100).round()}%', style: TextStyle(color: p.fg, fontSize: 11.5, fontFamily: 'monospace', fontWeight: FontWeight.w700)),
                    IconButton(tooltip: '확대', icon: Icon(Icons.add_rounded, size: 17, color: p.muted), onPressed: () => _stepScale(1.25)),
                    TextButton(onPressed: _resetZoom, child: const Text('Fit', style: TextStyle(fontSize: 11.5))),
                    IconButton(
                      tooltip: '주소 복사',
                      onPressed: () {
                        Clipboard.setData(ClipboardData(text: widget.path));
                        ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text('주소 복사됨: ${widget.path}'), duration: const Duration(seconds: 2)));
                      },
                      icon: Icon(Icons.content_copy_rounded, color: p.muted, size: 17),
                    ),
                    IconButton(
                      key: const Key('desktop-image-close-btn'),
                      tooltip: '닫기',
                      onPressed: () => Navigator.of(context).pop(),
                      icon: Icon(Icons.close_rounded, color: p.fg, size: 19),
                    ),
                  ],
                ),
              ),
              Expanded(child: Container(color: p.bg, child: _buildImageCanvas(p))),
            ],
          ),
        ),
      );
    }
    return Dialog.fullscreen(
      key: const Key('fullscreen-image-viewer-dialog'),
      backgroundColor: Colors.black,
      child: Stack(
        children: [
          Positioned.fill(child: _buildImageCanvas(p)),
          Positioned(
            top: 0,
            left: 0,
            right: 0,
            child: Container(
              decoration: BoxDecoration(
                gradient: LinearGradient(
                  begin: Alignment.topCenter,
                  end: Alignment.bottomCenter,
                  colors: [Colors.black.withValues(alpha: 0.78), Colors.black.withValues(alpha: 0.0)],
                ),
              ),
              child: SafeArea(
                bottom: false,
                child: Padding(
                  padding: const EdgeInsets.fromLTRB(12, 4, 6, 10),
                  child: Row(
                    children: [
                      Expanded(
                        child: Text(widget.title, maxLines: 1, overflow: TextOverflow.ellipsis, style: const TextStyle(color: Colors.white, fontSize: 13.5, fontWeight: FontWeight.w600)),
                      ),
                      if (_scale > 1.05)
                        TextButton(
                          onPressed: _resetZoom,
                          child: Text('${(_scale * 100).round()}%', style: const TextStyle(color: Colors.white, fontSize: 12, fontWeight: FontWeight.w700)),
                        ),
                      IconButton(
                        tooltip: '주소 복사',
                        onPressed: () {
                          Clipboard.setData(ClipboardData(text: widget.path));
                          ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text('주소 복사됨: ${widget.path}'), duration: const Duration(seconds: 2)));
                        },
                        icon: const Icon(Icons.content_copy_rounded, color: Colors.white70, size: 19),
                      ),
                      IconButton(
                        key: const Key('fullscreen-image-close-btn'),
                        tooltip: '닫기',
                        onPressed: () => Navigator.of(context).pop(),
                        icon: const Icon(Icons.close_rounded, color: Colors.white, size: 22),
                      ),
                    ],
                  ),
                ),
              ),
            ),
          ),
        ],
      ),
    );
  }
}

void showArtifactPreviewSheet(
  BuildContext context,
  HerdrAppController controller,
  HerdrPalette p,
  String title,
  String path,
  String? machine, {
  bool requestFeedback = false,
}) {
  final canReview = controller.activeSession != null && !controller.activeSession!.isDori;
  final commentCtrl = TextEditingController();
  showModalBottomSheet<void>(
    context: context,
    isScrollControlled: true,
    backgroundColor: p.chrome,
    shape: const RoundedRectangleBorder(borderRadius: BorderRadius.vertical(top: Radius.circular(14))),
    builder: (ctx) => Padding(
      padding: EdgeInsets.only(bottom: MediaQuery.of(ctx).viewInsets.bottom),
      child: FractionallySizedBox(
        heightFactor: 0.8,
        child: FutureBuilder<String>(
          future: controller.readArtifactPreview(path, machine: machine),
          builder: (_, snap) => Column(
            children: [
              Padding(
                padding: const EdgeInsets.fromLTRB(14, 10, 8, 8),
                child: Row(children: [
                  Icon(Icons.description_outlined, size: 16, color: requestFeedback ? p.accent : p.muted),
                  const SizedBox(width: 6),
                  Expanded(child: Text(title, maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(color: p.fg, fontSize: 13.5, fontWeight: FontWeight.w700))),
                  IconButton(onPressed: () => Navigator.of(ctx).pop(), icon: Icon(Icons.close_rounded, color: p.muted, size: 18)),
                ]),
              ),
              Divider(height: 1, color: p.border),
              Expanded(
                child: snap.connectionState == ConnectionState.waiting
                    ? const Center(child: CircularProgressIndicator(strokeWidth: 2))
                    : snap.hasError
                        ? Padding(padding: const EdgeInsets.all(16), child: Text('아티팩트를 불러오지 못했습니다 (오프라인 또는 권한 확인 필요): ${snap.error}', style: TextStyle(color: p.red, fontSize: 12.5)))
                        : SingleChildScrollView(padding: const EdgeInsets.all(14), child: MarkdownBlockView(text: snap.data ?? '')),
              ),
              if (canReview) ...[
                Divider(height: 1, color: p.border),
                Padding(
                  padding: const EdgeInsets.fromLTRB(12, 8, 12, 12),
                  child: Row(children: [
                    Expanded(
                      child: TextField(
                        controller: commentCtrl,
                        style: TextStyle(color: p.fg, fontSize: 12),
                        decoration: InputDecoration(
                          hintText: '리뷰 코멘트 입력 (선택)…',
                          hintStyle: TextStyle(color: p.dim, fontSize: 11.5),
                          isDense: true,
                          filled: true,
                          fillColor: p.bg,
                          border: OutlineInputBorder(borderRadius: BorderRadius.circular(8), borderSide: BorderSide(color: p.border)),
                        ),
                      ),
                    ),
                    const SizedBox(width: 6),
                    FilledButton(
                      onPressed: () async {
                        final ok = await controller.submitArtifactReview(action: 'approve', artifactName: title, artifactPath: path, comment: commentCtrl.text).catchError((_) => false);
                        if (!ctx.mounted) return;
                        Navigator.of(ctx).pop();
                        ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(ok ? '승인 전송됨: $title' : '승인 전송 실패')));
                      },
                      child: const Text('승인', style: TextStyle(fontSize: 12)),
                    ),
                    const SizedBox(width: 4),
                    OutlinedButton(
                      onPressed: () async {
                        final cmt = commentCtrl.text.trim();
                        final ok = await controller.submitArtifactReview(action: cmt.isEmpty ? 'reject' : 'comment', artifactName: title, artifactPath: path, comment: cmt).catchError((_) => false);
                        if (!ctx.mounted) return;
                        Navigator.of(ctx).pop();
                        ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(ok ? (cmt.isEmpty ? '수정 요청 전송됨' : '리뷰 의견 전송됨') : '전송 실패')));
                      },
                      child: const Text('리뷰', style: TextStyle(fontSize: 12)),
                    ),
                  ]),
                ),
              ],
            ],
          ),
        ),
      ),
    ),
  ).whenComplete(commentCtrl.dispose);
}
