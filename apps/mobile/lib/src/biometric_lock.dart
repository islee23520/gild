import 'package:flutter/services.dart';

class BiometricAvailability {
  const BiometricAvailability({
    required this.available,
    required this.biometric,
    required this.type,
  });

  final bool available;
  final bool biometric;
  final String type;

  String get displayLabel => switch (type) {
        'faceId' => 'Face ID',
        'touchId' => 'Touch ID',
        'opticId' => 'Optic ID',
        'biometric' => '생체 인식(지문·얼굴)',
        'deviceCredential' => '기기 잠금 인증',
        _ => '미지원',
      };
}

class BiometricAuthResult {
  const BiometricAuthResult({required this.ok, this.error = ''});
  final bool ok;
  final String error;
}

class BiometricLockChannel {
  const BiometricLockChannel([MethodChannel? ch])
      : _ch = ch ?? const MethodChannel('herdr_chat_mobile/biometric_lock');

  final MethodChannel _ch;

  Future<BiometricAvailability> isAvailable() async {
    try {
      final raw = await _ch.invokeMethod<dynamic>('isAvailable');
      if (raw is Map) {
        final m = Map<String, dynamic>.from(raw);
        return BiometricAvailability(
          available: m['available'] == true,
          biometric: m['biometric'] == true,
          type: '${m['type'] ?? 'none'}',
        );
      }
    } catch (_) {}
    return const BiometricAvailability(available: false, biometric: false, type: 'none');
  }

  Future<BiometricAuthResult> authenticate({
    String reason = '대화 내용과 세션 정보를 보려면 생체 인증이 필요합니다.',
  }) async {
    try {
      final raw = await _ch.invokeMethod<dynamic>('authenticate', {'reason': reason});
      if (raw is Map) {
        final m = Map<String, dynamic>.from(raw);
        return BiometricAuthResult(
          ok: m['ok'] == true,
          error: '${m['error'] ?? ''}'.trim(),
        );
      }
    } catch (err) {
      return BiometricAuthResult(ok: false, error: '$err');
    }
    return const BiometricAuthResult(ok: false, error: '생체 인증을 사용할 수 없습니다.');
  }

  Future<void> setSecureScreen(bool enabled) async {
    try {
      await _ch.invokeMethod<void>('setSecureScreen', {'enabled': enabled});
    } catch (_) {}
  }
}
