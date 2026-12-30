import 'dart:convert';
import 'dart:io' show Platform;
import 'dart:math';
import 'dart:typed_data';

import 'package:cryptography/cryptography.dart';
import 'package:cryptography_flutter/cryptography_flutter.dart';
import 'package:flutter/foundation.dart' show kIsWeb, visibleForTesting;
import 'package:flutter/services.dart' show MissingPluginException, PlatformException;

import 'secure_store.dart';

const String kGildE2eeV2Suite = 'gild-e2ee-v2';
const int kE2eeKeyBytes = 32;
const int kE2eeNonceBytes = 12;
const int kE2eeTagBytes = 16;
const int kE2eeClientNonceBytes = 16;
const int kE2eeHostNonceBytes = 16;
const int kE2eeSessionIdBytes = 32;
const int kE2eeDirByteC2h = 0x01;
const int kE2eeDirByteH2c = 0x02;
const int kE2eeBinaryFrameVersion = 0x02;
const int kE2eeBinaryKindPtyData = 0x10;
const int kE2eeBinaryKindPtyCtrl = 0x11;
const int kE2eeReplayWindowSize = 64;
const int kE2eeMaxMediaChunkBytes = 65536;
const int kE2eeMaxMediaTotalBytes = 8388608;
const int kE2eeSoftMaxSeq = 0xFFFFFFFF;
const Duration kE2eeMaxSessionAge = Duration(hours: 24);

const String kE2eeIdentityStoreKey = 'gonow_e2ee_v2_device_identity';
const String kE2eeDeviceIdStoreKey = 'gonow_e2ee_v2_device_id';
const String kE2eePinnedHostsStoreKey = 'gonow_e2ee_v2_pinned_hosts';
const String kE2eeSeenSessionsStoreKey = 'gonow_e2ee_v2_seen_sessions';

bool _nativeCryptoChecked = false;
bool _nativeCryptoEnabled = false;

bool _isNativeCryptoRuntimePlatform() {
  if (kIsWeb) return false;
  try {
    if (Platform.environment.containsKey('FLUTTER_TEST')) return false;
    return Platform.isIOS || Platform.isMacOS || Platform.isAndroid;
  } catch (_) {
    return false;
  }
}

/// Enables native platform cryptography (`cryptography_flutter`: Apple CryptoKit
/// on iOS/macOS, platform APIs on Android) once the plugin is registered,
/// falling back cleanly to pure-Dart `cryptography` in headless tests or
/// unsupported hosts.
bool ensureNativeCryptographyInitialized({
  bool Function()? isSupportedPlatform,
  void Function()? enableNative,
}) {
  final isDefaultCall = isSupportedPlatform == null && enableNative == null;
  if (isDefaultCall && _nativeCryptoChecked) {
    return _nativeCryptoEnabled;
  }
  final supported = (isSupportedPlatform ?? _isNativeCryptoRuntimePlatform)();
  var enabled = false;
  if (supported) {
    try {
      if (enableNative != null) {
        enableNative();
        enabled = true;
      } else if (FlutterCryptography.isPluginPresent) {
        if (Cryptography.instance is! FlutterCryptography) {
          Cryptography.instance = FlutterCryptography.defaultInstance;
        }
        enabled = Cryptography.instance is FlutterCryptography;
      }
    } on MissingPluginException {
      enabled = false;
    } on UnsupportedError {
      enabled = false;
    } on PlatformException {
      enabled = false;
    }
  }
  if (isDefaultCall) {
    if (enabled || !supported) {
      _nativeCryptoChecked = true;
    }
    _nativeCryptoEnabled = enabled;
  }
  return enabled;
}

@visibleForTesting
bool get isNativeCryptographyEnabled => _nativeCryptoEnabled;

@visibleForTesting
void resetNativeCryptographyForTest() {
  _nativeCryptoChecked = false;
  _nativeCryptoEnabled = false;
}

X25519 get _x25519 {
  ensureNativeCryptographyInitialized();
  return X25519();
}

Sha256 get _sha256 {
  ensureNativeCryptographyInitialized();
  return Sha256();
}

Hmac get _hmacSha256 {
  ensureNativeCryptographyInitialized();
  return Hmac.sha256();
}

Hkdf get _hkdfSha256 {
  ensureNativeCryptographyInitialized();
  return Hkdf(hmac: Hmac.sha256(), outputLength: kE2eeKeyBytes);
}

AesGcm get _aesGcm256 {
  ensureNativeCryptographyInitialized();
  return AesGcm.with256bits();
}
final BigInt _u64Mask = (BigInt.one << kE2eeReplayWindowSize) - BigInt.one;
final Uint8List _confirmHostLabel = Uint8List.fromList(utf8.encode('confirm-host'));
final Uint8List _confirmClientLabel = Uint8List.fromList(utf8.encode('confirm-client'));

/// Typed protocol and cryptographic error for `gild-e2ee-v2`.
class E2eeV2Exception implements Exception {
  const E2eeV2Exception(this.code, this.message, {this.statusCode});

  final String code;
  final String message;
  final int? statusCode;

  bool get isFatalPolicy =>
      code == 'e2ee_required' ||
      code == 'upgrade_required' ||
      code == 'device_revoked' ||
      code == 'host_key_mismatch' ||
      code == 'session_id_reused';

  @override
  String toString() =>
      'E2eeV2Exception($code${statusCode != null ? ' HTTP $statusCode' : ''}): $message';
}

enum E2eeDirection {
  c2h('c2h', kE2eeDirByteC2h),
  h2c('h2c', kE2eeDirByteH2c);

  const E2eeDirection(this.wireName, this.dirByte);

  final String wireName;
  final int dirByte;

  static E2eeDirection fromWire(String raw) {
    return switch (raw) {
      'c2h' => E2eeDirection.c2h,
      'h2c' => E2eeDirection.h2c,
      _ => throw E2eeV2Exception('invalid_frame', 'Invalid direction: $raw'),
    };
  }

  static E2eeDirection fromByte(int byte) {
    return switch (byte) {
      kE2eeDirByteC2h => E2eeDirection.c2h,
      kE2eeDirByteH2c => E2eeDirection.h2c,
      _ => throw E2eeV2Exception('invalid_frame', 'Invalid direction byte: $byte'),
    };
  }
}

enum E2eeFrameKind {
  rpcReq('rpc_req'),
  rpcRes('rpc_res'),
  sseEvent('sse_event'),
  ptyData('pty_data'),
  ptyCtrl('pty_ctrl'),
  mediaChunk('media_chunk');

  const E2eeFrameKind(this.wireName);

  final String wireName;

  bool allowsDirection(E2eeDirection dir) {
    return switch (this) {
      E2eeFrameKind.rpcReq => dir == E2eeDirection.c2h,
      E2eeFrameKind.rpcRes || E2eeFrameKind.sseEvent => dir == E2eeDirection.h2c,
      E2eeFrameKind.ptyData || E2eeFrameKind.ptyCtrl || E2eeFrameKind.mediaChunk => true,
    };
  }

  static E2eeFrameKind fromWire(String raw) {
    return switch (raw) {
      'rpc_req' => E2eeFrameKind.rpcReq,
      'rpc_res' => E2eeFrameKind.rpcRes,
      'sse_event' => E2eeFrameKind.sseEvent,
      'pty_data' => E2eeFrameKind.ptyData,
      'pty_ctrl' => E2eeFrameKind.ptyCtrl,
      'media_chunk' => E2eeFrameKind.mediaChunk,
      _ => throw E2eeV2Exception('invalid_frame', 'Invalid frame kind: $raw'),
    };
  }
}

String b64UrlEncodeNoPad(List<int> bytes) =>
    base64Url.encode(bytes).replaceAll('=', '');

