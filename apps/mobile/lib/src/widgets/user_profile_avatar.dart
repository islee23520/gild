import 'package:flutter/material.dart';
import '../app_controller.dart';
import '../media_e2ee_cache.dart';
import '../theme.dart';

const String kDefaultUserAvatarAsset = 'assets/avatars/user-avatar.png';

class UserAvatarPreset {
  const UserAvatarPreset({required this.id, required this.label, required this.asset});
  final String id;
  final String label;
  final String asset;
}

const List<UserAvatarPreset> kUserAvatarPresets = [
  UserAvatarPreset(id: 'neutral', label: '기본', asset: kDefaultUserAvatarAsset),
  UserAvatarPreset(id: 'haeun', label: 'F1', asset: 'assets/avatars/teammate-haeun.png'),
  UserAvatarPreset(id: 'juno', label: 'M1', asset: 'assets/avatars/teammate-juno.png'),
  UserAvatarPreset(id: 'mina', label: 'F2', asset: 'assets/avatars/teammate-mina.png'),
  UserAvatarPreset(id: 'leo', label: 'M2', asset: 'assets/avatars/teammate-leo.png'),
  UserAvatarPreset(id: 'sora', label: 'F3', asset: 'assets/avatars/teammate-sora.png'),
  UserAvatarPreset(id: 'taemin', label: 'M3', asset: 'assets/avatars/teammate-taemin.png'),
  UserAvatarPreset(id: 'yuna', label: 'F4', asset: 'assets/avatars/teammate-yuna.png'),
  UserAvatarPreset(id: 'sion', label: 'M4', asset: 'assets/avatars/teammate-sion.png'),
];

String normalizeUserAvatarPresetId(String? raw) {
  final id = (raw ?? '').trim().toLowerCase();
  for (final p in kUserAvatarPresets) {
    if (p.id == id) return p.id;
  }
  return 'neutral';
}

String resolveUserAvatarPresetAsset(String? raw) {
  final id = normalizeUserAvatarPresetId(raw);
  for (final p in kUserAvatarPresets) {
    if (p.id == id) return p.asset;
  }
  return kDefaultUserAvatarAsset;
}

/// Circular user profile avatar shared across chat turns and settings.
/// Displays the synced custom upload when active, otherwise falls back to the
/// bundled default profile portrait and a crisp monochrome icon fallback.
class UserProfileAvatar extends StatelessWidget {
  const UserProfileAvatar({
    super.key,
    required this.controller,
    this.size = 28,
  });

  final HerdrAppController controller;
  final double size;

  @override
  Widget build(BuildContext context) {
    final p = HerdrPalette.of(context);
    return ListenableBuilder(
      listenable: controller.channels.chrome,
      builder: (context, _) {
        final fallbackIcon = Container(
          width: size,
          height: size,
          color: p.surface,
          alignment: Alignment.center,
          child: Icon(
            Icons.person_rounded,
            size: (size * 0.58).clamp(12.0, 28.0),
            color: p.muted,
          ),
        );

        final defaultAsset = Image.asset(
          resolveUserAvatarPresetAsset(controller.userAvatarPreset),
          width: size,
          height: size,
          fit: BoxFit.cover,
          errorBuilder: (_, _, _) => fallbackIcon,
        );

        final profile = controller.activeProfile;
        final ver = controller.userAvatarVersion;
        final hasCustom = controller.hasCustomUserAvatar && ver > 0;
        final networkUrl = controller.userAvatarNetworkUrl;

        final Widget image;
        if (controller.demoMode && hasCustom && controller.localDemoCustomUserAvatarBytes != null) {
          image = Image.memory(
            controller.localDemoCustomUserAvatarBytes!,
            width: size,
            height: size,
            fit: BoxFit.cover,
            errorBuilder: (_, _, _) => defaultAsset,
          );
        } else if (!controller.demoMode && hasCustom && profile.cleanBaseUrl.isNotEmpty) {
          if (controller.isE2eeMediaActive) {
            image = E2eeMemoryImage(
              cache: controller.mediaCache,
              profile: profile,
              pathWithQuery: controller.buildUserAvatarApiPath(ver),
              fetcher: controller.effectiveMediaFetcher,
              width: size,
              height: size,
              fit: BoxFit.cover,
              loadingBuilder: (_) => defaultAsset,
              errorBuilder: (_, _) => defaultAsset,
            );
          } else if (networkUrl != null && networkUrl.isNotEmpty) {
            image = Image.network(
              networkUrl,
              width: size,
              height: size,
              fit: BoxFit.cover,
              headers: profile.token.trim().isNotEmpty
                  ? {'Authorization': 'Bearer ${profile.token.trim()}'}
                  : null,
              errorBuilder: (_, _, _) => defaultAsset,
            );
          } else {
            image = defaultAsset;
          }
        } else {
          image = defaultAsset;
        }

        return Container(
          width: size,
          height: size,
          decoration: BoxDecoration(
            color: p.surface,
            shape: BoxShape.circle,
            border: Border.all(color: p.hairline, width: 1.0),
          ),
          child: ClipOval(child: image),
        );
      },
    );
  }
}
