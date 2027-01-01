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

class BiometricKeyEnrollmentResult {
  const BiometricKeyEnrollmentResult({
    required this.ok,
    this.credentialId = '',
    this.platform = '',
    this.publicKeySpkiPem = '',
    this.enrollmentSignature = '',
    this.attestation,
    this.biometryAttested = false,
    this.error = '',
  });

  final bool ok;
  final String credentialId;
  final String platform;
  final String publicKeySpkiPem;
  final String enrollmentSignature;
  final Map<String, dynamic>? attestation;
  final bool biometryAttested;
  final String error;
}

class BiometricApprovalSignResult {
  const BiometricApprovalSignResult({
    required this.ok,
    this.credentialId = '',
    this.platform = '',
    this.signatureB64 = '',
    this.error = '',
  });

  final bool ok;
  final String credentialId;
  final String platform;
  final String signatureB64;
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

  static Map<String, dynamic> _normalizeMap(Map<dynamic, dynamic> raw) {
    final out = <String, dynamic>{};
    raw.forEach((k, v) {
      final key = '$k';
      if (v is Map) {
        out[key] = _normalizeMap(v);
      } else if (v is List) {
        out[key] = v
            .map((e) => e is Map ? _normalizeMap(e) : e)
            .toList(growable: false);
      } else {
        out[key] = v;
      }
    });
    return out;
  }

  Future<BiometricKeyEnrollmentResult> enrollApprovalKey({
    String? keyTag,
    required String challenge,
    String? principalId,
    String reason = '고위험 워크플로 승인용 하드웨어 생체 서명 키를 등록합니다.',
  }) async {
    final cleanChallenge = challenge.trim();
    if (cleanChallenge.isEmpty) {
      return const BiometricKeyEnrollmentResult(
        ok: false,
        error: 'MISSING_CHALLENGE',
      );
    }
    final cleanTag = keyTag?.trim() ?? '';
    final cleanPrincipalId = principalId?.trim() ?? '';
    try {
      final raw = await _ch.invokeMethod<dynamic>('enrollApprovalKey', <String, dynamic>{
        if (cleanTag.isNotEmpty) 'keyTag': cleanTag,
        'challenge': cleanChallenge,
        if (cleanPrincipalId.isNotEmpty) 'principalId': cleanPrincipalId,
        'reason': reason,
      });
      if (raw is Map) {
        final m = Map<String, dynamic>.from(raw);
        final okFlag = m['ok'] == true;
        final credId = '${m['credentialId'] ?? ''}'.trim();
        final platform = '${m['platform'] ?? ''}'.trim();
        final pem = '${m['publicKeySpkiPem'] ?? ''}'.trim();
        final enrollmentSignature = '${m['enrollmentSignature'] ?? ''}'.trim();
        final rawAttest = m['attestation'];
        final Map<String, dynamic>? attestation =
            rawAttest is Map ? _normalizeMap(rawAttest) : null;
        final attested = m['biometryAttested'] == true;
        final err = '${m['error'] ?? ''}'.trim();
        if (!okFlag) {
          return BiometricKeyEnrollmentResult(
            ok: false,
            credentialId: credId,
            platform: platform,
            error: err.isNotEmpty ? err : '하드웨어 승인 키 등록에 실패했습니다.',
          );
        }
        if (credId.isEmpty ||
            platform.isEmpty ||
            !pem.contains('BEGIN PUBLIC KEY')) {
          return BiometricKeyEnrollmentResult(
            ok: false,
            credentialId: credId,
            platform: platform,
            error: err.isNotEmpty ? err : '하드웨어 생체 공개키 증명이 누락되었습니다.',
          );
        }
        if (enrollmentSignature.isEmpty) {
          return BiometricKeyEnrollmentResult(
            ok: false,
            credentialId: credId,
            platform: platform,
            error: err.isNotEmpty ? err : '하드웨어 등록 챌린지 서명이 누락되었습니다.',
          );
        }
        return BiometricKeyEnrollmentResult(
          ok: true,
          credentialId: credId,
          platform: platform,
          publicKeySpkiPem: pem,
          enrollmentSignature: enrollmentSignature,
          attestation: attestation,
          biometryAttested: attested,
        );
      }
    } catch (err) {
      return BiometricKeyEnrollmentResult(ok: false, error: '$err');
    }
    return const BiometricKeyEnrollmentResult(
      ok: false,
      error: '하드웨어 승인 키 등록을 사용할 수 없습니다.',
    );
  }

  Future<BiometricApprovalSignResult> signApprovalChallenge({
    required String credentialId,
    required String payloadCanonical,
    String reason = '워크플로 승인 요청에 하드웨어 생체 서명합니다.',
  }) async {
    final cleanId = credentialId.trim();
    if (cleanId.isEmpty || payloadCanonical.trim().isEmpty) {
      return BiometricApprovalSignResult(
        ok: false,
        credentialId: cleanId,
        error: 'credentialId and payloadCanonical are required',
      );
    }
    try {
      final raw = await _ch.invokeMethod<dynamic>('signApprovalChallenge', <String, dynamic>{
        'credentialId': cleanId,
        'payloadCanonical': payloadCanonical,
        'reason': reason,
      });
      if (raw is Map) {
        final m = Map<String, dynamic>.from(raw);
        final okFlag = m['ok'] == true;
        final resId = '${m['credentialId'] ?? cleanId}'.trim();
        final platform = '${m['platform'] ?? ''}'.trim();
        final sigB64 = '${m['signatureB64'] ?? ''}'.trim();
        final err = '${m['error'] ?? ''}'.trim();
        if (!okFlag || sigB64.isEmpty) {
          return BiometricApprovalSignResult(
            ok: false,
            credentialId: resId.isNotEmpty ? resId : cleanId,
            platform: platform,
            error: err.isNotEmpty ? err : '하드웨어 생체 서명이 생성되지 않았습니다.',
          );
        }
        return BiometricApprovalSignResult(
          ok: true,
          credentialId: resId.isNotEmpty ? resId : cleanId,
          platform: platform,
          signatureB64: sigB64,
        );
      }
    } catch (err) {
      return BiometricApprovalSignResult(
        ok: false,
        credentialId: cleanId,
        error: '$err',
      );
    }
    return BiometricApprovalSignResult(
      ok: false,
      credentialId: cleanId,
      error: '하드웨어 생체 서명을 사용할 수 없습니다.',
    );
  }

  Future<BiometricAuthResult> revokeApprovalKey({
    required String credentialId,
  }) async {
    final cleanId = credentialId.trim();
    if (cleanId.isEmpty) {
      return const BiometricAuthResult(ok: false, error: 'credentialId is required');
    }
    try {
      final raw = await _ch.invokeMethod<dynamic>('revokeApprovalKey', <String, dynamic>{
        'credentialId': cleanId,
      });
      if (raw is Map) {
        final m = Map<String, dynamic>.from(raw);
        return BiometricAuthResult(
          ok: m['ok'] == true,
          error: '${m['error'] ?? ''}'.trim(),
        );
      }
      if (raw is bool) {
        return BiometricAuthResult(
          ok: raw,
          error: raw ? '' : '하드웨어 승인 키 삭제에 실패했습니다.',
        );
      }
    } catch (err) {
      return BiometricAuthResult(ok: false, error: '$err');
    }
    return const BiometricAuthResult(ok: false, error: '하드웨어 승인 키 삭제를 사용할 수 없습니다.');
  }
}
