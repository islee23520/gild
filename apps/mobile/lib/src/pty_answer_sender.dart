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
  bool? jsonPersonOnly;
  int cursorIndex = 0;
  int stepIndex = 0;
  String message = '';
  if (body.startsWith('{')) {
    try {
      final decoded = jsonDecode(body);
      if (decoded is Map) {
        if (decoded['personOnly'] is bool) jsonPersonOnly = decoded['personOnly'] as bool;
        final ci = decoded['cursorIndex'];
        if (ci is num && ci >= 0) cursorIndex = ci.toInt();
        final si = decoded['stepIndex'];
        if (si is num && si >= 0) stepIndex = si.toInt();
        final errStr = '${decoded['error'] ?? decoded['stderr'] ?? ''}'.trim();
        if (errStr.isNotEmpty) {
          if (jsonPersonOnly == null && RegExp(r'person_only', caseSensitive: false).hasMatch(errStr)) {
            jsonPersonOnly = true;
          }
          message = errStr;
        }
      }
    } catch (_) {}
  }
  final personOnly = jsonPersonOnly ?? RegExp(r'person_only', caseSensitive: false).hasMatch(raw);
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

final RegExp _ptyAnsiRe = RegExp(r'\x1b(?:\[[0-9;?]*[ -/]*[@-~]|\][^\x07\x1b]*(?:\x07|\x1b\\)|[@-Z\\-_])');
final RegExp _ptySubmitConfirmRe = RegExp(
  r'(?:submit\s+(?:answers?|all|responses?)|confirm\s+(?:and\s+)?(?:submit|answers?)|press\s+enter\s+to\s+(?:submit|confirm|continue)|enter\s+to\s+(?:submit|confirm)|review\s+your\s+answers|ready\s+to\s+submit|✓\s*submit\b|^[❯›▸>]\s*(?:✓\s*)?(?:(?:submit|confirm)\b|제출(?:\s|$))|답변\s*제출|제출하시겠습니까|확인\s*후\s*제출)',
  caseSensitive: false,
  multiLine: true,
);
final RegExp _ptyActiveWorkRe = RegExp(
  r'(?:^|\s)(?:[⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏⣾⣽⣻⢿⡿⣟⣯⣷]\s*(?:Generating|Thinking|Running|Reading|Editing|Searching|Executing|Building)|Generating\.\.\.|Thinking\.\.\.|Running command\.\.\.)',
  caseSensitive: false,
  multiLine: true,
);

bool needsPtySubmitConfirm(String rawOutput) {
  final clean = rawOutput.replaceAll(_ptyAnsiRe, '');
  if (clean.trim().isEmpty) return false;
  final tail = clean.split(RegExp(r'\r?\n')).map((l) => l.trim()).where((l) => l.isNotEmpty).toList();
  if (tail.isEmpty) return false;
  final recent = tail.length > 16 ? tail.sublist(tail.length - 16).join('\n') : tail.join('\n');
  if (_ptyActiveWorkRe.hasMatch(recent)) return false;
  return _ptySubmitConfirmRe.hasMatch(recent);
}

