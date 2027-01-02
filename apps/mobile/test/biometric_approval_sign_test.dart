import 'dart:convert';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:herdr_chat_mobile/src/api_client.dart';
import 'package:herdr_chat_mobile/src/app_controller.dart';
import 'package:herdr_chat_mobile/src/biometric_lock.dart';
import 'package:herdr_chat_mobile/src/models.dart';
import 'package:herdr_chat_mobile/src/theme.dart';
import 'package:herdr_chat_mobile/src/widgets/canvas_studio_screen.dart';
import 'package:herdr_chat_mobile/src/widgets/dag_inspector_tab.dart';

const _sampleSpkiPem = '-----BEGIN PUBLIC KEY-----\n'
    'MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEp2b8w0w9w0w9w0w9w0w9w0w9w0w9\n'
    'w0w9w0w9w0w9w0w9w0w9w0w9w0w9w0w9w0w9w0w9w0w9w0w9w0w9wQ==\n'
    '-----END PUBLIC KEY-----\n';

const _sampleCanonicalPayload =
    '{"actionDigestSha256":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",'
    '"challengeId":"ch-001","checkpointSeq":1,"decision":"approve",'
    '"expiresAt":"2027-01-01T06:00:00Z","nodeId":"deploy-gate","nonce":"n-123",'
    '"previewSha256":"bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",'
    '"schema":"gild-approval-v1","targetHost":"local","workflowKey":"release-dag"}';

class _RecordingApprovalTransport implements HerdrTransport {
  final List<({String method, String path, Map<String, dynamic>? body})> calls = [];

  @override
  Future<Map<String, dynamic>> getJson(GatewayProfile profile, String pathWithQuery) async {
    calls.add((method: 'GET', path: pathWithQuery, body: null));
    return {'ok': true, 'path': pathWithQuery};
  }

  @override
  Future<Map<String, dynamic>> postJson(
    GatewayProfile profile,
    String path,
    Map<String, dynamic> body,
  ) async {
    calls.add((method: 'POST', path: path, body: body));
    return {'ok': true, 'path': path, 'body': body};
  }

  @override
  Future<Map<String, dynamic>> deleteJson(GatewayProfile profile, String path) async {
    calls.add((method: 'DELETE', path: path, body: null));
    return {'ok': true, 'revoked': true, 'path': path};
  }

  @override
  Future<Map<String, dynamic>> fetchUserAvatarMeta(GatewayProfile profile) async => {'ok': true};

  @override
  Future<Map<String, dynamic>> uploadCustomUserAvatar(
    GatewayProfile profile,
    List<int> bytes, {
    String? mimeType,
  }) async =>
      {'ok': true};

  @override
  Future<Map<String, dynamic>> deleteCustomUserAvatar(GatewayProfile profile) async => {'ok': true};

  @override
  String userAvatarUrl(GatewayProfile profile, int version) => '';

  @override
  Stream<Map<String, dynamic>> subscribeEvents(GatewayProfile profile, {String deviceId = ''}) =>
      const Stream.empty();

  @override
  Future<String?> refreshMediaTicket(GatewayProfile profile) async => null;

  @override
  String resolveImageUrl(GatewayProfile profile, String filePath, String? machine) => '';

  @override
  void close() {}
}

class _FakeBiometricChannel extends BiometricLockChannel {
  _FakeBiometricChannel();

  BiometricKeyEnrollmentResult? enrollResult;
  BiometricApprovalSignResult? signResult;
  BiometricAuthResult? revokeResult;
  int enrollCalls = 0;
  int signCalls = 0;
  int revokeCalls = 0;
  String? lastCredentialId;
  String? lastPayloadCanonical;
  String? lastKeyTag;
  String? lastChallenge;
  String? lastPrincipalId;

