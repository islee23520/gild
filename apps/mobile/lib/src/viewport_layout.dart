import 'dart:ui';
import 'package:flutter/services.dart';
import 'package:flutter/widgets.dart';

/// Phones (`shortestSide < 600dp`, including Galaxy Z Flip main & cover screens)
/// stay locked to Portrait-only; Tablets (iPad, Galaxy Tab, `shortestSide >= 600dp`)
/// support all orientations so they behave like the Desktop app.
bool isPhoneFormFactor(Size logicalSize) => logicalSize.shortestSide < 600.0;

List<DeviceOrientation> preferredOrientationsForSize(Size logicalSize) {
  if (isPhoneFormFactor(logicalSize)) {
    return const [DeviceOrientation.portraitUp];
  }
  return const [
    DeviceOrientation.portraitUp,
    DeviceOrientation.portraitDown,
    DeviceOrientation.landscapeLeft,
    DeviceOrientation.landscapeRight,
  ];
}

/// Responsive & foldable viewport classes covering Galaxy Z Flip cover screen,
/// Flex Mode half-folded posture, phone portrait, short landscape / split-screen,
/// tablet / Fold unfolded, and wide desktop.
enum ViewportTier {
  cover,
  phone,
  compactLandscape,
  flexHalf,
  tablet,
  wideDesktop,
}

@immutable
class ViewportSpec {
  const ViewportSpec({
    required this.tier,
    required this.width,
    required this.height,
    required this.keyboardVisible,
    this.hingeBounds,
  });

  final ViewportTier tier;
  final double width;
  final double height;
  final bool keyboardVisible;
  final Rect? hingeBounds;

  bool get isCover => tier == ViewportTier.cover;
  bool get isPhone => tier == ViewportTier.phone;
  bool get isCompactLandscape => tier == ViewportTier.compactLandscape;
  bool get isFlexHalf => tier == ViewportTier.flexHalf;
  bool get isPad => tier == ViewportTier.tablet || tier == ViewportTier.wideDesktop;
  bool get isWideDesktop => tier == ViewportTier.wideDesktop;
  bool get isCompactHeight => isCover || isCompactLandscape;

  double get appBarHeight => switch (tier) {
    ViewportTier.cover => 36,
    ViewportTier.compactLandscape => 42,
    ViewportTier.phone || ViewportTier.flexHalf => 50,
    ViewportTier.tablet || ViewportTier.wideDesktop => 52,
  };

  double get bottomDockHeight => switch (tier) {
    ViewportTier.cover => 34,
    ViewportTier.compactLandscape => 40,
    _ => 48,
  };

  EdgeInsets get bottomDockOuterPadding => isCompactHeight
      ? const EdgeInsets.fromLTRB(6, 2, 6, 3)
      : const EdgeInsets.fromLTRB(12, 4, 12, 8);

  bool get showBottomDockLabels => !isCompactHeight;
  bool get hideBottomDock => isCompactHeight && keyboardVisible;
  bool get hideAppBar => isCover && keyboardVisible;
  bool get singleRowComposer => isCover;
  bool get compactTopToggle => isCover || width < 350;
  bool get compactComposer => isCompactHeight;
  int get composerMaxLines => isCover ? 2 : (isCompactLandscape ? 3 : (keyboardVisible ? 3 : 4));
  bool get compactKeyBar => isCompactHeight;

  double get flexTopHeight {
    if (!isFlexHalf || hingeBounds == null) return 0;
    return (hingeBounds!.top - appBarHeight).clamp(110.0, height * 0.65);
  }

  double get flexHingeGap => isFlexHalf && hingeBounds != null ? hingeBounds!.height.clamp(0.0, 48.0) : 0.0;

  bool sameBucketAs(ViewportSpec other) =>
      tier == other.tier &&
      (width - other.width).abs() < 2.0 &&
      (height - other.height).abs() < 2.0 &&
      keyboardVisible == other.keyboardVisible &&
      hingeBounds == other.hingeBounds;

  Map<String, dynamic> toJson() => {
    'tier': tier.name,
    'width': width.round(),
    'height': height.round(),
    'flexHalf': isFlexHalf,
  };

  static ViewportSpec resolve({
    required Size size,
    EdgeInsets viewInsets = EdgeInsets.zero,
    List<DisplayFeature> displayFeatures = const [],
  }) {
    final w = size.width;
    final h = size.height;
    final kb = viewInsets.bottom > 60;

    // Detect Galaxy Z Flip / foldable horizontal Flex Mode hinge (90-degree half-open).
    Rect? horizontalHinge;
    for (final f in displayFeatures) {
      final isFoldOrHinge = f.type == DisplayFeatureType.hinge || f.type == DisplayFeatureType.fold;
      final isHalf = f.state == DisplayFeatureState.postureHalfOpened;
      final b = f.bounds;
      final isHorizontal = b.width > b.height && b.width >= w * 0.6;
      if (isFoldOrHinge && isHalf && isHorizontal && b.top > 120 && (h - b.bottom) > 120) {
        horizontalHinge = b;
        break;
      }
    }

    if (horizontalHinge != null && w < 720) {
      return ViewportSpec(tier: ViewportTier.flexHalf, width: w, height: h, keyboardVisible: kb, hingeBounds: horizontalHinge);
    }

    // Galaxy Z Flip cover screen (~240..360dp square/short) or tiny split-screen pane.
    if (w < 340 || (w < 480 && h < 460)) {
      return ViewportSpec(tier: ViewportTier.cover, width: w, height: h, keyboardVisible: kb);
    }

    // Unfolded phone in landscape (e.g. Z Flip ~880x360dp) or short split-screen:
    // keep phone layout instead of crushing 3-pane tablet chrome into <500dp height.
    if (w >= 480 && h < 500) {
      return ViewportSpec(tier: ViewportTier.compactLandscape, width: w, height: h, keyboardVisible: kb);
    }

    if (w >= 1080 && h >= 500) {
      return ViewportSpec(tier: ViewportTier.wideDesktop, width: w, height: h, keyboardVisible: kb);
    }
    if (w >= 720 && h >= 500) {
      return ViewportSpec(tier: ViewportTier.tablet, width: w, height: h, keyboardVisible: kb);
    }
    return ViewportSpec(tier: ViewportTier.phone, width: w, height: h, keyboardVisible: kb);
  }

  static ViewportSpec of(BuildContext context) {
    final mq = MediaQuery.of(context);
    return resolve(
      size: mq.size,
      viewInsets: mq.viewInsets,
      displayFeatures: mq.displayFeatures,
    );
  }
}
