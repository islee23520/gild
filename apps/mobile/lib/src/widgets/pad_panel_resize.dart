import 'package:flutter/gestures.dart';
import 'package:flutter/material.dart';
import '../theme.dart';

const String kPadSidebarWidthPrefsKey = 'pad_sidebar_width';
const double kPadSidebarDefaultWidth = 272.0;
const double kPadSidebarMinWidth = 180.0;
const double kPadSidebarMaxWidth = 480.0;
const double kPadSidebarAutoHideThreshold = 150.0;
const double kPadSidebarMinCanvasWidth = 320.0;
const double kPadSidebarResizeHandleWidth = 14.0;

const String kPadInspectorWidthPrefsKey = 'pad_inspector_width';
const double kPadInspectorDefaultWidth = 336.0;
const double kPadInspectorMinWidth = 240.0;
const double kPadInspectorMaxWidth = 640.0;
const double kPadInspectorAutoHideThreshold = 180.0;
const double kPadInspectorDrawerMinScrimWidth = 72.0;
const double kPadInspectorResizeHandleWidth = 14.0;

enum PadResizeSide { left, right }

double clampPreferredPadSidebarWidth(double width) {
  if (!width.isFinite) return kPadSidebarDefaultWidth;
  return width.clamp(kPadSidebarMinWidth, kPadSidebarMaxWidth);
}

double computeMaxPadSidebarWidth({
  required double screenWidth,
  double rightInspectorWidth = 0.0,
  double minCanvasWidth = kPadSidebarMinCanvasWidth,
}) {
  final available = screenWidth - minCanvasWidth - rightInspectorWidth;
  return available > kPadSidebarMinWidth ? available : kPadSidebarMinWidth;
}

double computeEffectivePadSidebarWidth({
  required double preferredWidth,
  required double screenWidth,
  double rightInspectorWidth = 0.0,
  double minCanvasWidth = kPadSidebarMinCanvasWidth,
}) {
  final preferred = clampPreferredPadSidebarWidth(preferredWidth);
  final maxAllowed = computeMaxPadSidebarWidth(
    screenWidth: screenWidth,
    rightInspectorWidth: rightInspectorWidth,
    minCanvasWidth: minCanvasWidth,
  );
  return preferred < maxAllowed ? preferred : maxAllowed;
}

double clampPreferredPadInspectorWidth(double width) {
  if (!width.isFinite) return kPadInspectorDefaultWidth;
  return width.clamp(kPadInspectorMinWidth, kPadInspectorMaxWidth);
}

double computeMaxPadInspectorWidth({
  required double screenWidth,
  double leftSidebarWidth = 0.0,
  double minCanvasWidth = kPadSidebarMinCanvasWidth,
  bool isOverlayDrawer = false,
}) {
  if (isOverlayDrawer) {
    final available = screenWidth - kPadInspectorDrawerMinScrimWidth;
    final bounded = available < kPadInspectorMaxWidth ? available : kPadInspectorMaxWidth;
    if (bounded >= kPadInspectorMinWidth) return bounded;
    return available > 0 ? available : kPadInspectorMinWidth;
  }
  final available = screenWidth - minCanvasWidth - leftSidebarWidth;
  final bounded = available < kPadInspectorMaxWidth ? available : kPadInspectorMaxWidth;
  return bounded > kPadInspectorMinWidth ? bounded : kPadInspectorMinWidth;
}

double computeEffectivePadInspectorWidth({
  required double preferredWidth,
  required double screenWidth,
  double leftSidebarWidth = 0.0,
  double minCanvasWidth = kPadSidebarMinCanvasWidth,
  bool isOverlayDrawer = false,
}) {
  final preferred = clampPreferredPadInspectorWidth(preferredWidth);
  final maxAllowed = computeMaxPadInspectorWidth(
    screenWidth: screenWidth,
    leftSidebarWidth: leftSidebarWidth,
    minCanvasWidth: minCanvasWidth,
    isOverlayDrawer: isOverlayDrawer,
  );
  return preferred < maxAllowed ? preferred : maxAllowed;
}

