import 'dart:async';
import 'package:flutter/foundation.dart';
import 'package:flutter/services.dart';
import 'app_controller.dart';
import 'models.dart';

enum VoiceCallPhase { idle, listening, thinking, speaking, agyLive }
enum VoiceCallMode { phoneLoop, agyF6 }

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
  Future<bool> requestPermission() async {
    try { return (await _ch.invokeMethod<bool>('requestPermission')) ?? false; } catch (_) { return false; }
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
  Future<void> endSession() async { try { await _ch.invokeMethod<void>('endSession'); } catch (_) {} }
}

class MobileVoiceCallController extends ChangeNotifier {
  MobileVoiceCallController(this.app, {VoiceCallBridge? bridge}) : _bridge = bridge ?? const VoiceCallBridge() {
    _bridge.setHandler(_onNativeEvent);
    app.channels.feed.addListener(_onFeedChanged);
  }

  final HerdrAppController app;
  final VoiceCallBridge _bridge;

  VoiceCallPhase phase = VoiceCallPhase.idle;
  VoiceCallMode mode = VoiceCallMode.phoneLoop;
  String targetAddress = '', targetName = '', partialText = '', lastSpokenReply = '', errorText = '';
  bool muted = false, speakerOn = true, expanded = false;
  DateTime? startedAt;
  final List<VoiceCallTranscriptLine> transcript = [];
  int _seenAgentTurns = 0;
  bool _disposed = false;
  Timer? _clockTimer, _retryTimer;

  bool get active => phase != VoiceCallPhase.idle;
  bool get isAgyTarget => (app.activeSession?.provider ?? '').toLowerCase() == 'agy' && app.activeSession?.isDori != true;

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
    if (muted) {
      await _bridge.stopListening();
      partialText = '';
    } else if (active && mode == VoiceCallMode.phoneLoop && phase == VoiceCallPhase.listening) {
      await _beginListening();
    }
    _emit();
  }

  Future<void> startCall({VoiceCallMode? preferredMode, bool openFullSheet = true}) async {
    final s = app.activeSession;
    if (s == null) return;
    targetAddress = s.address;
    targetName = s.effectiveName;
    mode = preferredMode ?? VoiceCallMode.phoneLoop;
    startedAt = DateTime.now();
    muted = false;
    expanded = openFullSheet;
    partialText = '';
    errorText = '';
    transcript.clear();
    _seenAgentTurns = _countAgentTurns(app.turns);
    _clockTimer?.cancel();
    _clockTimer = Timer.periodic(const Duration(seconds: 1), (_) { if (active) _emit(); });

    if (mode == VoiceCallMode.agyF6 && !s.isDori) {
      phase = VoiceCallPhase.agyLive;
      _emit();
      await app.sendKeys(const ['f6']);
      return;
    }

    final granted = await _bridge.requestPermission();
    if (!granted && !app.demoMode) {
      errorText = '마이크 및 음성 인식 권한을 허용해 주세요';
      phase = VoiceCallPhase.listening;
      _emit();
      return;
    }
    await _bridge.setSpeaker(speakerOn);
    await _beginListening();
  }

  Future<void> switchMode(VoiceCallMode next) async {
    if (mode == next && active) return;
    if (mode == VoiceCallMode.agyF6 && phase == VoiceCallPhase.agyLive) {
      await app.sendKeys(const ['f6']);
    } else {
      await _bridge.stopListening();
      await _bridge.stopSpeaking();
    }
    await startCall(preferredMode: next, openFullSheet: expanded);
  }

  Future<void> bargeInListen() async {
    if (!active || mode != VoiceCallMode.phoneLoop) return;
    _retryTimer?.cancel();
    if (muted) {
      muted = false;
      await _bridge.setMuted(false);
    }
    await _bridge.stopSpeaking();
    await _beginListening();
  }

  Future<void> endCall() async {
    final wasF6 = phase == VoiceCallPhase.agyLive;
    _clockTimer?.cancel();
    _clockTimer = null;
    _retryTimer?.cancel();
    _retryTimer = null;
    phase = VoiceCallPhase.idle;
    expanded = false;
    muted = false;
    partialText = '';
    errorText = '';
    startedAt = null;
    _emit();
    await _bridge.endSession();
    if (wasF6) await app.sendKeys(const ['f6']);
  }

  Future<void> _beginListening() async {
    if (_disposed || (!active && startedAt == null)) return;
    phase = VoiceCallPhase.listening;
    partialText = '';
    errorText = '';
    _emit();
    if (muted) return;
    final ok = await _bridge.startListening();
    if (!ok && !app.demoMode && active) {
      errorText = '음성 인식을 시작할 수 없습니다 (마이크 버튼을 탭해 재시도)';
      _emit();
    }
  }

  Future<dynamic> _onNativeEvent(MethodCall call) async {
    if (_disposed || !active || mode != VoiceCallMode.phoneLoop) return null;
    final args = call.arguments is Map ? Map<String, dynamic>.from(call.arguments as Map) : const <String, dynamic>{};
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
    if (_disposed || !active || mode != VoiceCallMode.phoneLoop) return;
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
        _bridge.speak(clean).then((ok) {
          if (!ok && active && phase == VoiceCallPhase.speaking) _beginListening();
        });
      }
    }
  }

  @override
  void dispose() {
    _disposed = true;
    _clockTimer?.cancel();
    _retryTimer?.cancel();
    app.channels.feed.removeListener(_onFeedChanged);
    _bridge.setHandler(null);
    super.dispose();
  }
}
