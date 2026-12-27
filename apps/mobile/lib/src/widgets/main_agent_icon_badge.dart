import 'package:flutter/material.dart';
import '../main_agent_icon.dart';

/// Renders the exact bundled Julian Opie GoNow close-up PNG matching the
/// Android/iOS dynamic launcher icon 1:1 (transparent cutout inside app).
class MainAgentIconBadge extends StatelessWidget {
  const MainAgentIconBadge({
    super.key,
    required this.presetId,
    this.size = 24,
    this.transparentTile = false,
  });

  final String presetId;
  final double size;
  final bool transparentTile;

  @override
  Widget build(BuildContext context) {
    final preset = mainAgentIconPresetOf(presetId);
    final radius = BorderRadius.circular(size >= 28 ? size * 0.24 : size * 0.26);
    return Container(
      width: size,
      height: size,
      decoration: BoxDecoration(
        color: transparentTile ? Colors.transparent : preset.surfaceColor,
        borderRadius: radius,
        border: transparentTile
            ? null
            : Border.all(color: preset.accentColor.withValues(alpha: 0.45), width: size >= 28 ? 1.2 : 1.0),
      ),
      child: ClipRRect(
        borderRadius: radius,
        child: Image.asset(
          preset.assetPath,
          width: size,
          height: size,
          fit: BoxFit.cover,
          errorBuilder: (_, _, _) => Container(
            color: preset.surfaceColor,
            alignment: Alignment.center,
            child: Text(
              preset.shortLabel,
              style: TextStyle(color: preset.accentColor, fontSize: size * 0.36, fontWeight: FontWeight.w800),
            ),
          ),
        ),
      ),
    );
  }
}
