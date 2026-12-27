import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'dart:typed_data';
import 'e2ee_v2.dart';
import 'media_e2ee_cache.dart';
import 'models.dart';
import 'secure_store.dart';

export 'demo_transport.dart';

abstract class HerdrTransport {
  Future<Map<String, dynamic>> getJson(GatewayProfile profile, String pathWithQuery);
  Future<Map<String, dynamic>> postJson(GatewayProfile profile, String path, Map<String, dynamic> body);
  Future<Map<String, dynamic>> deleteJson(GatewayProfile profile, String path) =>
      postJson(profile, path, const {'action': 'reset'});
  Future<Map<String, dynamic>> fetchUserAvatarMeta(GatewayProfile profile) =>
      getJson(profile, '/api/user-avatar/meta');
  Future<Map<String, dynamic>> uploadCustomUserAvatar(
    GatewayProfile profile,
    List<int> bytes, {
    String? mimeType,
  }) =>
      postJson(profile, '/api/user-avatar', {
        'dataBase64': base64Encode(bytes),
        if (mimeType != null && mimeType.isNotEmpty) 'mime': mimeType,
      });
  Future<Map<String, dynamic>> deleteCustomUserAvatar(GatewayProfile profile) =>
      deleteJson(profile, '/api/user-avatar');
  String userAvatarUrl(GatewayProfile profile, int version) =>
      profile.cleanBaseUrl.isEmpty ? '' : '${profile.cleanBaseUrl}/api/user-avatar?v=$version';
  Stream<Map<String, dynamic>> subscribeEvents(GatewayProfile profile, {String deviceId = ''});
  Future<String?> refreshMediaTicket(GatewayProfile profile) async => null;
  String resolveImageUrl(GatewayProfile profile, String filePath, String? machine);
  void close() {}
}

class _GatewayE2eeHealth {
  const _GatewayE2eeHealth({
    required this.e2eeVersion,
    required this.e2eeSupported,
    required this.requireE2ee,
  });

  final String e2eeVersion;
  final bool e2eeSupported;
  final bool requireE2ee;
}

class _ActiveE2eeSession {
  const _ActiveE2eeSession({
    required this.hostId,
    required this.hostCoreId,
    required this.hostIdPub,
    required this.safetyCode,
    required this.deviceId,
    required this.cipher,
  });

  final String hostId;
  final String hostCoreId;
  final String hostIdPub;
  final String safetyCode;
  final String deviceId;
  final E2eeSessionCipher cipher;
}

class HttpHerdrTransport implements HerdrTransport {
  HttpHerdrTransport({
    Duration timeout = const Duration(seconds: 15),
    SecureStoreChannel? secureStore,
    E2eeIdentityKeypair? identityKeypair,
    SeenSessionIdStore? seenSessionIds,
    PinnedHostStore? pinnedHosts,
    bool requireE2ee = false,
    String? hostId,
    String? deviceId,
    bool Function()? isRevoked,
  })  : _timeout = timeout,
        _secureStore = secureStore ?? const SecureStoreChannel(),
        _identityKeypair = identityKeypair,
        _ownsIdentity = identityKeypair == null,
        _seenSessionIds = seenSessionIds ?? SeenSessionIdStore(),
        _pinnedHosts = pinnedHosts ?? PinnedHostStore(),
        _requireE2eeFlag = requireE2ee,
        _preferredHostId = hostId?.trim() ?? '',
        _deviceId = deviceId?.trim() ?? '',
        _isRevoked = isRevoked;

  final Duration _timeout;
  final SecureStoreChannel _secureStore;
  E2eeIdentityKeypair? _identityKeypair;
  final bool _ownsIdentity;
  final SeenSessionIdStore _seenSessionIds;
  final PinnedHostStore _pinnedHosts;
  final bool _requireE2eeFlag;
  String _preferredHostId;
  String _deviceId;
  final bool Function()? _isRevoked;

  HttpClient? _sharedClient;
  int _reqCounter = 0;
  final Map<String, ({String ticket, int expiresAtMs})> _tickets = {};
  final Map<String, ({String etag, Map<String, dynamic> body})> _etagCache = {};
  final Map<String, _GatewayE2eeHealth> _healthMeta = {};
  final Map<String, _ActiveE2eeSession> _e2eeSessions = {};
  final Map<String, Future<_ActiveE2eeSession?>> _handshakeInFlight = {};
  final Map<String, String> _lastSseEventId = {};

  HttpClient get _client => _sharedClient ??= (HttpClient()
    ..connectionTimeout = _timeout
    ..idleTimeout = const Duration(seconds: 30)
    ..maxConnectionsPerHost = 6);

