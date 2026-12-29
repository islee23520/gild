import 'dart:async';
import 'dart:convert';
import 'api_client.dart';
import 'models.dart';
import 'pty_socket.dart';

typedef PtyAnswerDispatcher = Future<void> Function(
  String address,
  List<Map<String, dynamic>> steps, {
  int initialCursor,
});

class ParsedAnswerError {
  const ParsedAnswerError({
    this.statusCode,
    this.personOnly = false,
    this.cursorIndex = 0,
    this.stepIndex = 0,
    this.message = '',
  });

  final int? statusCode;
  final bool personOnly;
  final int cursorIndex;
  final int stepIndex;
  final String message;
}

const Map<String, String> _kLogicalKeyToPtySeq = {
  'up': '\x1b[A',
  'down': '\x1b[B',
  'right': '\x1b[C',
  'left': '\x1b[D',
  'enter': '\r',
  'return': '\r',
  'space': ' ',
  'tab': '\t',
  'shift-tab': '\x1b[Z',
  'shift+tab': '\x1b[Z',
  'esc': '\x1b',
  'escape': '\x1b',
  'backspace': '\x7f',
  'delete': '\x1b[3~',
  'home': '\x1b[H',
  'end': '\x1b[F',
  'pageup': '\x1b[5~',
  'pagedown': '\x1b[6~',
  'ctrl-c': '\x03',
  'ctrl+c': '\x03',
  'ctrl-d': '\x04',
  'ctrl+d': '\x04',
  'ctrl-l': '\x0c',
  'ctrl+l': '\x0c',
};

/// Encodes a logical key name (e.g. `down`, `enter`, `space`, `y`) to its VT/xterm PTY bytes.
String encodeLogicalKeyToPtySeq(String rawKey) {
  final trimmed = rawKey.trim();
  if (trimmed.isEmpty) return '';
  final lower = trimmed.toLowerCase();
  final mapped = _kLogicalKeyToPtySeq[lower];
  if (mapped != null) return mapped;
  if (trimmed.length == 1) return trimmed;
  return '';
}

/// Retargets leading `down` navigation keys relative to the live terminal cursor row.
List<String> retargetAnswerKeys(List<String> keys, int curCursor) {
  final list = [for (final k in keys) if (k.trim().isNotEmpty) k.trim()];
  if (list.isEmpty || curCursor <= 0) return list;
  var leadDown = 0;
  while (leadDown < list.length && list[leadDown].toLowerCase() == 'down') {
    leadDown += 1;
  }
  final rest = list.sublist(leadDown);
  if (rest.isEmpty) return list;
  final firstRest = rest.first.toLowerCase();
  if (firstRest != 'enter' && firstRest != 'return' && firstRest != 'space') return list;
  final delta = leadDown - curCursor;
  final nav = delta > 0
      ? List<String>.filled(delta, 'down')
      : (delta < 0 ? List<String>.filled(-delta, 'up') : const <String>[]);
  return [...nav, ...rest];
}

ParsedAnswerError parseAnswerErrorPayload(Object err) {
  final raw = '$err'.trim();
  int? statusCode;
  String body = raw;
  final httpMatch = RegExp(r'HTTP\s+(\d{3})\s*:\s*([\s\S]*)$').firstMatch(raw);
  if (httpMatch != null) {
    statusCode = int.tryParse(httpMatch.group(1) ?? '');
    body = (httpMatch.group(2) ?? '').trim();
  }
  bool personOnly = RegExp(r'person_only|personOnly', caseSensitive: false).hasMatch(raw);
  int cursorIndex = 0;
  int stepIndex = 0;
  String message = '';
  if (body.startsWith('{')) {
    try {
      final decoded = jsonDecode(body);
      if (decoded is Map) {
        if (decoded['personOnly'] == true) personOnly = true;
        final ci = decoded['cursorIndex'];
        if (ci is num && ci >= 0) cursorIndex = ci.toInt();
        final si = decoded['stepIndex'];
        if (si is num && si >= 0) stepIndex = si.toInt();
        final errStr = '${decoded['error'] ?? decoded['stderr'] ?? ''}'.trim();
        if (errStr.isNotEmpty) {
          if (RegExp(r'person_only', caseSensitive: false).hasMatch(errStr)) personOnly = true;
          message = errStr;
        }
      }
    } catch (_) {}
  }
  return ParsedAnswerError(
    statusCode: statusCode,
    personOnly: personOnly,
    cursorIndex: cursorIndex,
    stepIndex: stepIndex,
    message: message,
  );
}

bool isPersonOnlyError(Object err) => parseAnswerErrorPayload(err).personOnly;

