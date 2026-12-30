import 'package:flutter/material.dart';
import 'package:xterm/xterm.dart';
import '../app_controller.dart';
import '../media_e2ee_cache.dart';
import '../terminal_graphics.dart';
import '../theme.dart';
import 'zoomable_page_image.dart';

/// Renders Kitty / iTerm2 / Sixel inline images anchored to their exact terminal
/// cell coordinates, scaling and scrolling in lockstep with `TerminalView`.
class TerminalGraphicsOverlay extends StatelessWidget {
  const TerminalGraphicsOverlay({
    super.key,
    required this.images,
    required this.controller,
    required this.termViewKey,
    required this.scrollController,
    required this.cellWidth,
    required this.cellHeight,
    required this.canvasWidth,
    required this.canvasHeight,
    required this.onTapImage,
  });

  final List<TerminalInlineImage> images;
  final HerdrAppController controller;
  final GlobalKey<TerminalViewState> termViewKey;
  final ScrollController scrollController;
  final double cellWidth;
  final double cellHeight;
  final double canvasWidth;
  final double canvasHeight;
  final ValueChanged<int> onTapImage;

  @override
  Widget build(BuildContext context) {
    if (images.isEmpty) return const SizedBox.shrink();
    final p = HerdrPalette.of(context);
    return AnimatedBuilder(
      animation: scrollController,
      builder: (context, _) {
        final scrollPx = scrollController.hasClients ? scrollController.offset : 0.0;
        dynamic rt;
        try {
          rt = termViewKey.currentState?.renderTerminal;
        } catch (_) {}
        final double cw = (rt != null && (rt.cellSize.width as num) > 1) ? (rt.cellSize.width as num).toDouble() : cellWidth;
        final double ch = (rt != null && (rt.cellSize.height as num) > 1) ? (rt.cellSize.height as num).toDouble() : cellHeight;

        final children = <Widget>[];
        for (var idx = 0; idx < images.length; idx++) {
          final img = images[idx];
          final Offset pos;
          if (rt != null) {
            pos = rt.getOffset(CellOffset(img.anchorCol, img.anchorRow)) as Offset;
          } else {
            pos = Offset(8.0 + img.anchorCol * cw, 6.0 + img.anchorRow * ch - scrollPx);
          }

          final maxW = (canvasWidth - pos.dx - 12).clamp(80.0, canvasWidth - 16);
          final maxH = (canvasHeight * 0.62).clamp(96.0, 520.0);
          double drawW = img.cols > 0 ? (img.cols * cw).clamp(48.0, maxW) : maxW * 0.78;
          double drawH;
          if (img.rows > 0) {
            drawH = (img.rows * ch).clamp(40.0, maxH);
          } else if (img.pixelWidth > 0 && img.pixelHeight > 0) {
            final aspect = img.pixelWidth / img.pixelHeight;
            drawH = (drawW / aspect).clamp(48.0, maxH);
            drawW = (drawH * aspect).clamp(48.0, maxW);
          } else {
            drawH = (drawW * 0.62).clamp(64.0, maxH);
          }

          if (pos.dy + drawH < -24 || pos.dy > canvasHeight + 24) continue;

          children.add(Positioned(
            left: pos.dx.clamp(6.0, (canvasWidth - drawW - 6).clamp(6.0, canvasWidth)),
            top: pos.dy,
            width: drawW,
            height: drawH,
            child: GestureDetector(
              key: Key('terminal-inline-img-${img.uid}'),
              onTap: () => onTapImage(idx),
              child: Container(
                decoration: BoxDecoration(
                  color: p.chrome.withValues(alpha: 0.92),
                  borderRadius: BorderRadius.circular(8),
                  border: Border.all(color: p.border.withValues(alpha: 0.85)),
                  boxShadow: [BoxShadow(color: Colors.black.withValues(alpha: 0.28), blurRadius: 8, offset: const Offset(0, 2))],
                ),
                clipBehavior: Clip.antiAlias,
                child: Stack(children: [
                  Positioned.fill(child: _TerminalImageContent(image: img, controller: controller, fit: BoxFit.contain)),
                  Positioned(
                    right: 5,
                    bottom: 5,
                    child: Container(
                      padding: const EdgeInsets.symmetric(horizontal: 5, vertical: 2),
                      decoration: BoxDecoration(
                        color: p.bg.withValues(alpha: 0.82),
                        borderRadius: BorderRadius.circular(4),
                        border: Border.all(color: p.border),
                      ),
                      child: Row(mainAxisSize: MainAxisSize.min, children: [
                        Icon(Icons.open_in_full_rounded, size: 10, color: p.accent),
                        const SizedBox(width: 3),
                        Text(img.protocolLabel, style: TextStyle(color: p.fg, fontSize: 9, fontFamily: 'monospace', fontWeight: FontWeight.w700)),
                      ]),
                    ),
                  ),
                ]),
              ),
            ),
          ));
        }
        return Stack(clipBehavior: Clip.hardEdge, children: children);
      },
    );
  }
}

