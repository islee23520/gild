import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'models.dart';

enum PtyLinkState { disconnected, connecting, live, error }

/// Builds a ws:// or wss:// PTY attach endpoint URL from the active gateway profile.
Uri buildPtyWebSocketUri(GatewayProfile profile, String address, {int? cols, int? rows, bool observe = false}) {
  final base = Uri.parse(profile.cleanBaseUrl);
  final scheme = base.scheme == 'https' ? 'wss' : 'ws';
  final cleanPath = base.path.endsWith('/') ? base.path.substring(0, base.path.length - 1) : base.path;
  final qp = <String, String>{
    'address': address,
    if (cols != null && cols >= 40) 'cols': '$cols',
    if (rows != null && rows >= 12) 'rows': '$rows',
    if (observe) 'observe': '1',
  };
  return base.replace(scheme: scheme, path: '$cleanPath/api/pty/ws', queryParameters: qp);
}

/// Real-time WebSocket client streaming raw VT100/ANSI PTY bytes from `hc attach`.
class PtySocketClient {
  PtySocketClient({
    required this.onData,
    required this.onMeta,
    required this.onState,
  });

  final void Function(String chunk) onData;
  final void Function(int cols, int rows, int desktopCols, int desktopRows) onMeta;
  final void Function(PtyLinkState state, String? error) onState;

  WebSocket? _ws;
  StreamSubscription<dynamic>? _sub;
  Timer? _retryTimer;
  int _gen = 0;
  bool _disposed = false;
  GatewayProfile? _lastProfile;
  String? _lastAddress;

  Future<void> connect(GatewayProfile profile, String address, {int? cols, int? rows}) async {
    if (_disposed || address.isEmpty || address.startsWith('dori://')) return;
    _lastProfile = profile;
    _lastAddress = address;
    final gen = ++_gen;
    _closeSocketOnly();
    onState(PtyLinkState.connecting, null);
    try {
      final uri = buildPtyWebSocketUri(profile, address, cols: cols, rows: rows);
      final headers = <String, dynamic>{
        if (profile.token.trim().isNotEmpty) 'Authorization': 'Bearer ${profile.token.trim()}',
      };
      final ws = await WebSocket.connect(uri.toString(), headers: headers).timeout(const Duration(seconds: 10));
      if (_disposed || gen != _gen) {
        ws.close().ignore();
        return;
      }
      ws.pingInterval = const Duration(seconds: 20);
      _ws = ws;
      onState(PtyLinkState.live, null);
      _sub = ws.listen(
        (event) {
          if (_disposed || gen != _gen) return;
          if (event is List<int>) {
            onData(utf8.decode(event, allowMalformed: true));
          } else if (event is String) {
            _handleControl(event);
          }
        },
        onError: (Object err) {
          if (_disposed || gen != _gen) return;
          onState(PtyLinkState.error, '$err');
          _scheduleRetry(gen);
        },
        onDone: () {
          if (_disposed || gen != _gen) return;
          onState(PtyLinkState.disconnected, null);
          _scheduleRetry(gen);
        },
      );
    } catch (err) {
      if (_disposed || gen != _gen) return;
      onState(PtyLinkState.error, '$err');
      _scheduleRetry(gen);
    }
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
    _retryTimer?.cancel();
    _retryTimer = Timer(const Duration(seconds: 2), () {
      if (_disposed || gen != _gen || _lastProfile == null || _lastAddress == null) return;
      connect(_lastProfile!, _lastAddress!);
    });
  }

  void sendInput(String data) {
    final ws = _ws;
    if (ws == null || ws.readyState != WebSocket.open || data.isEmpty) return;
    ws.add(jsonEncode({'type': 'input', 'data': data}));
  }

  void sendResize(int cols, int rows) {
    final ws = _ws;
    if (ws == null || ws.readyState != WebSocket.open) return;
    ws.add(jsonEncode({'type': 'resize', 'cols': cols.clamp(40, 240), 'rows': rows.clamp(12, 100)}));
  }

  void _closeSocketOnly() {
    _retryTimer?.cancel();
    _retryTimer = null;
    _sub?.cancel();
    _sub = null;
    try {
      _ws?.close().ignore();
    } catch (_) {}
    _ws = null;
  }

  void dispose() {
    _disposed = true;
    _gen++;
    _closeSocketOnly();
  }
}
