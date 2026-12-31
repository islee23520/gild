import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'dart:typed_data';
import 'models.dart';

const String kDefaultGeminiLiveModel = 'models/gemini-2.5-flash-native-audio-preview-12-2025';
const String kGeminiLiveWsEndpoint =
    'wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent';

typedef VoiceToolCallHandler = Future<Map<String, dynamic>> Function(
  String name,
  Map<String, dynamic> args,
  String targetAddress,
);

typedef RawWebSocketConnector = Future<WebSocket> Function(
  String url, {
  Map<String, dynamic>? headers,
});

String normalizeVoiceLiveLang(String? raw) {
  final s = (raw ?? '').trim().toLowerCase();
  if (s == 'en' || s.startsWith('en-') || s.startsWith('en_')) return 'en-US';
  if (s == 'ja' || s.startsWith('ja-') || s.startsWith('ja_')) return 'ja-JP';
  return 'ko-KR';
}

List<String> buildDirectGeminiLangLockLines(String lang) {
  final norm = normalizeVoiceLiveLang(lang);
  if (norm == 'en-US') {
    return const [
      'LANGUAGE LOCK (en-US): Respond ONLY in concise, natural English (1-2 spoken sentences) for every voice turn.',
      'Do NOT switch languages even if tool outputs, logs, code, or paths contain other languages, unless the user explicitly asks.',
    ];
  }
  if (norm == 'ja-JP') {
    return const [
      'LANGUAGE LOCK (ja-JP): すべての音声応答は必ず自然な日本語で1〜2文以内に簡潔に話してください。',
      'ツール出力・ログ・コード・パスが英語でも、ユーザーが明示的に別言語を求めない限り英語へ切り替えないでください。',
    ];
  }
  return const [
    'LANGUAGE LOCK (ko-KR): 모든 음성 답변은 반드시 자연스러운 한국어로 1~2문장 이내로 간결하게 말하세요.',
    '도구 출력·로그·코드·파일 경로·헤더가 영어여도, 사용자가 명시적으로 다른 언어를 요청하지 않는 한 절대 영어로 응답하지 마세요.',
  ];
}

String stripAnsiEscapes(String raw) =>
    raw.replaceAll(RegExp(r'\x1b\[[0-9;?]*[ -/]*[@-~]'), '');

String _compactSingleLine(String raw, int maxLen) {
  final clean = stripAnsiEscapes(raw).replaceAll(RegExp(r'\s+'), ' ').trim();
  if (clean.length <= maxLen) return clean;
  return '${clean.substring(0, maxLen)}…';
}