  void setPreferredHostId(String? hostId) {
    final clean = hostId?.trim() ?? '';
    if (clean != _preferredHostId) {
      _preferredHostId = clean;
      for (final s in _e2eeSessions.values) {
        s.cipher.dispose();
      }
      _e2eeSessions.clear();
    }
  }

  void setDeviceId(String? deviceId) {
    final clean = deviceId?.trim() ?? '';
    if (clean.isNotEmpty) _deviceId = clean;
  }

  bool isE2eeRequired(GatewayProfile profile) =>
      _requireE2eeFlag || (_healthMeta[profile.cleanBaseUrl]?.requireE2ee ?? false);

  bool isE2eeActive(GatewayProfile profile) => _e2eeSessions.containsKey(profile.cleanBaseUrl);

  E2eeSessionCipher? currentE2eeSession(GatewayProfile profile) {
    final s = _e2eeSessions[profile.cleanBaseUrl];
    if (s == null || s.cipher.needsRehandshake) return null;
    return s.cipher;
  }

  String? currentHostId(GatewayProfile profile) => _e2eeSessions[profile.cleanBaseUrl]?.hostId;

  String? currentHostSafetyCode(GatewayProfile profile) =>
      _e2eeSessions[profile.cleanBaseUrl]?.safetyCode;

  void clearE2eeSession(GatewayProfile profile) {
    final prev = _e2eeSessions.remove(profile.cleanBaseUrl);
    prev?.cipher.dispose();
  }

  Uri _buildUri(GatewayProfile profile, String pathWithQuery) =>
      Uri.parse('${profile.cleanBaseUrl}$pathWithQuery');

  void _applyHeaders(
    HttpClientRequest req,
    GatewayProfile profile, {
    bool jsonBody = false,
    String deviceId = '',
    String hostId = '',
    String e2eeHeader = '',
    String lastEventId = '',
  }) {
    if (profile.token.trim().isNotEmpty) {
      req.headers.set(HttpHeaders.authorizationHeader, 'Bearer ${profile.token.trim()}');
    }
    final effDevice = deviceId.trim().isNotEmpty ? deviceId.trim() : _deviceId;
    if (effDevice.isNotEmpty) {
      req.headers.set('X-Gild-Device-Id', effDevice);
    }
    final effHost = hostId.trim().isNotEmpty ? hostId.trim() : _preferredHostId;
    if (effHost.isNotEmpty) {
      req.headers.set('X-Gild-Host', effHost);
    }
    if (e2eeHeader.isNotEmpty) {
      req.headers.set('X-Gild-E2EE', e2eeHeader);
    }
    if (lastEventId.isNotEmpty) {
      req.headers.set('Last-Event-ID', lastEventId);
    }
    if (jsonBody) req.headers.contentType = ContentType.json;
  }

  void _resetClient() {
    _sharedClient?.close(force: true);
    _sharedClient = null;
  }

  bool _isStaleSocketError(Object err) {
    if (err is E2eeV2Exception) return false;
    if (err is SocketException || err is HandshakeException || err is TimeoutException) return true;
    final msg = '$err';
    return err is HttpException && !msg.startsWith('HttpException: HTTP ');
  }

  Future<T> _withSocketRetry<T>(Future<T> Function() fn) async {
    try {
      return await fn();
    } catch (err) {
      if (!_isStaleSocketError(err)) rethrow;
      _resetClient();
      if (err is TimeoutException) rethrow;
      return await fn();
    }
  }

  void _throwHttpOrPolicyError(int statusCode, String rawBody) {
    if (statusCode == 403 || statusCode == 426 || statusCode == 401 || statusCode == 503) {
      try {
        final decoded = jsonDecode(rawBody);
        if (decoded is Map) {
          final code = '${decoded['code'] ?? ''}'.trim();
          final msg = '${decoded['error'] ?? rawBody}'.trim();
          if (code == 'e2ee_required' ||
              code == 'upgrade_required' ||
              code == 'device_revoked' ||
              code == 'host_revoked' ||
              code == 'account_revoked' ||
              code == 'session_id_reused' ||
              code == 'unknown_session' ||
              code == 'host_offline' ||
              code == 'auth_failed' ||
              code == 'invalid_frame') {
            throw E2eeV2Exception(code, msg.isEmpty ? code : msg, statusCode: statusCode);
          }
        }
      } on E2eeV2Exception {
        rethrow;
      } catch (_) {}
      if (statusCode == 426) {
        throw E2eeV2Exception('upgrade_required', rawBody, statusCode: 426);
      }
    }
    throw HttpException('HTTP $statusCode: $rawBody');
  }