Uint8List b64UrlDecodeNoPad(String raw, {String field = 'value'}) {
  final trimmed = raw.trim();
  if (trimmed.isEmpty || trimmed.contains('=') || trimmed.contains('+') || trimmed.contains('/')) {
    if (trimmed.isEmpty && field == 'ct') return Uint8List(0);
    throw E2eeV2Exception('invalid_frame', 'Invalid unpadded base64url $field');
  }
  final mod = trimmed.length % 4;
  if (mod == 1) {
    throw E2eeV2Exception('invalid_frame', 'Invalid base64url length for $field');
  }
  final padded = mod == 0 ? trimmed : trimmed.padRight(trimmed.length + (4 - mod), '=');
  try {
    return Uint8List.fromList(base64Url.decode(padded));
  } on FormatException {
    throw E2eeV2Exception('invalid_frame', 'Malformed base64url $field');
  }
}

Uint8List _decodeFixedB64Url(String raw, int expectedLen, String field) {
  final bytes = b64UrlDecodeNoPad(raw, field: field);
  if (bytes.length != expectedLen) {
    throw E2eeV2Exception(
      expectedLen == kE2eeKeyBytes ? 'invalid_key_length' : 'invalid_frame',
      'Invalid $field length: ${bytes.length} (expected $expectedLen)',
    );
  }
  return bytes;
}

String bytesToHex(List<int> bytes) {
  final buf = StringBuffer();
  for (final b in bytes) {
    buf.write((b & 0xFF).toRadixString(16).padLeft(2, '0'));
  }
  return buf.toString();
}

Uint8List hexToBytes(String hex) {
  final clean = hex.trim();
  if (clean.length.isOdd) {
    throw const E2eeV2Exception('invalid_frame', 'Odd hex string length');
  }
  final out = Uint8List(clean.length ~/ 2);
  for (var i = 0; i < out.length; i++) {
    out[i] = int.parse(clean.substring(i * 2, i * 2 + 2), radix: 16);
  }
  return out;
}

bool constantTimeEquals(List<int> a, List<int> b) {
  if (a.length != b.length) return false;
  var diff = 0;
  for (var i = 0; i < a.length; i++) {
    diff |= a[i] ^ b[i];
  }
  return diff == 0;
}

bool isAllZeroBytes(List<int> bytes) {
  var acc = 0;
  for (final b in bytes) {
    acc |= b;
  }
  return acc == 0;
}

void zeroizeBytes(Uint8List buf) {
  buf.fillRange(0, buf.length, 0);
}

Uint8List generateRandomBytes(int length) {
  final rng = Random.secure();
  final out = Uint8List(length);
  for (var i = 0; i < length; i++) {
    out[i] = rng.nextInt(256);
  }
  return out;
}

void _writeUint32Be(BytesBuilder builder, int value) {
  final bd = ByteData(4)..setUint32(0, value, Endian.big);
  builder.add(bd.buffer.asUint8List());
}

void _writeUint64Be(BytesBuilder builder, int value) {
  if (value < 0) {
    throw const E2eeV2Exception('invalid_seq', 'Sequence number cannot be negative');
  }
  final hi = value ~/ 0x100000000;
  final lo = value.remainder(0x100000000);
  final bd = ByteData(8)
    ..setUint32(0, hi, Endian.big)
    ..setUint32(4, lo, Endian.big);
  builder.add(bd.buffer.asUint8List());
}

void _pushLp(BytesBuilder builder, List<int> bytes) {
  _writeUint32Be(builder, bytes.length);
  builder.add(bytes);
}

/// Formats uppercase `XXXX-XXXX-XXXX` safety code from `SHA-256(rawPub)[0..6]`.
Future<String> computeSafetyCode(List<int> rawPub) async {
  if (rawPub.length != kE2eeKeyBytes) {
    throw const E2eeV2Exception('invalid_key_length', 'Expected 32-byte X25519 public key');
  }
  final digest = await _sha256.hash(rawPub);
  final hex = bytesToHex(digest.bytes.sublist(0, 6)).toUpperCase();
  return '${hex.substring(0, 4)}-${hex.substring(4, 8)}-${hex.substring(8, 12)}';
}

Future<String> computeSafetyCodeB64Url(String pubB64Url) async =>
    computeSafetyCode(_decodeFixedB64Url(pubB64Url, kE2eeKeyBytes, 'pub'));

/// Persistent X25519 identity keypair backed by OS Keychain/Keystore via [SecureStoreChannel].
class E2eeIdentityKeypair {
  E2eeIdentityKeypair._(this._priv, this._pub, this._keyPair);

  final Uint8List _priv;
  final Uint8List _pub;
  final SimpleKeyPair _keyPair;
  bool _disposed = false;

  Uint8List get publicBytes => Uint8List.fromList(_pub);
  String get publicB64Url => b64UrlEncodeNoPad(_pub);

  Uint8List _requirePriv() {
    if (_disposed) {
      throw const E2eeV2Exception('storage_error', 'Identity keypair has been disposed');
    }
    return _priv;
  }

  Future<String> safetyCode() => computeSafetyCode(_pub);

  static Future<E2eeIdentityKeypair> generate() async {
    final seed = generateRandomBytes(kE2eeKeyBytes);
    try {
      return await fromPrivateBytes(seed);
    } finally {
      zeroizeBytes(seed);
    }
  }

  static Future<E2eeIdentityKeypair> fromPrivateBytes(List<int> privBytes) async {
    if (privBytes.length != kE2eeKeyBytes) {
      throw const E2eeV2Exception('invalid_key_length', 'Expected 32-byte X25519 private key');
    }
    final privCopy = Uint8List.fromList(privBytes);
    final kp = await _x25519.newKeyPairFromSeed(privCopy);
    final pub = Uint8List.fromList((await kp.extractPublicKey()).bytes);
    if (pub.length != kE2eeKeyBytes || isAllZeroBytes(pub)) {
      zeroizeBytes(privCopy);
      throw const E2eeV2Exception('low_order_point', 'Derived X25519 public key is invalid');
    }
    return E2eeIdentityKeypair._(privCopy, pub, kp);
  }

  static Future<E2eeIdentityKeypair> loadOrCreate(
    SecureStoreChannel store, {
    String storageKey = kE2eeIdentityStoreKey,
  }) async {
    final raw = await store.read(storageKey);
    if (raw != null && raw.trim().isNotEmpty) {
      final decoded = jsonDecode(raw);
      if (decoded is! Map) {
        throw const E2eeV2Exception('storage_error', 'Malformed persisted E2EE identity');
      }
      final suite = '${decoded['suite'] ?? ''}';
      if (suite != kGildE2eeV2Suite) {
        throw E2eeV2Exception('invalid_frame', 'Unsupported identity suite: $suite');
      }
      final priv = _decodeFixedB64Url('${decoded['priv'] ?? ''}', kE2eeKeyBytes, 'priv');
      final expectedPub = _decodeFixedB64Url('${decoded['pub'] ?? ''}', kE2eeKeyBytes, 'pub');
      try {
        final kp = await fromPrivateBytes(priv);
        if (!constantTimeEquals(kp._pub, expectedPub)) {
          kp.dispose();
          throw const E2eeV2Exception('auth_failed', 'Persisted identity public key mismatch');
        }
        return kp;
      } finally {
        zeroizeBytes(priv);
      }
    }
    final fresh = await generate();
    await fresh.saveToStore(store, storageKey: storageKey);
    return fresh;
  }

  Future<bool> saveToStore(
    SecureStoreChannel store, {
    String storageKey = kE2eeIdentityStoreKey,
  }) async {
    final payload = jsonEncode(<String, String>{
      'suite': kGildE2eeV2Suite,
      'priv': b64UrlEncodeNoPad(_requirePriv()),
      'pub': publicB64Url,
    });
    return store.write(storageKey, payload);
  }

