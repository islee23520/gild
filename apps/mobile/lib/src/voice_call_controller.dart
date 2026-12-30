import 'dart:async';
import 'package:flutter/foundation.dart';
import 'package:flutter/services.dart';
import 'app_controller.dart';
import 'i18n.dart';
import 'models.dart';
import 'voice_live_socket.dart';

export 'voice_live_socket.dart';

enum VoiceCallPhase { idle, connecting, listening, thinking, speaking }
enum VoiceCallMode { geminiLive, hostAgyLive, phoneLoop }

String sanitizeTextForSpeech(String raw) {
  var s = raw
      .replaceAll(RegExp(r'```[\s\S]*?```'), ' 코드 블록은 화면을 확인해 주세요. ')
      .replaceAll(RegExp(r'`([^`]+)`'), r'$1')
      .replaceAll(RegExp(r'\[([^\]]+)\]\([^)]+\)'), r'$1')
      .replaceAll(RegExp(r'https?://\S+'), '')
      .replaceAll(RegExp(r'^#{1,6}\s+', multiLine: true), '')
      .replaceAll(RegExp(r'[*_~>|]+'), ' ')
      .replaceAll(RegExp(r'\s+'), ' ')
      .trim();
  if (s.length > 420) s = '${s.substring(0, 420)}… 나머지는 화면을 확인해 주세요.';
  return s;
}

class VoiceCallTranscriptLine {
  const VoiceCallTranscriptLine({required this.role, required this.text, required this.at});
  final String role;
  final String text;
  final DateTime at;
}

class VoiceCallBridge {
  const VoiceCallBridge([MethodChannel? ch]) : _ch = ch ?? const MethodChannel('herdr_chat_mobile/voice_call');
  final MethodChannel _ch;

  void setHandler(Future<dynamic> Function(MethodCall call)? handler) => _ch.setMethodCallHandler(handler);
  Future<bool> requestPermission({bool micOnly = false}) async {
    try { return (await _ch.invokeMethod<bool>('requestPermission', {'micOnly': micOnly})) ?? false; } catch (_) { return false; }
  }
  Future<bool> startListening({String locale = 'ko-KR'}) async {
    try { return (await _ch.invokeMethod<bool>('startListening', {'locale': locale})) ?? false; } catch (_) { return false; }
  }
  Future<void> stopListening() async { try { await _ch.invokeMethod<void>('stopListening'); } catch (_) {} }
  Future<bool> speak(String text, {String locale = 'ko-KR'}) async {
    try { return (await _ch.invokeMethod<bool>('speak', {'text': text, 'locale': locale})) ?? false; } catch (_) { return false; }
  }
  Future<void> stopSpeaking() async { try { await _ch.invokeMethod<void>('stopSpeaking'); } catch (_) {} }
  Future<bool> setSpeaker(bool enabled) async {
    try { return (await _ch.invokeMethod<bool>('setSpeaker', {'enabled': enabled})) ?? enabled; } catch (_) { return enabled; }
  }
  Future<bool> setMuted(bool muted) async {
    try { return (await _ch.invokeMethod<bool>('setMuted', {'muted': muted})) ?? muted; } catch (_) { return muted; }
  }
  Future<bool> startLiveAudio({int inputRate = 16000, int outputRate = 24000}) async {
    try {
      return (await _ch.invokeMethod<bool>('startLiveAudio', {
            'inputRate': inputRate,
            'outputRate': outputRate,
          })) ??
          false;
    } catch (_) {
      return false;
    }
  }
  Future<bool> playPcmChunk(Uint8List pcm, {int sampleRate = 24000}) async {
    try {
      return (await _ch.invokeMethod<bool>('playPcmChunk', {
            'pcm': pcm,
            'sampleRate': sampleRate,
          })) ??
          false;
    } catch (_) {
      return false;
    }
  }
  Future<void> flushPlayback() async {
    try { await _ch.invokeMethod<void>('flushPlayback'); } catch (_) {}
  }
  Future<void> stopLiveAudio() async {
    try { await _ch.invokeMethod<void>('stopLiveAudio'); } catch (_) {}
  }
  Future<void> endSession() async { try { await _ch.invokeMethod<void>('endSession'); } catch (_) {} }
}