  void _recordHealthMeta(GatewayProfile profile, Map<String, dynamic> health) {
    final ver = '${health['e2eeVersion'] ?? ''}'.trim();
    final supported = health['e2eeSupported'] == true;
    final req = health['requireE2ee'] == true;
    _healthMeta[profile.cleanBaseUrl] = _GatewayE2eeHealth(
      e2eeVersion: ver,
      e2eeSupported: supported,
      requireE2ee: req,
    );
  }

  Future<Map<String, dynamic>> _plainGetJson(
    GatewayProfile profile,
    String pathWithQuery, {
    String e2eeHeader = '',
    String hostId = '',
  }) =>
      _withSocketRetry(() async {
        final uri = _buildUri(profile, pathWithQuery);
        final cacheKey = '${profile.cleanBaseUrl}|$pathWithQuery';
        final cached = _etagCache[cacheKey];
        final req = await _client.getUrl(uri).timeout(_timeout);
        _applyHeaders(req, profile, hostId: hostId, e2eeHeader: e2eeHeader);
        if (cached != null) {
          req.headers.set(HttpHeaders.ifNoneMatchHeader, cached.etag);
        }
        final res = await req.close().timeout(_timeout);
        if (res.statusCode == HttpStatus.notModified && cached != null) {
          await res.drain<void>();
          return cached.body;
        }
        final raw = await utf8.decoder.bind(res).join().timeout(_timeout);
        if (res.statusCode < 200 || res.statusCode >= 300) {
          _throwHttpOrPolicyError(res.statusCode, raw);
        }
        final decoded = jsonDecode(raw);
        final map = decoded is Map<String, dynamic> ? decoded : <String, dynamic>{'data': decoded};
        final etag = res.headers.value(HttpHeaders.etagHeader)?.trim() ?? '';
        if (etag.isNotEmpty) {
          _etagCache[cacheKey] = (etag: etag, body: map);
          if (_etagCache.length > 48) _etagCache.remove(_etagCache.keys.first);
        }
        return map;
      });

  Future<Map<String, dynamic>> _plainPostJson(
    GatewayProfile profile,
    String path,
    Map<String, dynamic> body, {
    String e2eeHeader = '',
    String hostId = '',
    String deviceId = '',
  }) =>
      _withSocketRetry(() async {
        final req = await _client.postUrl(_buildUri(profile, path)).timeout(_timeout);
        _applyHeaders(
          req,
          profile,
          jsonBody: true,
          deviceId: deviceId,
          hostId: hostId,
          e2eeHeader: e2eeHeader,
        );
        req.add(utf8.encode(jsonEncode(body)));
        final res = await req.close().timeout(_timeout);
        final raw = await utf8.decoder.bind(res).join().timeout(_timeout);
        if (res.statusCode < 200 || res.statusCode >= 300) {
          _throwHttpOrPolicyError(res.statusCode, raw);
        }
        final decoded = jsonDecode(raw);
        return decoded is Map<String, dynamic> ? decoded : <String, dynamic>{'ok': true};
      });

  Future<Map<String, dynamic>> _plainDeleteJson(
    GatewayProfile profile,
    String path, {
    String e2eeHeader = '',
    String hostId = '',
    String deviceId = '',
  }) =>
      _withSocketRetry(() async {
        final req = await _client.deleteUrl(_buildUri(profile, path)).timeout(_timeout);
        _applyHeaders(
          req,
          profile,
          deviceId: deviceId,
          hostId: hostId,
          e2eeHeader: e2eeHeader,
        );
        final res = await req.close().timeout(_timeout);
        final raw = await utf8.decoder.bind(res).join().timeout(_timeout);
        if (res.statusCode < 200 || res.statusCode >= 300) {
          _throwHttpOrPolicyError(res.statusCode, raw);
        }
        final decoded = jsonDecode(raw);
        return decoded is Map<String, dynamic> ? decoded : <String, dynamic>{'ok': true};
      });

  bool _shouldAttemptE2ee(GatewayProfile profile, String pathWithQuery) {
    if (isE2eeControlPlanePath(pathWithQuery)) return false;
    if (isE2eeRequired(profile)) return true;
    final base = profile.cleanBaseUrl;
    if (_e2eeSessions.containsKey(base)) return true;
    final meta = _healthMeta[base];
    return meta != null && meta.e2eeVersion == kGildE2eeV2Suite && meta.e2eeSupported;
  }

  Future<String> _resolveDeviceId(String overrideDeviceId) async {
    final clean = overrideDeviceId.trim();
    if (clean.isNotEmpty) {
      _deviceId = clean;
      return clean;
    }
    if (_deviceId.isNotEmpty) return _deviceId;
    _deviceId = await loadOrCreateE2eeDeviceId(_secureStore);
    return _deviceId;
  }

