import 'package:flutter/material.dart';
import '../app_controller.dart';
import 'main_agent_icon_badge.dart';

/// Displays the live direct-bot avatar from `/api/dori-avatar` so mobile matches
/// the Desktop `herdr-chat-layout` direct-bot portrait 1:1, with a clean fallback.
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
    final profile = controller.activeProfile;
    final canFetch = !controller.demoMode && profile.cleanBaseUrl.isNotEmpty && controller.doriInfo != null;
    final radius = BorderRadius.circular(size * 0.30);
    final fallback = MainAgentIconBadge(presetId: controller.mainAgentIcon, size: size);

    final Widget core = canFetch
        ? ClipRRect(
            borderRadius: radius,
            child: Image.network(
              '${profile.cleanBaseUrl}/api/dori-avatar',
              width: size,
              height: size,
              fit: BoxFit.cover,
              headers: profile.token.trim().isNotEmpty ? {'Authorization': 'Bearer ${profile.token.trim()}'} : null,
              errorBuilder: (_, _, _) => fallback,
            ),
          )
        : fallback;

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
