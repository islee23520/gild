import 'dart:async';
import 'package:flutter/foundation.dart';
import 'package:flutter/services.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'app_controller.dart';
import 'gemini_usage_tracker.dart';
import 'i18n.dart';
import 'models.dart';
import 'voice_live_socket.dart';
import 'voice_voiceprint.dart';

export 'gemini_usage_tracker.dart';
export 'voice_live_socket.dart';
export 'voice_voiceprint.dart';

const List<(String, String)> _kVoiceKoEnAliases = [
  ('큐라', 'cura'),
  ('플랫폼', 'platform'),
  ('길드', 'gild'),
  ('도리', 'dori'),
  ('다이렉트', 'dori'),
  ('모바일', 'mobile'),
  ('데스크탑', 'desktop'),
  ('릴레이', 'relay'),
  ('오마키', 'omarchy'),
  ('판교', 'pangyo'),
  ('윈도우', 'windows'),
  ('맥미니', 'mac-mini'),
  ('코어', 'core'),
  ('웹', 'web'),
];

String normalizeVoiceSessionQuery(String raw) {
  var s = raw.toLowerCase();
  s = s.replaceAll(RegExp(r'(?:세션|워크스페이스|프로젝트|탭|화면)(?:으로|로|에)?'), ' ');
  s = s.replaceAll(RegExp(r'(?:이동해|전환해|바꿔|옮겨|변경해|가줘|이동|전환|변경|해줘|해주세요|줘|주세요|으로|로)\b'), ' ');
  s = s.replaceAll(RegExp(r'\b(?:switch|move|go|to|session|workspace|please)\b'), ' ');
  s = s.replaceAll(RegExp(r'[^a-z0-9가-힣]+'), ' ').trim();
  for (final pair in _kVoiceKoEnAliases) {
    if (s.contains(pair.$1)) s = s.replaceAll(pair.$1, '${pair.$1} ${pair.$2}');
  }
  return s.replaceAll(RegExp(r'\s+'), ' ').trim();
}

/// Fuzzy-matches a spoken Korean/English session query (e.g. "큐라 플랫폼 세션으로 이동해 줘")
/// against active Gild sessions and Direct Bot.
TerminalSession? matchVoiceSessionQuery(List<TerminalSession> sessions, String query) {
  final normQ = normalizeVoiceSessionQuery(query);
  if (normQ.isEmpty || sessions.isEmpty) return null;
  final tokens = normQ.split(' ').where((t) => t.length >= 2).toSet().toList();
  if (tokens.isEmpty) return null;
  final compactQ = normQ.replaceAll(' ', '');
  TerminalSession? best;
  var bestScore = 0;
  for (final s in sessions) {
    final rawHay = [
      s.effectiveName,
      s.displayName,
      s.sessionTitle,
      s.tabLabel,
      s.name,
      s.workspace,
      s.machine ?? '',
      s.provider,
      s.address,
      if (s.isDori) 'dori direct 도리 다이렉트',
    ].where((v) => v.trim().isNotEmpty).join(' ');
    final hay = normalizeVoiceSessionQuery(rawHay);
    final compactH = hay.replaceAll(' ', '');
    var score = 0;
    if (compactH == compactQ) {
      score = 100;
    } else if (compactH.contains(compactQ) && compactQ.length >= 2) {
      score = 90;
    } else {
      var hits = 0;
      for (final tok in tokens) {
        if (hay.contains(tok) || compactH.contains(tok)) {
          hits += 1;
        }
      }
      if (hits > 0) {
        // Alias expansion may double Korean+English tokens; scale against half when >=2 hits.
        final denom = hits >= 2 && tokens.length >= 4 ? (tokens.length / 2).ceil() : tokens.length;
        score = ((hits / denom).clamp(0.0, 1.0) * 80).round();
      }
    }
    if (score > bestScore) {
      bestScore = score;
      best = s;
    }
  }
  return bestScore >= 35 ? best : null;
}

