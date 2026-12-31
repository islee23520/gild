import 'package:flutter/material.dart';
import '../app_controller.dart';
import '../theme.dart';

/// Opaque full-screen biometric privacy shield covering all chat content,
/// session names, terminals, and inspector panels until authenticated.
class BiometricLockOverlay extends StatelessWidget {
  const BiometricLockOverlay({super.key, required this.controller});
  final HerdrAppController controller;

  @override
  Widget build(BuildContext context) {
    final p = HerdrPalette.of(context);
    return ValueListenableBuilder<int>(
      valueListenable: controller.channels.chrome,
      builder: (context, _, _) {
        if (!controller.isBiometricLocked) return const SizedBox.shrink();
        final busy = controller.biometricAuthenticating;
        final err = controller.biometricError;
        return Positioned.fill(
          child: Material(
            key: const Key('biometric-lock-overlay'),
            color: p.bg,
            child: SafeArea(
              child: Center(
                child: ConstrainedBox(
                  constraints: const BoxConstraints(maxWidth: 340),
                  child: Padding(
                    padding: const EdgeInsets.symmetric(horizontal: 24),
                    child: Column(
                      mainAxisSize: MainAxisSize.min,
                      children: [
                        Container(
                          width: 72,
                          height: 72,
                          decoration: BoxDecoration(
                            color: p.accent.withValues(alpha: 0.14),
                            shape: BoxShape.circle,
                            border: Border.all(color: p.accent.withValues(alpha: 0.45), width: 1.5),
                          ),
                          child: Icon(
                            Icons.fingerprint_rounded,
                            size: 38,
                            color: p.accent,
                          ),
                        ),
                        const SizedBox(height: 18),
                        Text(
                          'Gild 보안 잠금',
                          style: TextStyle(color: p.fg, fontSize: 20, fontWeight: FontWeight.w800),
                        ),
                        const SizedBox(height: 8),
                        Text(
                          '대화 내용과 세션 정보를 보호하고 있습니다.\n생체 인증을 완료해야 내용을 확인할 수 있습니다.',
                          textAlign: TextAlign.center,
                          style: TextStyle(color: p.muted, fontSize: 13, height: 1.45),
                        ),
                        if (err.isNotEmpty) ...[
                          const SizedBox(height: 12),
                          Text(
                            err,
                            key: const Key('biometric-lock-error'),
                            textAlign: TextAlign.center,
                            style: TextStyle(color: p.yellow, fontSize: 12),
                          ),
                        ],
                        const SizedBox(height: 22),
                        SizedBox(
                          width: double.infinity,
                          child: FilledButton.icon(
                            key: const Key('biometric-unlock-btn'),
                            onPressed: busy ? null : () => controller.unlockWithBiometrics(),
                            icon: busy
                                ? SizedBox(
                                    width: 16,
                                    height: 16,
                                    child: CircularProgressIndicator(strokeWidth: 2, color: p.bg),
                                  )
                                : const Icon(Icons.lock_open_rounded, size: 18),
                            label: Text(
                              busy ? '생체 인증 중…' : '생체 인식으로 잠금 해제',
                              style: const TextStyle(fontSize: 14, fontWeight: FontWeight.w700),
                            ),
                          ),
                        ),
                      ],
                    ),
                  ),
                ),
              ),
            ),
          ),
        );
      },
    );
  }
}