  @override
  Future<BiometricKeyEnrollmentResult> enrollApprovalKey({
    String? keyTag,
    required String challenge,
    String? principalId,
    String reason = '고위험 워크플로 승인용 하드웨어 생체 서명 키를 등록합니다.',
  }) async {
    enrollCalls += 1;
    lastKeyTag = keyTag;
    lastChallenge = challenge;
    lastPrincipalId = principalId;
    return enrollResult ??
        const BiometricKeyEnrollmentResult(
          ok: true,
          credentialId: 'gild-se-test-1',
          platform: 'apple_secure_enclave',
          publicKeySpkiPem: _sampleSpkiPem,
          enrollmentSignature: 'MEUCIQDEnrollPopSigBase64==',
          attestation: {
            'certChainPem': [
              '-----BEGIN CERTIFICATE-----\nMIIBTEST\n-----END CERTIFICATE-----\n',
            ],
          },
          biometryAttested: true,
        );
  }

  @override
  Future<BiometricApprovalSignResult> signApprovalChallenge({
    required String credentialId,
    required String payloadCanonical,
    String reason = '워크플로 승인 요청에 하드웨어 생체 서명합니다.',
  }) async {
    signCalls += 1;
    lastCredentialId = credentialId;
    lastPayloadCanonical = payloadCanonical;
    return signResult ??
        BiometricApprovalSignResult(
          ok: true,
          credentialId: credentialId,
          platform: 'apple_secure_enclave',
          signatureB64: 'MEUCIQDf1234567890signatureDER==',
        );
  }

