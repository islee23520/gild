import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'api_client.dart';
import 'e2ee_v2.dart';
import 'models.dart';

enum SseConnectionState { disconnected, connecting, connected, reconnecting, revoked }

/// Real-time Server-Sent Events client for `/api/e2ee/events` (and compatible `/api/events`).
///
/// Features:
/// - `Last-Event-ID` cursor tracking and automatic resume across reconnects.
/// - Exponential backoff reconnect (`initialBackoff` .. `maxBackoff`).
/// - Automatic `onResync` callback on `event: resync` (ring-buffer overflow / missed sequence).
/// - Fail-closed `onRevoked` handling on `event: revoked` or HTTP 403 revocation codes.
/// - Continuity across layout/metric changes (e.g., foldable cover <-> inner screen resizes).
class EncryptedSseClient {
  EncryptedSseClient({
    required this.onEvent,
    this.onResync,
    this.onRevoked,
    this.onStateChanged,
    this.onError,
    this.initialBackoff = const Duration(seconds: 2),
    this.maxBackoff = const Duration(seconds: 15),
    this.sessionProvider,
    this.isRevoked,
    this.requireE2ee = false,
  });

  final void Function(Map<String, dynamic> event) onEvent;
  final void Function(Map<String, dynamic> resyncPayload)? onResync;
  final void Function(Object reason)? onRevoked;
  final void Function(SseConnectionState state)? onStateChanged;
  final void Function(Object error)? onError;
  final Duration initialBackoff;
  final Duration maxBackoff;
  final Future<E2eeSessionCipher?> Function(GatewayProfile profile)? sessionProvider;
  final bool Function()? isRevoked;
  final bool requireE2ee;

  SseConnectionState _state = SseConnectionState.disconnected;
  GatewayProfile? _profile;
  String _deviceId = '';
  String _hostId = '';
  HerdrTransport? _delegateTransport;
  String _lastEventId = '';
  E2eeSessionCipher? _activeCipher;
  Duration _currentBackoff = Duration.zero;
  Timer? _retryTimer;
  HttpClient? _httpClient;
  StreamSubscription<dynamic>? _streamSub;
  int _gen = 0;
  int _connectAttempts = 0;
  int _reconnectCount = 0;
  int _resyncCount = 0;
  bool _running = false;
  bool _disposed = false;

  SseConnectionState get state => _state;
  bool get isRunning => _running && !_disposed;
  String get lastEventId => _lastEventId;
  String? get activeSessionId => _activeCipher?.sessionIdB64Url;
  int get connectAttempts => _connectAttempts;
  int get reconnectCount => _reconnectCount;
  int get resyncCount => _resyncCount;

  void _setState(SseConnectionState next) {
    if (_state == next) return;
    _state = next;
    onStateChanged?.call(next);
  }

  /// Starts or keeps an existing SSE stream alive if [profile] and [deviceId] match.
  ///
  /// Passing the same [profile] and [deviceId] while already running is a no-op
  /// so metric/layout resizes (e.g., Galaxy Z Flip 5 fold/unfold) never drop the
  /// live SSE connection or E2EE session.
  void start(
    GatewayProfile profile, {
    String deviceId = '',
    String hostId = '',
    HerdrTransport? transport,
    bool forceRestart = false,
  }) {
    if (_disposed) return;
    final cleanDev = deviceId.trim();
    final cleanHost = hostId.trim();
    final sameTarget = _running &&
        _state != SseConnectionState.revoked &&
        _profile?.cleanBaseUrl == profile.cleanBaseUrl &&
        _profile?.token == profile.token &&
        _deviceId == cleanDev &&
        _hostId == cleanHost &&
        identical(_delegateTransport, transport);
    if (sameTarget && !forceRestart) return;

    _stopConnectionOnly();
    _profile = profile;
    _deviceId = cleanDev;
    _hostId = cleanHost;
    _delegateTransport = transport;
    _running = true;
    _currentBackoff = initialBackoff;
    final gen = ++_gen;
    unawaited(_connectLoop(gen));
  }