class MobileVoiceCallController extends ChangeNotifier {
  MobileVoiceCallController(
    this.app, {
    VoiceCallBridge? bridge,
    VoiceLiveTransport? liveTransport,
    VoiceLiveTransport? hostLiveTransport,
    String Function()? geminiKeyProvider,
    this.onApiKeyRequired,
  })  : _bridge = bridge ?? const VoiceCallBridge(),
        _geminiKeyProvider = geminiKeyProvider ?? (() => app.geminiApiKey),
        _customLive = liveTransport,
        _hostLive = hostLiveTransport ?? liveTransport ?? WsVoiceLiveTransport() {
    _directGeminiLive = liveTransport ??
        DirectGeminiLiveTransport(
          apiKeyProvider: _geminiKeyProvider,
          onToolCall: _executeMobileToolCall,
        );
    _bridge.setHandler(_onNativeEvent);
    app.channels.feed.addListener(_onFeedChanged);
    app.channels.chrome.addListener(_onChromeChanged);
  }

  static const double _kClientBargeInRmsThreshold = 0.14;
  static const int _kClientBargeInFrames = 2;

  final HerdrAppController app;
  final VoiceCallBridge _bridge;
  final String Function() _geminiKeyProvider;
  final VoiceLiveTransport? _customLive;
  late final VoiceLiveTransport _directGeminiLive;
  final VoiceLiveTransport _hostLive;
  VoidCallback? onApiKeyRequired;

  VoiceLiveTransport get _live =>
      _customLive ?? (mode == VoiceCallMode.geminiLive ? _directGeminiLive : _hostLive);

  bool get hasGeminiApiKey => _geminiKeyProvider().trim().isNotEmpty;
  bool get canStartVoiceCall => hasGeminiApiKey;
  String get voiceLang => resolveVoiceBcp47Locale(app.appLocale);

  VoiceCallPhase phase = VoiceCallPhase.idle;
  VoiceCallMode mode = VoiceCallMode.geminiLive;
  String targetAddress = '', targetName = '', partialText = '', lastSpokenReply = '', errorText = '';
  String activeToolSummary = '';
  double micLevel = 0.0;
  int inputSampleRate = 16000;
  int outputSampleRate = 24000;
  bool muted = false, speakerOn = true, expanded = false;
  DateTime? startedAt;
  final List<VoiceCallTranscriptLine> transcript = [];
  int _seenAgentTurns = 0;
  int _bargeInStreak = 0;
  int _callGen = 0;
  bool _disposed = false;
  Timer? _clockTimer, _retryTimer;

  bool get active => phase != VoiceCallPhase.idle;
  bool get isLiveMode => mode == VoiceCallMode.geminiLive || mode == VoiceCallMode.hostAgyLive;
  bool get isAgyTarget {
    final s = app.activeSession;
    if (s == null) return false;
    if (s.isDori || s.address.startsWith('dori://')) return false;
    return s.provider.toLowerCase() == 'agy';
  }
  String get wsModeParam => mode == VoiceCallMode.hostAgyLive ? 'host_agy' : 'gemini';

  void _onChromeChanged() {
    if (_disposed) return;
    if (active && !canStartVoiceCall) {
      unawaited(endCall());
      return;
    }
    _emit();
  }

