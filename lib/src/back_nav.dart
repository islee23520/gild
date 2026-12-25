import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'app_controller.dart';
import 'widgets/mobile_nav_chrome.dart';

/// Ordered in-app back navigation actions so Android Predictive Back and iOS
/// edge-swipe back step cleanly through overlays/tabs before exiting the app.
enum BackAction {
  none,
  closeDrawer,
  closePadInspector,
  closeCommitDetail,
  exitDoriThread,
  exitTerminalMode,
  goThreadTab,
  goInboxTab,
  clearMachineFilter,
}

BackAction resolveInAppBackAction({
  required bool isPad,
  required bool drawerOpen,
  required bool endDrawerOpen,
  required bool padInspectorOpen,
  required MobileShellTab mobileTab,
  required String? machineFilter,
  required HerdrAppController controller,
}) {
  if (drawerOpen || endDrawerOpen) return BackAction.closeDrawer;
  if (isPad && padInspectorOpen) return BackAction.closePadInspector;
  if (controller.selectedCommitSha.isNotEmpty) return BackAction.closeCommitDetail;
  if (controller.doriThreadKey != null && controller.activeSession?.isDori == true) return BackAction.exitDoriThread;
  if (!isPad && (mobileTab == MobileShellTab.changes || mobileTab == MobileShellTab.settings)) return BackAction.goThreadTab;
  if (controller.activeSession != null && !controller.activeSession!.isDori && controller.activeViewMode == ChatViewMode.terminal) {
    return BackAction.exitTerminalMode;
  }
  if (!isPad && (mobileTab == MobileShellTab.thread || mobileTab == MobileShellTab.direct)) return BackAction.goInboxTab;
  if (machineFilter != null && machineFilter.isNotEmpty) return BackAction.clearMachineFilter;
  return BackAction.none;
}

void executeInAppBackAction({
  required BackAction action,
  required BuildContext context,
  required HerdrAppController controller,
  required VoidCallback closePadInspector,
  required ValueChanged<MobileShellTab> setMobileTab,
  required VoidCallback clearMachineFilter,
}) {
  if (action == BackAction.none) return;
  HapticFeedback.selectionClick();
  switch (action) {
    case BackAction.closeDrawer:
      Navigator.of(context).maybePop();
    case BackAction.closePadInspector:
      closePadInspector();
    case BackAction.closeCommitDetail:
      controller.inspectGitCommit('');
    case BackAction.exitDoriThread:
      controller.setDoriThreadIsolation(null);
    case BackAction.exitTerminalMode:
      controller.setViewMode(ChatViewMode.chat);
    case BackAction.goThreadTab:
      setMobileTab(MobileShellTab.thread);
    case BackAction.goInboxTab:
      setMobileTab(MobileShellTab.inbox);
    case BackAction.clearMachineFilter:
      clearMachineFilter();
    case BackAction.none:
      break;
  }
}

/// Wraps phone content with an iOS-native left-edge swipe-back detector without
/// interfering with Android's system edge-back gesture.
class IosEdgeBackWrapper extends StatefulWidget {
  const IosEdgeBackWrapper({
    super.key,
    required this.enabled,
    required this.onBack,
    required this.child,
  });

  final bool enabled;
  final VoidCallback onBack;
  final Widget child;

  @override
  State<IosEdgeBackWrapper> createState() => _IosEdgeBackWrapperState();
}

class _IosEdgeBackWrapperState extends State<IosEdgeBackWrapper> {
  double? _startX;
  double _dx = 0;

  @override
  Widget build(BuildContext context) {
    final platform = Theme.of(context).platform;
    final isApple = platform == TargetPlatform.iOS || platform == TargetPlatform.macOS;
    if (!isApple || !widget.enabled) return widget.child;
    return GestureDetector(
      behavior: HitTestBehavior.translucent,
      onHorizontalDragStart: (d) {
        if (d.globalPosition.dx <= 28) {
          _startX = d.globalPosition.dx;
          _dx = 0;
        } else {
          _startX = null;
        }
      },
      onHorizontalDragUpdate: (d) {
        if (_startX != null) _dx += d.delta.dx;
      },
      onHorizontalDragEnd: (d) {
        if (_startX == null) return;
        final vx = d.primaryVelocity ?? 0;
        if (_dx >= 52 || vx >= 360) widget.onBack();
        _startX = null;
        _dx = 0;
      },
      onHorizontalDragCancel: () {
        _startX = null;
        _dx = 0;
      },
      child: widget.child,
    );
  }
}