class _TerminalImageContent extends StatelessWidget {
  const _TerminalImageContent({required this.image, required this.controller, this.fit = BoxFit.contain});
  final TerminalInlineImage image;
  final HerdrAppController controller;
  final BoxFit fit;

  @override
  Widget build(BuildContext context) {
    final p = HerdrPalette.of(context);
    if (image.bytes != null && image.bytes!.isNotEmpty) {
      return Image.memory(
        image.bytes!,
        fit: fit,
        gaplessPlayback: true,
        errorBuilder: (_, _, _) => Center(child: Icon(Icons.broken_image_rounded, color: p.muted, size: 22)),
      );
    }
    if ((image.remotePath ?? '').isNotEmpty) {
      final addr = controller.activeAddress ?? '';
      final machine = addr.contains('/') ? addr.split('/').first : '';
      if (controller.isE2eeMediaActive) {
        return E2eeMemoryImage(
          cache: controller.mediaCache,
          profile: controller.activeProfile,
          pathWithQuery: controller.buildImageApiPath(image.remotePath!, machine.isNotEmpty ? machine : null),
          fetcher: controller.effectiveMediaFetcher,
          fit: fit,
          errorBuilder: (_, _) => Center(
            key: const Key('e2ee-image-error-placeholder'),
            child: Icon(Icons.broken_image_rounded, color: p.muted, size: 22),
          ),
        );
      }
      final qp = Uri(queryParameters: {
        'path': image.remotePath!,
        if (machine.isNotEmpty) 'machine': machine,
      }).query;
      final url = '${controller.activeProfile.cleanBaseUrl}/api/image?$qp';
      final headers = <String, String>{
        if (controller.activeProfile.token.trim().isNotEmpty) 'Authorization': 'Bearer ${controller.activeProfile.token.trim()}',
      };
      return Image.network(
        url,
        headers: headers,
        fit: fit,
        errorBuilder: (_, _, _) => Center(child: Icon(Icons.broken_image_rounded, color: p.muted, size: 22)),
      );
    }
    return Center(child: Icon(Icons.image_rounded, color: p.muted, size: 22));
  }
}

/// Fullscreen pinch-zoomable gallery viewer for terminal-emitted images.
Future<void> showTerminalImageGallery(
  BuildContext context, {
  required List<TerminalInlineImage> images,
  required HerdrAppController controller,
  int initialIndex = 0,
}) async {
  if (images.isEmpty) return;
  await showDialog<void>(
    context: context,
    barrierColor: Colors.black.withValues(alpha: 0.90),
    builder: (_) => _TerminalImageGalleryDialog(
      images: images,
      controller: controller,
      initialIndex: initialIndex.clamp(0, images.length - 1),
    ),
  );
}

class _TerminalImageGalleryDialog extends StatefulWidget {
  const _TerminalImageGalleryDialog({
    required this.images,
    required this.controller,
    required this.initialIndex,
  });
  final List<TerminalInlineImage> images;
  final HerdrAppController controller;
  final int initialIndex;