  Future<Map<String, dynamic>> _executeMobileToolCall(
    String name,
    Map<String, dynamic> args,
    String currentAddress,
  ) async {
    final addr = currentAddress.trim();
    if (addr.startsWith('room://')) {
      return {'ok': false, 'error': 'room target unsupported for voice tool'};
    }
    if (name == 'read_session_status') {
      if (addr.isEmpty) return {'ok': false, 'error': 'no active session'};
      final recent = app.turns
          .where((t) => t.text.trim().isNotEmpty)
          .toList()
          .reversed
          .take(3)
          .toList()
          .reversed
          .map((t) => '${t.role}: ${t.text.trim().substring(0, t.text.trim().length > 180 ? 180 : t.text.trim().length)}')
          .toList();
      return {'ok': true, 'address': addr, 'recent': recent};
    }
    if (name == 'send_to_session') {
      final msg = '${args['message'] ?? ''}'.trim();
      if (msg.isEmpty || addr.isEmpty) return {'ok': false, 'error': 'message and address required'};
      final ok = await app.sendMessage(msg, addr);
      return ok ? {'ok': true, 'sent': msg, 'address': addr} : {'ok': false, 'error': 'sendMessage failed'};
    }
    if (name == 'send_keys_to_session') {
      final key = '${args['key'] ?? ''}'.trim().toLowerCase();
      const allowed = {'escape', 'esc', 'enter', 'ctrl-c', 'shift-tab'};
      if (!allowed.contains(key) || addr.isEmpty || addr.startsWith('dori://')) {
        return {'ok': false, 'error': 'unsupported key or target'};
      }
      await app.sendKeysTo(addr, [key == 'esc' ? 'escape' : key]);
      return {'ok': true, 'key': key, 'address': addr};
    }
    return {'ok': false, 'error': 'unknown tool: $name'};
  }

  String get formattedDuration {
    if (startedAt == null) return '00:00';
    final secs = DateTime.now().difference(startedAt!).inSeconds.clamp(0, 35999);
    final mm = (secs ~/ 60).toString().padLeft(2, '0');
    final ss = (secs % 60).toString().padLeft(2, '0');
    return '$mm:$ss';
  }

  void _emit() { if (!_disposed) notifyListeners(); }

  void _pushLine(String role, String text) {
    final clean = text.trim();
    if (clean.isEmpty) return;
    transcript.add(VoiceCallTranscriptLine(role: role, text: clean, at: DateTime.now()));
    if (transcript.length > 20) transcript.removeRange(0, transcript.length - 20);
  }

  void setExpanded(bool next) {
    if (expanded == next) return;
    expanded = next;
    _emit();
  }

  Future<void> toggleSpeaker() async {
    speakerOn = !speakerOn;
    _emit();
    await _bridge.setSpeaker(speakerOn);
  }

  Future<void> toggleMute() async {
    muted = !muted;
    await _bridge.setMuted(muted);
    if (isLiveMode) {
      _bargeInStreak = 0;
      if (muted) micLevel = 0.0;
      _live.sendJson({'type': 'mute', 'muted': muted});
    } else if (muted) {
      await _bridge.stopListening();
      partialText = '';
    } else if (active && mode == VoiceCallMode.phoneLoop && phase == VoiceCallPhase.listening) {
      await _beginListening();
    }
    _emit();
  }

  void sendLiveText(String text) {
    final clean = text.trim();
    if (!active || !isLiveMode || clean.isEmpty) return;
    _live.sendJson({'type': 'text', 'text': clean});
  }

  Future<void> startCall({VoiceCallMode? preferredMode, bool openFullSheet = true}) async {
    if (!canStartVoiceCall) {
      errorText = '실시간 음성 통화를 사용하려면 설정에서 Gemini API 키를 등록해 주세요.';
      _emit();
      onApiKeyRequired?.call();
      return;
    }
    final s = app.activeSession;
    if (s == null) return;
    final gen = ++_callGen;
    _retryTimer?.cancel();
    _retryTimer = null;

    targetAddress = s.address;
    targetName = s.effectiveName;
    mode = preferredMode ??
        (app.demoMode
            ? VoiceCallMode.phoneLoop
            : (hasGeminiApiKey
                ? VoiceCallMode.geminiLive
                : (isAgyTarget && app.voiceLiveHostStreamAvailable
                    ? VoiceCallMode.hostAgyLive
                    : VoiceCallMode.phoneLoop)));
    startedAt = DateTime.now();
    muted = false;
    expanded = openFullSheet;
    partialText = '';
    errorText = '';
    activeToolSummary = '';
    micLevel = 0.0;
    inputSampleRate = 16000;
    outputSampleRate = 24000;
    _bargeInStreak = 0;
    transcript.clear();
    _seenAgentTurns = _countAgentTurns(app.turns);
    _clockTimer?.cancel();
    _clockTimer = Timer.periodic(const Duration(seconds: 1), (_) { if (active) _emit(); });

    if (isLiveMode) {
      await _startLiveSession(gen);
      return;
    }

    final granted = await _bridge.requestPermission(micOnly: false);
    if (_disposed || gen != _callGen) return;
    if (!granted && !app.demoMode) {
      errorText = '마이크 및 음성 인식 권한을 허용해 주세요';
      phase = VoiceCallPhase.listening;
      _emit();
      return;
    }
    await _bridge.setSpeaker(speakerOn);
    if (_disposed || gen != _callGen) return;
    await _beginListening();
  }