/// Builds a compact, live session snapshot so mobile Gemini Live stays grounded
/// in the real host coding session without requiring the desktop Antigravity library.
String buildVoiceSessionContextBrief({
  TerminalSession? session,
  String address = '',
  String fallbackName = '',
  List<ChatTurn> turns = const [],
  String rawScreen = '',
  PendingPrompt? pendingPrompt,
  int maxTurns = 6,
  int maxChars = 2400,
}) {
  final buf = StringBuffer();
  final resolvedAddr = (session?.address.isNotEmpty == true ? session!.address : address).trim();
  final resolvedName = (session?.effectiveName.isNotEmpty == true ? session!.effectiveName : fallbackName).trim();
  final ws = (session?.workspace ?? '').trim();
  final machine = (session?.machine ?? '').trim();
  final provider = (session?.provider ?? '').trim();
  final status = (session?.status ?? '').trim();
  final cwd = (session?.cwd ?? '').trim();

  buf.writeln('Session: ${resolvedName.isEmpty ? (resolvedAddr.isEmpty ? 'unspecified' : resolvedAddr) : resolvedName}');
  if (resolvedAddr.isNotEmpty) buf.writeln('Address: $resolvedAddr');
  if (ws.isNotEmpty) buf.writeln('Workspace: $ws');
  if (machine.isNotEmpty) buf.writeln('Machine: $machine');
  if (provider.isNotEmpty) buf.writeln('Provider: $provider${status.isNotEmpty ? ' ($status)' : ''}');
  if (cwd.isNotEmpty) buf.writeln('CWD: $cwd');

  if (pendingPrompt != null) {
    final title = _compactSingleLine(pendingPrompt.title, 200);
    buf.writeln('Pending Prompt (${pendingPrompt.kind}): $title');
    if (pendingPrompt.questions.isNotEmpty) {
      for (final q in pendingPrompt.questions.take(2)) {
        buf.writeln('  Q: ${_compactSingleLine(q.question, 160)}');
        if (q.options.isNotEmpty) {
          final opts = q.options.take(4).map((o) => '${o.index}:${_compactSingleLine(o.label, 50)}').join(' | ');
          buf.writeln('  Options: $opts');
        }
      }
    } else if (pendingPrompt.options.isNotEmpty) {
      final opts = pendingPrompt.options.take(4).map((o) => '${o.index}:${_compactSingleLine(o.label, 50)}').join(' | ');
      buf.writeln('  Options: $opts');
    }
  }

  final nonEmptyTurns = turns.where((t) => t.text.trim().isNotEmpty || t.workSummary.trim().isNotEmpty).toList();
  if (nonEmptyTurns.isNotEmpty) {
    buf.writeln('Recent Session Turns:');
    final slice = nonEmptyTurns.length > maxTurns
        ? nonEmptyTurns.sublist(nonEmptyTurns.length - maxTurns)
        : nonEmptyTurns;
    for (final t in slice) {
      final role = t.role == 'user' ? 'User' : (t.role == 'agent' ? 'Agent' : t.role);
      final body = t.text.trim().isNotEmpty ? t.text.trim() : t.workSummary.trim();
      buf.writeln('- [$role] ${_compactSingleLine(body, 320)}');
    }
  } else if (rawScreen.trim().isNotEmpty) {
    final lines = stripAnsiEscapes(rawScreen)
        .split(RegExp(r'\r?\n'))
        .map((l) => l.trim())
        .where((l) => l.isNotEmpty)
        .toList();
    if (lines.isNotEmpty) {
      final tail = (lines.length > 10 ? lines.sublist(lines.length - 10) : lines).join(' / ');
      buf.writeln('Terminal Tail: ${_compactSingleLine(tail, 700)}');
    }
  }

  final out = buf.toString().trim();
  if (out.length <= maxChars) return out;
  return '${out.substring(0, maxChars)}…';
}