/// Formats transport/HTTP/PTY failures into concise Korean copy (never raw `HttpException: HTTP 502: {...}`).
String formatAnswerDispatchError(Object err) {
  final parsed = parseAnswerErrorPayload(err);
  if (parsed.personOnly) {
    return '보안 질문은 터미널 연결로 응답해야 합니다. Term 탭에서 직접 선택해 주세요.';
  }
  if (parsed.message.isNotEmpty && !parsed.message.startsWith('{')) {
    return parsed.message;
  }
  final raw = '$err'.replaceFirst(RegExp(r'^(?:HttpException|Exception)\s*:\s*'), '').trim();
  if (parsed.statusCode == 502 || parsed.statusCode == 503 || parsed.statusCode == 504) {
    return '대상 터미널 응답이 지연되거나 연결되지 않았습니다. Term 탭에서 확인해 주세요.';
  }
  if (RegExp(r'SocketException|TimeoutException|HandshakeException', caseSensitive: false).hasMatch(raw)) {
    return '릴레이 연결이 불안정합니다. 잠시 후 다시 시도해 주세요.';
  }
  return raw.isEmpty ? '답변 전송에 실패했습니다. Term 탭에서 직접 선택해 주세요.' : raw;
}

int _keySettleMs(String key) {
  final k = key.toLowerCase();
  return (k == 'enter' || k == 'return' || k == 'space') ? 140 : 70;
}

/// Sends a human user's answer tap over Mobile's own authenticated interactive PTY WebSocket (`/api/pty/ws`).
Future<void> dispatchAnswerViaPty({
  required GatewayProfile profile,
  required String address,
  required List<Map<String, dynamic>> steps,
  int initialCursor = 0,
  HttpHerdrTransport? httpTransport,
  Duration connectTimeout = const Duration(seconds: 6),
}) async {
  if (address.isEmpty || address.startsWith('dori://') || steps.isEmpty) return;
  final liveCompleter = Completer<void>();
  late final PtySocketClient pty;
  pty = PtySocketClient(
    sessionProvider: (p) async {
      if (httpTransport != null && (httpTransport.isE2eeActive(p) || httpTransport.isE2eeRequired(p))) {
        return httpTransport.ensureE2eeSession(p);
      }
      return null;
    },
    onData: (_) {},
    onMeta: (_, _, _, _) {},
    onState: (state, err) {
      if (state == PtyLinkState.live && !liveCompleter.isCompleted) {
        liveCompleter.complete();
      } else if (state == PtyLinkState.error && !liveCompleter.isCompleted) {
        liveCompleter.completeError(Exception(err ?? '터미널 PTY 연결에 실패했습니다.'));
      }
    },
  );
  try {
    await pty.connect(
      profile,
      address,
      requireE2ee: httpTransport?.isE2eeRequired(profile),
      hostId: httpTransport?.currentHostId(profile),
    );
    await liveCompleter.future.timeout(
      connectTimeout,
      onTimeout: () => throw TimeoutException('터미널 PTY 연결 시간 초과'),
    );
    await Future<void>.delayed(const Duration(milliseconds: 180));
    for (var i = 0; i < steps.length; i++) {
      final st = steps[i];
      final type = '${st['type'] ?? 'keys'}';
      final cursor = i == 0 ? initialCursor : 0;
      if (type == 'write-in') {
        final rawNav = ((st['navKeys'] as List?) ?? const []).map((e) => '$e').toList();
        final nav = retargetAnswerKeys(rawNav, cursor);
        for (var k = 0; k < nav.length; k++) {
          final seq = encodeLogicalKeyToPtySeq(nav[k]);
          if (seq.isNotEmpty) pty.sendInput(seq);
          await Future<void>.delayed(Duration(milliseconds: _keySettleMs(nav[k])));
        }
        await Future<void>.delayed(const Duration(milliseconds: 220));
        final txt = '${st['text'] ?? ''}'.trim();
        if (txt.isNotEmpty) {
          pty.sendInput('$txt\r');
        }
      } else if (type == 'text') {
        final txt = '${st['text'] ?? ''}'.trim();
        if (txt.isNotEmpty) {
          pty.sendInput('$txt\r');
        }
      } else {
        final rawKeys = ((st['keys'] as List?) ?? const []).map((e) => '$e').toList();
        final keys = retargetAnswerKeys(rawKeys, cursor);
        for (var k = 0; k < keys.length; k++) {
          final seq = encodeLogicalKeyToPtySeq(keys[k]);
          if (seq.isNotEmpty) pty.sendInput(seq);
          if (k + 1 < keys.length) {
            await Future<void>.delayed(Duration(milliseconds: _keySettleMs(keys[k])));
          }
        }
      }
      if (i + 1 < steps.length) {
        await Future<void>.delayed(const Duration(milliseconds: 340));
      }
    }
    await Future<void>.delayed(const Duration(milliseconds: 240));
  } finally {
    pty.dispose();
  }
}