/// Computes mutual effective widths for permanent left sidebar and right inspector
/// panels on iPad while preserving at least [minCanvasWidth] for the center canvas
/// without mutating either panel's saved preferred width.
({double left, double right}) computeEffectivePadPanelWidths({
  required double screenWidth,
  required bool leftOpen,
  required bool rightOpen,
  required double preferredLeft,
  required double preferredRight,
  double minCanvasWidth = kPadSidebarMinCanvasWidth,
  PadResizeSide? prioritySide,
}) {
  if (!leftOpen && !rightOpen) return (left: 0.0, right: 0.0);
  if (leftOpen && !rightOpen) {
    return (
      left: computeEffectivePadSidebarWidth(
        preferredWidth: preferredLeft,
        screenWidth: screenWidth,
        rightInspectorWidth: 0.0,
        minCanvasWidth: minCanvasWidth,
      ),
      right: 0.0,
    );
  }
  if (!leftOpen && rightOpen) {
    return (
      left: 0.0,
      right: computeEffectivePadInspectorWidth(
        preferredWidth: preferredRight,
        screenWidth: screenWidth,
        leftSidebarWidth: 0.0,
        minCanvasWidth: minCanvasWidth,
      ),
    );
  }

  final prefL = clampPreferredPadSidebarWidth(preferredLeft);
  final prefR = clampPreferredPadInspectorWidth(preferredRight);
  final budget = (screenWidth - minCanvasWidth).clamp(0.0, double.infinity);

  if (prefL + prefR <= budget) {
    return (left: prefL, right: prefR);
  }

  final minSum = kPadSidebarMinWidth + kPadInspectorMinWidth;
  if (budget <= minSum) {
    final effL = budget * (kPadSidebarMinWidth / minSum);
    return (left: effL, right: budget - effL);
  }

  if (prioritySide == PadResizeSide.right) {
    final maxR = (budget - kPadSidebarMinWidth).clamp(kPadInspectorMinWidth, kPadInspectorMaxWidth);
    final effR = prefR.clamp(kPadInspectorMinWidth, maxR);
    final maxL = (budget - effR).clamp(kPadSidebarMinWidth, kPadSidebarMaxWidth);
    final effL = prefL.clamp(kPadSidebarMinWidth, maxL);
    return (left: effL, right: effR);
  }

  if (prioritySide == PadResizeSide.left) {
    final maxL = (budget - kPadInspectorMinWidth).clamp(kPadSidebarMinWidth, kPadSidebarMaxWidth);
    final effL = prefL.clamp(kPadSidebarMinWidth, maxL);
    final maxR = (budget - effL).clamp(kPadInspectorMinWidth, kPadInspectorMaxWidth);
    final effR = prefR.clamp(kPadInspectorMinWidth, maxR);
    return (left: effL, right: effR);
  }

  final excess = (prefL + prefR) - budget;
  final slackL = prefL - kPadSidebarMinWidth;
  final slackR = prefR - kPadInspectorMinWidth;
  final totalSlack = slackL + slackR;
  if (totalSlack <= 0) {
    return (left: kPadSidebarMinWidth, right: kPadInspectorMinWidth);
  }
  final effL = (prefL - excess * (slackL / totalSlack)).clamp(kPadSidebarMinWidth, prefL);
  final effR = (budget - effL).clamp(kPadInspectorMinWidth, prefR);
  return (left: effL, right: effR);
}

class PadRightInspectorResizeHandle extends StatefulWidget {
  const PadRightInspectorResizeHandle({
    super.key,
    required this.widthNotifier,
    required this.screenWidth,
    this.leftSidebarWidth = 0.0,
    this.leftSidebarOpen = false,
    this.leftWidthNotifier,
    this.priorityNotifier,
    this.draggingCountNotifier,
    this.isOverlayDrawer = false,
    required this.onWidthCommitted,
    required this.onAutoHide,
  });