  Future<E2eeIdentityKeypair> _ensureIdentity() async {
    return _identityKeypair ??= await E2eeIdentityKeypair.loadOrCreate(_secureStore);
  }

  Future<_ActiveE2eeSession?> _resolveOrHandshake(
    GatewayProfile profile, {
    String? hostId,
    String? deviceId,
    bool forceNew = false,
  }) async {
    final base = profile.cleanBaseUrl;
    final existing = _e2eeSessions[base];
    if (!forceNew && existing != null && !existing.cipher.needsRehandshake) {
      if (hostId == null || hostId.isEmpty || existing.hostId == hostId || existing.hostCoreId == hostId) {
        return existing;
      }
    }
    final inFlight = _handshakeInFlight[base];
    if (inFlight != null && !forceNew) return inFlight;

    final future = _performHandshake(profile, preferredHostId: hostId, overrideDeviceId: deviceId);
    _handshakeInFlight[base] = future;
    try {
      return await future;
    } finally {
      if (_handshakeInFlight[base] == future) {
        _handshakeInFlight.remove(base);
      }
    }
  }

  Future<_ActiveE2eeSession?> _performHandshake(
    GatewayProfile profile, {
    String? preferredHostId,
    String? overrideDeviceId,
  }) async {
    final strict = isE2eeRequired(profile);
    final base = profile.cleanBaseUrl;
    Map<String, dynamic> hostsRes;
    try {
      hostsRes = await _plainGetJson(profile, '/api/hosts');
    } catch (err) {
      if (strict) rethrow;
      return null;
    }
    final rawHosts = hostsRes['hosts'];
    final hosts = rawHosts is List
        ? rawHosts.whereType<Map>().map((e) => Map<String, dynamic>.from(e)).toList()
        : const <Map<String, dynamic>>[];

    final targetPref = (preferredHostId?.trim().isNotEmpty == true)
        ? preferredHostId!.trim()
        : _preferredHostId;
    Map<String, dynamic>? picked;
    for (final h in hosts) {
      if (h['online'] == false) continue;
      final hid = '${h['hostId'] ?? ''}'.trim();
      final core = '${h['hostCoreId'] ?? ''}'.trim();
      if (targetPref.isNotEmpty && hid != targetPref && core != targetPref) continue;
      picked = h;
      break;
    }
    if (picked == null) {
      if (strict) {
        throw const E2eeV2Exception(
          'host_offline',
          'No online gild-e2ee-v2 host available',
          statusCode: 503,
        );
      }
      return null;
    }

    final hostId = '${picked['hostId'] ?? ''}'.trim();
    final hostCoreId = '${picked['hostCoreId'] ?? ''}'.trim();
    final hostVer = '${picked['e2eeVersion'] ?? ''}'.trim();
    final listedPub = '${picked['e2eePubKey'] ?? ''}'.trim();
    final safetyCode = '${picked['e2eeSafetyCode'] ?? ''}'.trim();
    if (hostVer == 'v1') {
      throw const E2eeV2Exception('upgrade_required', 'Host uses legacy E2EE v1; gild-e2ee-v2 required', statusCode: 426);
    }
    if (hostVer != kGildE2eeV2Suite || hostCoreId.isEmpty || listedPub.isEmpty) {
      if (strict) {
        throw const E2eeV2Exception(
          'e2ee_required',
          'Selected host does not advertise gild-e2ee-v2 identity key',
          statusCode: 403,
        );
      }
      return null;
    }

    final devId = await _resolveDeviceId(overrideDeviceId ?? '');
    final identity = await _ensureIdentity();
    await _seenSessionIds.ensureLoaded(_secureStore);
    await _pinnedHosts.ensureLoaded(_secureStore);

    final pending = await E2eePendingHandshake.begin(
      clientIdentity: identity,
      hostCoreId: hostCoreId,
      deviceId: devId,
    );
    Map<String, dynamic> ackResp;
    try {
      ackResp = await _plainPostJson(
        profile,
        '/api/e2ee/handshake',
        <String, dynamic>{'hostId': hostId, 'message': pending.hello},
        e2eeHeader: kGildE2eeV2Suite,
        hostId: hostId,
        deviceId: devId,
      );
    } catch (_) {
      pending.dispose();
      rethrow;
    }
    final ackMsg = ackResp['message'];
    if (ackMsg is! Map) {
      pending.dispose();
      final errCode = '${ackResp['code'] ?? 'e2ee_required'}'.trim();
      throw E2eeV2Exception(
        errCode.isEmpty ? 'e2ee_required' : errCode,
        'Missing e2ee_hello_ack from host',
      );
    }
    final cipher = await pending.finish(
      ack: Map<String, dynamic>.from(ackMsg),
      seenSessions: _seenSessionIds,
      pinnedHosts: _pinnedHosts,
      expectedHostIdPub: listedPub,
    );
    await _seenSessionIds.persist(_secureStore);
    await _pinnedHosts.persist(_secureStore);

    final prev = _e2eeSessions[base];
    prev?.cipher.dispose();
    final session = _ActiveE2eeSession(
      hostId: hostId,
      hostCoreId: hostCoreId,
      hostIdPub: listedPub,
      safetyCode: safetyCode.isNotEmpty ? safetyCode : await computeSafetyCodeB64Url(listedPub),
      deviceId: devId,
      cipher: cipher,
    );
    _e2eeSessions[base] = session;
    return session;
  }

