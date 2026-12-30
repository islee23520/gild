import 'package:flutter/material.dart';

/// Minimum zoom scale above 1.0x required before 1-finger image panning unlocks.
/// Below or at this threshold, 1-finger horizontal drags belong to page swiping
/// and the image stays strictly centered with zero pan drift.
const double kZoomPanUnlockScale = 1.02;

/// Shared mobile-friendly image zoom + page-swipe viewport.
///
/// UX contract:
/// - At 1.0x (`scale <= kZoomPanUnlockScale`): `panEnabled` is `false`, so the
///   image never drifts off-center on touch and 1-finger horizontal swipes cleanly
///   navigate between sibling pages/images without fighting pan gestures.
/// - While zoomed in (`scale > kZoomPanUnlockScale`, via pinch or double-tap):
///   `panEnabled` is `true` for smooth panning and page swiping is locked out
///   until the user zooms back out to 1.0x.
class ZoomablePageImage extends StatefulWidget {
  const ZoomablePageImage({
    super.key,
    this.viewerKey,
    this.transformationController,
    this.minScale = 1.0,
    this.maxScale = 6.0,
    this.doubleTapScale = 2.5,
    this.canSwipePages = false,
    this.onStepPage,
    this.onScaleChanged,
    this.clipBehavior = Clip.hardEdge,
    required this.child,
  });

  final Key? viewerKey;
  final TransformationController? transformationController;
  final double minScale;
  final double maxScale;
  final double doubleTapScale;
  final bool canSwipePages;
  final void Function(int delta)? onStepPage;
  final ValueChanged<double>? onScaleChanged;
  final Clip clipBehavior;
  final Widget child;

  @override
  State<ZoomablePageImage> createState() => _ZoomablePageImageState();
}

class _ZoomablePageImageState extends State<ZoomablePageImage> {
  TransformationController? _ownedTx;
  double _scale = 1.0;
  double _swipeDx = 0.0;
  double _swipeDy = 0.0;
  double _visualDragDx = 0.0;
  bool _swipeBlocked = false;
  Offset? _doubleTapLocalPos;

  TransformationController get _tx => widget.transformationController ?? (_ownedTx ??= TransformationController());
  bool get _isZoomed => _scale > kZoomPanUnlockScale;

  @override
  void initState() {
    super.initState();
    _scale = _readScale();
    _tx.addListener(_onTxChanged);
  }