Map<String, dynamic> buildDirectGeminiSetupPayload({
  String model = kDefaultGeminiLiveModel,
  String voiceName = 'Aoede',
  required String address,
  String lang = 'ko-KR',
  bool voiceFocus = true,
  String sessionContext = '',
}) {
  final norm = normalizeVoiceLiveLang(lang);
  final roleLine = switch (norm) {
    'en-US' => 'You are the Gild connected voice bridge for the live host session (${address.isEmpty ? 'unspecified' : address}). You are NOT an independent chatbot.',
    'ja-JP' => 'あなたはライブホストセッション(${address.isEmpty ? '未指定' : address})に接続された Gild 音声ブリッジです。独立したチャットボットではありません。',
    _ => '당신은 라이브 호스트 작업 세션(${address.isEmpty ? '미지정' : address})에 직접 연결된 Gild 음성 브리지입니다. 독립적인 일반 챗봇이 아닙니다.',
  };
  final groundingLine = switch (norm) {
    'en-US' => 'SESSION GROUNDING (CRITICAL): Always stay grounded in the live session context below and subsequent [Session Update] messages. NEVER act on your own, invent actions, claim you edited code/ran commands directly, or ignore what the active session is currently doing. If the user asks about status or gives an instruction, ground your answer in the live session context and/or invoke read_session_status or send_to_session so the host agent executes it.',
    'ja-JP' => 'SESSION GROUNDING (必須): 必ず下記のライブセッション文脈と後続の [Session Update] に基づいて応答してください。勝手に別行動したり、実行していない作業を完了したと装わないでください。状況確認や作業指示は必ず read_session_status / send_to_session を通じてホストセッションと連動させてください。',
    _ => 'SESSION GROUNDING (필수): 반드시 아래 [현재 세션 컨텍스트]와 이후 전달되는 [세션 업데이트]에 근거해 대화하세요. 세션 맥락을 무시하고 독단적으로 행동하거나, 직접 코드를 수정·실행한 것처럼 꾸며내지 마세요. 현재 작업 확인·코딩 지시·질문 응답은 반드시 실제 세션 맥락을 기준으로 답하고, 필요한 작업은 read_session_status / send_to_session / send_keys_to_session 도구로 호스트 세션에 직접 전달하세요.',
  };
  final continuousQaLine = switch (norm) {
    'en-US' => 'CONTINUOUS Q&A RESPONSE (CRITICAL): Even in voice mode, you MUST continuously react to every user answer to a question and every follow-up turn. Whenever the user answers a pending question or replies to your prompt, immediately forward/apply it via send_to_session (or send_keys_to_session), briefly confirm, and keep reacting continuously to subsequent answers and host replies — never go silent or stop responding after one answer.',
    'ja-JP' => 'CONTINUOUS Q&A RESPONSE (必須): 音声モードでも、質問に対するユーザーの回答や後続の応答に継続的に反応してください。回答を受け取ったら即座に send_to_session 等でホストセッションへ伝え、簡潔に確認した上で次の質問・回答にも切れ目なく応答を続けてください。',
    _ => 'CONTINUOUS Q&A RESPONSE (필수): 보이스 모드에서도 질문에 대한 사용자의 답변과 이어지는 후속 답변에 지속적으로 반응해야 합니다. 사용자가 질문에 답하거나 추가 의사를 밝히면 즉시 send_to_session(또는 send_keys_to_session)으로 호스트 세션에 반영하고 짧게 확인한 뒤, 다음 호스트 응답·질문과 사용자의 후속 답변에도 끊김 없이 계속 반응하세요. 한 번 답하고 침묵하거나 반응을 멈추지 마세요.',
  };
  final toolLine = switch (norm) {
    'en-US' => 'Use read_session_status, send_to_session, send_keys_to_session, list_sessions, or switch_session whenever the user asks for fresh status, sends coding instructions, answers a pending prompt, interrupts a session, or switches sessions.',
    'ja-JP' => '最新の状況確認・指示送信・中断・セッション切替を求められたら read_session_status / send_to_session / send_keys_to_session / list_sessions / switch_session を実行して簡潔に伝えてください。',
    _ => '사용자가 최신 작업 상태 확인, 코드·작업 지시, 대기 중인 질문 응답, 중단(escape), 또는 세션 전환을 요청하면 제공된 도구(read_session_status, send_to_session, send_keys_to_session, list_sessions, switch_session)를 즉시 호출하고 결과를 짧게 말해 주세요.',
  };
  final focusLine = !voiceFocus
      ? ''
      : switch (norm) {
          'en-US' => 'VOICE FOCUS: The user may be watching videos or in a noisy room. Respond ONLY to direct close-mic instructions from the owner and ignore TV/video dialogue or background chatter.',
          'ja-JP' => 'VOICE FOCUS: 動画音声や周囲の会話は無視し、オーナーの直接の音声指示のみに応答してください。',
          _ => 'VOICE FOCUS: 사용자가 영상·유튜브·TV를 보고 있거나 주변에 소음이 있을 수 있습니다. 마이크 가까이서 직접 말하는 오너의 지시에만 반응하고, 영상 대사·내레이션·주변 대화는 무시하세요.',
        };
  final cleanCtx = sessionContext.trim();
  final contextBlock = cleanCtx.isEmpty
      ? ''
      : switch (norm) {
          'en-US' => '[Current Live Session Context]\n$cleanCtx',
          'ja-JP' => '[現在のライブセッション文脈]\n$cleanCtx',
          _ => '[현재 세션 컨텍스트]\n$cleanCtx',
        };
  return {
    'setup': {
      'model': model,
      'generationConfig': {
        'responseModalities': ['AUDIO'],
        'speechConfig': {
          'voiceConfig': {
            'prebuiltVoiceConfig': {'voiceName': voiceName},
          },
        },
      },
      'realtimeInputConfig': {
        'automaticActivityDetection': {
          'disabled': false,
          'startOfSpeechSensitivity': voiceFocus ? 'START_SENSITIVITY_LOW' : 'START_SENSITIVITY_HIGH',
          'endOfSpeechSensitivity': 'END_SENSITIVITY_HIGH',
          'silenceDurationMs': voiceFocus ? 650 : 600,
        },
        'activityHandling': 'START_OF_ACTIVITY_INTERRUPTS',
      },
      'inputAudioTranscription': const <String, dynamic>{},
      'outputAudioTranscription': const <String, dynamic>{},
      'systemInstruction': {
        'parts': [
          {
            'text': [
              roleLine,
              groundingLine,
              continuousQaLine,
              ...buildDirectGeminiLangLockLines(norm),
              toolLine,
              if (focusLine.isNotEmpty) focusLine,
              if (contextBlock.isNotEmpty) contextBlock,
            ].join('\n'),
          },
        ],
      },
      'tools': const [
        {
          'functionDeclarations': [
            {
              'name': 'read_session_status',
              'description': 'Read recent status and output summary of the active agent or Direct Bot session.',
            },
            {
              'name': 'send_to_session',
              'description': 'Send a spoken user instruction to the active coding agent or Direct Bot session.',
              'parameters': {
                'type': 'OBJECT',
                'properties': {
                  'message': {'type': 'STRING', 'description': 'Instruction or message to send'},
                },
                'required': ['message'],
              },
            },
            {
              'name': 'send_keys_to_session',
              'description': 'Send terminal control keys (escape, enter, ctrl-c, shift-tab) to the active terminal session.',
              'parameters': {
                'type': 'OBJECT',
                'properties': {
                  'key': {'type': 'STRING', 'description': 'One of escape, enter, ctrl-c, shift-tab'},
                },
                'required': ['key'],
              },
            },
            {
              'name': 'list_sessions',
              'description': 'List all active Gild workspace/agent sessions and Direct Bot so the user or assistant can pick one to switch to.',
            },
            {
              'name': 'switch_session',
              'description': 'Immediately switch both the active voice call target AND the Gild app screen to the session matching the spoken name/workspace/machine (e.g. "큐라 플랫폼", "cura-platform", "길드", "도리").',
              'parameters': {
                'type': 'OBJECT',
                'properties': {
                  'query': {'type': 'STRING', 'description': 'Spoken session, workspace, or machine name to switch to'},
                },
                'required': ['query'],
              },
            },
          ],
        },
      ],
    },
  };
}