  /// Ensures an active `gild-e2ee-v2` session cipher for [profile].
  Future<E2eeSessionCipher?> ensureE2eeSession(
    GatewayProfile profile, {
    String? hostId,
    String? deviceId,
    bool forceNew = false,
  }) async {
    final s = await _resolveOrHandshake(
      profile,
      hostId: hostId,
      deviceId: deviceId,
      forceNew: forceNew,
    );
    return s?.cipher;
  }

  Future<Map<String, dynamic>> _sendEncryptedRpc(
    GatewayProfile profile, {
    required String method,
    required String pathWithQuery,
    required String bodyText,
    required _ActiveE2eeSession initialSession,
    bool allowRehandshake = true,
  }) async {
    var session = initialSession;
    try {
      return await _withSocketRetry(() async {
        final streamId = 'req_${++_reqCounter}';
        final innerPayload = utf8.encode(
          jsonEncode(<String, String>{
            'method': method,
            'path': pathWithQuery,
            'body': bodyText,
          }),
        );
        final reqEnv = await session.cipher.sealEnvelope(
          dir: E2eeDirection.c2h,
          kind: E2eeFrameKind.rpcReq,
          streamId: streamId,
          plaintext: innerPayload,
        );
        final outer = await _plainPostJson(
          profile,
          '/api/e2ee/rpc',
          <String, dynamic>{'hostId': session.hostId, 'e2ee': reqEnv.toJson()},
          e2eeHeader: kGildE2eeV2Suite,
          hostId: session.hostId,
          deviceId: session.deviceId,
        );
        final envRaw = outer['e2ee'];
        if (envRaw is! Map) {
          throw const E2eeV2Exception(
            'e2ee_required',
            'Unencrypted RPC response rejected in E2EE v2 mode',
          );
        }
        final resEnv = E2eeEnvelope.fromJson(Map<String, dynamic>.from(envRaw));
        final plaintext = await session.cipher.openEnvelope(
          expectedDir: E2eeDirection.h2c,
          expectedKind: E2eeFrameKind.rpcRes,
          envelope: resEnv,
          isRevoked: _isRevoked,
        );
        final innerRaw = utf8.decode(plaintext);
        final decoded = jsonDecode(innerRaw);
        if (decoded is! Map) {
          return <String, dynamic>{'data': decoded};
        }
        final map = Map<String, dynamic>.from(decoded);
        if (map.containsKey('status') && map.containsKey('body') && map['status'] is int) {
          final status = map['status'] as int;
          final innerBody = '${map['body'] ?? ''}';
          if (status < 200 || status >= 300) {
            _throwHttpOrPolicyError(status, innerBody);
          }
          if (innerBody.trim().isEmpty) return <String, dynamic>{'ok': true};
          final parsedBody = jsonDecode(innerBody);
          return parsedBody is Map<String, dynamic>
              ? parsedBody
              : <String, dynamic>{'data': parsedBody};
        }
        return map;
      });
    } on E2eeV2Exception catch (err) {
      if (allowRehandshake && (err.code == 'unknown_session' || err.code == 'rehandshake_required')) {
        clearE2eeSession(profile);
        final refreshed = await _resolveOrHandshake(profile, forceNew: true);
        if (refreshed == null) rethrow;
        session = refreshed;
        return _sendEncryptedRpc(
          profile,
          method: method,
          pathWithQuery: pathWithQuery,
          bodyText: bodyText,
          initialSession: session,
          allowRehandshake: false,
        );
      }
      rethrow;
    }
  }

  @override
  Future<Map<String, dynamic>> getJson(GatewayProfile profile, String pathWithQuery) async {
    final qIdx = pathWithQuery.indexOf('?');
    final pathOnly = qIdx >= 0 ? pathWithQuery.substring(0, qIdx) : pathWithQuery;
    if (pathOnly == '/api/health') {
      final health = await _plainGetJson(profile, pathWithQuery);
      _recordHealthMeta(profile, health);
      return health;
    }
    if (_shouldAttemptE2ee(profile, pathWithQuery)) {
      final session = await _resolveOrHandshake(profile);
      if (session != null) {
        return _sendEncryptedRpc(
          profile,
          method: 'GET',
          pathWithQuery: pathWithQuery,
          bodyText: '',
          initialSession: session,
        );
      }
      if (isE2eeRequired(profile)) {
        throw const E2eeV2Exception(
          'e2ee_required',
          'E2EE v2 session required for tenant request',
          statusCode: 403,
        );
      }
    }
    return _plainGetJson(profile, pathWithQuery);
  }

