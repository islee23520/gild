import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'dart:typed_data';
import 'models.dart';

Uri buildVoiceLiveWebSocketUri(
  GatewayProfile profile, {
  required String mode,
  required String address,
  String lang = 'ko-KR',
  String? ticket,
}) {
  final base = Uri.parse(profile.cleanBaseUrl);
  final scheme = base.scheme == 'https' ? 'wss' : 'ws';
  final cleanPath = base.path.endsWith('/') ? base.path.substring(0, base.path.length - 1) : base.path;
  final qp = <String, String>{
    'mode': mode,
    'address': address,
    'lang': lang,
    if (ticket != null && ticket.trim().isNotEmpty) 'ticket': ticket.trim(),
  };
  return base.replace(scheme: scheme, path: '$cleanPath/api/voice/ws', queryParameters: qp);
}

abstract class VoiceLiveTransport {
  bool get isConnected;

  Future<void> connect(
    GatewayProfile profile, {
    required String mode,
    required String address,
    String lang = 'ko-KR',
    String? ticket,
    required void Function(Uint8List pcmBytes) onAudio,
    required void Function(Map<String, dynamic> event) onEvent,
    required void Function(String? reason) onClosed,
  });

  void sendAudio(Uint8List pcmBytes);

  void sendJson(Map<String, dynamic> payload);

  Future<void> close();
}

class WsVoiceLiveTransport implements VoiceLiveTransport {
  WebSocket? _ws;
  StreamSubscription<dynamic>? _sub;
  int _gen = 0;

  @override
  bool get isConnected => _ws != null && _ws!.readyState == WebSocket.open;

  @override
  Future<void> connect(
    GatewayProfile profile, {
    required String mode,
    required String address,
    String lang = 'ko-KR',
    String? ticket,
    required void Function(Uint8List pcmBytes) onAudio,
    required void Function(Map<String, dynamic> event) onEvent,
    required void Function(String? reason) onClosed,
  }) async {
    await close();
    final gen = ++_gen;
    final uri = buildVoiceLiveWebSocketUri(
      profile,
      mode: mode,
      address: address,
      lang: lang,
      ticket: ticket,
    );
    final headers = <String, dynamic>{
      if (profile.token.trim().isNotEmpty) 'Authorization': 'Bearer ${profile.token.trim()}',
    };
    final ws = await WebSocket.connect(uri.toString(), headers: headers).timeout(const Duration(seconds: 12));
    if (gen != _gen) {
      unawaited(ws.close());
      return;
    }
    ws.pingInterval = const Duration(seconds: 15);
    _ws = ws;
    var closedNotified = false;
    void notifyClosed(String? reason) {
      if (closedNotified || gen != _gen) return;
      closedNotified = true;
      _ws = null;
      _sub = null;
      onClosed(reason);
    }

    _sub = ws.listen(
      (dynamic frame) {
        if (gen != _gen) return;
        if (frame is Uint8List) {
          onAudio(frame);
        } else if (frame is List<int>) {
          onAudio(Uint8List.fromList(frame));
        } else if (frame is String) {
          try {
            final decoded = jsonDecode(frame);
            if (decoded is Map) {
              onEvent(Map<String, dynamic>.from(decoded));
            }
          } catch (_) {}
        }
      },
      onError: (Object err) {
        notifyClosed('$err');
      },
      onDone: () {
        notifyClosed(ws.closeReason);
      },
      cancelOnError: true,
    );
  }

  @override
  void sendAudio(Uint8List pcmBytes) {
    final ws = _ws;
    if (ws == null || ws.readyState != WebSocket.open || pcmBytes.isEmpty) return;
    try {
      ws.add(pcmBytes);
    } catch (_) {}
  }

  @override
  void sendJson(Map<String, dynamic> payload) {
    final ws = _ws;
    if (ws == null || ws.readyState != WebSocket.open) return;
    try {
      ws.add(jsonEncode(payload));
    } catch (_) {}
  }

  @override
  Future<void> close() async {
    _gen++;
    final sub = _sub;
    final ws = _ws;
    _sub = null;
    _ws = null;
    try {
      await sub?.cancel();
    } catch (_) {}
    try {
      await ws?.close();
    } catch (_) {}
  }
}
