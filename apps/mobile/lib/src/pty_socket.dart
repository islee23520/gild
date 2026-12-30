import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'e2ee_v2.dart';
import 'models.dart';

enum PtyLinkState { disconnected, connecting, live, error }

/// Builds a ws:// or wss:// PTY attach endpoint URL from the active gateway profile.
Uri buildPtyWebSocketUri(
  GatewayProfile profile,
  String address, {
  int? cols,
  int? rows,
  bool observe = false,
  String? e2eeVersion,
  String? hostId,
}) {
  final base = Uri.parse(profile.cleanBaseUrl);
  final scheme = base.scheme == 'https' ? 'wss' : 'ws';
  final cleanPath = base.path.endsWith('/') ? base.path.substring(0, base.path.length - 1) : base.path;
  final qp = <String, String>{
    'address': address,
    if (cols != null && cols >= 40) 'cols': '$cols',
    if (rows != null && rows >= 12) 'rows': '$rows',
    if (observe) 'observe': '1',
    if (e2eeVersion != null && e2eeVersion.isNotEmpty) 'e2ee': e2eeVersion,
    if (hostId != null && hostId.isNotEmpty) 'hostId': hostId,
  };
  return base.replace(scheme: scheme, path: '$cleanPath/api/pty/ws', queryParameters: qp);
}

class _PtyUtf8Sink implements Sink<String> {
  _PtyUtf8Sink(this._onChunk);
  final void Function(String chunk) _onChunk;

  @override
  void add(String data) {
    if (data.isNotEmpty) _onChunk(data);
  }

  @override
  void close() {}
}

/// Real-time WebSocket client streaming raw VT100/ANSI PTY bytes from `hc attach`.
class PtySocketClient {
  PtySocketClient({
    required this.onData,
    required this.onMeta,
    required this.onState,
    this.e2eeCipher,
    this.requireE2ee = false,
    this.useCompactBinary = true,
    this.streamId = 'pty_ch_1',
    this.hostId,
    this.observe = false,
    this.isRevoked,
    this.sessionProvider,
  });

  final void Function(String chunk) onData;
  final void Function(int cols, int rows, int desktopCols, int desktopRows) onMeta;
  final void Function(PtyLinkState state, String? error) onState;
  final E2eeSessionCipher? e2eeCipher;
  final bool requireE2ee;
  final bool useCompactBinary;
  final String streamId;
  final String? hostId;
  final bool observe;
  final bool Function()? isRevoked;
  final Future<E2eeSessionCipher?> Function(GatewayProfile profile)? sessionProvider;

  WebSocket? _ws;
  StreamSubscription<dynamic>? _sub;
  ByteConversionSink? _utf8InSink;
  Timer? _retryTimer;
  E2eeSessionCipher? _activeCipher;
  bool _activeRequireE2ee = false;
  bool _fatalPolicyError = false;
  Future<void> _sendChain = Future<void>.value();
  Future<void> _recvChain = Future<void>.value();
  String _pendingInputBuf = '';
  bool _inputFlushScheduled = false;
  int _gen = 0;
  bool _disposed = false;
  GatewayProfile? _lastProfile;
  String? _lastAddress;
  String? _lastHostId;
  bool? _lastObserve;
  E2eeSessionCipher? _lastExplicitCipher;
  bool? _lastExplicitRequireE2ee;