  Future<Uint8List> diffieHellman(List<int> peerPubBytes) async {
    _requirePriv();
    if (peerPubBytes.length != kE2eeKeyBytes) {
      throw const E2eeV2Exception('invalid_key_length', 'Expected 32-byte peer X25519 public key');
    }
    if (isAllZeroBytes(peerPubBytes)) {
      throw const E2eeV2Exception('low_order_point', 'Low-order X25519 public key rejected');
    }
    try {
      final secret = await _x25519.sharedSecretKey(
        keyPair: _keyPair,
        remotePublicKey: SimplePublicKey(peerPubBytes, type: KeyPairType.x25519),
      );
      final bytes = Uint8List.fromList(await secret.extractBytes());
      if (bytes.length != kE2eeKeyBytes || isAllZeroBytes(bytes)) {
        zeroizeBytes(bytes);
        throw const E2eeV2Exception('low_order_point', 'Low-order X25519 shared secret rejected');
      }
      return bytes;
    } on E2eeV2Exception {
      rethrow;
    } catch (err) {
      throw E2eeV2Exception('low_order_point', 'X25519 agreement failed: $err');
    }
  }

  void dispose() {
    if (_disposed) return;
    _disposed = true;
    zeroizeBytes(_priv);
  }
}

/// Bounded store rejecting any reused `sessionId` across reconnects and restarts.
class SeenSessionIdStore {
  SeenSessionIdStore({this.maxEntries = 256, Iterable<String>? initial})
      : _seen = <String>{...?initial};

  final int maxEntries;
  final Set<String> _seen;
  bool _loaded = false;

  bool contains(String sessionIdB64Url) => _seen.contains(sessionIdB64Url);

  Future<void> ensureLoaded(
    SecureStoreChannel store, {
    String storageKey = kE2eeSeenSessionsStoreKey,
  }) async {
    if (_loaded) return;
    final String? raw;
    try {
      raw = await store.read(storageKey);
    } on E2eeV2Exception {
      rethrow;
    } catch (err) {
      throw E2eeV2Exception('storage_error', 'Failed to read seen session IDs: $err');
    }
    if (raw == null || raw.trim().isEmpty) {
      _loaded = true;
      return;
    }
    final Object? decoded;
    try {
      decoded = jsonDecode(raw);
    } on FormatException catch (err) {
      throw E2eeV2Exception('storage_error', 'Corrupt seen session IDs JSON: $err');
    }
    if (decoded is! List) {
      throw const E2eeV2Exception(
        'storage_error',
        'Invalid seen session IDs schema: expected JSON array',
      );
    }
    final loaded = <String>[];
    for (final item in decoded) {
      if (item is! String || item.isEmpty) {
        throw const E2eeV2Exception(
          'storage_error',
          'Invalid seen session ID entry: expected non-empty string',
        );
      }
      loaded.add(item);
    }
    for (final sid in loaded) {
      _insert(sid);
    }
    _loaded = true;
  }

  void claim(String sessionIdB64Url) {
    if (sessionIdB64Url.isEmpty) {
      throw const E2eeV2Exception('invalid_frame', 'Empty sessionId');
    }
    if (_seen.contains(sessionIdB64Url)) {
      throw const E2eeV2Exception('session_id_reused', 'Session ID was already used');
    }
    _insert(sessionIdB64Url);
  }

  Future<void> persist(
    SecureStoreChannel store, {
    String storageKey = kE2eeSeenSessionsStoreKey,
  }) async {
    final serialized = jsonEncode(_seen.toList(growable: false));
    await store.write(storageKey, serialized);
  }

  void _insert(String sid) {
    _seen.add(sid);
    while (_seen.length > maxEntries) {
      _seen.remove(_seen.first);
    }
  }
}

/// Stores pinned `hostIdPub` keys per `hostCoreId` in OS secure storage.
class PinnedHostStore {
  PinnedHostStore({Map<String, String>? initial})
      : _pins = Map<String, String>.from(initial ?? const {});

  final Map<String, String> _pins;
  bool _loaded = false;

  String? getPin(String hostCoreId) => _pins[hostCoreId];

  Future<void> ensureLoaded(
    SecureStoreChannel store, {
    String storageKey = kE2eePinnedHostsStoreKey,
  }) async {
    if (_loaded) return;
    final String? raw;
    try {
      raw = await store.read(storageKey);
    } on E2eeV2Exception {
      rethrow;
    } catch (err) {
      throw E2eeV2Exception('storage_error', 'Failed to read pinned host keys: $err');
    }
    if (raw == null || raw.trim().isEmpty) {
      _loaded = true;
      return;
    }
    final Object? decoded;
    try {
      decoded = jsonDecode(raw);
    } on FormatException catch (err) {
      throw E2eeV2Exception('storage_error', 'Corrupt pinned host keys JSON: $err');
    }
    if (decoded is! Map) {
      throw const E2eeV2Exception(
        'storage_error',
        'Invalid pinned host keys schema: expected JSON object',
      );
    }
    final loaded = <String, String>{};
    for (final entry in decoded.entries) {
      final k = entry.key;
      final v = entry.value;
      if (k is! String || v is! String || k.isEmpty || v.isEmpty) {
        throw const E2eeV2Exception(
          'storage_error',
          'Invalid pinned host entry: expected non-empty string key and public key',
        );
      }
      try {
        _decodeFixedB64Url(v, kE2eeKeyBytes, 'pinnedHostIdPub');
      } on E2eeV2Exception catch (err) {
        throw E2eeV2Exception(
          'storage_error',
          'Invalid pinned host public key for $k: ${err.message}',
        );
      }
      loaded[k] = v;
    }
    _pins.addAll(loaded);
    _loaded = true;
  }

  void verifyOrPin(String hostCoreId, String hostIdPubB64Url) {
    final pubBytes = _decodeFixedB64Url(hostIdPubB64Url, kE2eeKeyBytes, 'hostIdPub');
    final existing = _pins[hostCoreId];
    if (existing != null && existing.isNotEmpty) {
      final existingBytes = _decodeFixedB64Url(existing, kE2eeKeyBytes, 'pinnedHostIdPub');
      if (!constantTimeEquals(existingBytes, pubBytes)) {
        throw const E2eeV2Exception(
          'host_key_mismatch',
          'Host identity key changed; refusing E2EE session',
        );
      }
      return;
    }
    _pins[hostCoreId] = hostIdPubB64Url;
  }

  Future<void> persist(
    SecureStoreChannel store, {
    String storageKey = kE2eePinnedHostsStoreKey,
  }) async {
    await store.write(storageKey, jsonEncode(_pins));
  }
}

class E2eeHandshakeParams {
  const E2eeHandshakeParams({
    required this.hostCoreId,
    required this.deviceId,
    required this.hostIdPub,
    required this.clientIdPub,
    required this.hostEphPub,
    required this.clientEphPub,
    required this.clientNonce,
    required this.hostNonce,
  });

  final String hostCoreId;
  final String deviceId;
  final Uint8List hostIdPub;
  final Uint8List clientIdPub;
  final Uint8List hostEphPub;
  final Uint8List clientEphPub;
  final Uint8List clientNonce;
  final Uint8List hostNonce;
}

class E2eeSessionKeys {
  E2eeSessionKeys({
    required this.sessionId,
    required this.c2hKey,
    required this.h2cKey,
    required this.confirmHost,
    required this.confirmClient,
  });

  final Uint8List sessionId;
  final Uint8List c2hKey;
  final Uint8List h2cKey;
  final Uint8List confirmHost;
  final Uint8List confirmClient;

  String get sessionIdB64Url => b64UrlEncodeNoPad(sessionId);

  void dispose() {
    zeroizeBytes(c2hKey);
    zeroizeBytes(h2cKey);
    zeroizeBytes(confirmHost);
    zeroizeBytes(confirmClient);
  }
}