  Future<void> _startLiveSession(int gen) async {
    phase = VoiceCallPhase.connecting;
    _emit();

    final granted = await _bridge.requestPermission(micOnly: true);
    if (_disposed || gen != _callGen) return;
    if (!granted && !app.demoMode) {
      errorText = '마이크 권한을 허용해 주세요';
      phase = VoiceCallPhase.listening;
      _emit();
      return;
    }

    await _bridge.setSpeaker(speakerOn);
    if (_disposed || gen != _callGen || !active) return;
    await _bridge.setMuted(muted);
    if (_disposed || gen != _callGen || !active) return;
    final audioOk = await _bridge.startLiveAudio(inputRate: inputSampleRate, outputRate: outputSampleRate);
    if (_disposed || gen != _callGen) return;
    if (!audioOk && !app.demoMode) {
      errorText = '실시간 오디오 장치를 시작할 수 없습니다';
      phase = VoiceCallPhase.listening;
      _emit();
      return;
    }

    try {
      final ticket = mode == VoiceCallMode.hostAgyLive ? await app.refreshMediaTicket() : null;
      if (_disposed || gen != _callGen || !active) return;
      await _live.connect(
        app.activeProfile,
        mode: wsModeParam,
        address: targetAddress,
        lang: voiceLang,
        ticket: ticket,
        onAudio: (pcm) => _onLiveAudio(gen, pcm),
        onEvent: (ev) => _onLiveEvent(gen, ev),
        onClosed: (reason) => _onLiveClosed(gen, reason),
      );
    } catch (err) {
      if (_disposed || gen != _callGen || !active) return;
      final errStr = '$err'.replaceFirst(RegExp(r'^Exception:\s*'), '').trim();
      final isGeminiKeyOrConfigError = mode == VoiceCallMode.geminiLive &&
          RegExp(r'api[\s_-]*key|unauthenticated|permission_denied|invalid_argument|\b(?:401|403|1007|1008)\b', caseSensitive: false).hasMatch(errStr);
      if (isGeminiKeyOrConfigError) {
        await _bridge.stopLiveAudio();
        if (_disposed || gen != _callGen || !active) return;
        errorText = 'Gemini Live 인증/설정 오류: $errStr (설정에서 API 키를 확인하거나 중앙 버튼을 탭해 재시도)';
        phase = VoiceCallPhase.listening;
        _emit();
        return;
      }
      if (mode == VoiceCallMode.geminiLive && isAgyTarget && (!app.voiceLiveHealthChecked || app.voiceLiveHostStreamAvailable)) {
        unawaited(switchMode(VoiceCallMode.hostAgyLive, notice: 'Gemini Live 연결 실패 — AGY Live로 자동 전환했습니다'));
        return;
      }
      if (mode != VoiceCallMode.phoneLoop) {
        unawaited(switchMode(VoiceCallMode.phoneLoop, notice: '실시간 스트림 연결 실패($errStr) — 기기 음성 통화로 전환했습니다'));
        return;
      }
      errorText = '실시간 음성 연결 실패: $errStr';
      phase = VoiceCallPhase.listening;
      _emit();
      return;
    }

    if (_disposed || gen != _callGen || !active) return;
    if (phase == VoiceCallPhase.connecting) {
      phase = VoiceCallPhase.listening;
      _emit();
    }
  }