  Future<void> connect(
    GatewayProfile profile,
    String address, {
    int? cols,
    int? rows,
    E2eeSessionCipher? e2eeCipher,
    bool? requireE2ee,
    bool? observe,
    String? hostId,
  }) async {
    if (_disposed || address.isEmpty || address.startsWith('dori://')) return;
    _lastProfile = profile;
    _lastAddress = address;
    _lastHostId = hostId ?? this.hostId;
    _lastObserve = observe ?? this.observe;
    _lastExplicitCipher = e2eeCipher;
    _lastExplicitRequireE2ee = requireE2ee;
    final gen = ++_gen;
    _fatalPolicyError = false;
    _activeCipher = null;
    _activeRequireE2ee = false;
    _pendingInputBuf = '';
    _inputFlushScheduled = false;
    _closeSocketOnly();
    onState(PtyLinkState.connecting, null);

    E2eeSessionCipher? cipher = e2eeCipher ?? this.e2eeCipher;
    if (cipher == null && sessionProvider != null) {
      try {
        cipher = await sessionProvider!(profile);
      } catch (err) {
        if (_disposed || gen != _gen) return;
        _fatalPolicyError = err is E2eeV2Exception && err.isFatalPolicy;
        onState(PtyLinkState.error, '$err');
        if (!_fatalPolicyError) _scheduleRetry(gen);
        return;
      }
      if (_disposed || gen != _gen) return;
    }

    final strictE2ee = (requireE2ee ?? this.requireE2ee) || cipher != null;
    if (strictE2ee && cipher == null) {
      _fatalPolicyError = true;
      onState(
        PtyLinkState.error,
        const E2eeV2Exception(
          'e2ee_required',
          'E2EE v2 session required for PTY stream',
          statusCode: 403,
        ).toString(),
      );
      return;
    }
    _activeCipher = cipher;
    _activeRequireE2ee = strictE2ee;

    try {
      final effHostId = _lastHostId;
      final uri = buildPtyWebSocketUri(
        profile,
        address,
        cols: cols,
        rows: rows,
        observe: _lastObserve ?? false,
        e2eeVersion: cipher != null ? kGildE2eeV2Suite : null,
        hostId: effHostId,
      );
      final headers = <String, dynamic>{
        if (profile.token.trim().isNotEmpty) 'Authorization': 'Bearer ${profile.token.trim()}',
        if (cipher != null) 'X-Gild-E2EE': kGildE2eeV2Suite,
        if (effHostId != null && effHostId.isNotEmpty) 'X-Gild-Host': effHostId,
      };
      final ws = await WebSocket.connect(uri.toString(), headers: headers).timeout(const Duration(seconds: 10));
      if (_disposed || gen != _gen) {
        ws.close().ignore();
        return;
      }
      ws.pingInterval = const Duration(seconds: 20);
      _ws = ws;
      _utf8InSink = const Utf8Decoder(allowMalformed: true).startChunkedConversion(
        _PtyUtf8Sink((chunk) {
          if (!_disposed && gen == _gen) onData(chunk);
        }),
      );
      onState(PtyLinkState.live, null);
      _sub = ws.listen(
        (event) {
          if (_disposed || gen != _gen) return;
          if (_activeRequireE2ee) {
            _recvChain = _recvChain
                .then((_) => _handleEncryptedIncoming(event, gen))
                .catchError((_) {});
          } else if (event is List<int>) {
            _decodePtyBytes(event);
          } else if (event is String) {
            _handleControl(event);
          }
        },
        onError: (Object err) {
          if (_disposed || gen != _gen) return;
          onState(PtyLinkState.error, '$err');
          if (!_fatalPolicyError) _scheduleRetry(gen);
        },
        onDone: () {
          if (_disposed || gen != _gen) return;
          if (_fatalPolicyError) return;
          onState(PtyLinkState.disconnected, null);
          _scheduleRetry(gen);
        },
      );
    } catch (err) {
      if (_disposed || gen != _gen) return;
      final mapped = _mapUpgradeError(err);
      _fatalPolicyError = mapped is E2eeV2Exception && mapped.isFatalPolicy;
      onState(PtyLinkState.error, '$mapped');
      if (!_fatalPolicyError) _scheduleRetry(gen);
    }
  }

  Object _mapUpgradeError(Object err) {
    final msg = '$err';
    if (msg.contains('426')) {
      return E2eeV2Exception('upgrade_required', msg, statusCode: 426);
    }
    if (msg.contains('403')) {
      return E2eeV2Exception('e2ee_required', msg, statusCode: 403);
    }
    return err;
  }

  Future<void> _handleEncryptedIncoming(dynamic event, int gen) async {
    if (_disposed || _fatalPolicyError || gen != _gen) return;
    final cipher = _activeCipher;
    if (cipher == null) {
      _failPolicy(
        gen,
        const E2eeV2Exception('e2ee_required', 'Missing E2EE v2 session cipher', statusCode: 403),
      );
      return;
    }
    try {
      final E2eeEnvelope env;
      if (event is List<int>) {
        env = decodeCompactPtyFrame(event);
      } else if (event is String) {
        final decoded = jsonDecode(event);
        if (decoded is! Map) {
          throw const E2eeV2Exception('e2ee_required', 'Unencrypted PTY text frame rejected');
        }
        final map = Map<String, dynamic>.from(decoded);
        if (map['type'] == 'error' && map['code'] is String) {
          throw E2eeV2Exception(
            '${map['code']}',
            '${map['error'] ?? map['code']}',
          );
        }
        final inner = map['type'] == 'e2ee_frame' ? map['e2ee'] : map;
        if (inner is! Map) {
          throw const E2eeV2Exception('e2ee_required', 'Unencrypted PTY envelope rejected');
        }
        env = E2eeEnvelope.fromJson(Map<String, dynamic>.from(inner));
      } else {
        throw const E2eeV2Exception('invalid_frame', 'Unsupported PTY WebSocket frame type');
      }
      final plaintext = await cipher.openEnvelope(
        expectedDir: E2eeDirection.h2c,
        envelope: env,
        isRevoked: isRevoked,
      );
      if (_disposed || _fatalPolicyError || gen != _gen) return;
      if (env.kind == E2eeFrameKind.ptyData) {
        _decodePtyBytes(plaintext);
      } else if (env.kind == E2eeFrameKind.ptyCtrl) {
        _handleControl(utf8.decode(plaintext));
      } else {
        throw E2eeV2Exception('auth_failed', 'Unexpected PTY frame kind: ${env.kind.wireName}');
      }
    } catch (err) {
      if (_disposed || gen != _gen) return;
      final ex = err is E2eeV2Exception
          ? err
          : E2eeV2Exception('e2ee_required', 'Rejected non-E2EE PTY frame: $err');
      _failPolicy(gen, ex);
    }
  }