/// Extracts a spoken switch-session request in phoneLoop fallback mode.
String? parseLocalSwitchSessionIntent(String raw) {
  final s = raw.trim();
  if (s.isEmpty) return null;
  final m = RegExp(
    r'(.+?)\s*(?:세션|워크스페이스|프로젝트|탭)?\s*(?:으로|로)\s*(?:이동|전환|바꿔|옮겨|가줘|가|변경)',
    caseSensitive: false,
  ).firstMatch(s);
  if (m != null) return m.group(1)?.trim();
  final en = RegExp(
    r'(?:switch|move|go)\s+(?:to\s+)?(.+?)(?:\s+session|\s+workspace)?$',
    caseSensitive: false,
  ).firstMatch(s);
  return en?.group(1)?.trim();
}

/// Merges streaming STT deltas into a single coherent sentence without choppy fragments.
String mergeVoiceSentenceDelta(String prev, String next) {
  final a = prev.trim();
  final b = next.trim();
  if (b.isEmpty) return a;
  if (a.isEmpty) return b;
  if (b.startsWith(a)) return b;
  if (a.endsWith(b)) return a;
  final needsSpace = RegExp(r'[A-Za-z0-9.,?!]$').hasMatch(a) && RegExp(r'^[A-Za-z0-9]').hasMatch(b);
  return needsSpace ? '$a $b' : '$a$b';
}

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
  Future<bool> startLiveAudio({int inputRate = 16000, int outputRate = 24000, String sessionLabel = '', bool voiceFocus = true}) async {
    try {
      return (await _ch.invokeMethod<bool>('startLiveAudio', {
            'inputRate': inputRate,
            'outputRate': outputRate,
            'sessionLabel': sessionLabel,
            'voiceFocus': voiceFocus,
          })) ??
          false;
    } catch (_) {
      return false;
    }
  }
  Future<bool> setVoiceFocus(bool enabled) async {
    try { return (await _ch.invokeMethod<bool>('setVoiceFocus', {'enabled': enabled})) ?? enabled; } catch (_) { return enabled; }
  }
  Future<bool> startCallSession({String sessionLabel = ''}) async {
    try {
      return (await _ch.invokeMethod<bool>('startCallSession', {'sessionLabel': sessionLabel})) ?? true;
    } catch (_) {
      return true;
    }
  }
  Future<void> updateCallNotification(String sessionLabel) async {
    try { await _ch.invokeMethod<void>('updateCallNotification', {'sessionLabel': sessionLabel}); } catch (_) {}
  }
  Future<bool> showMicModePicker() async {
    try { return (await _ch.invokeMethod<bool>('showMicModePicker')) ?? false; } catch (_) { return false; }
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
    this.onSessionSwitched,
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
    unawaited(_hydrateVoiceprint());
    unawaited(_hydrateTranscriptPref());
  }

  static const String _kShowTranscriptPrefKey = 'gild_voice_show_transcript';

  static const double _kClientBargeInRmsThreshold = 0.14;
  static const double _kFocusBargeInRmsThreshold = 0.18;
  static const int _kClientBargeInFrames = 2;

  final HerdrAppController app;
  final VoiceCallBridge _bridge;
  final String Function() _geminiKeyProvider;
  final VoiceLiveTransport? _customLive;
  late final VoiceLiveTransport _directGeminiLive;
  final VoiceLiveTransport _hostLive;
  VoidCallback? onApiKeyRequired;
  void Function(TerminalSession session)? onSessionSwitched;

  final VoiceFocusGate _focusGate = VoiceFocusGate(enabled: true);
  bool voiceFocusEnabled = true;
  OwnerVoiceprint? ownerVoiceprint;
  bool enrollingVoiceprint = false;
  double enrollmentProgress = 0.0;
  final List<Uint8List> _enrollChunks = [];
  bool _enrollStandaloneAudio = false;

  VoiceLiveTransport get _live =>
      _customLive ?? (mode == VoiceCallMode.geminiLive ? _directGeminiLive : _hostLive);

  bool get hasGeminiApiKey => _geminiKeyProvider().trim().isNotEmpty;
  bool get canStartVoiceCall => hasGeminiApiKey;
  bool get showCallOverlay => app.showVoiceCallOverlay;
  GeminiUsageTracker get usageTracker => app.geminiUsage;
  double get currentCallCostUsd => app.geminiUsage.currentCallCostUsd;
  int get currentCallTokens => app.geminiUsage.currentCallTokens;
  String get voiceLang => resolveVoiceBcp47Locale(app.appLocale);

  VoiceCallPhase phase = VoiceCallPhase.idle;
  VoiceCallMode mode = VoiceCallMode.geminiLive;
  String targetAddress = '', targetName = '', partialText = '', lastSpokenReply = '', errorText = '';
  String _partialRole = '';
  String activeToolSummary = '';
  double micLevel = 0.0;
  int inputSampleRate = 16000;
  int outputSampleRate = 24000;
  bool muted = false, speakerOn = false, expanded = false, showTranscript = false;
  DateTime? startedAt;
  final List<VoiceCallTranscriptLine> transcript = [];
  int _seenAgentTurns = 0;
  int _bargeInStreak = 0;
  int _callGen = 0;
  bool _disposed = false;
  bool _endingCall = false;
  bool sessionContextSynced = false;
  String _lastContextSig = '';
  String _lastPendingPromptSig = '';
  int _lastNotifiedAgentTurns = 0;
  DateTime? _lastContextPushAt;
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

  Future<void> _hydrateVoiceprint() async {
    final loaded = await OwnerVoiceprint.load();
    if (_disposed) return;
    ownerVoiceprint = loaded;
    _focusGate.voiceprint = loaded;
    _emit();
  }

  bool get hasOwnerVoiceprint => ownerVoiceprint != null;

  Future<void> toggleVoiceFocus() async {
    voiceFocusEnabled = !voiceFocusEnabled;
    _focusGate.enabled = voiceFocusEnabled;
    _focusGate.reset();
    await _bridge.setVoiceFocus(voiceFocusEnabled);
    _live.sendJson({'type': 'voice_focus', 'enabled': voiceFocusEnabled});
    _emit();
  }

  Future<void> startVoiceprintEnrollment() async {
    if (_disposed || enrollingVoiceprint) return;
    _enrollChunks.clear();
    enrollingVoiceprint = true;
    enrollmentProgress = 0.0;
    errorText = '';
    _enrollStandaloneAudio = !active || !isLiveMode;
    _emit();
    if (_enrollStandaloneAudio) {
      final granted = await _bridge.requestPermission(micOnly: true);
      if (!granted || _disposed) {
        enrollingVoiceprint = false;
        _enrollStandaloneAudio = false;
        errorText = '보이스프린트 등록을 위해 마이크 권한을 허용해 주세요.';
        _emit();
        return;
      }
      final ok = await _bridge.startLiveAudio(inputRate: 16000, outputRate: 24000, sessionLabel: '목소리 등록', voiceFocus: false);
      if (!ok || _disposed) {
        enrollingVoiceprint = false;
        _enrollStandaloneAudio = false;
        errorText = '마이크를 시작할 수 없습니다.';
        _emit();
      }
    }
  }

  Future<void> clearVoiceprint() async {
    ownerVoiceprint = null;
    _focusGate.voiceprint = null;
    await OwnerVoiceprint.save(null);
    _emit();
  }

  Future<bool> openIosMicModePicker() => _bridge.showMicModePicker();

  String _buildCurrentSessionContext({TerminalSession? overrideSession}) {
    final sess = overrideSession ?? app.activeSession;
    final addr = (sess?.address.isNotEmpty == true ? sess!.address : targetAddress).trim();
    final sameFeed = app.activeAddress == addr;
    return buildVoiceSessionContextBrief(
      session: sess,
      address: addr,
      fallbackName: targetName,
      turns: sameFeed ? app.turns : const [],
      rawScreen: sameFeed ? app.rawScreen : '',
      pendingPrompt: sameFeed ? app.pendingPrompt : null,
    );
  }

  String _computeContextSig() {
    final s = app.activeSession;
    final lastTurn = app.turns.isEmpty ? '' : '${app.turns.last.role}:${app.turns.last.text.length}:${app.turns.last.text.hashCode}';
    final pp = app.pendingPrompt == null ? '' : '${app.pendingPrompt!.kind}:${app.pendingPrompt!.title}';
    final rawSig = app.turns.isEmpty ? '${app.rawScreen.length}:${app.rawScreen.hashCode}' : '';
    return '$targetAddress|${s?.status ?? ''}|${app.turns.length}|$lastTurn|$pp|$rawSig';
  }

  String _pendingPromptSignature() {
    final pp = app.pendingPrompt;
    if (pp == null) return '';
    return '${pp.kind}|${pp.title}|${pp.options.length}|${pp.questions.length}';
  }

  void _pushLiveContextIfChanged({bool force = false}) {
    if (_disposed || !active || !isLiveMode || !_live.isConnected) return;
    if (app.activeAddress != targetAddress) return;
    final sig = _computeContextSig();
    if (!force && sig == _lastContextSig) return;

    final ppSig = _pendingPromptSignature();
    final hasNewPrompt = ppSig.isNotEmpty && ppSig != _lastPendingPromptSig;
    final completedAgentTurns = app.turns.where((t) => t.role != 'user' && !t.provisional && t.text.trim().isNotEmpty).length;
    final hasNewAgentAnswer = completedAgentTurns > _lastNotifiedAgentTurns;
    final shouldNotify = !force && (hasNewPrompt || hasNewAgentAnswer) && phase != VoiceCallPhase.speaking;

    final now = DateTime.now();
    if (!force && !shouldNotify && _lastContextPushAt != null && now.difference(_lastContextPushAt!).inMilliseconds < 1500) {
      return;
    }
    final ctx = _buildCurrentSessionContext();
    if (ctx.isEmpty) return;
    _lastContextSig = sig;
    _lastPendingPromptSig = ppSig;
    if (completedAgentTurns >= _lastNotifiedAgentTurns) {
      _lastNotifiedAgentTurns = completedAgentTurns;
    }
    _lastContextPushAt = now;
    sessionContextSynced = true;
    _live.sendJson({
      'type': 'context_update',
      'address': targetAddress,
      'context': ctx,
      if (shouldNotify) 'notify': true,
    });
  }

  bool _syncActiveTargetIfNeeded() {
    if (_disposed || !active) return false;
    final activeSess = app.activeSession;
    if (activeSess == null || activeSess.address.isEmpty || activeSess.address == targetAddress) {
      return false;
    }
    targetAddress = activeSess.address;
    targetName = activeSess.effectiveName;
    _seenAgentTurns = _countAgentTurns(app.turns);
    _lastContextSig = '';
    if (isLiveMode) {
      final ctx = _buildCurrentSessionContext(overrideSession: activeSess);
      _lastContextSig = _computeContextSig();
      _lastContextPushAt = DateTime.now();
      sessionContextSynced = ctx.isNotEmpty;
      _live.sendJson({
        'type': 'set_target',
        'address': targetAddress,
        'name': targetName,
        'workspace': activeSess.workspace,
        if (ctx.isNotEmpty) 'context': ctx,
      });
    }
    unawaited(_bridge.updateCallNotification(targetName));
    _emit();
    return true;
  }

  void _onChromeChanged() {
    if (_disposed) return;
    if (active && !canStartVoiceCall) {
      unawaited(endCall());
      return;
    }
    if (!showCallOverlay && expanded) {
      expanded = false;
    }
    if (_syncActiveTargetIfNeeded()) return;
    _emit();
  }

  List<TerminalSession> _allSwitchableSessions() {
    final list = <TerminalSession>[];
    final seen = <String>{};
    for (final s in app.rootSessions) {
      if (s.address.isNotEmpty && seen.add(s.address)) list.add(s);
    }
    final dori = app.doriInfo;
    if (dori != null && dori.address.isNotEmpty && seen.add(dori.address)) {
      list.insert(
        0,
        TerminalSession(
          address: dori.address,
          name: dori.label.isNotEmpty ? dori.label : 'Direct Bot',
          workspace: 'direct',
          provider: 'dori',
          isAgent: true,
          machine: dori.machine,
          isDori: true,
        ),
      );
    }
    return list;
  }

  Future<Map<String, dynamic>> _switchToSession(TerminalSession matched) async {
    targetAddress = matched.address;
    targetName = matched.effectiveName;
    _lastContextSig = '';
    if (isLiveMode) {
      final initialCtx = _buildCurrentSessionContext(overrideSession: matched);
      _live.sendJson({
        'type': 'set_target',
        'address': matched.address,
        'name': matched.effectiveName,
        'workspace': matched.workspace,
        if (initialCtx.isNotEmpty) 'context': initialCtx,
      });
    }
    unawaited(_bridge.updateCallNotification(targetName));
    onSessionSwitched?.call(matched);
    _emit();
    await app.selectSession(matched.address);
    _seenAgentTurns = _countAgentTurns(app.turns);
    _pushLiveContextIfChanged(force: true);
    _emit();
    return {
      'ok': true,
      'switched': true,
      'address': matched.address,
      'name': matched.effectiveName,
      'workspace': matched.workspace,
      'context': _buildCurrentSessionContext(overrideSession: matched),
    };
  }

  Future<Map<String, dynamic>> _executeMobileToolCall(
    String name,
    Map<String, dynamic> args,
    String currentAddress,
  ) async {
    if (name == 'list_sessions') {
      final list = _allSwitchableSessions();
      return {
        'ok': true,
        'count': list.length,
        'sessions': list
            .take(20)
            .map((s) => {
                  'address': s.address,
                  'name': s.effectiveName,
                  'workspace': s.workspace,
                  'machine': s.machine,
                  'provider': s.provider,
                  'active': s.address == targetAddress,
                })
            .toList(),
      };
    }
    if (name == 'switch_session') {
      final query = '${args['query'] ?? ''}'.trim();
      final list = _allSwitchableSessions();
      final hit = matchVoiceSessionQuery(list, query);
      if (hit == null) {
        return {
          'ok': false,
          'error': '일치하는 세션을 찾지 못했습니다: $query',
          'candidates': list.take(8).map((s) => {'address': s.address, 'name': s.effectiveName, 'workspace': s.workspace}).toList(),
        };
      }
      return _switchToSession(hit);
    }
    final addr = (targetAddress.isNotEmpty ? targetAddress : currentAddress).trim();
    if (addr.startsWith('room://')) {
      return {'ok': false, 'error': 'room target unsupported for voice tool'};
    }
    if (name == 'read_session_status') {
      if (addr.isEmpty) return {'ok': false, 'error': 'no active session'};
      if (!app.demoMode && app.activeAddress == addr) {
        try {
          await app.refreshActiveChat(force: true).timeout(const Duration(milliseconds: 2200));
        } catch (_) {}
      }
      final sess = app.activeSession;
      final recent = app.turns
          .where((t) => t.text.trim().isNotEmpty)
          .toList()
          .reversed
          .take(6)
          .toList()
          .reversed
          .map((t) {
            final clean = stripAnsiEscapes(t.text).trim();
            return '${t.role}: ${clean.length > 360 ? '${clean.substring(0, 360)}…' : clean}';
          })
          .toList();
      final pp = app.pendingPrompt;
      final screenTail = recent.isEmpty && app.rawScreen.trim().isNotEmpty
          ? stripAnsiEscapes(app.rawScreen)
              .split(RegExp(r'\r?\n'))
              .map((l) => l.trim())
              .where((l) => l.isNotEmpty)
              .toList()
              .reversed
              .take(12)
              .toList()
              .reversed
              .join('\n')
          : '';
      return {
        'ok': true,
        'address': addr,
        'name': sess?.effectiveName ?? targetName,
        'workspace': sess?.workspace ?? '',
        'machine': sess?.machine ?? '',
        'provider': sess?.provider ?? '',
        'status': sess?.status ?? '',
        if (pp != null)
          'pendingPrompt': {
            'kind': pp.kind,
            'title': pp.title,
            'options': pp.options.take(6).map((o) => '${o.index}: ${o.label}').toList(),
          },
        'recent': recent,
        if (screenTail.isNotEmpty) 'screenTail': screenTail.length > 1000 ? screenTail.substring(screenTail.length - 1000) : screenTail,
      };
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

  Future<void> _hydrateTranscriptPref() async {
    try {
      final prefs = await SharedPreferences.getInstance();
      final saved = prefs.getBool(_kShowTranscriptPrefKey);
      if (saved != null && !_disposed && saved != showTranscript) {
        showTranscript = saved;
        _emit();
      }
    } catch (_) {}
  }

  Future<void> toggleShowTranscript() async {
    showTranscript = !showTranscript;
    _emit();
    try {
      final prefs = await SharedPreferences.getInstance();
      await prefs.setBool(_kShowTranscriptPrefKey, showTranscript);
    } catch (_) {}
  }

  void _emit() { if (!_disposed) notifyListeners(); }

  void _pushLine(String role, String text) {
    final clean = text.trim();
    if (clean.isEmpty) return;
    final now = DateTime.now();
    if (transcript.isNotEmpty) {
      final last = transcript.last;
      final sameRole = last.role == role;
      final recent = now.difference(last.at).inSeconds <= 6;
      final sentenceClosed = RegExp(r'(?:[.?!。！？\n]|(?:요|다|죠|까|네요|세요|습니다|입니다))$').hasMatch(last.text.trim());
      if (sameRole && recent && !sentenceClosed) {
        transcript[transcript.length - 1] = VoiceCallTranscriptLine(
          role: role,
          text: mergeVoiceSentenceDelta(last.text, clean),
          at: now,
        );
        return;
      }
    }
    transcript.add(VoiceCallTranscriptLine(role: role, text: clean, at: now));
    if (transcript.length > 20) transcript.removeRange(0, transcript.length - 20);
  }

  void setExpanded(bool next) {
    final effective = next && showCallOverlay;
    if (expanded == effective) return;
    expanded = effective;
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

  Future<void> startCall({VoiceCallMode? preferredMode, bool openFullSheet = false}) async {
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
    speakerOn = false;
    expanded = openFullSheet && showCallOverlay;
    partialText = '';
    errorText = '';
    activeToolSummary = '';
    micLevel = 0.0;
    inputSampleRate = 16000;
    outputSampleRate = 24000;
    _bargeInStreak = 0;
    transcript.clear();
    app.geminiUsage.startNewCall();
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
    await _bridge.startCallSession(sessionLabel: targetName);
    if (_disposed || gen != _callGen) return;
    await _beginListening();
  }

  Future<void> _startLiveSession(int gen) async {
    phase = VoiceCallPhase.connecting;
    sessionContextSynced = false;
    _lastContextSig = '';
    _emit();

    final granted = await _bridge.requestPermission(micOnly: true);
    if (_disposed || gen != _callGen) return;
    if (!granted && !app.demoMode) {
      errorText = '마이크 권한을 허용해 주세요';
      phase = VoiceCallPhase.listening;
      _emit();
      return;
    }

    if (!app.demoMode && app.activeAddress == targetAddress && app.turns.isEmpty && app.rawScreen.isEmpty) {
      try {
        await app.refreshActiveChat(force: true).timeout(const Duration(milliseconds: 1500));
      } catch (_) {}
      if (_disposed || gen != _callGen || !active) return;
    }

    await _bridge.setSpeaker(speakerOn);
    if (_disposed || gen != _callGen || !active) return;
    await _bridge.setMuted(muted);
    if (_disposed || gen != _callGen || !active) return;
    final audioOk = await _bridge.startLiveAudio(
      inputRate: inputSampleRate,
      outputRate: outputSampleRate,
      sessionLabel: targetName,
      voiceFocus: voiceFocusEnabled,
    );
    if (_disposed || gen != _callGen) return;
    if (!audioOk && !app.demoMode) {
      errorText = '실시간 오디오 장치를 시작할 수 없습니다';
      phase = VoiceCallPhase.listening;
      _emit();
      return;
    }
    _focusGate.enabled = voiceFocusEnabled;
    _focusGate.sampleRate = inputSampleRate;
    _focusGate.reset();
    _live.sendJson({'type': 'voice_focus', 'enabled': voiceFocusEnabled});

    final initialCtx = _buildCurrentSessionContext();
    _lastContextSig = _computeContextSig();
    _lastPendingPromptSig = _pendingPromptSignature();
    _lastNotifiedAgentTurns = app.turns.where((t) => t.role != 'user' && !t.provisional && t.text.trim().isNotEmpty).length;
    _lastContextPushAt = DateTime.now();
    sessionContextSynced = initialCtx.isNotEmpty;

    try {
      final ticket = mode == VoiceCallMode.hostAgyLive ? await app.refreshMediaTicket() : null;
      if (_disposed || gen != _callGen || !active) return;
      await _live.connect(
        app.activeProfile,
        mode: wsModeParam,
        address: targetAddress,
        lang: voiceLang,
        ticket: ticket,
        sessionContext: initialCtx,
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
    if (_endingCall) return;
    _endingCall = true;
    try {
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
      sessionContextSynced = false;
      _lastContextSig = '';
      _lastPendingPromptSig = '';
      _lastNotifiedAgentTurns = 0;
      startedAt = null;
      _emit();
      if (wasLive) {
        await _live.close();
        await _bridge.stopLiveAudio();
      }
      await _bridge.endSession();
    } finally {
      _endingCall = false;
    }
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
          _partialRole = '';
        } else {
          partialText = (_partialRole == role && partialText.isNotEmpty)
              ? mergeVoiceSentenceDelta(partialText, text)
              : text;
          _partialRole = role;
        }
        _emit();
      case 'switch_session':
        final nextAddr = '${ev['address'] ?? ''}'.trim();
        if (nextAddr.isEmpty) return;
        final matched = _allSwitchableSessions().where((s) => s.address == nextAddr).firstOrNull;
        if (matched != null) {
          unawaited(_switchToSession(matched));
        } else {
          targetAddress = nextAddr;
          if ('${ev['name'] ?? ''}'.trim().isNotEmpty) targetName = '${ev['name']}'.trim();
          unawaited(app.selectSession(nextAddr));
          _emit();
        }
      case 'usage':
        final rawMeta = ev['usageMetadata'];
        if (rawMeta is Map) {
          app.geminiUsage.recordUsageMetadata(Map<String, dynamic>.from(rawMeta));
          _emit();
        }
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
    if (_disposed) return null;
    if (call.method == 'onHangupFromNotification' || call.method == 'onExternalEndCall') {
      if (active || startedAt != null) {
        await endCall();
      }
      return null;
    }
    final args = call.arguments is Map ? Map<String, dynamic>.from(call.arguments as Map) : const <String, dynamic>{};

    if (call.method == 'onAudioChunk') {
      final rawPcm = args['pcm'];
      final Uint8List? pcm = rawPcm is Uint8List
          ? rawPcm
          : (rawPcm is List<int> ? Uint8List.fromList(rawPcm) : null);
      final rms = ((args['rms'] as num?)?.toDouble() ?? 0.0).clamp(0.0, 1.0);

      if (enrollingVoiceprint && pcm != null && pcm.isNotEmpty) {
        _enrollChunks.add(pcm);
        enrollmentProgress = (_enrollChunks.length / 70.0).clamp(0.0, 1.0);
        micLevel = rms;
        _emit();
        if (_enrollChunks.length >= 70) {
          final captured = List<Uint8List>.from(_enrollChunks);
          _enrollChunks.clear();
          enrollingVoiceprint = false;
          final wasStandalone = _enrollStandaloneAudio;
          _enrollStandaloneAudio = false;
          if (wasStandalone) unawaited(_bridge.stopLiveAudio());
          final vp = OwnerVoiceprint.extractFromChunks(captured, sampleRate: inputSampleRate);
          if (vp != null) {
            ownerVoiceprint = vp;
            _focusGate.voiceprint = vp;
            voiceFocusEnabled = true;
            _focusGate.enabled = true;
            await OwnerVoiceprint.save(vp);
            errorText = '';
          } else {
            errorText = '목소리가 너무 작아 등록하지 못했습니다. 가까이서 다시 말씀해 주세요.';
          }
          enrollmentProgress = 0.0;
          _emit();
        }
        return null;
      }

      if (!active || !isLiveMode) return null;
      if (muted) {
        _bargeInStreak = 0;
        if (micLevel != 0.0) {
          micLevel = 0.0;
          _emit();
        }
        return null;
      }

      final processed = (pcm != null && pcm.isNotEmpty) ? _focusGate.process(pcm, rms) : null;
      final effRms = processed?.effectiveRms ?? rms;
      final prevLevel = micLevel;
      micLevel = effRms;
      if ((effRms - prevLevel).abs() >= 0.015 || (effRms == 0.0 && prevLevel != 0.0)) {
        _emit();
      }

      final bargeThresh = (voiceFocusEnabled && ownerVoiceprint != null) ? _kFocusBargeInRmsThreshold : _kClientBargeInRmsThreshold;
      final bargeFrames = (voiceFocusEnabled && ownerVoiceprint != null) ? (_kClientBargeInFrames + 1) : _kClientBargeInFrames;
      if (phase == VoiceCallPhase.speaking) {
        if ((processed?.passedGate ?? true) && effRms >= bargeThresh) {
          _bargeInStreak += 1;
          if (_bargeInStreak >= bargeFrames) {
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

      final outPcm = processed?.pcm ?? pcm;
      if (_live.isConnected && outPcm != null && outPcm.isNotEmpty) {
        _live.sendAudio(outPcm);
      }
      return null;
    }
    if (!active) return null;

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
          final switchQ = parseLocalSwitchSessionIntent(text);
          if (switchQ != null) {
            final hit = matchVoiceSessionQuery(_allSwitchableSessions(), switchQ);
            if (hit != null) {
              await _switchToSession(hit);
              final reply = '${hit.effectiveName} 세션으로 이동했습니다.';
              _pushLine('agent', reply);
              phase = VoiceCallPhase.speaking;
              _emit();
              _bridge.speak(reply, locale: voiceLang).then((ok) {
                if (!ok && active && phase == VoiceCallPhase.speaking) _beginListening();
              });
              return null;
            }
          }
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
    if (_syncActiveTargetIfNeeded()) return;
    if (app.activeAddress != targetAddress) return;
    if (isLiveMode) {
      _pushLiveContextIfChanged();
      return;
    }
    if (mode != VoiceCallMode.phoneLoop) return;
    final ppSig = _pendingPromptSignature();
    if (ppSig.isNotEmpty && ppSig != _lastPendingPromptSig && app.pendingPrompt != null) {
      _lastPendingPromptSig = ppSig;
      final pp = app.pendingPrompt!;
      final qText = pp.questions.isNotEmpty ? pp.questions.first.question : pp.title;
      final cleanQ = sanitizeTextForSpeech(qText);
      if (cleanQ.isNotEmpty && cleanQ != lastSpokenReply) {
        lastSpokenReply = cleanQ;
        _pushLine('agent', cleanQ);
        phase = VoiceCallPhase.speaking;
        _emit();
        _bridge.speak(cleanQ, locale: voiceLang).then((ok) {
          if (!ok && active && phase == VoiceCallPhase.speaking) _beginListening();
        });
        return;
      }
    }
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