Future<Uint8List> buildHkdfSalt({
  required List<int> sessionId,
  required String hostCoreId,
  required String deviceId,
  required List<int> clientIdPub,
  required List<int> hostIdPub,
  required List<int> clientEphPub,
  required List<int> hostEphPub,
}) async {
  final builder = BytesBuilder(copy: false)
    ..add(sessionId);
  _pushLp(builder, utf8.encode(hostCoreId));
  _pushLp(builder, utf8.encode(deviceId));
  builder
    ..add(clientIdPub)
    ..add(hostIdPub)
    ..add(clientEphPub)
    ..add(hostEphPub);
  final digest = await _sha256.hash(builder.toBytes());
  return Uint8List.fromList(digest.bytes);
}

Uint8List buildHkdfInfo({
  required E2eeDirection dir,
  required String hostCoreId,
  required String deviceId,
  required List<int> sessionId,
}) {
  final prefix = utf8.encode('$kGildE2eeV2Suite|${dir.wireName}|$hostCoreId|$deviceId|');
  final builder = BytesBuilder(copy: false)
    ..add(prefix)
    ..add(sessionId);
  return builder.toBytes();
}

Future<Uint8List> _computeConfirmMac(
  List<int> key,
  List<int> label,
  List<int> sessionId,
) async {
  final input = BytesBuilder(copy: false)
    ..add(label)
    ..add(sessionId);
  final mac = await _hmacSha256.calculateMac(
    input.toBytes(),
    secretKey: SecretKey(key),
  );
  return Uint8List.fromList(mac.bytes);
}

Future<E2eeSessionKeys> _finalizeSessionKeys(
  Uint8List dh1,
  Uint8List dh2,
  Uint8List dh3,
  E2eeHandshakeParams params,
) async {
  if (params.clientNonce.length != kE2eeClientNonceBytes ||
      params.hostNonce.length != kE2eeHostNonceBytes) {
    throw const E2eeV2Exception('invalid_frame', 'Handshake nonces must be 16 bytes each');
  }
  final ikm = Uint8List(kE2eeKeyBytes * 3)
    ..setRange(0, 32, dh1)
    ..setRange(32, 64, dh2)
    ..setRange(64, 96, dh3);
  final sessionId = Uint8List(kE2eeSessionIdBytes)
    ..setRange(0, 16, params.clientNonce)
    ..setRange(16, 32, params.hostNonce);
  try {
    final salt = await buildHkdfSalt(
      sessionId: sessionId,
      hostCoreId: params.hostCoreId,
      deviceId: params.deviceId,
      clientIdPub: params.clientIdPub,
      hostIdPub: params.hostIdPub,
      clientEphPub: params.clientEphPub,
      hostEphPub: params.hostEphPub,
    );
    final infoC2h = buildHkdfInfo(
      dir: E2eeDirection.c2h,
      hostCoreId: params.hostCoreId,
      deviceId: params.deviceId,
      sessionId: sessionId,
    );
    final infoH2c = buildHkdfInfo(
      dir: E2eeDirection.h2c,
      hostCoreId: params.hostCoreId,
      deviceId: params.deviceId,
      sessionId: sessionId,
    );
    final ikmKey = SecretKey(ikm);
    final c2hKey = Uint8List.fromList(
      await (await _hkdfSha256.deriveKey(secretKey: ikmKey, nonce: salt, info: infoC2h)).extractBytes(),
    );
    final h2cKey = Uint8List.fromList(
      await (await _hkdfSha256.deriveKey(secretKey: ikmKey, nonce: salt, info: infoH2c)).extractBytes(),
    );
    final confirmHost = await _computeConfirmMac(h2cKey, _confirmHostLabel, sessionId);
    final confirmClient = await _computeConfirmMac(c2hKey, _confirmClientLabel, sessionId);
    return E2eeSessionKeys(
      sessionId: sessionId,
      c2hKey: c2hKey,
      h2cKey: h2cKey,
      confirmHost: confirmHost,
      confirmClient: confirmClient,
    );
  } finally {
    zeroizeBytes(ikm);
  }
}

/// Derives `gild-e2ee-v2` session keys on the client side using 3-DH + HKDF-SHA256.
Future<E2eeSessionKeys> deriveSessionKeysClient({
  required E2eeIdentityKeypair clientIdentity,
  required E2eeIdentityKeypair clientEphemeral,
  required E2eeHandshakeParams params,
}) async {
  if (!constantTimeEquals(clientIdentity._pub, params.clientIdPub) ||
      !constantTimeEquals(clientEphemeral._pub, params.clientEphPub)) {
    throw const E2eeV2Exception('auth_failed', 'Client keypair does not match handshake params');
  }
  final dh1 = await clientIdentity.diffieHellman(params.hostEphPub);
  final dh2 = await clientEphemeral.diffieHellman(params.hostIdPub);
  final dh3 = await clientEphemeral.diffieHellman(params.hostEphPub);
  try {
    return await _finalizeSessionKeys(dh1, dh2, dh3, params);
  } finally {
    zeroizeBytes(dh1);
    zeroizeBytes(dh2);
    zeroizeBytes(dh3);
  }
}

/// Derives `gild-e2ee-v2` session keys on the host side (used by parity tests).
Future<E2eeSessionKeys> deriveSessionKeysHost({
  required E2eeIdentityKeypair hostIdentity,
  required E2eeIdentityKeypair hostEphemeral,
  required E2eeHandshakeParams params,
}) async {
  if (!constantTimeEquals(hostIdentity._pub, params.hostIdPub) ||
      !constantTimeEquals(hostEphemeral._pub, params.hostEphPub)) {
    throw const E2eeV2Exception('auth_failed', 'Host keypair does not match handshake params');
  }
  final dh1 = await hostEphemeral.diffieHellman(params.clientIdPub);
  final dh2 = await hostIdentity.diffieHellman(params.clientEphPub);
  final dh3 = await hostEphemeral.diffieHellman(params.clientEphPub);
  try {
    return await _finalizeSessionKeys(dh1, dh2, dh3, params);
  } finally {
    zeroizeBytes(dh1);
    zeroizeBytes(dh2);
    zeroizeBytes(dh3);
  }
}

void verifyConfirmHost(E2eeSessionKeys keys, List<int> receivedMac) {
  if (!constantTimeEquals(keys.confirmHost, receivedMac)) {
    throw const E2eeV2Exception('auth_failed', 'Invalid confirmHost MAC');
  }
}

void verifyConfirmClient(E2eeSessionKeys keys, List<int> receivedMac) {
  if (!constantTimeEquals(keys.confirmClient, receivedMac)) {
    throw const E2eeV2Exception('auth_failed', 'Invalid confirmClient MAC');
  }
}

/// Deterministic 96-bit directional nonce: `dirByte || 0x000000 || u64_be(seq)`.
Uint8List buildV2Nonce(E2eeDirection dir, int seq) {
  if (seq <= 0) {
    throw const E2eeV2Exception('invalid_seq', 'Sequence number must be >= 1');
  }
  final builder = BytesBuilder(copy: false)
    ..addByte(dir.dirByte)
    ..add(const [0, 0, 0]);
  _writeUint64Be(builder, seq);
  return builder.toBytes();
}

Uint8List buildBaseAad({
  required List<int> sessionId,
  required String hostCoreId,
  required String deviceId,
  required E2eeDirection dir,
  required int seq,
  required E2eeFrameKind kind,
  required String streamId,
}) {
  if (sessionId.length != kE2eeSessionIdBytes) {
    throw const E2eeV2Exception('invalid_frame', 'sessionId must be 32 bytes');
  }
  if (seq <= 0) {
    throw const E2eeV2Exception('invalid_seq', 'Sequence number must be >= 1');
  }
  final builder = BytesBuilder(copy: false);
  _pushLp(builder, utf8.encode(kGildE2eeV2Suite));
  builder.add(sessionId);
  _pushLp(builder, utf8.encode(hostCoreId));
  _pushLp(builder, utf8.encode(deviceId));
  builder.addByte(dir.dirByte);
  _writeUint64Be(builder, seq);
  _pushLp(builder, utf8.encode(kind.wireName));
  _pushLp(builder, utf8.encode(streamId));
  return builder.toBytes();
}