  void _failPolicy(int gen, E2eeV2Exception err) {
    if (_disposed || gen != _gen) return;
    _gen++;
    _fatalPolicyError = true;
    _activeCipher = null;
    _activeRequireE2ee = false;
    _pendingInputBuf = '';
    _inputFlushScheduled = false;
    _closeSocketOnly();
    onState(PtyLinkState.error, '$err');
  }

  void _handleControl(String raw) {
    try {
      final decoded = jsonDecode(raw);
      if (decoded is! Map) return;
      if (decoded['type'] == 'meta') {
        final cols = (decoded['cols'] as num?)?.toInt() ?? 100;
        final rows = (decoded['rows'] as num?)?.toInt() ?? 32;
        final dCols = (decoded['desktopCols'] as num?)?.toInt() ?? cols;
        final dRows = (decoded['desktopRows'] as num?)?.toInt() ?? rows;
        onMeta(cols, rows, dCols, dRows);
      }
    } catch (_) {}
  }

  void _scheduleRetry(int gen) {
    if (_fatalPolicyError) return;
    _retryTimer?.cancel();
    _retryTimer = Timer(const Duration(seconds: 2), () {
      if (_disposed || _fatalPolicyError || gen != _gen || _lastProfile == null || _lastAddress == null) return;
      connect(
        _lastProfile!,
        _lastAddress!,
        e2eeCipher: _lastExplicitCipher,
        requireE2ee: _lastExplicitRequireE2ee,
        observe: _lastObserve,
        hostId: _lastHostId,
      );
    });
  }

  void sendControl(Map<String, dynamic> payload) {
    if (_disposed || _fatalPolicyError) return;
    final ws = _ws;
    if (ws == null || ws.readyState != WebSocket.open) return;
    final cipher = _activeCipher;
    if (_activeRequireE2ee || cipher != null) {
      if (cipher == null) {
        onState(
          PtyLinkState.error,
          const E2eeV2Exception('e2ee_required', 'Cannot send unencrypted PTY frame').toString(),
        );
        return;
      }
      final gen = _gen;
      _sendChain = _sendChain.then((_) async {
        if (_disposed || gen != _gen || ws.readyState != WebSocket.open) return;
        final env = await cipher.sealEnvelope(
          dir: E2eeDirection.c2h,
          kind: E2eeFrameKind.ptyCtrl,
          streamId: streamId,
          plaintext: utf8.encode(jsonEncode(payload)),
        );
        if (_disposed || gen != _gen || ws.readyState != WebSocket.open) return;
        if (useCompactBinary) {
          ws.add(encodeCompactPtyFrame(env));
        } else {
          ws.add(jsonEncode(<String, dynamic>{'type': 'e2ee_frame', 'e2ee': env.toJson()}));
        }
      }).catchError((Object err) {
        if (!_disposed && gen == _gen) {
          onState(PtyLinkState.error, '$err');
        }
      });
      return;
    }
    ws.add(jsonEncode(payload));
  }

  Future<void> flush() => _sendChain;

