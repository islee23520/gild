import 'package:flutter/material.dart';
import '../app_controller.dart';
import '../main_agent_icon.dart';
import 'main_agent_icon_badge.dart';

/// Displays the official bundled Gild default icon for Direct Bot across all
/// mobile and iPad surfaces so Slack profile photos or caches never override it.
class DoriAvatarBadge extends StatelessWidget {
  const DoriAvatarBadge({
    super.key,
    required this.controller,
    this.size = 22,
    this.showStatusDot = false,
  });

  final HerdrAppController controller;
  final double size;
  final bool showStatusDot;

  @override
  Widget build(BuildContext context) {
    final fallback = MainAgentIconBadge(presetId: kDefaultMainAgentIcon, size: size);
    final radius = BorderRadius.circular(size >= 28 ? size * 0.24 : size * 0.26);
    final profile = controller.activeProfile;
    final customVer = controller.customDoriAvatarVersion;
    final Widget core;
    if (controller.demoMode && controller.localDemoCustomAvatarBytes != null && customVer > 0) {
      core = ClipRRect(
        borderRadius: radius,
        child: Image.memory(
          controller.localDemoCustomAvatarBytes!,
          width: size,
          height: size,
          fit: BoxFit.cover,
          errorBuilder: (_, _, _) => fallback,
        ),
      );
    } else if (!controller.demoMode && customVer > 0 && profile.cleanBaseUrl.isNotEmpty) {
      core = ClipRRect(
        borderRadius: radius,
        child: Image.network(
          '${profile.cleanBaseUrl}/api/dori-avatar?v=$customVer',
          width: size,
          height: size,
          fit: BoxFit.cover,
          headers: profile.token.trim().isNotEmpty ? {'Authorization': 'Bearer ${profile.token.trim()}'} : null,
          errorBuilder: (_, _, _) => fallback,
        ),
      );
    } else {
      core = fallback;
    }

    if (!showStatusDot) return core;
    return SizedBox(
      width: size,
      height: size,
      child: Stack(
        clipBehavior: Clip.none,
        children: [
          core,
          Positioned(
            right: -1,
            bottom: -1,
            child: Container(
              width: (size * 0.34).clamp(6.0, 9.0),
              height: (size * 0.34).clamp(6.0, 9.0),
              decoration: BoxDecoration(
                color: const Color(0xFF22C55E),
                shape: BoxShape.circle,
                border: Border.all(color: Theme.of(context).scaffoldBackgroundColor, width: 1.5),
              ),
            ),
          ),
        ],
      ),
    );
  }
}