  @override
  Future<Map<String, dynamic>> postJson(
    GatewayProfile profile,
    String path,
    Map<String, dynamic> body,
  ) async {
    if (_shouldAttemptE2ee(profile, path)) {
      final session = await _resolveOrHandshake(profile);
      if (session != null) {
        return _sendEncryptedRpc(
          profile,
          method: 'POST',
          pathWithQuery: path,
          bodyText: jsonEncode(body),
          initialSession: session,
        );
      }
      if (isE2eeRequired(profile)) {
        throw const E2eeV2Exception(
          'e2ee_required',
          'E2EE v2 session required for tenant request',
          statusCode: 403,
        );
      }
    }
    return _plainPostJson(profile, path, body);
  }

  @override
  Future<Map<String, dynamic>> deleteJson(GatewayProfile profile, String path) async {
    if (_shouldAttemptE2ee(profile, path)) {
      final session = await _resolveOrHandshake(profile);
      if (session != null) {
        return _sendEncryptedRpc(
          profile,
          method: 'DELETE',
          pathWithQuery: path,
          bodyText: '',
          initialSession: session,
        );
      }
      if (isE2eeRequired(profile)) {
        throw const E2eeV2Exception(
          'e2ee_required',
          'E2EE v2 session required for tenant request',
          statusCode: 403,
        );
      }
    }
    return _plainDeleteJson(profile, path);
  }

  @override
  Future<Map<String, dynamic>> fetchUserAvatarMeta(GatewayProfile profile) =>
      getJson(profile, '/api/user-avatar/meta');

  @override
  Future<Map<String, dynamic>> uploadCustomUserAvatar(
    GatewayProfile profile,
    List<int> bytes, {
    String? mimeType,
  }) =>
      postJson(profile, '/api/user-avatar', {
        'dataBase64': base64Encode(bytes),
        if (mimeType != null && mimeType.isNotEmpty) 'mime': mimeType,
      });

  @override
  Future<Map<String, dynamic>> deleteCustomUserAvatar(GatewayProfile profile) =>
      deleteJson(profile, '/api/user-avatar');

  @override
  String userAvatarUrl(GatewayProfile profile, int version) {
    if (profile.cleanBaseUrl.isEmpty || isE2eeRequired(profile) || isE2eeActive(profile)) {
      return '';
    }
    final now = DateTime.now().millisecondsSinceEpoch;
    final cached = _tickets[profile.cleanBaseUrl];
    final ticket = (cached != null && cached.expiresAtMs > now) ? cached.ticket : '';
    final qp = <String, String>{
      'v': '$version',
      if (ticket.isNotEmpty) 'ticket': ticket,
    };
    return Uri.parse('${profile.cleanBaseUrl}/api/user-avatar').replace(queryParameters: qp).toString();
  }

  @override
  Future<String?> refreshMediaTicket(GatewayProfile profile) async {
    if (profile.token.trim().isEmpty) return null;
    if (isE2eeRequired(profile) || isE2eeActive(profile)) return null;
    final key = profile.cleanBaseUrl;
    final now = DateTime.now().millisecondsSinceEpoch;
    final cached = _tickets[key];
    if (cached != null && cached.expiresAtMs - now > 12_000) return cached.ticket;
    try {
      final res = await postJson(profile, '/api/auth/ticket', const {});
      final tkt = '${res['ticket'] ?? ''}'.trim();
      final exp = (res['expiresAt'] as num?)?.toInt() ?? (now + 55_000);
      if (tkt.isNotEmpty) {
        _tickets[key] = (ticket: tkt, expiresAtMs: exp);
        return tkt;
      }
    } catch (_) {}
    return cached != null && cached.expiresAtMs > now ? cached.ticket : null;
  }

  @override
  void close() {
    for (final s in _e2eeSessions.values) {
      s.cipher.dispose();
    }
    _e2eeSessions.clear();
    if (_ownsIdentity) {
      _identityKeypair?.dispose();
      _identityKeypair = null;
    }
    _sharedClient?.close(force: false);
    _sharedClient = null;
  }