Uint8List buildMediaAad({
  required List<int> sessionId,
  required String hostCoreId,
  required String deviceId,
  required E2eeDirection dir,
  required int seq,
  required String streamId,
  required int chunkIndex,
  required int totalChunks,
  required bool isFinal,
}) {
  final builder = BytesBuilder(copy: false)
    ..add(
      buildBaseAad(
        sessionId: sessionId,
        hostCoreId: hostCoreId,
        deviceId: deviceId,
        dir: dir,
        seq: seq,
        kind: E2eeFrameKind.mediaChunk,
        streamId: streamId,
      ),
    );
  _writeUint32Be(builder, chunkIndex);
  _writeUint32Be(builder, totalChunks);
  builder.addByte(isFinal ? 1 : 0);
  return builder.toBytes();
}

/// 64-entry anti-replay sliding window updated strictly after AEAD tag passes.
class ReplayWindow {
  int _maxSeq = 0;
  BigInt _windowBits = BigInt.zero;

  int get maxSeq => _maxSeq;

  void check(int seq) {
    if (seq <= 0) {
      throw const E2eeV2Exception('invalid_seq', 'Sequence number must be >= 1');
    }
    if (seq <= _maxSeq) {
      final diff = _maxSeq - seq;
      if (diff >= kE2eeReplayWindowSize) {
        throw const E2eeV2Exception('seq_out_of_window', 'Sequence number outside 64-entry window');
      }
      if (((_windowBits >> diff) & BigInt.one) == BigInt.one) {
        throw const E2eeV2Exception('seq_replayed', 'Sequence number already accepted');
      }
    }
  }

  void record(int seq) {
    if (seq <= 0) return;
    if (seq > _maxSeq) {
      final delta = seq - _maxSeq;
      _windowBits = delta >= kE2eeReplayWindowSize
          ? BigInt.one
          : (((_windowBits << delta) | BigInt.one) & _u64Mask);
      _maxSeq = seq;
    } else {
      final diff = _maxSeq - seq;
      if (diff < kE2eeReplayWindowSize) {
        _windowBits |= BigInt.one << diff;
      }
    }
  }
}

/// JSON wire envelope for `gild-e2ee-v2`.
class E2eeEnvelope {
  const E2eeEnvelope({
    required this.v,
    required this.sid,
    required this.dir,
    required this.seq,
    required this.kind,
    required this.streamId,
    required this.ct,
    required this.tag,
    this.chunkIndex,
    this.totalChunks,
    this.isFinal,
  });

  final String v;
  final String sid;
  final E2eeDirection dir;
  final int seq;
  final E2eeFrameKind kind;
  final String streamId;
  final String ct;
  final String tag;
  final int? chunkIndex;
  final int? totalChunks;
  final bool? isFinal;

  Map<String, dynamic> toJson() => <String, dynamic>{
        'v': v,
        'sid': sid,
        'dir': dir.wireName,
        'seq': seq,
        'kind': kind.wireName,
        'streamId': streamId,
        'ct': ct,
        'tag': tag,
        if (chunkIndex != null) 'chunkIndex': chunkIndex,
        if (totalChunks != null) 'totalChunks': totalChunks,
        if (isFinal != null) 'isFinal': isFinal,
      };

  static E2eeEnvelope fromJson(Map<String, dynamic> json) {
    if (json['e2ee'] == 'v1' || json['v'] == 'v1') {
      throw const E2eeV2Exception('upgrade_required', 'gild-e2ee-v2 required', statusCode: 426);
    }
    final v = json['v'];
    if (v != kGildE2eeV2Suite) {
      throw E2eeV2Exception('invalid_frame', 'Unsupported E2EE suite: $v');
    }
    final seqRaw = json['seq'];
    if (seqRaw is! int || seqRaw <= 0) {
      throw const E2eeV2Exception('invalid_seq', 'Envelope seq must be a positive integer');
    }
    final sid = json['sid'];
    final streamId = json['streamId'];
    final ct = json['ct'];
    final tag = json['tag'];
    if (sid is! String || streamId is! String || ct is! String || tag is! String) {
      throw const E2eeV2Exception('invalid_frame', 'Envelope missing required string fields');
    }
    final dirRaw = json['dir'];
    final kindRaw = json['kind'];
    if (dirRaw is! String || kindRaw is! String) {
      throw const E2eeV2Exception('invalid_frame', 'Envelope missing dir or kind');
    }
    final kind = E2eeFrameKind.fromWire(kindRaw);
    int? chunkIndex;
    int? totalChunks;
    bool? isFinal;
    if (kind == E2eeFrameKind.mediaChunk) {
      final ci = json['chunkIndex'];
      final tc = json['totalChunks'];
      final fin = json['isFinal'];
      if (ci is! int || tc is! int || fin is! bool || ci < 0 || tc < 0) {
        throw const E2eeV2Exception('invalid_media_chunk', 'Missing or invalid media chunk metadata');
      }
      chunkIndex = ci;
      totalChunks = tc;
      isFinal = fin;
    }
    return E2eeEnvelope(
      v: kGildE2eeV2Suite,
      sid: sid,
      dir: E2eeDirection.fromWire(dirRaw),
      seq: seqRaw,
      kind: kind,
      streamId: streamId,
      ct: ct,
      tag: tag,
      chunkIndex: chunkIndex,
      totalChunks: totalChunks,
      isFinal: isFinal,
    );
  }
}

/// Encodes a `pty_data` or `pty_ctrl` [E2eeEnvelope] into a compact `0x02` binary frame.
Uint8List encodeCompactPtyFrame(E2eeEnvelope envelope) {
  if (envelope.v != kGildE2eeV2Suite) {
    throw E2eeV2Exception('invalid_frame', 'Unsupported suite: ${envelope.v}');
  }
  if (envelope.seq <= 0) {
    throw const E2eeV2Exception('invalid_seq', 'Sequence number must be >= 1');
  }
  if (envelope.chunkIndex != null || envelope.totalChunks != null || envelope.isFinal != null) {
    throw const E2eeV2Exception('invalid_frame', 'Compact PTY frame cannot carry media metadata');
  }
  final kindByte = switch (envelope.kind) {
    E2eeFrameKind.ptyData => kE2eeBinaryKindPtyData,
    E2eeFrameKind.ptyCtrl => kE2eeBinaryKindPtyCtrl,
    _ => throw const E2eeV2Exception(
        'invalid_frame',
        'Compact binary frame supports only pty_data and pty_ctrl',
      ),
  };
  final sid = _decodeFixedB64Url(envelope.sid, kE2eeSessionIdBytes, 'sid');
  final tag = _decodeFixedB64Url(envelope.tag, kE2eeTagBytes, 'tag');
  final ct = b64UrlDecodeNoPad(envelope.ct, field: 'ct');
  final streamBytes = utf8.encode(envelope.streamId);
  if (streamBytes.length > 0xFFFF) {
    throw const E2eeV2Exception('invalid_frame', 'streamId exceeds u16 length');
  }
  if (ct.length > 0xFFFFFFFF) {
    throw const E2eeV2Exception('invalid_frame', 'ciphertext exceeds u32 length');
  }
  final builder = BytesBuilder(copy: false)
    ..addByte(kE2eeBinaryFrameVersion)
    ..addByte(envelope.dir.dirByte)
    ..addByte(kindByte);
  _writeUint64Be(builder, envelope.seq);
  builder.add(sid);
  final sl = ByteData(2)..setUint16(0, streamBytes.length, Endian.big);
  builder
    ..add(sl.buffer.asUint8List())
    ..add(streamBytes);
  _writeUint32Be(builder, ct.length);
  builder
    ..add(ct)
    ..add(tag);
  return builder.toBytes();
}