  @override
  void didUpdateWidget(covariant ZoomablePageImage oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.transformationController != widget.transformationController) {
      (oldWidget.transformationController ?? _ownedTx)?.removeListener(_onTxChanged);
      _scale = _readScale();
      _tx.addListener(_onTxChanged);
    }
  }

  @override
  void dispose() {
    _tx.removeListener(_onTxChanged);
    _ownedTx?.dispose();
    super.dispose();
  }

  double _readScale() {
    final s = _tx.value.getMaxScaleOnAxis();
    return s.isFinite && s > 0 ? s : 1.0;
  }

  void _onTxChanged() {
    final s = _readScale();
    final wasZoomed = _isZoomed;
    final nowZoomed = s > kZoomPanUnlockScale;
    if (wasZoomed != nowZoomed || (s - _scale).abs() > 0.015) {
      if (mounted) {
        setState(() {
          _scale = s;
          if (nowZoomed && _visualDragDx != 0.0) _visualDragDx = 0.0;
        });
      } else {
        _scale = s;
      }
      widget.onScaleChanged?.call(s);
    }
  }

  void _resetToFit() {
    _tx.value = Matrix4.identity();
    if (_scale != 1.0 || _visualDragDx != 0.0) {
      setState(() {
        _scale = 1.0;
        _visualDragDx = 0.0;
      });
      widget.onScaleChanged?.call(1.0);
    }
  }

  void _toggleDoubleTapZoom(Offset tapPos, Size vp) {
    if (_isZoomed) {
      _resetToFit();
      return;
    }
    final target = widget.doubleTapScale.clamp(widget.minScale, widget.maxScale);
    final dx = (vp.width / 2 - tapPos.dx * target).clamp(-(vp.width * (target - 1)), 0.0);
    final dy = (vp.height / 2 - tapPos.dy * target).clamp(-(vp.height * (target - 1)), 0.0);
    _tx.value = Matrix4.identity()
      ..translateByDouble(dx, dy, 0.0, 1.0)
      ..scaleByDouble(target, target, 1.0, 1.0);
    if (_visualDragDx != 0.0) setState(() => _visualDragDx = 0.0);
  }

  @override
  Widget build(BuildContext context) {
    return LayoutBuilder(
      builder: (context, constraints) {
        final vp = Size(constraints.maxWidth, constraints.maxHeight);
        final maxDrag = (vp.width * 0.42).clamp(48.0, 220.0);

        final viewer = InteractiveViewer(
          key: widget.viewerKey,
          transformationController: _tx,
          minScale: widget.minScale,
          maxScale: widget.maxScale,
          panEnabled: _isZoomed,
          scaleEnabled: true,
          boundaryMargin: EdgeInsets.zero,
          clipBehavior: widget.clipBehavior,
          onInteractionStart: (d) {
            _swipeDx = 0.0;
            _swipeDy = 0.0;
            _swipeBlocked = _isZoomed || d.pointerCount > 1;
            if (_visualDragDx != 0.0) setState(() => _visualDragDx = 0.0);
          },
          onInteractionUpdate: (d) {
            final s = _readScale();
            if (d.pointerCount > 1 || s > kZoomPanUnlockScale) {
              _swipeBlocked = true;
              _swipeDx = 0.0;
              _swipeDy = 0.0;
              if (_visualDragDx != 0.0) setState(() => _visualDragDx = 0.0);
              return;
            }
            if (!widget.canSwipePages || _swipeBlocked || d.pointerCount != 1) return;
            _swipeDx += d.focalPointDelta.dx;
            _swipeDy += d.focalPointDelta.dy;
            final isHoriz = _swipeDx.abs() > 6.0 && _swipeDx.abs() > _swipeDy.abs() * 1.15;
            final nextVisual = isHoriz ? _swipeDx.clamp(-maxDrag, maxDrag) : 0.0;
            if ((nextVisual - _visualDragDx).abs() > 0.5) {
              setState(() => _visualDragDx = nextVisual);
            }
          },
          onInteractionEnd: (d) {
            final s = _readScale();
            if (s <= kZoomPanUnlockScale) {
              _tx.value = Matrix4.identity();
            }
            final vx = d.velocity.pixelsPerSecond.dx;
            final vy = d.velocity.pixelsPerSecond.dy;
            final canTriggerSwipe = widget.canSwipePages && !_swipeBlocked && s <= kZoomPanUnlockScale;
            if (canTriggerSwipe) {
              final horizontalDrag = _swipeDx.abs() >= 56.0 && _swipeDx.abs() > _swipeDy.abs() * 1.15;
              final horizontalFling = vx.abs() >= 380.0 && vx.abs() > vy.abs() * 1.15;
              if (horizontalDrag || horizontalFling) {
                final dir = (_swipeDx != 0.0 ? _swipeDx : vx) < 0 ? 1 : -1;
                widget.onStepPage?.call(dir);
              }
            }
            _swipeDx = 0.0;
            _swipeDy = 0.0;
            _swipeBlocked = false;
            if (_visualDragDx != 0.0) setState(() => _visualDragDx = 0.0);
          },
          child: SizedBox(
            width: constraints.maxWidth,
            height: constraints.maxHeight,
            child: widget.child,
          ),
        );

        return GestureDetector(
          behavior: HitTestBehavior.translucent,
          onDoubleTapDown: (d) => _doubleTapLocalPos = d.localPosition,
          onDoubleTap: () => _toggleDoubleTapZoom(_doubleTapLocalPos ?? vp.center(Offset.zero), vp),
          child: Transform.translate(
            offset: Offset(_visualDragDx, 0.0),
            child: viewer,
          ),
        );
      },
    );
  }
}