  final ValueNotifier<double> widthNotifier;
  final double screenWidth;
  final double leftSidebarWidth;
  final bool leftSidebarOpen;
  final ValueNotifier<double>? leftWidthNotifier;
  final ValueNotifier<PadResizeSide?>? priorityNotifier;
  final ValueNotifier<int>? draggingCountNotifier;
  final bool isOverlayDrawer;
  final ValueChanged<double> onWidthCommitted;
  final VoidCallback onAutoHide;

  @override
  State<PadRightInspectorResizeHandle> createState() => _PadRightInspectorResizeHandleState();
}

class _PadRightInspectorResizeHandleState extends State<PadRightInspectorResizeHandle> {
  bool _hovered = false;
  bool _dragging = false;
  bool _collapseArmed = false;
  bool _pointerCancelled = false;
  double _dragStartPreferred = kPadInspectorDefaultWidth;
  double _dragStartEffective = kPadInspectorDefaultWidth;
  double _dragStartGlobalDx = 0.0;
  double _dragRawWidth = kPadInspectorDefaultWidth;
  PadResizeSide? _dragStartPriority;

  void _releaseDraggingRef([ValueNotifier<int>? counter]) {
    final c = counter ?? widget.draggingCountNotifier;
    if (c == null) return;
    final next = c.value - 1;
    c.value = next > 0 ? next : 0;
  }

  @override
  void dispose() {
    if (_dragging) {
      _dragging = false;
      final counter = widget.draggingCountNotifier;
      final priorityNotifier = widget.priorityNotifier;
      final widthNotifier = widget.widthNotifier;
      final restorePreferred = _dragStartPreferred;
      final restorePriority = _dragStartPriority;
      WidgetsBinding.instance.addPostFrameCallback((_) {
        try {
          _releaseDraggingRef(counter);
          priorityNotifier?.value = restorePriority;
          widthNotifier.value = restorePreferred;
        } catch (_) {}
      });
    }
    super.dispose();
  }

  double _currentEffectiveWidth() {
    if (widget.isOverlayDrawer || widget.leftWidthNotifier == null) {
      return computeEffectivePadInspectorWidth(
        preferredWidth: widget.widthNotifier.value,
        screenWidth: widget.screenWidth,
        leftSidebarWidth: widget.leftSidebarOpen ? widget.leftSidebarWidth : 0.0,
        isOverlayDrawer: widget.isOverlayDrawer,
      );
    }
    return computeEffectivePadPanelWidths(
      screenWidth: widget.screenWidth,
      leftOpen: widget.leftSidebarOpen,
      rightOpen: true,
      preferredLeft: widget.leftWidthNotifier!.value,
      preferredRight: widget.widthNotifier.value,
      prioritySide: widget.priorityNotifier?.value,
    ).right;
  }

  double _upperBound() {
    if (widget.isOverlayDrawer) {
      return computeMaxPadInspectorWidth(
        screenWidth: widget.screenWidth,
        isOverlayDrawer: true,
      );
    }
    final minLeftReserved = widget.leftSidebarOpen
        ? (widget.priorityNotifier != null ? kPadSidebarMinWidth : widget.leftSidebarWidth)
        : 0.0;
    return computeMaxPadInspectorWidth(
      screenWidth: widget.screenWidth,
      leftSidebarWidth: minLeftReserved,
    );
  }

  void _onDragStart(DragStartDetails details) {
    if (!mounted || _dragging || (widget.draggingCountNotifier?.value ?? 0) > 0) return;
    _pointerCancelled = false;
    _dragStartPreferred = clampPreferredPadInspectorWidth(widget.widthNotifier.value);
    _dragStartEffective = _currentEffectiveWidth();
    _dragStartPriority = widget.priorityNotifier?.value;
    _dragStartGlobalDx = details.globalPosition.dx;
    _dragRawWidth = _dragStartEffective;
    widget.priorityNotifier?.value = PadResizeSide.right;
    if (!_dragging && widget.draggingCountNotifier != null) {
      widget.draggingCountNotifier!.value += 1;
    }
    setState(() {
      _dragging = true;
      _collapseArmed = false;
    });
  }