  Future<void> switchMode(VoiceCallMode next, {String? notice}) async {
    if (!canStartVoiceCall) {
      errorText = '실시간 음성 통화를 사용하려면 설정에서 Gemini API 키를 등록해 주세요.';
      _emit();
      onApiKeyRequired?.call();
      return;
    }
    if (mode == next && active) return;
    final wasLive = isLiveMode;
    final gen = ++_callGen;
    _retryTimer?.cancel();
    _retryTimer = null;
    if (wasLive) {
      await _live.close();
      if (_disposed || gen != _callGen) return;
      await _bridge.stopLiveAudio();
    } else {
      await _bridge.stopListening();
      if (_disposed || gen != _callGen) return;
      await _bridge.stopSpeaking();
    }
    if (_disposed || gen != _callGen) return;
    await startCall(preferredMode: next, openFullSheet: expanded);
    if (!_disposed && active && notice != null && notice.isNotEmpty && errorText.isEmpty) {
      errorText = notice;
      _emit();
    }
  }

  Future<void> bargeInListen() async {
    if (!active) return;
    if (isLiveMode) {
      if (phase == VoiceCallPhase.connecting) return;
      if (!_live.isConnected && !app.demoMode) {
        errorText = '';
        await _startLiveSession(++_callGen);
        return;
      }
      final gen = _callGen;
      _bargeInStreak = 0;
      activeToolSummary = '';
      if (muted) {
        muted = false;
        await _bridge.setMuted(false);
        if (_disposed || !active || gen != _callGen) return;
        _live.sendJson(const {'type': 'mute', 'muted': false});
      }
      await _bridge.flushPlayback();
      if (_disposed || !active || gen != _callGen) return;
      _live.sendJson(const {'type': 'barge_in'});
      phase = VoiceCallPhase.listening;
      _emit();
      return;
    }
    if (mode != VoiceCallMode.phoneLoop) return;
    final gen = _callGen;
    _retryTimer?.cancel();
    if (muted) {
      muted = false;
      await _bridge.setMuted(false);
      if (_disposed || !active || mode != VoiceCallMode.phoneLoop || gen != _callGen) return;
    }
    await _bridge.stopSpeaking();
    if (_disposed || !active || mode != VoiceCallMode.phoneLoop || gen != _callGen) return;
    await _beginListening();
  }

  Future<void> endCall() async {
    final wasLive = isLiveMode;
    _callGen++;
    _clockTimer?.cancel();
    _clockTimer = null;
    _retryTimer?.cancel();
    _retryTimer = null;
    phase = VoiceCallPhase.idle;
    expanded = false;
    muted = false;
    partialText = '';
    errorText = '';
    activeToolSummary = '';
    micLevel = 0.0;
    _bargeInStreak = 0;
    startedAt = null;
    _emit();
    if (wasLive) {
      await _live.close();
      await _bridge.stopLiveAudio();
    }
    await _bridge.endSession();
  }

  Future<void> _beginListening() async {
    if (_disposed || (!active && startedAt == null)) return;
    phase = VoiceCallPhase.listening;
    partialText = '';
    errorText = '';
    _emit();
    if (muted) return;
    final ok = await _bridge.startListening(locale: voiceLang);
    if (!ok && !app.demoMode && active) {
      errorText = '음성 인식을 시작할 수 없습니다 (마이크 버튼을 탭해 재시도)';
      _emit();
    }
  }

  void _onLiveAudio(int gen, Uint8List pcm) {
    if (_disposed || gen != _callGen || !active || !isLiveMode || pcm.isEmpty) return;
    if (phase != VoiceCallPhase.speaking) {
      phase = VoiceCallPhase.speaking;
      _emit();
    }
    unawaited(_bridge.playPcmChunk(pcm, sampleRate: outputSampleRate));
  }