  @override
  Future<BiometricAuthResult> revokeApprovalKey({
    required String credentialId,
  }) async {
    revokeCalls += 1;
    lastCredentialId = credentialId;
    return revokeResult ?? const BiometricAuthResult(ok: true);
  }
}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  group('BiometricLockChannel cryptographic approval methods', () {
    const channel = MethodChannel('herdr_chat_mobile/biometric_lock_test_approval');
    late BiometricLockChannel bio;
    final recordedCalls = <MethodCall>[];
    Future<dynamic> Function(MethodCall call)? handler;

    setUp(() {
      recordedCalls.clear();
      bio = const BiometricLockChannel(channel);
      TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
          .setMockMethodCallHandler(channel, (call) async {
        recordedCalls.add(call);
        return handler?.call(call);
      });
    });

    tearDown(() {
      TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
          .setMockMethodCallHandler(channel, null);
    });

    test('enrolls hardware approval key with challenge/principalId and preserves screen unlock methods', () async {
      handler = (call) async {
        if (call.method == 'authenticate') {
          return {'ok': true, 'error': ''};
        }
        if (call.method == 'enrollApprovalKey') {
          return {
            'ok': true,
            'credentialId': 'gild-ak-abc',
            'platform': 'android_keystore',
            'publicKeySpkiPem': _sampleSpkiPem,
            'enrollmentSignature': 'MEYCIQDEnrollSignatureDER==',
            'attestation': {
              'certChainPem': [
                '-----BEGIN CERTIFICATE-----\nLEAF\n-----END CERTIFICATE-----\n',
                '-----BEGIN CERTIFICATE-----\nROOT\n-----END CERTIFICATE-----\n',
              ],
            },
          };
        }
        return null;
      };

      final unlock = await bio.authenticate(reason: 'Unlock screen');
      expect(unlock.ok, isTrue);

      final enrolled = await bio.enrollApprovalKey(
        keyTag: 'gild-ak-abc',
        challenge: 'srv-challenge-b64u-01',
        principalId: 'owner-principal',
        reason: 'Enroll approver',
      );
      expect(enrolled.ok, isTrue);
      expect(enrolled.credentialId, 'gild-ak-abc');
      expect(enrolled.platform, 'android_keystore');
      expect(enrolled.publicKeySpkiPem, contains('BEGIN PUBLIC KEY'));
      expect(enrolled.enrollmentSignature, 'MEYCIQDEnrollSignatureDER==');
      expect(enrolled.attestation, isNotNull);
      expect(
        (enrolled.attestation!['certChainPem'] as List),
        hasLength(2),
      );

      expect(recordedCalls.map((c) => c.method), ['authenticate', 'enrollApprovalKey']);
      final args = Map<String, dynamic>.from(recordedCalls[1].arguments as Map);
      expect(args['keyTag'], 'gild-ak-abc');
      expect(args['challenge'], 'srv-challenge-b64u-01');
      expect(args['principalId'], 'owner-principal');
    });

    test('enrollApprovalKey fails closed with MISSING_CHALLENGE without invoking MethodChannel when challenge is empty', () async {
      handler = (_) async => {
            'ok': true,
            'credentialId': 'gild-se-should-not-run',
            'platform': 'apple_secure_enclave',
            'publicKeySpkiPem': _sampleSpkiPem,
            'enrollmentSignature': 'MEYCIQDShouldNotRun==',
            'biometryAttested': true,
          };

      final empty = await bio.enrollApprovalKey(challenge: '');
      expect(empty.ok, isFalse);
      expect(empty.error, 'MISSING_CHALLENGE');
      expect(recordedCalls, isEmpty);

      final blank = await bio.enrollApprovalKey(challenge: '   \n\t  ');
      expect(blank.ok, isFalse);
      expect(blank.error, 'MISSING_CHALLENGE');
      expect(recordedCalls, isEmpty);
    });

    test('enrollApprovalKey fails closed when enrollmentSignature is empty/missing or public key is invalid', () async {
      handler = (_) async => {
            'ok': true,
            'credentialId': 'gild-ak-1',
            'platform': 'android_keystore',
            'publicKeySpkiPem': 'not-a-pem',
            'enrollmentSignature': 'MEYCIQDValidSig==',
            'biometryAttested': true,
          };
      final badPem = await bio.enrollApprovalKey(
        challenge: 'srv-ch-1',
        principalId: 'owner-1',
      );
      expect(badPem.ok, isFalse);

      // Challenge provided but enrollmentSignature blank must fail closed even if biometryAttested is true.
      handler = (_) async => {
            'ok': true,
            'credentialId': 'gild-se-1',
            'platform': 'apple_secure_enclave',
            'publicKeySpkiPem': _sampleSpkiPem,
            'enrollmentSignature': '   ',
            'biometryAttested': true,
          };
      final blankSig = await bio.enrollApprovalKey(
        challenge: 'srv-ch-2',
        principalId: 'owner-1',
      );
      expect(blankSig.ok, isFalse);
      expect(blankSig.enrollmentSignature, isEmpty);

      // Missing enrollmentSignature key entirely must also fail closed.
      handler = (_) async => {
            'ok': true,
            'credentialId': 'gild-ak-1',
            'platform': 'android_keystore',
            'publicKeySpkiPem': _sampleSpkiPem,
            'biometryAttested': true,
          };
      final missingSig = await bio.enrollApprovalKey(
        challenge: 'srv-ch-3',
        principalId: 'owner-1',
      );
      expect(missingSig.ok, isFalse);
      expect(missingSig.enrollmentSignature, isEmpty);
    });

    test('enrollApprovalKey round-trips iOS apple-appattest attestation map cleanly', () async {
      handler = (call) async {
        expect(call.method, 'enrollApprovalKey');
        return <Object?, Object?>{
          'ok': true,
          'credentialId': 'gild-se-ios-1',
          'platform': 'apple_secure_enclave',
          'publicKeySpkiPem': _sampleSpkiPem,
          'enrollmentSignature': 'MEUCIQDiOSPopSig==',
          'biometryAttested': true,
          'attestation': <Object?, Object?>{
            'format': 'apple-appattest',
            'keyId': 'app-attest-key-id-01',
            'attestationObjectB64': 'o2NmbXRvYXBwbGUtYXBwYXR0ZXN0',
            'clientDataHashB64': '47DEQpj8HBSa+/TImW+5JCeuQeRkm5NMpJWZG3hSuFU=',
            'biometryCurrentSet': true,
            'passcodeFallbackDisabled': true,
            'popSignatureB64': 'MEUCIQDiOSAppAttestPopSig==',
          },
        };
      };

      final enrolled = await bio.enrollApprovalKey(
        keyTag: 'gild-se-ios-1',
        challenge: 'srv-ios-challenge-01',
        principalId: 'owner-ios',
      );
      expect(enrolled.ok, isTrue);
      expect(enrolled.platform, 'apple_secure_enclave');
      expect(enrolled.enrollmentSignature, 'MEUCIQDiOSPopSig==');
      expect(enrolled.attestation, isNotNull);
      expect(enrolled.attestation!['format'], 'apple-appattest');
      expect(enrolled.attestation!['keyId'], 'app-attest-key-id-01');
      expect(
        enrolled.attestation!['attestationObjectB64'],
        'o2NmbXRvYXBwbGUtYXBwYXR0ZXN0',
      );
      expect(
        enrolled.attestation!['clientDataHashB64'],
        '47DEQpj8HBSa+/TImW+5JCeuQeRkm5NMpJWZG3hSuFU=',
      );
      expect(enrolled.attestation!['biometryCurrentSet'], isTrue);
      expect(enrolled.attestation!['passcodeFallbackDisabled'], isTrue);
      expect(enrolled.attestation!['popSignatureB64'], 'MEUCIQDiOSAppAttestPopSig==');
    });

    test('signApprovalChallenge succeeds with non-empty DER signatureB64', () async {
      handler = (call) async {
        expect(call.method, 'signApprovalChallenge');
        final args = Map<String, dynamic>.from(call.arguments as Map);
        expect(args['credentialId'], 'gild-ak-prod');
        expect(args['payloadCanonical'], _sampleCanonicalPayload);
        return {
          'ok': true,
          'credentialId': 'gild-ak-prod',
          'platform': 'android_keystore',
          'signatureB64': 'MEYCIQDxTestSignatureBase64==',
        };
      };

      final res = await bio.signApprovalChallenge(
        credentialId: 'gild-ak-prod',
        payloadCanonical: _sampleCanonicalPayload,
      );
      expect(res.ok, isTrue);
      expect(res.credentialId, 'gild-ak-prod');
      expect(res.platform, 'android_keystore');
      expect(res.signatureB64, 'MEYCIQDxTestSignatureBase64==');
    });

    test('signApprovalChallenge fails closed on boolean-only, empty signature, cancel, and empty input', () async {
      // Empty payload or credentialId must fail closed before hitting native channel.
      final emptyPayload = await bio.signApprovalChallenge(
        credentialId: 'gild-se-1',
        payloadCanonical: '   ',
      );
      expect(emptyPayload.ok, isFalse);
      expect(recordedCalls, isEmpty);

      // Boolean-only return must NEVER be accepted as a valid signature.
      handler = (_) async => true;
      final boolOnly = await bio.signApprovalChallenge(
        credentialId: 'gild-se-1',
        payloadCanonical: _sampleCanonicalPayload,
      );
      expect(boolOnly.ok, isFalse);
      expect(boolOnly.signatureB64, isEmpty);

      // ok: true with missing/blank signatureB64 must fail closed.
      handler = (_) async => {
            'ok': true,
            'credentialId': 'gild-se-1',
            'platform': 'apple_secure_enclave',
            'signatureB64': '   ',
          };
      final emptySig = await bio.signApprovalChallenge(
        credentialId: 'gild-se-1',
        payloadCanonical: _sampleCanonicalPayload,
      );
      expect(emptySig.ok, isFalse);

      // User cancel / hardware error must fail closed with error message.
      handler = (_) async => {
            'ok': false,
            'credentialId': 'gild-se-1',
            'platform': 'apple_secure_enclave',
            'error': 'User canceled authentication',
          };
      final canceled = await bio.signApprovalChallenge(
        credentialId: 'gild-se-1',
        payloadCanonical: _sampleCanonicalPayload,
      );
      expect(canceled.ok, isFalse);
      expect(canceled.error, contains('canceled'));
    });

    test('revokeApprovalKey calls native revokeApprovalKey and fails closed on empty id', () async {
      final emptyRes = await bio.revokeApprovalKey(credentialId: '');
      expect(emptyRes.ok, isFalse);
      expect(recordedCalls, isEmpty);

      handler = (call) async {
        expect(call.method, 'revokeApprovalKey');
        expect((call.arguments as Map)['credentialId'], 'gild-se-old');
        return {'ok': true, 'error': ''};
      };
      final okRes = await bio.revokeApprovalKey(credentialId: 'gild-se-old');
      expect(okRes.ok, isTrue);
    });
  });

  group('CanvasBridgeHandler biometric approval & approver revocation bridge', () {
    const profile = GatewayProfile(
      name: 'Relay Test',
      baseUrl: 'https://relay.example.test',
      token: 'tok-test',
    );

    test('handles enroll_approval_key, sign_approval_challenge, and revoke_approval_key', () async {
      final transport = _RecordingApprovalTransport();
      final fakeBio = _FakeBiometricChannel();
      final replies = <Map<String, dynamic>>[];
      final bridge = CanvasBridgeHandler(
        transport: transport,
        profile: profile,
        cwd: '/workspace/gild',
        biometricChannel: fakeBio,
        onReply: (r) async => replies.add(r),
      );

      final enrollReply = await bridge.handleMessage(jsonEncode({
        'id': 'bio-1',
        'type': 'enroll_approval_key',
        'keyTag': 'gild-se-owner',
        'challenge': 'srv-enroll-challenge-42',
        'principalId': 'owner-alice',
      }));
      expect(enrollReply['ok'], isTrue);
      expect(enrollReply['id'], 'bio-1');
      final enrollData = enrollReply['data'] as Map;
      expect(enrollData['credentialId'], 'gild-se-test-1');
      expect(enrollData['platform'], 'apple_secure_enclave');
      expect(enrollData['publicKeySpkiPem'], contains('BEGIN PUBLIC KEY'));
      expect(enrollData['enrollmentSignature'], 'MEUCIQDEnrollPopSigBase64==');
      expect(enrollData['attestation'], isA<Map>());
      expect((enrollData['attestation'] as Map)['certChainPem'], hasLength(1));
      expect(enrollData.containsKey('biometryAttested'), isFalse);
      expect(fakeBio.lastKeyTag, 'gild-se-owner');
      expect(fakeBio.lastChallenge, 'srv-enroll-challenge-42');
      expect(fakeBio.lastPrincipalId, 'owner-alice');

      final signReply = await bridge.handleMessage(jsonEncode({
        'reqId': 'bio-2',
        'type': 'sign_approval_challenge',
        'credentialId': 'gild-se-test-1',
        'payloadCanonical': _sampleCanonicalPayload,
        'reason': 'Approve deploy gate',
      }));
      expect(signReply['ok'], isTrue);
      expect(signReply['reqId'], 'bio-2');
      final signData = signReply['data'] as Map;
      expect(signData['credentialId'], 'gild-se-test-1');
      expect(signData['platform'], 'apple_secure_enclave');
      expect(signData['signatureB64'], 'MEUCIQDf1234567890signatureDER==');
      expect(fakeBio.lastPayloadCanonical, _sampleCanonicalPayload);

      final revokeReply = await bridge.handleMessage(jsonEncode({
        'id': 'bio-3',
        'type': 'revoke_approval_key',
        'credentialId': 'gild-se-test-1',
      }));
      expect(revokeReply['ok'], isTrue);
      expect(fakeBio.revokeCalls, 1);
      expect(transport.calls, isEmpty);
      expect(replies, hasLength(3));
    });

    test('rejects stale origin, empty payload, and hardware signing failure fail-closed', () async {
      final transport = _RecordingApprovalTransport();
      final fakeBio = _FakeBiometricChannel();
      var originOk = false;
      final bridge = CanvasBridgeHandler(
        transport: transport,
        profile: profile,
        cwd: '/workspace/gild',
        isOriginValid: () => originOk,
        biometricChannel: fakeBio,
      );

      // Origin check must block biometric signing before touching hardware channel.
      final stale = await bridge.handleMessage(jsonEncode({
        'id': 's-1',
        'type': 'sign_approval_challenge',
        'credentialId': 'gild-se-1',
        'payloadCanonical': _sampleCanonicalPayload,
      }));
      expect(stale['ok'], isFalse);
      expect(stale['code'], 'ORIGIN_CHANGED');
      expect(fakeBio.signCalls, 0);

      originOk = true;

      // Empty payloadCanonical rejected without invoking biometric channel.
      final emptyPayload = await bridge.handleMessage(jsonEncode({
        'id': 's-2',
        'type': 'sign_approval_challenge',
        'credentialId': 'gild-se-1',
        'payloadCanonical': '',
      }));
      expect(emptyPayload['ok'], isFalse);
      expect(emptyPayload['code'], 'BIOMETRIC_SIGN_FAILED');
      expect(fakeBio.signCalls, 0);

      // Empty hardware signature fails closed.
      fakeBio.signResult = const BiometricApprovalSignResult(
        ok: true,
        credentialId: 'gild-se-1',
        platform: 'android_keystore',
        signatureB64: '',
      );
      final emptySig = await bridge.handleMessage(jsonEncode({
        'id': 's-3',
        'type': 'sign_approval_challenge',
        'credentialId': 'gild-se-1',
        'payloadCanonical': _sampleCanonicalPayload,
      }));
      expect(emptySig['ok'], isFalse);
      expect(emptySig['code'], 'BIOMETRIC_SIGN_FAILED');
      expect(fakeBio.signCalls, 1);

      // Missing/blank challenge on enroll_approval_key must fail closed with MISSING_CHALLENGE without touching hardware.
      final enrollCallsBefore = fakeBio.enrollCalls;
      final missingChallenge = await bridge.handleMessage(jsonEncode({
        'id': 's-4a',
        'type': 'enroll_approval_key',
        'principalId': 'owner-alice',
      }));
      expect(missingChallenge['ok'], isFalse);
      expect(missingChallenge['code'], 'MISSING_CHALLENGE');
      expect(missingChallenge['error'], 'MISSING_CHALLENGE');
      expect(fakeBio.enrollCalls, enrollCallsBefore);

      // Empty enrollmentSignature from hardware fails closed with BIOMETRIC_ENROLL_FAILED.
      fakeBio.enrollResult = const BiometricKeyEnrollmentResult(
        ok: true,
        credentialId: 'gild-se-empty-sig',
        platform: 'apple_secure_enclave',
        publicKeySpkiPem: _sampleSpkiPem,
        enrollmentSignature: '',
        biometryAttested: true,
      );
      final emptyEnrollSig = await bridge.handleMessage(jsonEncode({
        'id': 's-4b',
        'type': 'enroll_approval_key',
        'challenge': 'srv-ch-empty-sig',
        'principalId': 'owner-alice',
      }));
      expect(emptyEnrollSig['ok'], isFalse);
      expect(emptyEnrollSig['code'], 'BIOMETRIC_ENROLL_FAILED');

      // Enrollment failure propagates BIOMETRIC_ENROLL_FAILED.
      fakeBio.enrollResult = const BiometricKeyEnrollmentResult(
        ok: false,
        error: 'BIOMETRIC_STRONG unavailable',
      );
      final enrollFail = await bridge.handleMessage(jsonEncode({
        'id': 's-4',
        'type': 'enroll_approval_key',
        'challenge': 'srv-ch-fail',
        'principalId': 'owner-alice',
      }));
      expect(enrollFail['ok'], isFalse);
      expect(enrollFail['code'], 'BIOMETRIC_ENROLL_FAILED');
      expect(enrollFail['error'], contains('BIOMETRIC_STRONG'));

      // Enrollment without attestation succeeds and omits attestation field.
      fakeBio.enrollResult = const BiometricKeyEnrollmentResult(
        ok: true,
        credentialId: 'gild-se-no-attest',
        platform: 'apple_secure_enclave',
        publicKeySpkiPem: _sampleSpkiPem,
        enrollmentSignature: 'MEUCIQDSecureEnclavePop==',
      );
      final enrollNoAttest = await bridge.handleMessage(jsonEncode({
        'id': 's-5',
        'type': 'enroll_approval_key',
        'challenge': 'srv-ch-se',
        'principalId': 'owner-alice',
      }));
      expect(enrollNoAttest['ok'], isTrue);
      final noAttestData = enrollNoAttest['data'] as Map;
      expect(noAttestData['enrollmentSignature'], 'MEUCIQDSecureEnclavePop==');
      expect(noAttestData.containsKey('attestation'), isFalse);
      expect(noAttestData.containsKey('biometryAttested'), isFalse);

      // Enrollment with iOS apple-appattest attestation round-trips cleanly through CanvasBridgeHandler.
      fakeBio.enrollResult = const BiometricKeyEnrollmentResult(
        ok: true,
        credentialId: 'gild-se-attested',
        platform: 'apple_secure_enclave',
        publicKeySpkiPem: _sampleSpkiPem,
        enrollmentSignature: 'MEUCIQDAttestedPop==',
        attestation: {
          'format': 'apple-appattest',
          'keyId': 'ios-attest-key-99',
          'attestationObjectB64': 'o2NmbXRvYXBwbGUtYXBwYXR0ZXN0',
          'clientDataHashB64': '47DEQpj8HBSa+/TImW+5JCeuQeRkm5NMpJWZG3hSuFU=',
          'biometryCurrentSet': true,
          'passcodeFallbackDisabled': true,
          'popSignatureB64': 'MEUCIQDAppAttestPop==',
        },
        biometryAttested: true,
      );
      final enrollIosAttest = await bridge.handleMessage(jsonEncode({
        'id': 's-6',
        'type': 'enroll_approval_key',
        'challenge': 'srv-ch-ios-attest',
        'principalId': 'owner-alice',
      }));
      expect(enrollIosAttest['ok'], isTrue);
      final iosAttestData = enrollIosAttest['data'] as Map;
      expect(iosAttestData['credentialId'], 'gild-se-attested');
      expect(iosAttestData['platform'], 'apple_secure_enclave');
      expect(iosAttestData['enrollmentSignature'], 'MEUCIQDAttestedPop==');
      final iosAttestMap = iosAttestData['attestation'] as Map;
      expect(iosAttestMap['format'], 'apple-appattest');
      expect(iosAttestMap['keyId'], 'ios-attest-key-99');
      expect(iosAttestMap['attestationObjectB64'], 'o2NmbXRvYXBwbGUtYXBwYXR0ZXN0');
      expect(
        iosAttestMap['clientDataHashB64'],
        '47DEQpj8HBSa+/TImW+5JCeuQeRkm5NMpJWZG3hSuFU=',
      );
      expect(iosAttestMap['biometryCurrentSet'], isTrue);
      expect(iosAttestMap['passcodeFallbackDisabled'], isTrue);
      expect(iosAttestMap['popSignatureB64'], 'MEUCIQDAppAttestPop==');
      expect(iosAttestData.containsKey('biometryAttested'), isFalse);
    });

    test('allowlists approval REST paths and restricts DELETE strictly to /api/canvas/approvers/*', () async {
      final transport = _RecordingApprovalTransport();
      final bridge = CanvasBridgeHandler(
        transport: transport,
        profile: profile,
        cwd: '/workspace/gild',
      );

      final rList = await bridge.handleMessage(jsonEncode({
        'id': 'api-1',
        'method': 'GET',
        'path': '/api/canvas/approvals',
      }));
      expect(rList['ok'], isTrue);
      expect(transport.calls.last.method, 'GET');
      expect(transport.calls.last.path, '/api/canvas/approvals?cwd=%2Fworkspace%2Fgild');

      final rResolve = await bridge.handleMessage(jsonEncode({
        'id': 'api-2',
        'method': 'POST',
        'path': '/api/canvas/approvals/ch-001/resolve',
        'body': {
          'decision': 'approve',
          'credentialId': 'gild-se-1',
          'signature': 'MEUCIQDf1234567890signatureDER==',
        },
      }));
      expect(rResolve['ok'], isTrue);
      expect(transport.calls.last.method, 'POST');
      expect(transport.calls.last.path, '/api/canvas/approvals/ch-001/resolve?cwd=%2Fworkspace%2Fgild');

      final rDel = await bridge.handleMessage(jsonEncode({
        'id': 'api-3',
        'method': 'DELETE',
        'path': '/canvas/approvers/gild-se-1',
      }));
      expect(rDel['ok'], isTrue);
      expect(transport.calls.last.method, 'DELETE');
      expect(transport.calls.last.path, '/api/canvas/approvers/gild-se-1?cwd=%2Fworkspace%2Fgild');

      final callCountBeforeBadDelete = transport.calls.length;
      final rBadDel1 = await bridge.handleMessage(jsonEncode({
        'id': 'api-4',
        'method': 'DELETE',
        'path': '/api/canvas/demo',
      }));
      expect(rBadDel1['ok'], isFalse);
      expect(rBadDel1['code'], 'METHOD_NOT_ALLOWED');

      final rBadDel2 = await bridge.handleMessage(jsonEncode({
        'id': 'api-5',
        'method': 'DELETE',
        'path': '/api/canvas/approvers/a/extra',
      }));
      expect(rBadDel2['ok'], isFalse);
      expect(rBadDel2['code'], 'METHOD_NOT_ALLOWED');
      expect(transport.calls.length, callCountBeforeBadDelete);
    });
  });

  group('DagInspectorTab awaiting_approval badge & Canvas biometric handoff', () {
    testWidgets('renders amber 승인 대기 badges and opens CanvasStudioScreen for paused approval run',
        (tester) async {
      final controller = HerdrAppController(initialDemoMode: true);
      controller.dagState = DagWorkspaceState.fromJson({
        'activeCount': 1,
        'runs': [
          {
            'key': 'hotl-release-gate',
            'name': 'Production Release Gate',
            'status': 'paused',
            'pauseReason': 'awaiting_approval',
            'pendingApprovalId': 'ch-001',
            'total': 2,
            'counts': {'completed': 1, 'running': 0, 'failed': 0, 'paused': 1},
            'nodes': [
              {
                'id': 'build-tests',
                'wave': 1,
                'status': 'completed',
                'route': 'deep-low',
                'deps': const <String>[],
              },
              {
                'id': 'deploy-approval',
                'wave': 2,
                'status': 'paused',
                'pauseReason': 'awaiting_approval',
                'mode': 'approval_gate',
                'deps': const ['build-tests'],
                'preview': '프로덕션 배포 전 생체 승인이 필요합니다',
              },
            ],
          },
        ],
        'library': const [],
      });

      await tester.pumpWidget(
        MaterialApp(
          theme: buildHerdrTheme(Brightness.dark),
          home: Scaffold(
            body: DagInspectorTab(
              controller: controller,
              onCloseDrawer: () {},
              loadAudit: () async => const <String, dynamic>{},
            ),
          ),
        ),
      );
      await tester.pump();
      await tester.tap(find.textContaining('그래프'));
      await tester.pumpAndSettle();

      expect(find.byKey(const Key('dag-run-awaiting-approval-badge')), findsOneWidget);
      expect(find.byKey(const Key('dag-node-awaiting-approval-deploy-approval')), findsOneWidget);
      expect(find.text('승인 대기'), findsWidgets);

      final approveChip = find.byKey(const Key('dag-biometric-approve-canvas'));
      expect(approveChip, findsOneWidget);
      expect(find.text('생체 승인 → 캔버스'), findsOneWidget);

      await tester.tap(approveChip);
      await tester.pumpAndSettle();

      expect(find.byType(CanvasStudioScreen), findsOneWidget);
      expect(find.textContaining('hotl-release-gate'), findsOneWidget);
      controller.dispose();
    });

    testWidgets('does not show 승인 대기 badge for regular paused runs without awaiting_approval',
        (tester) async {
      final controller = HerdrAppController(initialDemoMode: true);
      controller.dagState = DagWorkspaceState.fromJson({
        'activeCount': 1,
        'runs': [
          {
            'key': 'manual-pause-dag',
            'name': 'Manual Pause DAG',
            'status': 'paused',
            'pauseReason': 'user_paused',
            'total': 1,
            'counts': {'completed': 0, 'running': 0, 'failed': 0, 'paused': 1},
            'nodes': [
              {
                'id': 'step-1',
                'wave': 1,
                'status': 'paused',
                'pauseReason': 'user_paused',
                'deps': const <String>[],
              },
            ],
          },
        ],
        'library': const [],
      });

      await tester.pumpWidget(
        MaterialApp(
          theme: buildHerdrTheme(Brightness.dark),
          home: Scaffold(
            body: DagInspectorTab(
              controller: controller,
              onCloseDrawer: () {},
              loadAudit: () async => const <String, dynamic>{},
            ),
          ),
        ),
      );
      await tester.pump();

      expect(find.byKey(const Key('dag-run-awaiting-approval-badge')), findsNothing);
      expect(find.byKey(const Key('dag-biometric-approve-canvas')), findsNothing);
      expect(find.text('승인 대기'), findsNothing);
      controller.dispose();
    });
  });
}