  @override
  State<_TerminalImageGalleryDialog> createState() => _TerminalImageGalleryDialogState();
}

class _TerminalImageGalleryDialogState extends State<_TerminalImageGalleryDialog> {
  final TransformationController _tx = TransformationController();
  late int _idx = widget.initialIndex;
  double _scale = 1.0;

  @override
  void dispose() {
    _tx.dispose();
    super.dispose();
  }

  void _stepItem(int delta) {
    final next = _idx + delta;
    if (next < 0 || next >= widget.images.length) return;
    _tx.value = Matrix4.identity();
    setState(() {
      _idx = next;
      _scale = 1.0;
    });
  }

  void _resetZoom() {
    _tx.value = Matrix4.identity();
    if (_scale != 1.0) setState(() => _scale = 1.0);
  }

  @override
  Widget build(BuildContext context) {
    final p = HerdrPalette.of(context);
    final img = widget.images[_idx];
    final dim = (img.pixelWidth > 0 && img.pixelHeight > 0) ? ' · ${img.pixelWidth}×${img.pixelHeight}' : '';
    return Dialog.fullscreen(
      backgroundColor: Colors.black.withValues(alpha: 0.94),
      child: SafeArea(
        child: Column(children: [
          Padding(
            padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
            child: Row(children: [
              Container(
                padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 3),
                decoration: BoxDecoration(color: p.accent.withValues(alpha: 0.2), borderRadius: BorderRadius.circular(6)),
                child: Text(img.protocolLabel, style: TextStyle(color: p.accent, fontSize: 11, fontFamily: 'monospace', fontWeight: FontWeight.w700)),
              ),
              const SizedBox(width: 8),
              Expanded(
                child: Text(
                  '${img.label.isNotEmpty ? img.label : '터미널 이미지'}$dim (${_idx + 1}/${widget.images.length})',
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: const TextStyle(color: Colors.white, fontSize: 13, fontWeight: FontWeight.w600),
                ),
              ),
              if (_scale > kZoomPanUnlockScale)
                TextButton(
                  key: const Key('terminal-gallery-zoom-reset'),
                  onPressed: _resetZoom,
                  child: Text('${(_scale * 100).round()}%', style: const TextStyle(color: Colors.white, fontSize: 12, fontWeight: FontWeight.w700)),
                ),
              IconButton(
                key: const Key('terminal-gallery-close'),
                onPressed: () => Navigator.of(context).pop(),
                icon: const Icon(Icons.close_rounded, color: Colors.white),
              ),
            ]),
          ),
          Expanded(
            child: ZoomablePageImage(
              viewerKey: const Key('terminal-gallery-pinch-viewer'),
              transformationController: _tx,
              minScale: 1.0,
              maxScale: 6.0,
              canSwipePages: widget.images.length > 1,
              onStepPage: _stepItem,
              onScaleChanged: (s) {
                if ((s - _scale).abs() > 0.015 && mounted) setState(() => _scale = s);
              },
              child: Center(child: _TerminalImageContent(image: img, controller: widget.controller, fit: BoxFit.contain)),
            ),
          ),
          if (widget.images.length > 1)
            Padding(
              padding: const EdgeInsets.only(bottom: 12, top: 6),
              child: Row(mainAxisAlignment: MainAxisAlignment.center, children: [
                IconButton(
                  onPressed: _idx > 0 ? () => _stepItem(-1) : null,
                  icon: Icon(Icons.chevron_left_rounded, color: _idx > 0 ? Colors.white : Colors.white30),
                ),
                Text('${_idx + 1} / ${widget.images.length}', style: const TextStyle(color: Colors.white70, fontFamily: 'monospace', fontSize: 12)),
                IconButton(
                  onPressed: _idx < widget.images.length - 1 ? () => _stepItem(1) : null,
                  icon: Icon(Icons.chevron_right_rounded, color: _idx < widget.images.length - 1 ? Colors.white : Colors.white30),
                ),
              ]),
            ),
        ]),
      ),
    );
  }
}