  @override
  Stream<Map<String, dynamic>> subscribeEvents(GatewayProfile profile, {String deviceId = ''}) async* {
    final base = profile.cleanBaseUrl;
    final strict = isE2eeRequired(profile);
    final useE2ee = strict || isE2eeActive(profile) || (_healthMeta[base]?.e2eeVersion == kGildE2eeV2Suite);
    _ActiveE2eeSession? session;
    if (useE2ee) {
      session = await _resolveOrHandshake(profile, deviceId: deviceId);
      if (strict && session == null) {
        throw const E2eeV2Exception(
          'e2ee_required',
          'E2EE v2 session required for SSE events',
          statusCode: 403,
        );
      }
    }

    final client = HttpClient();
    try {
      final effDev = deviceId.trim().isNotEmpty ? deviceId.trim() : (session?.deviceId ?? _deviceId);
      final basePath = session != null ? '/api/e2ee/events' : '/api/events';
      final path = effDev.isNotEmpty
          ? '$basePath?deviceId=${Uri.encodeQueryComponent(effDev)}'
          : basePath;
      final req = await client.getUrl(_buildUri(profile, path));
      _applyHeaders(
        req,
        profile,
        deviceId: effDev,
        hostId: session?.hostId ?? '',
        e2eeHeader: session != null ? kGildE2eeV2Suite : '',
        lastEventId: _lastSseEventId[base] ?? '',
      );
      final res = await req.close();
      if (res.statusCode == 403 || res.statusCode == 426) {
        final raw = await utf8.decoder.bind(res).join();
        _throwHttpOrPolicyError(res.statusCode, raw);
      }
      if (res.statusCode != 200) return;

      var curEvent = '';
      var curId = '';
      final dataBuf = StringBuffer();

      Future<Map<String, dynamic>?> flushEvent() async {
        final payload = dataBuf.toString().trim();
        final eventName = curEvent;
        final eventId = curId;
        curEvent = '';
        curId = '';
        dataBuf.clear();
        if (payload.isEmpty) return null;

        if (eventName == 'revoked') {
          throw const E2eeV2Exception('device_revoked', 'Device revoked by host or relay', statusCode: 403);
        }
        if (eventName == 'resync') {
          final parsed = jsonDecode(payload);
          if (eventId.isNotEmpty) _lastSseEventId[base] = eventId;
          return parsed is Map<String, dynamic> ? parsed : null;
        }
        final decoded = jsonDecode(payload);
        if (session == null) {
          if (strict) {
            throw const E2eeV2Exception('e2ee_required', 'Unencrypted SSE event rejected');
          }
          if (eventId.isNotEmpty) _lastSseEventId[base] = eventId;
          return decoded is Map<String, dynamic> ? decoded : null;
        }
        if (decoded is! Map) {
          throw const E2eeV2Exception('e2ee_required', 'Unencrypted SSE event rejected in E2EE v2 mode');
        }
        final map = Map<String, dynamic>.from(decoded);
        if (!map.containsKey('v') && map['e2ee'] != 'v1') {
          throw const E2eeV2Exception('e2ee_required', 'Unencrypted SSE event rejected in E2EE v2 mode');
        }
        final env = E2eeEnvelope.fromJson(map);
        final pt = await session.cipher.openEnvelope(
          expectedDir: E2eeDirection.h2c,
          expectedKind: E2eeFrameKind.sseEvent,
          envelope: env,
          isRevoked: _isRevoked,
        );
        if (eventId.isNotEmpty) _lastSseEventId[base] = eventId;
        final inner = jsonDecode(utf8.decode(pt));
        return inner is Map<String, dynamic> ? inner : null;
      }

      await for (final line in utf8.decoder.bind(res).transform(const LineSplitter())) {
        if (line.isEmpty) {
          final emitted = await flushEvent();
          if (emitted != null) yield emitted;
          continue;
        }
        if (line.startsWith(':')) continue;
        if (line.startsWith('event:')) {
          curEvent = line.substring(6).trim();
        } else if (line.startsWith('id:')) {
          curId = line.substring(3).trim();
        } else if (line.startsWith('data:')) {
          if (dataBuf.isNotEmpty) dataBuf.writeln();
          dataBuf.write(line.substring(5).trim());
        }
      }
      final tail = await flushEvent();
      if (tail != null) yield tail;
    } on E2eeV2Exception {
      rethrow;
    } catch (_) {
      return;
    } finally {
      client.close(force: true);
    }
  }