  void stop({bool clearCursor = false}) {
    _running = false;
    _gen += 1;
    _stopConnectionOnly();
    if (clearCursor) {
      _lastEventId = '';
    }
    if (!_disposed && _state != SseConnectionState.revoked) {
      _setState(SseConnectionState.disconnected);
    }
  }

  void dispose() {
    _disposed = true;
    _running = false;
    _gen += 1;
    _stopConnectionOnly();
  }

  void _stopConnectionOnly() {
    _retryTimer?.cancel();
    _retryTimer = null;
    _streamSub?.cancel();
    _streamSub = null;
    try {
      _httpClient?.close(force: true);
    } catch (_) {}
    _httpClient = null;
  }

  Future<void> _connectLoop(int gen) async {
    if (_disposed || !_running || gen != _gen) return;
    final profile = _profile;
    if (profile == null || profile.cleanBaseUrl.isEmpty) return;

    _connectAttempts += 1;
    _setState(_connectAttempts > 1 ? SseConnectionState.reconnecting : SseConnectionState.connecting);

    final transport = _delegateTransport;
    // Non-HTTP transports (e.g. mock HerdrTransport in widget tests) use subscribeEvents directly.
    if (transport != null && transport is! HttpHerdrTransport) {
      _listenTransportStream(transport, profile, gen);
      return;
    }

    await _connectHttpSse(profile, transport is HttpHerdrTransport ? transport : null, gen);
  }

  void _listenTransportStream(HerdrTransport transport, GatewayProfile profile, int gen) {
    _setState(SseConnectionState.connected);
    _streamSub = transport.subscribeEvents(profile, deviceId: _deviceId).listen(
      (evt) {
        if (_disposed || !_running || gen != _gen) return;
        _currentBackoff = initialBackoff;
        final id = '${evt['id'] ?? ''}'.trim();
        if (id.isNotEmpty) _lastEventId = id;
        final type = '${evt['type'] ?? ''}'.trim();
        if (type == 'revoked') {
          _handleRevoked(
            const E2eeV2Exception('device_revoked', 'Device revoked by host or relay', statusCode: 403),
            gen,
          );
          return;
        }
        if (type == 'resync') {
          _resyncCount += 1;
          onResync?.call(evt);
          return;
        }
        onEvent(evt);
      },
      onError: (Object err) {
        if (_disposed || !_running || gen != _gen) return;
        _handleStreamError(err, gen);
      },
      onDone: () {
        if (_disposed || !_running || gen != _gen) return;
        if (_state == SseConnectionState.revoked) return;
        _scheduleReconnect(gen);
      },
      cancelOnError: true,
    );
  }