  Future<void> sendInputAndFlush(String data) async {
    if (data.isEmpty) return;
    final ws = _ws;
    if (_disposed || _fatalPolicyError || ws == null || ws.readyState != WebSocket.open) {
      throw StateError('터미널 PTY 연결이 종료되었습니다.');
    }
    if (!_activeRequireE2ee && _activeCipher == null) {
      ws.add(jsonEncode(<String, dynamic>{'type': 'input', 'data': data}));
      return;
    }
    Object? writeErr;
    final gen = _gen;
    final op = _sendChain.then((_) async {
      if (_disposed || gen != _gen || ws.readyState != WebSocket.open) {
        throw StateError('터미널 PTY 연결이 종료되었습니다.');
      }
      final cipher = _activeCipher;
      if (cipher == null) {
        throw const E2eeV2Exception('e2ee_required', 'Cannot send unencrypted PTY frame');
      }
      final env = await cipher.sealEnvelope(
        dir: E2eeDirection.c2h,
        kind: E2eeFrameKind.ptyCtrl,
        streamId: streamId,
        plaintext: utf8.encode(jsonEncode(<String, dynamic>{'type': 'input', 'data': data})),
      );
      if (_disposed || gen != _gen || ws.readyState != WebSocket.open) {
        throw StateError('터미널 PTY 연결이 종료되었습니다.');
      }
      if (useCompactBinary) {
        ws.add(encodeCompactPtyFrame(env));
      } else {
        ws.add(jsonEncode(<String, dynamic>{'type': 'e2ee_frame', 'e2ee': env.toJson()}));
      }
    });
    _sendChain = op.catchError((Object err) {
      writeErr = err;
      if (!_disposed && gen == _gen) {
        onState(PtyLinkState.error, '$err');
      }
    });
    await _sendChain;
    if (writeErr != null) throw writeErr!;
  }

  void sendInput(String data) {
    if (data.isEmpty || _disposed || _fatalPolicyError) return;
    final ws = _ws;
    if (ws == null || ws.readyState != WebSocket.open) return;
    if (!_activeRequireE2ee && _activeCipher == null) {
      ws.add(jsonEncode(<String, dynamic>{'type': 'input', 'data': data}));
      return;
    }
    _pendingInputBuf += data;
    if (_inputFlushScheduled) return;
    _inputFlushScheduled = true;
    final gen = _gen;
    _sendChain = _sendChain.then((_) async {
      if (_disposed || gen != _gen) return;
      _inputFlushScheduled = false;
      final batch = _pendingInputBuf;
      _pendingInputBuf = '';
      if (batch.isEmpty || ws.readyState != WebSocket.open) return;
      final cipher = _activeCipher;
      if (cipher == null) {
        onState(
          PtyLinkState.error,
          const E2eeV2Exception('e2ee_required', 'Cannot send unencrypted PTY frame').toString(),
        );
        return;
      }
      final env = await cipher.sealEnvelope(
        dir: E2eeDirection.c2h,
        kind: E2eeFrameKind.ptyCtrl,
        streamId: streamId,
        plaintext: utf8.encode(jsonEncode(<String, dynamic>{'type': 'input', 'data': batch})),
      );
      if (_disposed || gen != _gen || ws.readyState != WebSocket.open) return;
      if (useCompactBinary) {
        ws.add(encodeCompactPtyFrame(env));
      } else {
        ws.add(jsonEncode(<String, dynamic>{'type': 'e2ee_frame', 'e2ee': env.toJson()}));
      }
    }).catchError((Object err) {
      if (!_disposed && gen == _gen) {
        _inputFlushScheduled = false;
        onState(PtyLinkState.error, '$err');
      }
    });
  }

  void sendResize(int cols, int rows) {
    sendControl(<String, dynamic>{
      'type': 'resize',
      'cols': cols.clamp(24, 240),
      'rows': rows.clamp(8, 100),
    });
  }

  void sendCredit(int bytes) {
    if (bytes <= 0) return;
    sendControl(<String, dynamic>{'type': 'credit', 'bytes': bytes});
  }

  void _decodePtyBytes(List<int> bytes) {
    if (bytes.isEmpty || _disposed || _fatalPolicyError) return;
    final sink = _utf8InSink;
    if (sink == null) return;
    sink.add(bytes);
  }

  void _closeSocketOnly() {
    _retryTimer?.cancel();
    _retryTimer = null;
    _sub?.cancel();
    _sub = null;
    try {
      _utf8InSink?.close();
    } catch (_) {}
    _utf8InSink = null;
    try {
      _ws?.close().ignore();
    } catch (_) {}
    _ws = null;
  }

  void disconnect() {
    _gen++;
    _lastProfile = null;
    _lastAddress = null;
    _lastExplicitCipher = null;
    _lastExplicitRequireE2ee = null;
    _activeCipher = null;
    _activeRequireE2ee = false;
    _pendingInputBuf = '';
    _inputFlushScheduled = false;
    _closeSocketOnly();
    if (!_disposed) onState(PtyLinkState.disconnected, null);
  }

  void dispose() {
    _disposed = true;
    _gen++;
    _pendingInputBuf = '';
    _inputFlushScheduled = false;
    _closeSocketOnly();
  }
}