String _sanitizeError(Object err, String secretKey) {
  var msg = '$err';
  if (secretKey.isNotEmpty) {
    msg = msg.replaceAll(secretKey, '[REDACTED]');
  }
  return msg.replaceAll(RegExp(r'key=[^&\s]+', caseSensitive: false), 'key=[REDACTED]');
}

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
    'lang': normalizeVoiceLiveLang(lang),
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
    String sessionContext = '',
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
    String sessionContext = '',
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

/// Direct on-device WebSocket transport to Google's official Gemini Live API.
/// Authenticates strictly via the `x-goog-api-key` HTTP upgrade header (never
/// in URL query parameters and never transmitted to any Gild relay server).
class DirectGeminiLiveTransport implements VoiceLiveTransport {
  DirectGeminiLiveTransport({
    required String Function() apiKeyProvider,
    required VoiceToolCallHandler onToolCall,
    String model = kDefaultGeminiLiveModel,
    String voiceName = 'Aoede',
    RawWebSocketConnector? connector,
  })  : _apiKeyProvider = apiKeyProvider,
        _onToolCall = onToolCall,
        _model = model,
        _voiceName = voiceName,
        _connector = connector ?? _defaultConnect;

  static Future<WebSocket> _defaultConnect(String url, {Map<String, dynamic>? headers}) =>
      WebSocket.connect(url, headers: headers).timeout(const Duration(seconds: 12));

  final String Function() _apiKeyProvider;
  final VoiceToolCallHandler _onToolCall;
  final String _model;
  final String _voiceName;
  final RawWebSocketConnector _connector;

  WebSocket? _ws;
  StreamSubscription<dynamic>? _sub;
  Completer<void>? _setupCompleter;
  int _gen = 0;
  bool _setupComplete = false;
  bool _muted = false;
  bool _voiceFocus = true;
  String _targetAddress = '';
  String _pendingTargetNotice = '';
  String _initialSessionContext = '';
  String _lang = 'ko-KR';

  @override
  bool get isConnected => _ws != null && _ws!.readyState == WebSocket.open;