  void _onLiveEvent(int gen, Map<String, dynamic> ev) {
    if (_disposed || gen != _callGen || !active || !isLiveMode) return;
    final type = '${ev['type'] ?? ''}'.trim();
    switch (type) {
      case 'ready':
        final inRate = (ev['inputRate'] as num?)?.toInt();
        final outRate = (ev['outputRate'] as num?)?.toInt();
        if (inRate != null && inRate > 0) inputSampleRate = inRate;
        if (outRate != null && outRate > 0) outputSampleRate = outRate;
        errorText = '';
        activeToolSummary = '';
        if (phase == VoiceCallPhase.connecting) {
          phase = VoiceCallPhase.listening;
        }
        _emit();
      case 'interrupted':
        _bargeInStreak = 0;
        activeToolSummary = '';
        unawaited(_bridge.flushPlayback());
        phase = VoiceCallPhase.listening;
        _emit();
      case 'turn_complete':
        _bargeInStreak = 0;
        activeToolSummary = '';
        if (phase != VoiceCallPhase.idle) {
          phase = VoiceCallPhase.listening;
        }
        _emit();
      case 'transcript':
        final role = '${ev['role'] ?? 'agent'}' == 'user' ? 'user' : 'agent';
        final text = '${ev['text'] ?? ''}'.trim();
        final isFinal = ev['final'] == true;
        if (text.isEmpty) return;
        if (isFinal) {
          _pushLine(role, text);
          partialText = '';
        } else {
          partialText = text;
        }
        _emit();
      case 'tool_call':
        final name = '${ev['name'] ?? ''}'.trim();
        final summary = '${ev['summary'] ?? ''}'.trim();
        activeToolSummary = summary.isNotEmpty
            ? summary
            : (name.isNotEmpty ? '$name 실행 중…' : '도구 실행 중…');
        if (phase == VoiceCallPhase.listening) {
          phase = VoiceCallPhase.thinking;
        }
        _emit();
      case 'error':
        final code = '${ev['code'] ?? ''}'.trim();
        final msg = '${ev['message'] ?? code}'.trim();
        if (code == 'gemini_key_missing' && mode == VoiceCallMode.geminiLive) {
          if (isAgyTarget && (!app.voiceLiveHealthChecked || app.voiceLiveHostStreamAvailable)) {
            unawaited(switchMode(VoiceCallMode.hostAgyLive, notice: 'Gemini 키 미설정 — AGY Live로 자동 전환했습니다'));
          } else {
            unawaited(switchMode(VoiceCallMode.phoneLoop, notice: 'Gemini 키 미설정 — 기기 음성 통화로 전환했습니다'));
          }
          return;
        }
        if ((code.startsWith('host_') || code == 'invalid_target') &&
            mode == VoiceCallMode.hostAgyLive) {
          unawaited(switchMode(VoiceCallMode.phoneLoop, notice: '호스트 AGY Live 미지원 — 기기 음성 통화로 자동 전환했습니다'));
          return;
        }
        errorText = msg.isNotEmpty ? msg : '실시간 음성 오류가 발생했습니다';
        _emit();
    }
  }

  void _onLiveClosed(int gen, String? reason) {
    if (_disposed || gen != _callGen || !active || !isLiveMode) return;
    _bargeInStreak = 0;
    activeToolSummary = '';
    micLevel = 0.0;
    if (errorText.isEmpty) {
      final clean = (reason ?? '').trim();
      errorText = clean.isNotEmpty ? '음성 연결 종료: $clean' : '실시간 음성 연결이 종료되었습니다';
    }
    if (phase != VoiceCallPhase.idle) {
      phase = VoiceCallPhase.listening;
    }
    _emit();
  }