  /// Fetches an encrypted image or avatar over `/api/e2ee/rpc` as 64 KiB `media_chunk`
  /// envelopes (or compatible `rpc_res` payload) strictly within the active E2EE v2 session.
  Future<E2eeMediaFetchResult> fetchEncryptedMedia(
    GatewayProfile profile,
    String pathWithQuery,
  ) async {
    final session = await _resolveOrHandshake(profile);
    if (session == null) {
      throw const E2eeV2Exception(
        'e2ee_required',
        'E2EE v2 session required for encrypted media fetch',
        statusCode: 403,
      );
    }

    String withChunkParam(String basePath, int chunkIdx) {
      final sep = basePath.contains('?') ? '&' : '?';
      return '$basePath${sep}chunk=$chunkIdx';
    }

    Future<E2eeEnvelope> fetchRawEnvelope(String reqPath) async {
      final streamId = 'media_${++_reqCounter}';
      final innerPayload = utf8.encode(
        jsonEncode(<String, String>{
          'method': 'GET',
          'path': reqPath,
          'body': '',
        }),
      );
      final reqEnv = await session.cipher.sealEnvelope(
        dir: E2eeDirection.c2h,
        kind: E2eeFrameKind.rpcReq,
        streamId: streamId,
        plaintext: innerPayload,
      );
      final outer = await _plainPostJson(
        profile,
        '/api/e2ee/rpc',
        <String, dynamic>{'hostId': session.hostId, 'e2ee': reqEnv.toJson()},
        e2eeHeader: kGildE2eeV2Suite,
        hostId: session.hostId,
        deviceId: session.deviceId,
      );
      final envRaw = outer['e2ee'];
      if (envRaw is! Map) {
        throw const E2eeV2Exception(
          'e2ee_required',
          'Unencrypted media response rejected in E2EE v2 mode',
        );
      }
      return E2eeEnvelope.fromJson(Map<String, dynamic>.from(envRaw));
    }

    final firstEnv = await fetchRawEnvelope(withChunkParam(pathWithQuery, 0));
    if (firstEnv.kind == E2eeFrameKind.mediaChunk) {
      final totalChunks = firstEnv.totalChunks ?? 0;
      final maxAllowedChunks =
          (kE2eeMaxMediaTotalBytes + kE2eeMaxMediaChunkBytes - 1) ~/ kE2eeMaxMediaChunkBytes;
      if (totalChunks <= 0 || totalChunks > maxAllowedChunks) {
        throw const E2eeV2Exception('invalid_media_chunk', 'Invalid totalChunks in media response');
      }
      final chunks = <E2eeEnvelope>[firstEnv];
      for (var i = 1; i < totalChunks; i++) {
        chunks.add(await fetchRawEnvelope(withChunkParam(pathWithQuery, i)));
      }
      return E2eeMediaFetchResult(cipher: session.cipher, chunks: chunks);
    }

    if (firstEnv.kind == E2eeFrameKind.rpcRes) {
      final pt = await session.cipher.openEnvelope(
        expectedDir: E2eeDirection.h2c,
        expectedKind: E2eeFrameKind.rpcRes,
        envelope: firstEnv,
        isRevoked: _isRevoked,
      );
      final decoded = jsonDecode(utf8.decode(pt));
      if (decoded is Map) {
        final map = Map<String, dynamic>.from(decoded);
        if (map['status'] is int && (map['status'] as int) >= 400) {
          _throwHttpOrPolicyError(map['status'] as int, '${map['body'] ?? ''}');
        }
        final rawChunks = map['chunks'];
        if (rawChunks is List && rawChunks.isNotEmpty) {
          final parsed = [
            for (final item in rawChunks)
              if (item is Map) E2eeEnvelope.fromJson(Map<String, dynamic>.from(item)),
          ];
          return E2eeMediaFetchResult(
            cipher: session.cipher,
            chunks: parsed,
            expectedSha256Hex: map['sha256'] is String ? map['sha256'] as String : null,
          );
        }
        final b64 = '${map['bodyBase64'] ?? map['base64'] ?? ''}'.trim();
        if (b64.isNotEmpty) {
          return E2eeMediaFetchResult(
            cipher: session.cipher,
            directBytes: Uint8List.fromList(base64Decode(b64)),
          );
        }
      }
    }
    throw const E2eeV2Exception('invalid_media_chunk', 'Unexpected E2EE media response format');
  }

  @override
  String resolveImageUrl(GatewayProfile profile, String filePath, String? machine) {
    if (isE2eeRequired(profile) || isE2eeActive(profile)) {
      return '';
    }
    final now = DateTime.now().millisecondsSinceEpoch;
    final cached = _tickets[profile.cleanBaseUrl];
    final ticket = (cached != null && cached.expiresAtMs > now) ? cached.ticket : '';
    final qp = <String, String>{
      'path': filePath,
      if (machine != null && machine.isNotEmpty) 'machine': machine,
      if (ticket.isNotEmpty) 'ticket': ticket,
    };
    return Uri.parse('${profile.cleanBaseUrl}/api/image').replace(queryParameters: qp).toString();
  }
}
