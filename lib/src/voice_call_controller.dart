import 'dart:async';
import 'package:flutter/foundation.dart';
import 'package:flutter/services.dart';
import 'app_controller.dart';
import 'models.dart';

enum VoiceCallPhase { idle, listening, thinking, speaking, agyLive }
enum VoiceCallMode { phoneLoop, agyF6 }

/// Strips markdown code blocks, links, and formatting noise so TTS speaks naturally.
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
}

/// Manages two-way hands-free voice call mode on Mobile (Android SpeechRecognizer + TTS /
/// iOS SFSpeechRecognizer + AVSpeechSynthesizer) and AGY host Live Voice (F6) toggle.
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
  DateTime? startedAt;
  int _seenAgentTurns = 0;
  bool _disposed = false;

  bool get active => phase != VoiceCallPhase.idle;
  bool get isAgyTarget => (app.activeSession?.provider ?? '').toLowerCase() == 'agy' && app.activeSession?.isDori != true;

  void _emit() { if (!_disposed) notifyListeners(); }

  Future<void> startCall({VoiceCallMode? preferredMode}) async {
    final s = app.activeSession;
    if (s == null) return;
    targetAddress = s.address;
    targetName = s.effectiveName;
    mode = preferredMode ?? VoiceCallMode.phoneLoop;
    startedAt = DateTime.now();
    partialText = '';
    errorText = '';
    _seenAgentTurns = _countAgentTurns(app.turns);

    if (mode == VoiceCallMode.agyF6 && !s.isDori) {
      phase = VoiceCallPhase.agyLive;
      _emit();
      await app.sendKeys(const ['f6']);
      return;
    }

    final granted = await _bridge.requestPermission();
    if (!granted && !app.demoMode) {
      errorText = '마이크 권한이 필요합니다';
      phase = VoiceCallPhase.listening;
      _emit();
      return;
    }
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
    await startCall(preferredMode: next);
  }

  Future<void> bargeInListen() async {
    if (!active || mode != VoiceCallMode.phoneLoop) return;
    await _bridge.stopSpeaking();
    await _beginListening();
  }

  Future<void> endCall() async {
    final wasF6 = phase == VoiceCallPhase.agyLive;
    phase = VoiceCallPhase.idle;
    partialText = '';
    errorText = '';
    startedAt = null;
    _emit();
    await _bridge.stopListening();
    await _bridge.stopSpeaking();
    if (wasF6) await app.sendKeys(const ['f6']);
  }

  Future<void> _beginListening() async {
    if (_disposed || !active && startedAt == null) return;
    phase = VoiceCallPhase.listening;
    partialText = '';
    errorText = '';
    _emit();
    final ok = await _bridge.startListening();
    if (!ok && !app.demoMode && active) {
      errorText = '음성 인식을 시작할 수 없습니다 (다시 탭해 재시도)';
      _emit();
    }
  }

  Future<dynamic> _onNativeEvent(MethodCall call) async {
    if (_disposed || !active || mode != VoiceCallMode.phoneLoop) return null;
    final args = call.arguments is Map ? Map<String, dynamic>.from(call.arguments as Map) : const <String, dynamic>{};
    switch (call.method) {
      case 'onPartial':
        partialText = '${args['text'] ?? ''}'.trim();
        _emit();
      case 'onFinal':
        final text = '${args['text'] ?? ''}'.trim();
        partialText = '';
        if (text.isNotEmpty) {
          phase = VoiceCallPhase.thinking;
          _seenAgentTurns = _countAgentTurns(app.turns);
          _emit();
          await app.sendMessage(text);
        } else if (active) {
          await Future<void>.delayed(const Duration(milliseconds: 350));
          if (active && phase == VoiceCallPhase.listening) await _beginListening();
        }
      case 'onError':
        errorText = '${args['message'] ?? '음성 인식 대기 중'}';
        _emit();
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
    app.channels.feed.removeListener(_onFeedChanged);
    _bridge.setHandler(null);
    super.dispose();
  }
}