  Future<void> _connectHttpSse(
    GatewayProfile profile,
    HttpHerdrTransport? httpTransport,
    int gen,
  ) async {
    final strict = requireE2ee || (httpTransport?.isE2eeRequired(profile) ?? false);
    E2eeSessionCipher? cipher;
    String effHostId = _hostId;
    try {
      if (sessionProvider != null) {
        cipher = await sessionProvider!(profile);
      } else if (httpTransport != null &&
          (strict || httpTransport.isE2eeActive(profile))) {
        cipher = await httpTransport.ensureE2eeSession(
          profile,
          hostId: effHostId.isNotEmpty ? effHostId : null,
          deviceId: _deviceId.isNotEmpty ? _deviceId : null,
        );
      }
    } catch (err) {
      if (_disposed || !_running || gen != _gen) return;
      _handleStreamError(err, gen);
      return;
    }
    if (_disposed || !_running || gen != _gen) return;

    if (strict && cipher == null) {
      _handleStreamError(
        const E2eeV2Exception(
          'e2ee_required',
          'E2EE v2 session required for SSE events',
          statusCode: 403,
        ),
        gen,
      );
      return;
    }

    _activeCipher = cipher;
    if (effHostId.isEmpty && httpTransport != null) {
      effHostId = httpTransport.currentHostId(profile) ?? '';
    }

    final client = HttpClient();
    _httpClient = client;
    try {
      final basePath = cipher != null ? '/api/e2ee/events' : '/api/events';
      final qp = <String, String>{
        if (_deviceId.isNotEmpty) 'deviceId': _deviceId,
        if (effHostId.isNotEmpty) 'hostId': effHostId,
      };
      final uri = Uri.parse('${profile.cleanBaseUrl}$basePath')
          .replace(queryParameters: qp.isEmpty ? null : qp);
      final req = await client.getUrl(uri);
      req.headers.set(HttpHeaders.acceptHeader, 'text/event-stream');
      if (profile.token.trim().isNotEmpty) {
        req.headers.set(HttpHeaders.authorizationHeader, 'Bearer ${profile.token.trim()}');
      }
      if (_deviceId.isNotEmpty) {
        req.headers.set('X-Gonow-Device-Id', _deviceId);
      }
      if (effHostId.isNotEmpty) {
        req.headers.set('X-Gonow-Host', effHostId);
      }
      if (cipher != null) {
        req.headers.set('X-Gonow-E2EE', kGonowE2eeV2Suite);
      }
      if (_lastEventId.isNotEmpty) {
        req.headers.set('Last-Event-ID', _lastEventId);
      }

      final res = await req.close();
      if (_disposed || !_running || gen != _gen) {
        client.close(force: true);
        return;
      }

      if (res.statusCode == 403 || res.statusCode == 426 || res.statusCode == 401) {
        final raw = await utf8.decoder.bind(res).join();
        throw _parsePolicyError(res.statusCode, raw);
      }
      if (res.statusCode != 200) {
        await res.drain<void>();
        throw HttpException('SSE HTTP ${res.statusCode}');
      }

      _currentBackoff = initialBackoff;
      _setState(SseConnectionState.connected);

      var curEvent = '';
      var curId = '';
      final dataBuf = StringBuffer();

      Future<void> flushEvent() async {
        final payload = dataBuf.toString().trim();
        final eventName = curEvent;
        final eventId = curId;
        curEvent = '';
        curId = '';
        dataBuf.clear();
        if (payload.isEmpty) return;

        if (eventName == 'revoked') {
          throw const E2eeV2Exception(
            'device_revoked',
            'Device revoked by host or relay',
            statusCode: 403,
          );
        }

        if (eventName == 'resync') {
          if (eventId.isNotEmpty) _lastEventId = eventId;
          final parsed = jsonDecode(payload);
          final map = parsed is Map<String, dynamic>
              ? parsed
              : <String, dynamic>{'type': 'resync', 'raw': payload};
          _resyncCount += 1;
          onResync?.call(map);
          return;
        }

        final decoded = jsonDecode(payload);
        if (cipher == null) {
          if (strict) {
            throw const E2eeV2Exception('e2ee_required', 'Unencrypted SSE event rejected');
          }
          if (eventId.isNotEmpty) _lastEventId = eventId;
          if (decoded is Map<String, dynamic>) {
            if (decoded['type'] == 'resync') {
              _resyncCount += 1;
              onResync?.call(decoded);
            } else if (decoded['type'] == 'revoked') {
              throw const E2eeV2Exception(
                'device_revoked',
                'Device revoked by host or relay',
                statusCode: 403,
              );
            } else {
              onEvent(decoded);
            }
          }
          return;
        }

        if (decoded is! Map) {
          throw const E2eeV2Exception('e2ee_required', 'Unencrypted SSE frame rejected in E2EE v2 mode');
        }
        final envMap = Map<String, dynamic>.from(decoded);
        if (!envMap.containsKey('v') && envMap['e2ee'] != 'v1') {
          throw const E2eeV2Exception('e2ee_required', 'Unencrypted SSE frame rejected in E2EE v2 mode');
        }
        final env = E2eeEnvelope.fromJson(envMap);
        final pt = await cipher.openEnvelope(
          expectedDir: E2eeDirection.h2c,
          expectedKind: E2eeFrameKind.sseEvent,
          envelope: env,
          isRevoked: isRevoked,
        );
        if (_disposed || !_running || gen != _gen) return;
        if (eventId.isNotEmpty) _lastEventId = eventId;
        final inner = jsonDecode(utf8.decode(pt));
        if (inner is Map<String, dynamic>) {
          if (inner['type'] == 'resync') {
            _resyncCount += 1;
            onResync?.call(inner);
          } else if (inner['type'] == 'revoked') {
            throw const E2eeV2Exception(
              'device_revoked',
              'Device revoked by host or relay',
              statusCode: 403,
            );
          } else {
            onEvent(inner);
          }
        }
      }

      await for (final line in utf8.decoder.bind(res).transform(const LineSplitter())) {
        if (_disposed || !_running || gen != _gen) return;
        if (line.isEmpty) {
          await flushEvent();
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
      if (_disposed || !_running || gen != _gen) return;
      await flushEvent();
      if (_disposed || !_running || gen != _gen || _state == SseConnectionState.revoked) return;
      _scheduleReconnect(gen);
    } catch (err) {
      if (_disposed || !_running || gen != _gen) return;
      _handleStreamError(err, gen);
    } finally {
      if (identical(_httpClient, client)) {
        _httpClient = null;
      }
      try {
        client.close(force: true);
      } catch (_) {}
    }
  }

  Object _parsePolicyError(int statusCode, String rawBody) {
    try {
      final decoded = jsonDecode(rawBody);
      if (decoded is Map) {
        final code = '${decoded['code'] ?? ''}'.trim();
        final msg = '${decoded['error'] ?? rawBody}'.trim();
        if (code.isNotEmpty) {
          return E2eeV2Exception(code, msg.isEmpty ? code : msg, statusCode: statusCode);
        }
      }
    } catch (_) {}
    if (statusCode == 426) {
      return E2eeV2Exception('upgrade_required', rawBody, statusCode: 426);
    }
    return HttpException('SSE HTTP $statusCode: $rawBody');
  }

  bool _isRevocationError(Object err) {
    if (err is E2eeV2Exception) {
      return err.code == 'device_revoked' ||
          err.code == 'host_revoked' ||
          err.code == 'account_revoked';
    }
    return false;
  }

  void _handleRevoked(Object reason, int gen) {
    if (_disposed || gen != _gen) return;
    _running = false;
    _stopConnectionOnly();
    _setState(SseConnectionState.revoked);
    onRevoked?.call(reason);
  }

  void _handleStreamError(Object err, int gen) {
    if (_disposed || !_running || gen != _gen) return;
    if (_isRevocationError(err)) {
      _handleRevoked(err, gen);
      return;
    }
    onError?.call(err);
    if (err is E2eeV2Exception && err.isFatalPolicy) {
      _running = false;
      _stopConnectionOnly();
      _setState(SseConnectionState.disconnected);
      return;
    }
    _scheduleReconnect(gen);
  }

  void _scheduleReconnect(int gen) {
    if (_disposed || !_running || gen != _gen || _state == SseConnectionState.revoked) return;
    _retryTimer?.cancel();
    final delay = _currentBackoff;
    final nextMs = (_currentBackoff.inMilliseconds * 2)
        .clamp(initialBackoff.inMilliseconds, maxBackoff.inMilliseconds);
    _currentBackoff = Duration(milliseconds: nextMs);
    _reconnectCount += 1;
    _setState(SseConnectionState.reconnecting);
    _retryTimer = Timer(delay, () {
      if (_disposed || !_running || gen != _gen) return;
      unawaited(_connectLoop(gen));
    });
  }
}