  void _onDragUpdate(DragUpdateDetails details) {
    if (!_dragging || _pointerCancelled || !mounted) return;
    // Dragging left (negative dx) widens the right panel; dragging right narrows it.
    _dragRawWidth = _dragStartEffective - (details.globalPosition.dx - _dragStartGlobalDx);
    final armed = _dragRawWidth < kPadInspectorAutoHideThreshold;
    if (armed != _collapseArmed) {
      setState(() => _collapseArmed = armed);
    }
    if (armed) {
      widget.widthNotifier.value = kPadInspectorMinWidth;
      return;
    }
    final upper = _upperBound();
    final lower = upper < kPadInspectorMinWidth ? upper : kPadInspectorMinWidth;
    widget.widthNotifier.value = _dragRawWidth.clamp(lower, upper);
  }

  void _revertCancelledDrag() {
    if (!_dragging || !mounted) return;
    _pointerCancelled = true;
    setState(() {
      _dragging = false;
      _collapseArmed = false;
    });
    _releaseDraggingRef();
    widget.priorityNotifier?.value = _dragStartPriority;
    widget.widthNotifier.value = _dragStartPreferred;
  }

  void _onDragEnd(DragEndDetails details) {
    if (_pointerCancelled) {
      _pointerCancelled = false;
      return;
    }
    if (!_dragging || !mounted) return;
    final shouldHide = _dragRawWidth < kPadInspectorAutoHideThreshold;
    final raw = _dragRawWidth;
    setState(() {
      _dragging = false;
      _collapseArmed = false;
    });
    _releaseDraggingRef();
    if (shouldHide) {
      widget.priorityNotifier?.value = _dragStartPriority;
      widget.widthNotifier.value = _dragStartPreferred;
      widget.onAutoHide();
      return;
    }
    final upper = _upperBound();
    final lower = upper < kPadInspectorMinWidth ? upper : kPadInspectorMinWidth;
    final committed = clampPreferredPadInspectorWidth(raw.clamp(lower, upper));
    widget.widthNotifier.value = committed;
    widget.onWidthCommitted(committed);
  }

  void _onDragCancel() => _revertCancelledDrag();

  @override
  Widget build(BuildContext context) {
    final p = HerdrPalette.of(context);
    final active = _dragging || _hovered;
    final indicatorColor = _collapseArmed
        ? p.yellow
        : (active ? p.accent.withValues(alpha: _dragging ? 0.9 : 0.55) : Colors.transparent);
    return Semantics(
      label: '우측 패널 너비 조절',
      child: MouseRegion(
        cursor: SystemMouseCursors.resizeColumn,
        onEnter: (_) => setState(() => _hovered = true),
        onExit: (_) => setState(() => _hovered = false),
        child: Listener(
          behavior: HitTestBehavior.translucent,
          onPointerCancel: (_) => _revertCancelledDrag(),
          child: GestureDetector(
            key: const Key('pad-right-inspector-resize-handle'),
            behavior: HitTestBehavior.opaque,
            dragStartBehavior: DragStartBehavior.down,
            onHorizontalDragStart: _onDragStart,
            onHorizontalDragUpdate: _onDragUpdate,
            onHorizontalDragEnd: _onDragEnd,
            onHorizontalDragCancel: _onDragCancel,
            child: SizedBox(
              width: kPadInspectorResizeHandleWidth,
              child: Center(
                child: AnimatedContainer(
                  duration: const Duration(milliseconds: 110),
                  width: active ? 3.0 : 1.0,
                  decoration: BoxDecoration(
                    color: indicatorColor,
                    borderRadius: BorderRadius.circular(2),
                  ),
                ),
              ),
            ),
          ),
        ),
      ),
    );
  }
}