/// Decodes a compact `0x02` binary WebSocket frame back into an [E2eeEnvelope].
E2eeEnvelope decodeCompactPtyFrame(List<int> input) {
  const minHeaderLen = 1 + 1 + 1 + 8 + kE2eeSessionIdBytes + 2;
  if (input.length < minHeaderLen + 4 + kE2eeTagBytes) {
    throw const E2eeV2Exception('invalid_frame', 'Compact PTY frame truncated');
  }
  final bytes = input is Uint8List ? input : Uint8List.fromList(input);
  if (bytes[0] != kE2eeBinaryFrameVersion) {
    throw E2eeV2Exception('invalid_frame', 'Unsupported compact frame version: ${bytes[0]}');
  }
  final dir = E2eeDirection.fromByte(bytes[1]);
  final kind = switch (bytes[2]) {
    kE2eeBinaryKindPtyData => E2eeFrameKind.ptyData,
    kE2eeBinaryKindPtyCtrl => E2eeFrameKind.ptyCtrl,
    _ => throw E2eeV2Exception('invalid_frame', 'Invalid compact PTY kind byte: ${bytes[2]}'),
  };
  final bd = ByteData.sublistView(bytes);
  final seqHi = bd.getUint32(3, Endian.big);
  final seqLo = bd.getUint32(7, Endian.big);
  final seq = (seqHi * 0x100000000) + seqLo;
  if (seq <= 0) {
    throw const E2eeV2Exception('invalid_seq', 'Compact frame seq must be >= 1');
  }
  final sid = bytes.sublist(11, 43);
  final streamLen = bd.getUint16(43, Endian.big);
  final streamEnd = minHeaderLen + streamLen;
  final ctLenEnd = streamEnd + 4;
  if (bytes.length < ctLenEnd + kE2eeTagBytes) {
    throw const E2eeV2Exception('invalid_frame', 'Compact PTY frame truncated');
  }
  final String streamId;
  try {
    streamId = utf8.decode(bytes.sublist(minHeaderLen, streamEnd), allowMalformed: false);
  } on FormatException {
    throw const E2eeV2Exception('invalid_frame', 'streamId is not valid UTF-8');
  }
  final ctLen = bd.getUint32(streamEnd, Endian.big);
  final ctEnd = ctLenEnd + ctLen;
  final expectedTotal = ctEnd + kE2eeTagBytes;
  if (bytes.length != expectedTotal) {
    throw const E2eeV2Exception('invalid_frame', 'Compact PTY frame length mismatch');
  }
  return E2eeEnvelope(
    v: kGildE2eeV2Suite,
    sid: b64UrlEncodeNoPad(sid),
    dir: dir,
    seq: seq,
    kind: kind,
    streamId: streamId,
    ct: b64UrlEncodeNoPad(bytes.sublist(ctLenEnd, ctEnd)),
    tag: b64UrlEncodeNoPad(bytes.sublist(ctEnd, expectedTotal)),
  );
}

/// Stateful per-session AEAD cipher enforcing monotonic `seq` and 64-entry anti-replay.
class E2eeSessionCipher {
  E2eeSessionCipher({
    required this.hostCoreId,
    required this.deviceId,
    required this.keys,
    DateTime? createdAt,
  })  : createdAt = createdAt ?? DateTime.now(),
        _c2hSecretKey = SecretKey(keys.c2hKey),
        _h2cSecretKey = SecretKey(keys.h2cKey) {
    ensureNativeCryptographyInitialized();
    _aesGcm = _aesGcm256;
  }

  final String hostCoreId;
  final String deviceId;
  final E2eeSessionKeys keys;
  final DateTime createdAt;
  final SecretKey _c2hSecretKey;
  final SecretKey _h2cSecretKey;
  late final AesGcm _aesGcm;

  int _sentC2h = 0;
  int _sentH2c = 0;
  final ReplayWindow _recvC2h = ReplayWindow();
  final ReplayWindow _recvH2c = ReplayWindow();
  bool _disposed = false;

  String get sessionIdB64Url => keys.sessionIdB64Url;

  bool get needsRehandshake =>
      _disposed ||
      DateTime.now().difference(createdAt) >= kE2eeMaxSessionAge ||
      _sentC2h >= kE2eeSoftMaxSeq ||
      _sentH2c >= kE2eeSoftMaxSeq;

  SecretKey _keyFor(E2eeDirection dir) {
    if (_disposed) {
      throw const E2eeV2Exception('rehandshake_required', 'E2EE session cipher disposed');
    }
    return dir == E2eeDirection.c2h ? _c2hSecretKey : _h2cSecretKey;
  }

  ReplayWindow _windowFor(E2eeDirection dir) =>
      dir == E2eeDirection.c2h ? _recvC2h : _recvH2c;

  int _reserveSendSeq(E2eeDirection dir, int? explicitSeq) {
    if (needsRehandshake) {
      throw const E2eeV2Exception('rehandshake_required', 'Session age or seq limit reached');
    }
    final last = dir == E2eeDirection.c2h ? _sentC2h : _sentH2c;
    final seq = explicitSeq ?? (last + 1);
    if (seq <= 0 || seq <= last || seq > kE2eeSoftMaxSeq) {
      throw const E2eeV2Exception('invalid_seq', 'Send sequence must strictly increase');
    }
    // Reserve synchronously before any await so concurrent callers never reuse a GCM nonce.
    if (dir == E2eeDirection.c2h) {
      _sentC2h = seq;
    } else {
      _sentH2c = seq;
    }
    return seq;
  }

  void _validateHeader(E2eeDirection expectedDir, E2eeEnvelope envelope) {
    if (envelope.v != kGildE2eeV2Suite) {
      throw E2eeV2Exception('invalid_frame', 'Unsupported suite: ${envelope.v}');
    }
    final sidBytes = _decodeFixedB64Url(envelope.sid, kE2eeSessionIdBytes, 'sid');
    if (!constantTimeEquals(sidBytes, keys.sessionId)) {
      throw const E2eeV2Exception('auth_failed', 'Session ID mismatch');
    }
    _windowFor(expectedDir).check(envelope.seq);
    if (envelope.dir != expectedDir) {
      throw const E2eeV2Exception('auth_failed', 'Envelope direction mismatch');
    }
  }

  Future<E2eeEnvelope> sealEnvelope({
    required E2eeDirection dir,
    required E2eeFrameKind kind,
    required String streamId,
    required List<int> plaintext,
    int? seq,
  }) async {
    if (kind == E2eeFrameKind.mediaChunk) {
      throw const E2eeV2Exception(
        'invalid_media_chunk',
        'Use sealMediaChunks for media_chunk envelopes',
      );
    }
    if (!kind.allowsDirection(dir)) {
      throw E2eeV2Exception('invalid_frame', '${kind.wireName} not allowed for ${dir.wireName}');
    }
    final effSeq = _reserveSendSeq(dir, seq);
    final nonce = buildV2Nonce(dir, effSeq);
    final aad = buildBaseAad(
      sessionId: keys.sessionId,
      hostCoreId: hostCoreId,
      deviceId: deviceId,
      dir: dir,
      seq: effSeq,
      kind: kind,
      streamId: streamId,
    );
    final SecretBox box;
    try {
      box = await _aesGcm.encrypt(
        plaintext,
        secretKey: _keyFor(dir),
        nonce: nonce,
        aad: aad,
      );
    } on Object catch (err) {
      if (_disposed && (err is StateError || err is UnsupportedError)) {
        throw const E2eeV2Exception('rehandshake_required', 'E2EE session cipher disposed');
      }
      rethrow;
    }
    if (_disposed) {
      throw const E2eeV2Exception('rehandshake_required', 'E2EE session cipher disposed');
    }
    return E2eeEnvelope(
      v: kGildE2eeV2Suite,
      sid: sessionIdB64Url,
      dir: dir,
      seq: effSeq,
      kind: kind,
      streamId: streamId,
      ct: b64UrlEncodeNoPad(box.cipherText),
      tag: b64UrlEncodeNoPad(box.mac.bytes),
    );
  }