  Future<dynamic> _onNativeEvent(MethodCall call) async {
    if (_disposed || !active) return null;
    final args = call.arguments is Map ? Map<String, dynamic>.from(call.arguments as Map) : const <String, dynamic>{};

    if (call.method == 'onAudioChunk') {
      if (!isLiveMode) return null;
      final rawPcm = args['pcm'];
      final Uint8List? pcm = rawPcm is Uint8List
          ? rawPcm
          : (rawPcm is List<int> ? Uint8List.fromList(rawPcm) : null);
      final rms = ((args['rms'] as num?)?.toDouble() ?? 0.0).clamp(0.0, 1.0);
      if (muted) {
        _bargeInStreak = 0;
        if (micLevel != 0.0) {
          micLevel = 0.0;
          _emit();
        }
        return null;
      }

      final prevLevel = micLevel;
      micLevel = rms;
      if ((rms - prevLevel).abs() >= 0.015 || (rms == 0.0 && prevLevel != 0.0)) {
        _emit();
      }

      if (phase == VoiceCallPhase.speaking) {
        if (rms >= _kClientBargeInRmsThreshold) {
          _bargeInStreak += 1;
          if (_bargeInStreak >= _kClientBargeInFrames) {
            _bargeInStreak = 0;
            activeToolSummary = '';
            phase = VoiceCallPhase.listening;
            _emit();
            await _bridge.flushPlayback();
            _live.sendJson(const {'type': 'barge_in'});
          }
        } else {
          _bargeInStreak = 0;
        }
      } else {
        _bargeInStreak = 0;
      }

      if (_live.isConnected && pcm != null && pcm.isNotEmpty) {
        _live.sendAudio(pcm);
      }
      return null;
    }

    if (mode != VoiceCallMode.phoneLoop) return null;
    switch (call.method) {
      case 'onPartial':
        partialText = '${args['text'] ?? ''}'.trim();
        errorText = '';
        _emit();
      case 'onFinal':
        final text = '${args['text'] ?? ''}'.trim();
        partialText = '';
        if (text.isNotEmpty) {
          _pushLine('user', text);
          phase = VoiceCallPhase.thinking;
          _seenAgentTurns = _countAgentTurns(app.turns);
          _emit();
          await app.sendMessage(text, targetAddress);
        } else if (active && !muted) {
          await Future<void>.delayed(const Duration(milliseconds: 350));
          if (active && !muted && phase == VoiceCallPhase.listening) await _beginListening();
        }
      case 'onError':
        errorText = '${args['message'] ?? '음성 인식 대기 중'}';
        _emit();
        if (active && !muted && phase == VoiceCallPhase.listening && !errorText.contains('권한')) {
          _retryTimer?.cancel();
          _retryTimer = Timer(const Duration(milliseconds: 1200), () {
            if (!_disposed && active && !muted && phase == VoiceCallPhase.listening) _beginListening();
          });
        }
      case 'onSpeakDone':
        if (active && phase == VoiceCallPhase.speaking) {
          await _beginListening();
        }
    }
    return null;
  }

  int _countAgentTurns(List<ChatTurn> list) => list.where((t) => t.role != 'user' && t.text.trim().isNotEmpty).length;

  void _onFeedChanged() {
    if (_disposed || !active) return;
    final activeSess = app.activeSession;
    if (isLiveMode && activeSess != null && activeSess.address.isNotEmpty && activeSess.address != targetAddress) {
      targetAddress = activeSess.address;
      targetName = activeSess.effectiveName;
      _live.sendJson({'type': 'set_target', 'address': targetAddress});
      _emit();
      return;
    }
    if (mode != VoiceCallMode.phoneLoop) return;
    if (app.activeAddress != targetAddress) return;
    final count = _countAgentTurns(app.turns);
    if (count > _seenAgentTurns) {
      _seenAgentTurns = count;
      final latest = app.turns.reversed.firstWhere((t) => t.role != 'user' && t.text.trim().isNotEmpty, orElse: () => const ChatTurn(role: 'agent', text: ''));
      final clean = sanitizeTextForSpeech(latest.text);
      if (clean.isNotEmpty && clean != lastSpokenReply) {
        lastSpokenReply = clean;
        _pushLine('agent', clean);
        phase = VoiceCallPhase.speaking;
        _emit();
        _bridge.speak(clean, locale: voiceLang).then((ok) {
          if (!ok && active && phase == VoiceCallPhase.speaking) _beginListening();
        });
      }
    }
  }

  @override
  void dispose() {
    _disposed = true;
    _callGen++;
    _clockTimer?.cancel();
    _retryTimer?.cancel();
    app.channels.feed.removeListener(_onFeedChanged);
    app.channels.chrome.removeListener(_onChromeChanged);
    _bridge.setHandler(null);
    unawaited(_directGeminiLive.close());
    if (!identical(_hostLive, _directGeminiLive)) unawaited(_hostLive.close());
    super.dispose();
  }
}