  void _sendUpstream(Map<String, dynamic> payload) {
    final ws = _ws;
    if (ws == null || ws.readyState != WebSocket.open) return;
    try {
      ws.add(jsonEncode(payload));
    } catch (_) {}
  }

  Future<void> _closeActiveSocket() async {
    _setupComplete = false;
    final pending = _setupCompleter;
    _setupCompleter = null;
    if (pending != null && !pending.isCompleted) {
      pending.complete();
    }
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

  @override
  Future<void> connect(
    GatewayProfile profile, {
    required String mode,
    required String address,
    String lang = 'ko-KR',
    String? ticket,
    String sessionContext = '',
    required void Function(Uint8List pcmBytes) onAudio,
    required void Function(Map<String, dynamic> event) onEvent,
    required void Function(String? reason) onClosed,
  }) async {
    final gen = ++_gen;
    await _closeActiveSocket();
    if (gen != _gen) return;
    final apiKey = _apiKeyProvider().trim();
    if (apiKey.isEmpty) {
      onEvent(const {
        'type': 'error',
        'code': 'gemini_key_missing',
        'message': '기기에 Gemini API 키가 설정되지 않았습니다.',
      });
      return;
    }

    _setupComplete = false;
    _muted = false;
    _targetAddress = address.trim();
    _pendingTargetNotice = '';
    _initialSessionContext = sessionContext.trim();
    _lang = normalizeVoiceLiveLang(lang);
    final setupCompleter = Completer<void>();
    _setupCompleter = setupCompleter;

    late final WebSocket ws;
    try {
      ws = await _connector(
        kGeminiLiveWsEndpoint,
        headers: {'x-goog-api-key': apiKey},
      );
    } catch (err) {
      if (identical(_setupCompleter, setupCompleter)) _setupCompleter = null;
      if (gen != _gen) return;
      throw Exception(_sanitizeError(err, apiKey));
    }
    if (gen != _gen) {
      if (!setupCompleter.isCompleted) setupCompleter.complete();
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
      final wasReady = _setupComplete;
      _setupComplete = false;
      final clean = reason == null ? null : _sanitizeError(reason, apiKey);
      if (!wasReady && !setupCompleter.isCompleted) {
        if (identical(_setupCompleter, setupCompleter)) _setupCompleter = null;
        setupCompleter.completeError(
          Exception(clean != null && clean.isNotEmpty ? clean : 'Gemini Live 초기화 연결이 종료되었습니다'),
        );
        return;
      }
      onClosed(clean);
    }

    _sub = ws.listen(
      (dynamic frame) {
        if (gen != _gen) return;
        unawaited(_handleServerFrame(gen, frame, onAudio, onEvent));
      },
      onError: (Object err) {
        notifyClosed(_sanitizeError(err, apiKey));
      },
      onDone: () {
        final reason = (ws.closeReason ?? '').trim();
        final code = ws.closeCode;
        final detail = reason.isNotEmpty
            ? (code != null ? '$reason ($code)' : reason)
            : (code != null ? '연결 종료 ($code)' : null);
        notifyClosed(detail);
      },
      cancelOnError: true,
    );

    _sendUpstream(buildDirectGeminiSetupPayload(
      model: _model,
      voiceName: _voiceName,
      address: _targetAddress,
      lang: _lang,
      voiceFocus: _voiceFocus,
      sessionContext: _initialSessionContext,
    ));

    try {
      await setupCompleter.future.timeout(const Duration(seconds: 10));
    } on TimeoutException {
      if (gen == _gen) {
        await close();
        throw Exception('Gemini Live 초기화 응답 시간 초과');
      }
    } finally {
      if (identical(_setupCompleter, setupCompleter)) _setupCompleter = null;
    }
  }

  Future<void> _handleServerFrame(
    int gen,
    dynamic frame,
    void Function(Uint8List pcmBytes) onAudio,
    void Function(Map<String, dynamic> event) onEvent,
  ) async {
    if (gen != _gen) return;
    String rawText;
    if (frame is String) {
      rawText = frame;
    } else if (frame is List<int>) {
      rawText = utf8.decode(frame, allowMalformed: true);
    } else {
      return;
    }
    Map<String, dynamic> msg;
    try {
      final decoded = jsonDecode(rawText);
      if (decoded is! Map) return;
      msg = Map<String, dynamic>.from(decoded);
    } catch (_) {
      return;
    }

    if (msg.containsKey('setupComplete')) {
      _setupComplete = true;
      final pending = _setupCompleter;
      _setupCompleter = null;
      if (pending != null && !pending.isCompleted) {
        pending.complete();
      }
      if (_pendingTargetNotice.isNotEmpty) {
        final notice = _pendingTargetNotice;
        _pendingTargetNotice = '';
        _sendUpstream({
          'clientContent': {
            'turns': [
              {
                'role': 'user',
                'parts': [
                  {'text': notice},
                ],
              },
            ],
            'turnComplete': false,
          },
        });
      }
      onEvent({
        'type': 'ready',
        'mode': 'gemini',
        'inputRate': 16000,
        'outputRate': 24000,
        'session': _targetAddress,
        'model': _model,
      });
      return;
    }

    final usage = msg['usageMetadata'];
    if (usage is Map && usage.isNotEmpty) {
      onEvent({
        'type': 'usage',
        'usageMetadata': Map<String, dynamic>.from(usage),
      });
    }

    final sc = msg['serverContent'];
    if (sc is Map) {
      if (sc['interrupted'] == true) {
        onEvent(const {'type': 'interrupted'});
      }
      final inTr = sc['inputTranscription'];
      if (inTr is Map && '${inTr['text'] ?? ''}'.isNotEmpty) {
        onEvent({
          'type': 'transcript',
          'role': 'user',
          'text': '${inTr['text']}',
          'final': inTr['finished'] == true,
        });
      }
      final outTr = sc['outputTranscription'];
      if (outTr is Map && '${outTr['text'] ?? ''}'.isNotEmpty) {
        onEvent({
          'type': 'transcript',
          'role': 'agent',
          'text': '${outTr['text']}',
          'final': outTr['finished'] == true,
        });
      }
      final modelTurn = sc['modelTurn'];
      final parts = modelTurn is Map ? modelTurn['parts'] : null;
      if (parts is List) {
        for (final part in parts) {
          if (part is! Map) continue;
          final inline = part['inlineData'];
          if (inline is! Map) continue;
          final mime = '${inline['mimeType'] ?? ''}';
          final data = '${inline['data'] ?? ''}';
          if (data.isNotEmpty && mime.startsWith('audio/')) {
            try {
              onAudio(base64Decode(data));
            } catch (_) {}
          }
        }
      }
      if (sc['turnComplete'] == true) {
        onEvent(const {'type': 'turn_complete'});
      }
    }

    final toolCall = msg['toolCall'];
    final calls = toolCall is Map ? toolCall['functionCalls'] : null;
    if (calls is List && calls.isNotEmpty) {
      final responses = <Map<String, dynamic>>[];
      for (final item in calls) {
        if (item is! Map) continue;
        final fcName = '${item['name'] ?? ''}'.trim();
        final fcId = '${item['id'] ?? ''}';
        final rawArgs = item['args'];
        final fcArgs = rawArgs is Map ? Map<String, dynamic>.from(rawArgs) : const <String, dynamic>{};
        onEvent({
          'type': 'tool_call',
          'name': fcName,
          'summary': '$fcName(${_targetAddress.isEmpty ? 'session' : _targetAddress})',
        });
        Map<String, dynamic> result;
        try {
          result = await _onToolCall(fcName, fcArgs, _targetAddress);
        } catch (err) {
          result = {'ok': false, 'error': '$err'};
        }
        if (gen != _gen) return;
        responses.add({'id': fcId, 'name': fcName, 'response': result});
      }
      _sendUpstream({
        'toolResponse': {'functionResponses': responses},
      });
    }
  }

  @override
  void sendAudio(Uint8List pcmBytes) {
    if (!isConnected || _muted || !_setupComplete || pcmBytes.isEmpty) return;
    _sendUpstream({
      'realtimeInput': {
        'audio': {
          'mimeType': 'audio/pcm;rate=16000',
          'data': base64Encode(pcmBytes),
        },
      },
    });
  }

  @override
  void sendJson(Map<String, dynamic> payload) {
    final type = '${payload['type'] ?? ''}'.trim();
    if (type == 'mute') {
      _muted = payload['muted'] == true;
      return;
    }
    if (type == 'voice_focus') {
      _voiceFocus = payload['enabled'] != false;
      return;
    }
    if (type == 'context_update') {
      final ctx = '${payload['context'] ?? ''}'.trim();
      if (ctx.isEmpty) return;
      final notify = payload['notify'] == true;
      final notice = notify
          ? switch (_lang) {
              'en-US' => '[Session Reply / Question Arrived] A new host reply or question just arrived. Briefly convey the key point in 1-2 spoken sentences and keep listening to react continuously to the user\'s answer.\n$ctx',
              'ja-JP' => '[セッション応答・質問到着] ホストセッションに新しい応答または質問が届きました。要点を1〜2文で音声で伝え、ユーザーの回答に継続的に反応してください。\n$ctx',
              _ => '[세션 응답·질문 도착] 호스트 세션에 새 답변 또는 질문이 도착했습니다. 핵심 내용을 1~2문장으로 바로 음성 안내하고, 이어지는 사용자의 답변에도 지속적으로 반응하세요.\n$ctx',
            }
          : switch (_lang) {
              'en-US' => '[Session Update — background context only, do not speak unless the user asks]\n$ctx',
              'ja-JP' => '[セッション更新 — 背景文脈の同期のみ、ユーザーが尋ねるまで発話不要]\n$ctx',
              _ => '[세션 업데이트 — 배경 컨텍스트 동기화 전용, 사용자가 묻기 전에는 별도 발화 불필요]\n$ctx',
            };
      if (_setupComplete) {
        _sendUpstream({
          'clientContent': {
            'turns': [
              {
                'role': 'user',
                'parts': [
                  {'text': notice},
                ],
              },
            ],
            'turnComplete': notify,
          },
        });
      } else {
        _pendingTargetNotice = notice;
      }
      return;
    }
    if (type == 'set_target') {
      final nextAddr = '${payload['address'] ?? ''}'.trim();
      if (nextAddr.isEmpty || nextAddr.startsWith('room://')) return;
      final nextName = '${payload['name'] ?? ''}'.trim();
      final nextWs = '${payload['workspace'] ?? ''}'.trim();
      final nextCtx = '${payload['context'] ?? ''}'.trim();
      _targetAddress = nextAddr;
      final kind = nextAddr.startsWith('dori://') ? 'Direct Bot' : 'terminal session';
      final desc = [if (nextName.isNotEmpty) nextName, if (nextWs.isNotEmpty && nextWs != nextName) '#$nextWs', nextAddr].join(' · ');
      final baseNotice = switch (_lang) {
        'en-US' => '[System Notice] Active target switched immediately to $desc ($kind). Use this target and its context below for all subsequent tool calls and keep responding in English.',
        'ja-JP' => '[システム通知] アクティブ対象が $desc ($kind) に切り替わりました。以降のツール呼び出しはこの対象と下記文脈で行い、日本語で応答してください。',
        _ => '[시스템 알림] 활성 작업 세션이 $desc ($kind)로 즉시 변경되었습니다. 이후 모든 대화와 도구 호출은 이 세션과 아래 컨텍스트 기준으로 진행하고, 계속 한국어로 간결하게 응답하세요.',
      };
      final notice = nextCtx.isEmpty ? baseNotice : '$baseNotice\n$nextCtx';
      if (_setupComplete) {
        _sendUpstream({
          'clientContent': {
            'turns': [
              {
                'role': 'user',
                'parts': [
                  {'text': notice},
                ],
              },
            ],
            'turnComplete': false,
          },
        });
      } else {
        _pendingTargetNotice = notice;
      }
      return;
    }
    if (type == 'text') {
      final text = '${payload['text'] ?? ''}'.trim();
      if (text.isEmpty || !_setupComplete) return;
      _sendUpstream({
        'clientContent': {
          'turns': [
            {
              'role': 'user',
              'parts': [
                {'text': text},
              ],
            },
          ],
          'turnComplete': true,
        },
      });
    }
  }

  @override
  Future<void> close() async {
    _gen++;
    await _closeActiveSocket();
  }
}