  Future<Uint8List> openEnvelope({
    required E2eeDirection expectedDir,
    required E2eeEnvelope envelope,
    E2eeFrameKind? expectedKind,
    bool Function()? isRevoked,
    List<int>? aadOverride,
  }) async {
    if (isRevoked != null && isRevoked()) {
      throw const E2eeV2Exception('device_revoked', 'Device has been revoked', statusCode: 403);
    }
    if (envelope.kind == E2eeFrameKind.mediaChunk && aadOverride == null) {
      return openMediaChunk(
        expectedDir: expectedDir,
        envelope: envelope,
        isRevoked: isRevoked,
      );
    }
    _validateHeader(expectedDir, envelope);
    final ct = b64UrlDecodeNoPad(envelope.ct, field: 'ct');
    final tag = _decodeFixedB64Url(envelope.tag, kE2eeTagBytes, 'tag');
    final nonce = buildV2Nonce(expectedDir, envelope.seq);
    final aad = aadOverride ??
        buildBaseAad(
          sessionId: keys.sessionId,
          hostCoreId: hostCoreId,
          deviceId: deviceId,
          dir: expectedDir,
          seq: envelope.seq,
          kind: envelope.kind,
          streamId: envelope.streamId,
        );
    final List<int> plaintext;
    try {
      plaintext = await _aesGcm.decrypt(
        SecretBox(ct, nonce: nonce, mac: Mac(tag)),
        secretKey: _keyFor(expectedDir),
        aad: aad,
      );
    } on SecretBoxAuthenticationError {
      throw const E2eeV2Exception('auth_failed', 'AEAD authentication failed');
    } on Object catch (err) {
      if (_disposed && (err is StateError || err is UnsupportedError)) {
        throw const E2eeV2Exception('rehandshake_required', 'E2EE session cipher disposed');
      }
      rethrow;
    }
    if (_disposed) {
      throw const E2eeV2Exception('rehandshake_required', 'E2EE session cipher disposed');
    }
    if (!envelope.kind.allowsDirection(expectedDir) ||
        (expectedKind != null && envelope.kind != expectedKind)) {
      throw const E2eeV2Exception('auth_failed', 'Unexpected frame kind');
    }
    _windowFor(expectedDir).record(envelope.seq);
    return Uint8List.fromList(plaintext);
  }

  Future<List<E2eeEnvelope>> sealMediaChunks({
    required E2eeDirection dir,
    required String streamId,
    required List<int> data,
    int? startSeq,
  }) async {
    if (data.length > kE2eeMaxMediaTotalBytes) {
      throw const E2eeV2Exception('media_limit_exceeded', 'Media exceeds 8 MiB limit');
    }
    final totalChunks = data.isEmpty
        ? 1
        : (data.length + kE2eeMaxMediaChunkBytes - 1) ~/ kE2eeMaxMediaChunkBytes;
    final last = dir == E2eeDirection.c2h ? _sentC2h : _sentH2c;
    final firstSeq = startSeq ?? (last + 1);
    final lastSeq = firstSeq + totalChunks - 1;
    if (needsRehandshake || firstSeq <= 0 || firstSeq <= last || lastSeq > kE2eeSoftMaxSeq) {
      throw const E2eeV2Exception('invalid_seq', 'Invalid media chunk sequence range');
    }
    if (dir == E2eeDirection.c2h) {
      _sentC2h = lastSeq;
    } else {
      _sentH2c = lastSeq;
    }

    final envelopes = <E2eeEnvelope>[];
    for (var i = 0; i < totalChunks; i++) {
      final start = i * kE2eeMaxMediaChunkBytes;
      final end = min(start + kE2eeMaxMediaChunkBytes, data.length);
      final slice = data.isEmpty ? const <int>[] : data.sublist(start, end);
      final seq = firstSeq + i;
      final isFinal = i == totalChunks - 1;
      final aad = buildMediaAad(
        sessionId: keys.sessionId,
        hostCoreId: hostCoreId,
        deviceId: deviceId,
        dir: dir,
        seq: seq,
        streamId: streamId,
        chunkIndex: i,
        totalChunks: totalChunks,
        isFinal: isFinal,
      );
      final SecretBox box;
      try {
        box = await _aesGcm.encrypt(
          slice,
          secretKey: _keyFor(dir),
          nonce: buildV2Nonce(dir, seq),
          aad: aad,
        );
      } on Object catch (err) {
        if (_disposed && (err is StateError || err is UnsupportedError)) {
          throw const E2eeV2Exception('rehandshake_required', 'E2EE session cipher disposed');
        }
        rethrow;
      }
      if (_disposed) {
        throw const E2eeV2Exception('rehandshake_required', 'E2EE session cipher disposed');
      }
      envelopes.add(
        E2eeEnvelope(
          v: kGildE2eeV2Suite,
          sid: sessionIdB64Url,
          dir: dir,
          seq: seq,
          kind: E2eeFrameKind.mediaChunk,
          streamId: streamId,
          ct: b64UrlEncodeNoPad(box.cipherText),
          tag: b64UrlEncodeNoPad(box.mac.bytes),
          chunkIndex: i,
          totalChunks: totalChunks,
          isFinal: isFinal,
        ),
      );
    }
    return envelopes;
  }

  Future<Uint8List> openMediaChunk({
    required E2eeDirection expectedDir,
    required E2eeEnvelope envelope,
    bool Function()? isRevoked,
  }) async {
    if (isRevoked != null && isRevoked()) {
      throw const E2eeV2Exception('device_revoked', 'Device has been revoked', statusCode: 403);
    }
    final chunkIndex = envelope.chunkIndex;
    final totalChunks = envelope.totalChunks;
    final isFinal = envelope.isFinal;
    if (chunkIndex == null || totalChunks == null || isFinal == null) {
      throw const E2eeV2Exception('invalid_media_chunk', 'Missing media chunk metadata');
    }
    _validateHeader(expectedDir, envelope);
    final ct = b64UrlDecodeNoPad(envelope.ct, field: 'ct');
    final tag = _decodeFixedB64Url(envelope.tag, kE2eeTagBytes, 'tag');
    final aad = buildMediaAad(
      sessionId: keys.sessionId,
      hostCoreId: hostCoreId,
      deviceId: deviceId,
      dir: expectedDir,
      seq: envelope.seq,
      streamId: envelope.streamId,
      chunkIndex: chunkIndex,
      totalChunks: totalChunks,
      isFinal: isFinal,
    );
    final List<int> plaintext;
    try {
      plaintext = await _aesGcm.decrypt(
        SecretBox(ct, nonce: buildV2Nonce(expectedDir, envelope.seq), mac: Mac(tag)),
        secretKey: _keyFor(expectedDir),
        aad: aad,
      );
    } on SecretBoxAuthenticationError {
      throw const E2eeV2Exception('auth_failed', 'AEAD authentication failed');
    } on Object catch (err) {
      if (_disposed && (err is StateError || err is UnsupportedError)) {
        throw const E2eeV2Exception('rehandshake_required', 'E2EE session cipher disposed');
      }
      rethrow;
    }
    if (_disposed) {
      throw const E2eeV2Exception('rehandshake_required', 'E2EE session cipher disposed');
    }
    if (totalChunks <= 0 ||
        chunkIndex < 0 ||
        chunkIndex >= totalChunks ||
        isFinal != (chunkIndex == totalChunks - 1)) {
      throw const E2eeV2Exception('invalid_media_chunk', 'Inconsistent media chunk bounds/isFinal');
    }
    if (plaintext.length > kE2eeMaxMediaChunkBytes) {
      throw const E2eeV2Exception('media_limit_exceeded', 'Chunk exceeds 64 KiB limit');
    }
    _windowFor(expectedDir).record(envelope.seq);
    return Uint8List.fromList(plaintext);
  }