bool _isCancelOnlySteps(List<Map<String, dynamic>> steps) {
  if (steps.isEmpty) return false;
  final cancelRe = RegExp(r'^(?:esc|escape|ctrl[+-]c)$', caseSensitive: false);
  for (final st in steps) {
    if ('${st['type'] ?? 'keys'}' != 'keys') return false;
    final keys = ((st['keys'] as List?) ?? const []).map((e) => '$e'.trim()).where((e) => e.isNotEmpty).toList();
    if (keys.isEmpty || !keys.every(cancelRe.hasMatch)) return false;
  }
  return true;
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
  final addr = address.trim();
  if (addr.isEmpty || addr.startsWith('dori://') || steps.isEmpty) return;
  if (addr.startsWith('-') || !RegExp(r'^[A-Za-z0-9_.:@/-]+$').hasMatch(addr)) {
    throw ArgumentError.value(address, 'address', 'Invalid terminal address');
  }
  final liveCompleter = Completer<void>();
  final attachReadyCompleter = Completer<void>();
  var attached = false;
  var daReplied = false;
  var probeBuf = '';
  String? disconnectErr;
  final outputBuf = StringBuffer();
  late final PtySocketClient pty;
  pty = PtySocketClient(
    sessionProvider: (p) async {
      if (httpTransport != null && (httpTransport.isE2eeActive(p) || httpTransport.isE2eeRequired(p))) {
        return httpTransport.ensureE2eeSession(p);
      }
      return null;
    },
    onData: (chunk) {
      if (!attachReadyCompleter.isCompleted) {
        final combined = '$probeBuf$chunk';
        // Reply immediately to hc attach's Primary DA1 probe so attach finishes in ~65ms instead of stalling 600ms.
        if (!daReplied && combined.contains('\x1b[c')) {
          daReplied = true;
          pty.sendInput('\x1b[?62;22c');
        }
        if (combined.contains('\x1b[!p') || combined.contains('\x1b[2J')) {
          attached = true;
          probeBuf = '';
          attachReadyCompleter.complete();
        } else {
          probeBuf = combined.length > 64 ? combined.substring(combined.length - 64) : combined;
        }
      }
      outputBuf.write(chunk);
      if (outputBuf.length > 12000) {
        final tail = outputBuf.toString();
        outputBuf
          ..clear()
          ..write(tail.substring(tail.length - 6000));
      }
    },
    onMeta: (_, _, _, _) {},
    onState: (state, err) {
      if (state == PtyLinkState.live && !liveCompleter.isCompleted) {
        liveCompleter.complete();
      } else if (state == PtyLinkState.error || state == PtyLinkState.disconnected) {
        final msg = (err != null && err.trim().isNotEmpty) ? err.trim() : '터미널 PTY 연결이 종료되었습니다.';
        disconnectErr ??= msg;
        if (!liveCompleter.isCompleted) {
          liveCompleter.completeError(Exception(msg));
        }
        if (!attachReadyCompleter.isCompleted) {
          attachReadyCompleter.complete();
        }
      }
    },
  );
  Future<void> writeOrThrow(String seq) async {
    if (disconnectErr != null) throw Exception(disconnectErr);
    if (seq.isEmpty) return;
    await pty.sendInputAndFlush(seq);
    if (disconnectErr != null) throw Exception(disconnectErr);
  }
  try {
    await pty.connect(
      profile,
      addr,
      requireE2ee: httpTransport?.isE2eeRequired(profile),
      hostId: httpTransport?.currentHostId(profile),
    );
    await liveCompleter.future.timeout(
      connectTimeout,
      onTimeout: () => throw TimeoutException('터미널 PTY 연결 시간 초과'),
    );
    await attachReadyCompleter.future.timeout(
      const Duration(milliseconds: 1200),
      onTimeout: () => throw TimeoutException('터미널 PTY 어태치 응답 시간 초과'),
    );
    if (disconnectErr != null) throw Exception(disconnectErr);
    if (!attached) throw StateError('터미널 PTY 어태치가 완료되지 않았습니다.');
    await pty.flush();
    await Future<void>.delayed(const Duration(milliseconds: 80));
    if (disconnectErr != null) throw Exception(disconnectErr);
    for (var i = 0; i < steps.length; i++) {
      final st = steps[i];
      final type = '${st['type'] ?? 'keys'}';
      final shouldRetarget = st['retarget'] != false;
      final cursor = i == 0 ? initialCursor : 0;
      outputBuf.clear();
      if (type == 'write-in') {
        final rawNav = ((st['navKeys'] as List?) ?? const []).map((e) => '$e').toList();
        final nav = shouldRetarget ? retargetAnswerKeys(rawNav, cursor) : rawNav;
        for (var k = 0; k < nav.length; k++) {
          await writeOrThrow(encodeLogicalKeyToPtySeq(nav[k]));
          await Future<void>.delayed(Duration(milliseconds: _keySettleMs(nav[k])));
        }
        await Future<void>.delayed(const Duration(milliseconds: 220));
        final txt = '${st['text'] ?? ''}'.trim();
        if (txt.isNotEmpty) {
          await writeOrThrow('$txt\r');
        }
      } else if (type == 'text') {
        final txt = '${st['text'] ?? ''}'.trim();
        if (txt.isNotEmpty) {
          await writeOrThrow('$txt\r');
        }
      } else {
        final rawKeys = ((st['keys'] as List?) ?? const []).map((e) => '$e').toList();
        final keys = shouldRetarget ? retargetAnswerKeys(rawKeys, cursor) : rawKeys;
        for (var k = 0; k < keys.length; k++) {
          await writeOrThrow(encodeLogicalKeyToPtySeq(keys[k]));
          if (k + 1 < keys.length) {
            await Future<void>.delayed(Duration(milliseconds: _keySettleMs(keys[k])));
          }
        }
      }
      if (i + 1 < steps.length) {
        await Future<void>.delayed(const Duration(milliseconds: 360));
      }
    }
    // Check for multi-question Submit confirmation screen after eligible submissions (never after Esc/cancel or literal Enter).
    final hasLiteralStep = steps.any((s) => s['retarget'] == false);
    await Future<void>.delayed(const Duration(milliseconds: 340));
    if (disconnectErr != null) throw Exception(disconnectErr);
    if (!_isCancelOnlySteps(steps) && !hasLiteralStep && needsPtySubmitConfirm(outputBuf.toString())) {
      await writeOrThrow('\r');
      await Future<void>.delayed(const Duration(milliseconds: 360));
    } else {
      await Future<void>.delayed(const Duration(milliseconds: 160));
    }
    await pty.flush();
    if (disconnectErr != null) throw Exception(disconnectErr);
  } finally {
    pty.dispose();
  }
}