  void dispose() {
    if (_disposed) return;
    _disposed = true;
    keys.dispose();
    _c2hSecretKey.destroy();
    _h2cSecretKey.destroy();
  }
}

/// Client handshake state bridging `e2ee_hello` and `e2ee_hello_ack`.
class E2eePendingHandshake {
  E2eePendingHandshake._({
    required this.clientIdentity,
    required this.clientEphemeral,
    required this.hostCoreId,
    required this.deviceId,
    required this.clientNonce,
    required this.hello,
  });

  final E2eeIdentityKeypair clientIdentity;
  final E2eeIdentityKeypair clientEphemeral;
  final String hostCoreId;
  final String deviceId;
  final Uint8List clientNonce;
  final Map<String, dynamic> hello;

  static Future<E2eePendingHandshake> begin({
    required E2eeIdentityKeypair clientIdentity,
    required String hostCoreId,
    required String deviceId,
  }) async {
    final eph = await E2eeIdentityKeypair.generate();
    final nonce = generateRandomBytes(kE2eeClientNonceBytes);
    final hello = <String, dynamic>{
      'type': 'e2ee_hello',
      'v': kGildE2eeV2Suite,
      'hostCoreId': hostCoreId,
      'deviceId': deviceId,
      'clientIdPub': clientIdentity.publicB64Url,
      'clientEphPub': eph.publicB64Url,
      'clientNonce': b64UrlEncodeNoPad(nonce),
    };
    return E2eePendingHandshake._(
      clientIdentity: clientIdentity,
      clientEphemeral: eph,
      hostCoreId: hostCoreId,
      deviceId: deviceId,
      clientNonce: nonce,
      hello: hello,
    );
  }

  Future<E2eeSessionCipher> finish({
    required Map<String, dynamic> ack,
    required SeenSessionIdStore seenSessions,
    PinnedHostStore? pinnedHosts,
    String? expectedHostIdPub,
  }) async {
    try {
      if (ack['v'] == 'v1' || ack['e2ee'] == 'v1') {
        throw const E2eeV2Exception('upgrade_required', 'gild-e2ee-v2 required', statusCode: 426);
      }
      if (ack['type'] != 'e2ee_hello_ack' || ack['v'] != kGildE2eeV2Suite) {
        throw const E2eeV2Exception('invalid_frame', 'Expected gild-e2ee-v2 e2ee_hello_ack');
      }
      if (ack['hostCoreId'] != hostCoreId || ack['deviceId'] != deviceId) {
        throw const E2eeV2Exception('auth_failed', 'Handshake identity mismatch');
      }
      final hostIdPubStr = '${ack['hostIdPub'] ?? ''}';
      final hostIdPub = _decodeFixedB64Url(hostIdPubStr, kE2eeKeyBytes, 'hostIdPub');
      if (expectedHostIdPub != null && expectedHostIdPub.isNotEmpty) {
        final expBytes = _decodeFixedB64Url(expectedHostIdPub, kE2eeKeyBytes, 'expectedHostIdPub');
        if (!constantTimeEquals(hostIdPub, expBytes)) {
          throw const E2eeV2Exception('host_key_mismatch', 'Host identity key does not match listing');
        }
      }
      final pinnedPub = pinnedHosts?.getPin(hostCoreId);
      if (pinnedPub != null && pinnedPub.isNotEmpty) {
        final pinBytes = _decodeFixedB64Url(pinnedPub, kE2eeKeyBytes, 'pinnedHostIdPub');
        if (!constantTimeEquals(hostIdPub, pinBytes)) {
          throw const E2eeV2Exception('host_key_mismatch', 'Pinned host identity key changed');
        }
      }
      final hostEphPub = _decodeFixedB64Url('${ack['hostEphPub'] ?? ''}', kE2eeKeyBytes, 'hostEphPub');
      final hostNonce = _decodeFixedB64Url('${ack['hostNonce'] ?? ''}', kE2eeHostNonceBytes, 'hostNonce');
      final ackSessionIdStr = '${ack['sessionId'] ?? ''}';
      final ackSessionId = _decodeFixedB64Url(ackSessionIdStr, kE2eeSessionIdBytes, 'sessionId');
      final expectedSessionId = Uint8List(kE2eeSessionIdBytes)
        ..setRange(0, 16, clientNonce)
        ..setRange(16, 32, hostNonce);
      if (!constantTimeEquals(ackSessionId, expectedSessionId)) {
        throw const E2eeV2Exception('auth_failed', 'Handshake sessionId mismatch');
      }
      if (seenSessions.contains(ackSessionIdStr)) {
        throw const E2eeV2Exception('session_id_reused', 'Session ID was already used');
      }
      final confirmHostMac = _decodeFixedB64Url('${ack['confirmHost'] ?? ''}', kE2eeKeyBytes, 'confirmHost');
      final keys = await deriveSessionKeysClient(
        clientIdentity: clientIdentity,
        clientEphemeral: clientEphemeral,
        params: E2eeHandshakeParams(
          hostCoreId: hostCoreId,
          deviceId: deviceId,
          hostIdPub: hostIdPub,
          clientIdPub: clientIdentity._pub,
          hostEphPub: hostEphPub,
          clientEphPub: clientEphemeral._pub,
          clientNonce: clientNonce,
          hostNonce: hostNonce,
        ),
      );
      try {
        verifyConfirmHost(keys, confirmHostMac);
      } catch (_) {
        keys.dispose();
        rethrow;
      }
      seenSessions.claim(ackSessionIdStr);
      pinnedHosts?.verifyOrPin(hostCoreId, hostIdPubStr);
      return E2eeSessionCipher(
        hostCoreId: hostCoreId,
        deviceId: deviceId,
        keys: keys,
      );
    } finally {
      dispose();
    }
  }

  void dispose() {
    clientEphemeral.dispose();
    zeroizeBytes(clientNonce);
  }
}

/// Computes lowercase SHA-256 hex digest (used for chunked media verification).
Future<String> sha256Hex(List<int> data) async =>
    bytesToHex((await _sha256.hash(data)).bytes);

/// Generates or loads a stable device identifier persisted in [SecureStoreChannel].
Future<String> loadOrCreateE2eeDeviceId(
  SecureStoreChannel store, {
  String storageKey = kE2eeDeviceIdStoreKey,
}) async {
  final existing = await store.read(storageKey);
  if (existing != null && existing.trim().isNotEmpty) return existing.trim();
  final fresh = 'mob_${bytesToHex(generateRandomBytes(12))}';
  await store.write(storageKey, fresh);
  return fresh;
}

/// Returns true when [pathWithQuery] is a control-plane route exempt from E2EE wrapping.
bool isE2eeControlPlanePath(String pathWithQuery) {
  final qIdx = pathWithQuery.indexOf('?');
  final path = qIdx >= 0 ? pathWithQuery.substring(0, qIdx) : pathWithQuery;
  if (path == '/api/auth/ticket') return false;
  if (path == '/api/health' ||
      path == '/api/account' ||
      path == '/api/hosts' ||
      path.startsWith('/api/hosts/') ||
      path.startsWith('/api/auth/') ||
      path.startsWith('/api/access/') ||
      path.startsWith('/api/admin/') ||
      path.startsWith('/api/e2ee/')) {
    return true;
  }
  return false;
}
