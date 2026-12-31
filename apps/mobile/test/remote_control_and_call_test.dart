import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:herdr_chat_mobile/src/api_client.dart';
import 'package:herdr_chat_mobile/src/app_controller.dart';
import 'package:herdr_chat_mobile/src/biometric_lock.dart';
import 'package:herdr_chat_mobile/src/models.dart';
import 'package:herdr_chat_mobile/src/secure_store.dart';
import 'package:herdr_chat_mobile/src/theme.dart';
import 'package:herdr_chat_mobile/src/voice_call_controller.dart';
import 'package:herdr_chat_mobile/src/widgets/biometric_lock_overlay.dart';
import 'package:herdr_chat_mobile/src/widgets/composer_bar.dart';
import 'package:herdr_chat_mobile/src/widgets/mobile_settings_view.dart';
import 'package:herdr_chat_mobile/src/widgets/voice_call_overlay.dart';
import 'package:shared_preferences/shared_preferences.dart';

class _InMemorySecureStore extends SecureStoreChannel {
  _InMemorySecureStore() : super(const MethodChannel('test/secure_store'), true);
  final Map<String, String> data = {};

  @override
  Future<String?> read(String key) async => data[key];

  @override
  Future<bool> write(String key, String value) async {
    data[key] = value;
    return true;
  }

  @override
  Future<bool> delete(String key) async {
    data.remove(key);
    return true;
  }
}

class _FakeBiometricLock extends BiometricLockChannel {
  _FakeBiometricLock() : super(const MethodChannel('test/biometric'));
  bool available = true;
  bool nextAuthOk = true;
  String nextError = '';
  int authCalls = 0;
  bool secureScreen = false;

  @override
  Future<BiometricAvailability> isAvailable() async =>
      BiometricAvailability(available: available, biometric: available, type: available ? 'faceId' : 'none');

  @override
  Future<BiometricAuthResult> authenticate({String reason = ''}) async {
    authCalls += 1;
    return BiometricAuthResult(ok: nextAuthOk, error: nextAuthOk ? '' : nextError);
  }

  @override
  Future<void> setSecureScreen(bool enabled) async {
    secureScreen = enabled;
  }
}

class _MockRemoteTransport extends DemoHerdrTransport {
  final StreamController<Map<String, dynamic>> sseCtrl = StreamController<Map<String, dynamic>>.broadcast();
  final List<Map<String, dynamic>> posted = [];

  @override
  Stream<Map<String, dynamic>> subscribeEvents(GatewayProfile profile, {String deviceId = ''}) => sseCtrl.stream;

  @override
  Future<Map<String, dynamic>> postJson(GatewayProfile profile, String path, Map<String, dynamic> body) async {
    posted.add({'path': path, 'body': Map<String, dynamic>.from(body)});
    return super.postJson(profile, path, body);
  }
}

class _FakeVoiceBridge extends VoiceCallBridge {
  _FakeVoiceBridge() : super(const MethodChannel('test/voice'));
  Future<dynamic> Function(MethodCall call)? _handler;
  bool permGranted = true;
  bool? lastMicOnly;
  bool listening = false;
  bool muted = false;
  bool speaker = false;
  bool ended = false;
  bool liveAudioActive = false;
  int liveInputRate = 0;
  int liveOutputRate = 0;
  int flushCount = 0;
  int stopLiveCount = 0;
  final List<String> spoken = [];
  final List<({Uint8List pcm, int sampleRate})> playedChunks = [];
  String lastListenLocale = '';
  String lastSpeakLocale = '';

  @override
  void setHandler(Future<dynamic> Function(MethodCall call)? handler) => _handler = handler;
  @override
  Future<bool> requestPermission({bool micOnly = false}) async {
    lastMicOnly = micOnly;
    return permGranted;
  }
  @override
  Future<bool> startListening({String locale = 'ko-KR'}) async { lastListenLocale = locale; listening = true; return true; }
  @override
  Future<void> stopListening() async { listening = false; }
  @override
  Future<bool> speak(String text, {String locale = 'ko-KR'}) async { lastSpeakLocale = locale; spoken.add(text); return true; }
  @override
  Future<void> stopSpeaking() async {}
  @override
  Future<bool> setSpeaker(bool enabled) async { speaker = enabled; return speaker; }
  @override
  Future<bool> setMuted(bool next) async { muted = next; return muted; }
  @override
  Future<bool> startLiveAudio({int inputRate = 16000, int outputRate = 24000, String sessionLabel = '', bool voiceFocus = true}) async {
    liveAudioActive = true;
    liveInputRate = inputRate;
    liveOutputRate = outputRate;
    return true;
  }
  @override
  Future<bool> playPcmChunk(Uint8List pcm, {int sampleRate = 24000}) async {
    playedChunks.add((pcm: pcm, sampleRate: sampleRate));
    return true;
  }
  @override
  Future<void> flushPlayback() async {
    flushCount += 1;
  }
  @override
  Future<void> stopLiveAudio() async {
    liveAudioActive = false;
    stopLiveCount += 1;
  }
  @override
  Future<bool> startCallSession({String sessionLabel = ''}) async => true;
  @override
  Future<void> updateCallNotification(String sessionLabel) async {}
  @override
  Future<bool> setVoiceFocus(bool enabled) async => enabled;
  @override
  Future<bool> showMicModePicker() async => false;
  @override
  Future<void> endSession() async {
    listening = false;
    liveAudioActive = false;
    ended = true;
  }

  Future<void> emit(String method, [dynamic args]) async => _handler?.call(MethodCall(method, args));
}

class _FakeVoiceLiveTransport implements VoiceLiveTransport {
  bool _connected = false;
  int closeCount = 0;
  final List<Map<String, String>> connections = [];
  final List<Uint8List> sentAudio = [];
  final List<Map<String, dynamic>> sentJson = [];

  void Function(Uint8List pcmBytes)? _onAudio;
  void Function(Map<String, dynamic> event)? _onEvent;
  void Function(String? reason)? _onClosed;

  @override
  bool get isConnected => _connected;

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
    connections.add({'mode': mode, 'address': address, 'lang': lang, 'sessionContext': sessionContext});
    _onAudio = onAudio;
    _onEvent = onEvent;
    _onClosed = onClosed;
    _connected = true;
  }

  @override
  void sendAudio(Uint8List pcmBytes) {
    if (_connected) sentAudio.add(Uint8List.fromList(pcmBytes));
  }

  @override
  void sendJson(Map<String, dynamic> payload) {
    if (_connected) sentJson.add(Map<String, dynamic>.from(payload));
  }

  @override
  Future<void> close() async {
    if (_connected) closeCount += 1;
    _connected = false;
    _onAudio = null;
    _onEvent = null;
    _onClosed = null;
  }

  void emitAudio(Uint8List pcm) => _onAudio?.call(pcm);
  void emitEvent(Map<String, dynamic> ev) => _onEvent?.call(ev);
  void emitClosed([String? reason]) {
    _connected = false;
    _onClosed?.call(reason);
  }
}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  test('remote device_control switches active session via SSE, notifies UI, deduplicates cmdId & posts ACK', () async {
    final tr = _MockRemoteTransport();
    final ctrl = HerdrAppController(liveTransport: tr, demoTransport: tr, initialDemoMode: false);
    await ctrl.init(enablePolling: true);
    expect(ctrl.activeAddress, 't1');

    String? navTab;
    String? navAddr;
    ctrl.onRemoteNavigate = ({required String tab, String? address, ChatViewMode? viewMode, required String notice}) {
      navTab = tab;
      navAddr = address;
    };

    final cmd = {'cmdId': 'dc_test_1', 'action': 'focus_session', 'address': 'workstation-a/t5', 'byAgent': 'herdr-bot'};
    tr.sseCtrl.add({'type': 'device_control', 'command': cmd});
    await Future<void>.delayed(const Duration(milliseconds: 80));

    expect(ctrl.activeAddress, 'workstation-a/t5');
    expect(navTab, 'chat');
    expect(navAddr, 'workstation-a/t5');
    expect(ctrl.remoteControlNotice, contains('herdr-bot'));
    final acks = tr.posted.where((p) => p['path'] == '/api/device/control/ack').toList();
    expect(acks.length, 1);
    expect((acks.first['body'] as Map)['activeAddress'], 'workstation-a/t5');

    // Duplicate cmdId ignored
    await ctrl.handleRemoteControlCommand(cmd);
    expect(tr.posted.where((p) => p['path'] == '/api/device/control/ack').length, 1);

    await tr.sseCtrl.close();
    ctrl.dispose();
  });

  test('voice call controller supports full-sheet open, mute, speaker toggle, STT->send->TTS loop & clean hangup', () async {
    final tr = _MockRemoteTransport();
    final ctrl = HerdrAppController(liveTransport: tr, demoTransport: tr, initialDemoMode: true);
    await ctrl.init(enablePolling: false);

    final bridge = _FakeVoiceBridge();
    final vc = MobileVoiceCallController(ctrl, bridge: bridge, geminiKeyProvider: () => 'AIza_test_key_1234');
    await vc.startCall();
    expect(vc.active, true);
    expect(vc.mode, VoiceCallMode.phoneLoop);
    expect(vc.expanded, false);
    expect(vc.showTranscript, false);
    vc.setExpanded(true);
    expect(vc.expanded, true);
    expect(vc.phase, VoiceCallPhase.listening);
    expect(bridge.listening, true);

    await vc.toggleMute();
    expect(vc.muted, true);
    expect(bridge.muted, true);
    await vc.toggleMute();
    expect(vc.muted, false);

    expect(vc.speakerOn, false);
    expect(bridge.speaker, false);

    await vc.toggleSpeaker();
    expect(vc.speakerOn, true);
    expect(bridge.speaker, true);
    await vc.toggleSpeaker();
    expect(vc.speakerOn, false);
    expect(bridge.speaker, false);

    await bridge.emit('onPartial', {'text': '다른 세션'});
    expect(vc.partialText, '다른 세션');
    await bridge.emit('onFinal', {'text': '다른 세션 보여줘'});
    expect(vc.phase, VoiceCallPhase.thinking);
    expect(vc.transcript.last.text, '다른 세션 보여줘');

    await vc.endCall();
    expect(vc.active, false);
    expect(bridge.ended, true);
    vc.dispose();
    ctrl.dispose();
  });

  test('new voice call always resets audio route to earpiece (not speakerphone)', () async {
    final tr = _MockRemoteTransport();
    final ctrl = HerdrAppController(liveTransport: tr, demoTransport: tr, initialDemoMode: true);
    await ctrl.init(enablePolling: false);

    final bridge = _FakeVoiceBridge();
    final vc = MobileVoiceCallController(ctrl, bridge: bridge, geminiKeyProvider: () => 'AIza_test_key_1234');
    await vc.startCall();
    await vc.toggleSpeaker();
    expect(vc.speakerOn, true);
    await vc.endCall();

    await vc.startCall();
    expect(vc.speakerOn, false);
    expect(bridge.speaker, false);
    await vc.endCall();
    vc.dispose();
    ctrl.dispose();
  });

  test('buildVoiceLiveWebSocketUri formats wss URL cleanly and never leaks permanent token', () {
    const prof = GatewayProfile(
      name: 'Relay',
      baseUrl: 'https://relay.example.test/gild-relay/',
      token: 'hcm_super_secret_token',
    );
    final uri = buildVoiceLiveWebSocketUri(prof, mode: 'gemini', address: 't1', lang: 'ko-KR');
    expect(uri.scheme, 'wss');
    expect(uri.path, '/gild-relay/api/voice/ws');
    expect(uri.queryParameters['mode'], 'gemini');
    expect(uri.queryParameters['address'], 't1');
    expect(uri.queryParameters['lang'], 'ko-KR');
    expect(uri.toString().contains('hcm_super_secret_token'), false);
  });

  test('geminiLive streams full-duplex PCM, handles server interrupted & client 2-frame RMS barge-in, tool_call & mid-call set_target', () async {
    final tr = _MockRemoteTransport();
    final ctrl = HerdrAppController(liveTransport: tr, demoTransport: tr, initialDemoMode: false);
    await ctrl.init(enablePolling: false);

    final bridge = _FakeVoiceBridge();
    final live = _FakeVoiceLiveTransport();
    final vc = MobileVoiceCallController(ctrl, bridge: bridge, liveTransport: live, geminiKeyProvider: () => 'AIza_test_key_1234');

    await vc.startCall();
    expect(vc.active, true);
    expect(vc.mode, VoiceCallMode.geminiLive);
    expect(bridge.liveAudioActive, true);
    expect(bridge.liveInputRate, 16000);
    expect(bridge.liveOutputRate, 24000);
    expect(live.connections.length, 1);
    expect(live.connections.first['mode'], 'gemini');
    expect(live.connections.first['address'], 't1');

    live.emitEvent({'type': 'ready', 'mode': 'gemini', 'inputRate': 16000, 'outputRate': 24000, 'session': 'live_1'});
    expect(vc.phase, VoiceCallPhase.listening);

    // Client mic PCM -> WS
    final micChunk = Uint8List.fromList(List<int>.filled(1280, 7));
    await bridge.emit('onAudioChunk', {'pcm': micChunk, 'rms': 0.08});
    expect(live.sentAudio.length, 1);
    expect(live.sentAudio.first.length, 1280);
    expect(vc.micLevel, closeTo(0.08, 0.001));

    // Mute suppresses outgoing audio & sends mute event
    await vc.toggleMute();
    expect(live.sentJson.last, {'type': 'mute', 'muted': true});
    await bridge.emit('onAudioChunk', {'pcm': micChunk, 'rms': 0.25});
    expect(live.sentAudio.length, 1);
    await vc.toggleMute();
    expect(live.sentJson.last, {'type': 'mute', 'muted': false});

    // Server audio PCM -> native playback & speaking state
    final speakerChunk = Uint8List.fromList(List<int>.filled(960, 3));
    live.emitAudio(speakerChunk);
    expect(vc.phase, VoiceCallPhase.speaking);
    expect(bridge.playedChunks.length, 1);
    expect(bridge.playedChunks.first.sampleRate, 24000);

    // Server interrupted -> instant flushPlayback() & listening
    live.emitEvent({'type': 'interrupted'});
    expect(bridge.flushCount, 1);
    expect(vc.phase, VoiceCallPhase.listening);

    // Resume speaking, then test client AEC RMS 2-frame barge-in
    live.emitAudio(speakerChunk);
    expect(vc.phase, VoiceCallPhase.speaking);
    // Single spike does not barge in
    await bridge.emit('onAudioChunk', {'pcm': micChunk, 'rms': 0.18});
    expect(vc.phase, VoiceCallPhase.speaking);
    expect(bridge.flushCount, 1);
    // Quiet frame resets streak
    await bridge.emit('onAudioChunk', {'pcm': micChunk, 'rms': 0.04});
    expect(vc.phase, VoiceCallPhase.speaking);
    // Two consecutive frames >= 0.14 trigger immediate barge-in
    await bridge.emit('onAudioChunk', {'pcm': micChunk, 'rms': 0.16});
    expect(vc.phase, VoiceCallPhase.speaking);
    await bridge.emit('onAudioChunk', {'pcm': micChunk, 'rms': 0.21});
    expect(vc.phase, VoiceCallPhase.listening);
    expect(bridge.flushCount, 2);
    expect(live.sentJson.any((m) => m['type'] == 'barge_in'), true);

    // Tool call badge + transcript + turn_complete clear
    live.emitEvent({'type': 'tool_call', 'name': 'run_command', 'summary': '테스트 실행 중'});
    expect(vc.activeToolSummary, '테스트 실행 중');
    live.emitEvent({'type': 'transcript', 'role': 'agent', 'text': '테스트를 확인하고 있어요', 'final': false});
    expect(vc.partialText, '테스트를 확인하고 있어요');
    live.emitEvent({'type': 'transcript', 'role': 'agent', 'text': '테스트 모두 통과했습니다.', 'final': true});
    expect(vc.partialText, '');
    expect(vc.transcript.last.text, '테스트 모두 통과했습니다.');
    live.emitEvent({'type': 'turn_complete'});
    expect(vc.activeToolSummary, '');
    expect(vc.phase, VoiceCallPhase.listening);

    // Mid-call session switch -> sends set_target (followed by context_update) without hanging up
    await ctrl.selectSession('workstation-a/t5');
    expect(vc.active, true);
    expect(vc.targetAddress, 'workstation-a/t5');
    final setTargetMsg = live.sentJson.lastWhere((m) => m['type'] == 'set_target');
    expect(setTargetMsg['address'], 'workstation-a/t5');
    expect(setTargetMsg['name'], 'OmO Worker');

    await vc.endCall();
    expect(vc.active, false);
    expect(bridge.stopLiveCount, 1);
    expect(bridge.ended, true);
    expect(live.closeCount, 1);

    await tr.sseCtrl.close();
    vc.dispose();
    ctrl.dispose();
  });

  test('hostAgyLive mode switching, gemini_key_missing auto-fallback on AGY target & clean teardown', () async {
    final tr = _MockRemoteTransport();
    final ctrl = HerdrAppController(liveTransport: tr, demoTransport: tr, initialDemoMode: false);
    await ctrl.init(enablePolling: false);
    expect(ctrl.activeSession?.provider, 'agy');

    final bridge = _FakeVoiceBridge();
    final live = _FakeVoiceLiveTransport();
    final vc = MobileVoiceCallController(ctrl, bridge: bridge, liveTransport: live, geminiKeyProvider: () => 'AIza_test_key_1234');

    await vc.startCall();
    expect(vc.mode, VoiceCallMode.geminiLive);
    expect(live.connections.last['mode'], 'gemini');

    // Relay reports gemini_key_missing on an AGY session -> auto-switches to hostAgyLive
    live.emitEvent({'type': 'error', 'code': 'gemini_key_missing', 'message': 'GEMINI_API_KEY not configured'});
    await Future<void>.delayed(const Duration(milliseconds: 40));

    expect(vc.active, true);
    expect(vc.mode, VoiceCallMode.hostAgyLive);
    expect(live.connections.length, 2);
    expect(live.connections.last['mode'], 'host_agy');
    expect(bridge.stopLiveCount, 1);
    expect(bridge.liveAudioActive, true);

    // Relay reports host_agy_needs_in_process -> auto-switches to phoneLoop
    live.emitEvent({'type': 'error', 'code': 'host_agy_needs_in_process', 'message': 'sharedServer'});
    await Future<void>.delayed(const Duration(milliseconds: 40));
    expect(vc.mode, VoiceCallMode.phoneLoop);
    expect(bridge.liveAudioActive, false);
    expect(bridge.listening, true);

    await vc.endCall();
    expect(vc.active, false);
    expect(bridge.ended, true);

    await tr.sseCtrl.close();
    vc.dispose();
    ctrl.dispose();
  });

  test('HttpHerdrTransport resolveImageUrl never leaks permanent token in URL', () {
    final tr = HttpHerdrTransport();
    const prof = GatewayProfile(name: 'Relay', baseUrl: 'https://relay.example.test/gild-relay', token: 'hcm_super_secret_token');
    final url = tr.resolveImageUrl(prof, '/tmp/a.png', null);
    expect(url.contains('token='), false);
    expect(url.contains('hcm_super_secret_token'), false);
    tr.close();
  });

  test('on-device Gemini API key uses SecureStore only, gates call activation when unset, and ends active call when deleted', () async {
    SharedPreferences.setMockInitialValues({});
    final sec = _InMemorySecureStore();
    final tr = _MockRemoteTransport();
    final ctrl = HerdrAppController(liveTransport: tr, demoTransport: tr, secureStore: sec, initialDemoMode: false);
    await ctrl.init(enablePolling: false);

    final bridge = _FakeVoiceBridge();
    final live = _FakeVoiceLiveTransport();
    var gateTriggered = 0;
    final vc = MobileVoiceCallController(
      ctrl,
      bridge: bridge,
      liveTransport: live,
      onApiKeyRequired: () => gateTriggered += 1,
    );

    // 1. Key unset -> call mode strictly disabled
    expect(ctrl.hasGeminiApiKey, false);
    expect(vc.canStartVoiceCall, false);
    await vc.startCall();
    expect(vc.active, false);
    expect(bridge.liveAudioActive, false);
    expect(bridge.listening, false);
    expect(live.connections, isEmpty);
    expect(gateTriggered, 1);

    // 2. Save key -> persisted in SecureStore only, zero SharedPreferences or Relay leakage
    const secretKey = 'AIzaSy_Test_OnDevice_Secret_9876';
    await ctrl.setGeminiApiKey(secretKey);
    expect(ctrl.hasGeminiApiKey, true);
    expect(ctrl.geminiApiKeyMasked, '••••9876');
    expect(sec.data['gild.gemini.api_key'], secretKey);
    final sp = await SharedPreferences.getInstance();
    for (final k in sp.getKeys()) {
      expect('${sp.get(k)}'.contains(secretKey), false, reason: 'API key must never be written to SharedPreferences ($k)');
    }
    expect(tr.posted.toString().contains(secretKey), false);

    // 3. With key set -> call activates in geminiLive even when Relay /api/health reports voiceLiveGeminiAvailable=false
    ctrl.voiceLiveHealthChecked = true;
    ctrl.voiceLiveGeminiAvailable = false;
    ctrl.setAppLocale('en');
    await vc.startCall();
    expect(vc.active, true);
    expect(vc.mode, VoiceCallMode.geminiLive);
    expect(live.connections.last['mode'], 'gemini');
    expect(live.connections.last['lang'], 'en-US');

    // 4. Clearing key mid-call immediately terminates active call and re-locks gate
    await ctrl.clearGeminiApiKey();
    await Future<void>.delayed(const Duration(milliseconds: 20));
    expect(ctrl.hasGeminiApiKey, false);
    expect(vc.canStartVoiceCall, false);
    expect(vc.active, false);
    expect(sec.data.containsKey('gild.gemini.api_key'), false);

    await tr.sseCtrl.close();
    vc.dispose();
    ctrl.dispose();
  });

  test('buildDirectGeminiSetupPayload enforces Korean lock by default, supports en-US/ja-JP, and omits unsupported languageCode', () {
    final ko = buildDirectGeminiSetupPayload(address: 'dori://host-b', lang: 'ko-KR');
    final koSys = (((ko['setup'] as Map)['systemInstruction'] as Map)['parts'] as List).first['text'] as String;
    expect(koSys, contains('LANGUAGE LOCK (ko-KR)'));
    expect(koSys, contains('한국어'));
    final speechCfg = ((ko['setup'] as Map)['generationConfig'] as Map)['speechConfig'] as Map;
    expect(speechCfg.containsKey('languageCode'), false);
    expect(kGeminiLiveWsEndpoint, 'wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent');
    expect(kGeminiLiveWsEndpoint.contains('key='), false);
    final decls = (((ko['setup'] as Map)['tools'] as List).first as Map)['functionDeclarations'] as List;
    final readStatus = decls.cast<Map>().firstWhere((d) => d['name'] == 'read_session_status');
    expect(readStatus.containsKey('parameters'), false);

    final en = buildDirectGeminiSetupPayload(address: 't1', lang: 'en-US');
    final enSys = (((en['setup'] as Map)['systemInstruction'] as Map)['parts'] as List).first['text'] as String;
    expect(enSys, contains('LANGUAGE LOCK (en-US)'));
  });

  test('DirectGeminiLiveTransport awaits setupComplete, surfaces close code/reason sanitized, and live calls request micOnly=true', () async {
    final server = await HttpServer.bind(InternetAddress.loopbackIPv4, 0);
    var rejectNext = true;
    String? seenHeaderKey;
    final sub = server.listen((req) async {
      seenHeaderKey = req.headers.value('x-goog-api-key');
      final ws = await WebSocketTransformer.upgrade(req);
      ws.listen((msg) {
        final decoded = jsonDecode(msg as String) as Map<String, dynamic>;
        if (decoded.containsKey('setup')) {
          if (rejectNext) {
            ws.close(1008, 'API key not valid: AIzaSy_Secret_LeakCheck');
          } else {
            ws.add(jsonEncode({'setupComplete': <String, dynamic>{}}));
          }
        }
      });
    });
    addTearDown(() async {
      await sub.cancel();
      await server.close(force: true);
    });

    final localUrl = 'ws://127.0.0.1:${server.port}';
    final events = <Map<String, dynamic>>[];
    final transport = DirectGeminiLiveTransport(
      apiKeyProvider: () => 'AIzaSy_Secret_LeakCheck',
      onToolCall: (_, _, _) async => {'ok': true},
      connector: (url, {headers}) {
        expect(url, kGeminiLiveWsEndpoint);
        return WebSocket.connect(localUrl, headers: headers);
      },
    );
    const prof = GatewayProfile(name: 'Test', baseUrl: 'http://127.0.0.1:4178');

    // 1. Setup rejection before setupComplete -> throws sanitized error containing close code, zero key leakage
    Object? caught;
    try {
      await transport.connect(
        prof,
        mode: 'gemini',
        address: 't1',
        onAudio: (_) {},
        onEvent: events.add,
        onClosed: (_) {},
      );
    } catch (e) {
      caught = e;
    }
    expect(seenHeaderKey, 'AIzaSy_Secret_LeakCheck');
    expect(caught, isNotNull);
    expect('$caught', contains('1008'));
    expect('$caught', contains('[REDACTED]'));
    expect('$caught'.contains('AIzaSy_Secret_LeakCheck'), false);

    // 2. Setup accepted -> completes only after setupComplete and emits ready
    rejectNext = false;
    await transport.connect(
      prof,
      mode: 'gemini',
      address: 't1',
      onAudio: (_) {},
      onEvent: events.add,
      onClosed: (_) {},
    );
    expect(events.any((e) => e['type'] == 'ready'), true);
    await transport.close();

    // 3. Live call requests micOnly=true and setGeminiApiKey strips accidental quotes
    final tr = _MockRemoteTransport();
    final sec = _InMemorySecureStore();
    final ctrl = HerdrAppController(liveTransport: tr, demoTransport: tr, secureStore: sec, initialDemoMode: false);
    await ctrl.init(enablePolling: false);
    await ctrl.setGeminiApiKey('  "AIzaSy_Quoted_7777"  ');
    expect(ctrl.geminiApiKey, 'AIzaSy_Quoted_7777');
    final bridge = _FakeVoiceBridge();
    final live = _FakeVoiceLiveTransport();
    final vc = MobileVoiceCallController(ctrl, bridge: bridge, liveTransport: live);
    await vc.startCall();
    expect(bridge.lastMicOnly, true);
    await vc.endCall();
    await tr.sseCtrl.close();
    vc.dispose();
    ctrl.dispose();
  });

  testWidgets('VoiceCallToggleChip shows locked state when key unset and MobileSettingsView saves/deletes Gemini API key', (tester) async {
    SharedPreferences.setMockInitialValues({});
    final sec = _InMemorySecureStore();
    final tr = _MockRemoteTransport();
    final ctrl = HerdrAppController(liveTransport: tr, demoTransport: tr, secureStore: sec, initialDemoMode: true);
    await ctrl.init(enablePolling: false);
    var gateOpened = false;
    final vc = MobileVoiceCallController(ctrl, bridge: _FakeVoiceBridge(), onApiKeyRequired: () => gateOpened = true);
    addTearDown(() {
      vc.dispose();
      ctrl.dispose();
    });

    await tester.pumpWidget(MaterialApp(
      theme: buildHerdrTheme(Brightness.dark),
      home: Scaffold(
        body: Column(
          children: [
            VoiceCallToggleChip(voiceCall: vc),
            Expanded(child: MobileSettingsView(controller: ctrl)),
          ],
        ),
      ),
    ));
    await tester.pumpAndSettle();

    expect(find.byKey(const Key('composer-voice-call-locked')), findsOneWidget);
    await tester.tap(find.byKey(const Key('composer-voice-call-btn')));
    await tester.pump();
    expect(gateOpened, true);
    expect(vc.active, false);

    // Scroll to Gemini API key section and save key
    await tester.scrollUntilVisible(
      find.byKey(const Key('settings-gemini-key-save-btn')),
      260,
      scrollable: find.byType(Scrollable).first,
    );
    await tester.pumpAndSettle();
    await tester.enterText(find.byKey(const Key('settings-gemini-key-input')), 'AIzaSy_Widget_4321');
    await tester.tap(find.byKey(const Key('settings-gemini-key-save-btn')));
    await tester.pumpAndSettle();
    expect(ctrl.hasGeminiApiKey, true);
    expect(find.textContaining('••••4321'), findsOneWidget);
    expect(find.byKey(const Key('composer-voice-call-locked')), findsNothing);

    // Delete key in MobileSettingsView
    await tester.tap(find.byKey(const Key('settings-gemini-key-delete-btn')));
    await tester.pumpAndSettle();
    expect(ctrl.hasGeminiApiKey, false);
    expect(find.byKey(const Key('composer-voice-call-locked')), findsOneWidget);
  });

  test('Gemini Live grounds setup in live session context, syncs feed updates & ends on external/BT hangup', () async {
    final tr = _MockRemoteTransport();
    final ctrl = HerdrAppController(liveTransport: tr, demoTransport: tr, initialDemoMode: false);
    await ctrl.init(enablePolling: false);

    // Populate live session turns and a pending prompt before starting call
    ctrl.turns = const [
      ChatTurn(role: 'user', text: '결제 API 타임아웃 원인 찾아줘'),
      ChatTurn(role: 'agent', text: 'Redis 락 해제 누락을 발견했고 테스트를 수정 중입니다.'),
    ];
    ctrl.pendingPrompt = const PendingPrompt(
      kind: 'question',
      title: '스테이징 배포까지 진행할까요?',
      options: [PromptOption(index: 1, label: '예, 바로 배포'), PromptOption(index: 2, label: '아니오')],
    );

    final bridge = _FakeVoiceBridge();
    final live = _FakeVoiceLiveTransport();
    final vc = MobileVoiceCallController(
      ctrl,
      bridge: bridge,
      liveTransport: live,
      geminiKeyProvider: () => 'AIza_grounding_test_key',
    );

    await vc.startCall();
    expect(vc.active, true);
    expect(vc.sessionContextSynced, true);
    expect(live.connections.length, 1);
    final initCtx = live.connections.first['sessionContext'] ?? '';
    expect(initCtx, contains('Redis 락 해제 누락'));
    expect(initCtx, contains('스테이징 배포까지 진행할까요?'));

    // Verify buildDirectGeminiSetupPayload embeds strict grounding + context
    final setupPayload = buildDirectGeminiSetupPayload(
      address: ctrl.activeAddress ?? '',
      lang: 'ko-KR',
      sessionContext: initCtx,
    );
    final sysText = ((((setupPayload['setup'] as Map)['systemInstruction'] as Map)['parts'] as List).first as Map)['text'] as String;
    expect(sysText, contains('SESSION GROUNDING'));
    expect(sysText, contains('CONTINUOUS Q&A RESPONSE'));
    expect(sysText, contains('Redis 락 해제 누락'));

    // Simulate new host agent answer arriving mid-call -> live context_update pushed with notify=true
    ctrl.turns = const [
      ChatTurn(role: 'user', text: '결제 API 타임아웃 원인 찾아줘'),
      ChatTurn(role: 'agent', text: 'Redis 락 해제 누락을 발견했고 테스트를 수정 중입니다.'),
      ChatTurn(role: 'agent', text: '단위 테스트 24/24 모두 통과했습니다.'),
    ];
    ctrl.channels.bump(ctrl.channels.feed);
    final ctxUpdates = live.sentJson.where((m) => m['type'] == 'context_update').toList();
    expect(ctxUpdates.isNotEmpty, true);
    expect('${ctxUpdates.last['context']}', contains('단위 테스트 24/24'));
    expect(ctxUpdates.last['notify'], true);

    // External/Bluetooth hangup notification must end the active call automatically
    await bridge.emit('onHangupFromNotification', {'reason': 'bluetooth_media_button'});
    expect(vc.active, false);
    expect(vc.phase, VoiceCallPhase.idle);
    expect(live.closeCount, 1);
    expect(bridge.ended, true);

    await tr.sseCtrl.close();
    vc.dispose();
    ctrl.dispose();
  });

  testWidgets('voice call overlay visibility setting toggles banner & full overlay, persists, and keeps call controllable', (tester) async {
    SharedPreferences.setMockInitialValues({});
    final sec = _InMemorySecureStore();
    final tr = _MockRemoteTransport();
    final ctrl = HerdrAppController(liveTransport: tr, demoTransport: tr, secureStore: sec, initialDemoMode: true);
    await ctrl.init(enablePolling: false);
    await ctrl.setGeminiApiKey('AIzaSy_Overlay_9999');

    final bridge = _FakeVoiceBridge();
    final vc = MobileVoiceCallController(ctrl, bridge: bridge);
    addTearDown(() async {
      await vc.endCall();
      vc.dispose();
      ctrl.dispose();
      await tr.sseCtrl.close();
    });

    await vc.startCall(openFullSheet: true);
    expect(ctrl.showVoiceCallOverlay, true);
    expect(vc.expanded, true);

    await tester.pumpWidget(MaterialApp(
      theme: buildHerdrTheme(Brightness.dark),
      home: Scaffold(
        body: Stack(
          children: [
            Column(
              children: [
                VoiceCallBanner(call: vc),
                VoiceCallToggleChip(voiceCall: vc),
                Expanded(child: MobileSettingsView(controller: ctrl)),
              ],
            ),
            VoiceCallFullOverlay(call: vc),
          ],
        ),
      ),
    ));
    await tester.pump(const Duration(milliseconds: 150));

    // Default ON: banner & full overlay visible
    expect(find.byKey(const Key('mobile-voice-call-banner')), findsOneWidget);
    expect(find.byKey(const Key('voice-call-full-overlay')), findsOneWidget);

    // Collapse full overlay to access settings toggle, then turn overlay OFF
    vc.setExpanded(false);
    await tester.pump(const Duration(milliseconds: 150));
    expect(find.byKey(const Key('voice-call-full-overlay')), findsNothing);
    expect(find.byKey(const Key('mobile-voice-call-banner')), findsOneWidget);

    await tester.scrollUntilVisible(
      find.byKey(const Key('settings-voice-call-overlay')),
      260,
      scrollable: find.byType(Scrollable).first,
    );
    await tester.pump(const Duration(milliseconds: 150));
    await tester.tap(find.byKey(const Key('settings-voice-call-overlay')));
    await tester.pump(const Duration(milliseconds: 150));

    // OFF: banner hidden, full overlay blocked, call remains active, persisted to SharedPreferences
    expect(ctrl.showVoiceCallOverlay, false);
    expect(vc.active, true);
    expect(find.byKey(const Key('mobile-voice-call-banner')), findsNothing);
    vc.setExpanded(true);
    await tester.pump();
    expect(vc.expanded, false);
    expect(find.byKey(const Key('voice-call-full-overlay')), findsNothing);

    final sp = await SharedPreferences.getInstance();
    expect(sp.getBool('herdr.showVoiceCallOverlay'), false);

    // Tapping VoiceCallToggleChip while active + overlay hidden cleanly ends the call
    await tester.tap(find.byKey(const Key('composer-voice-call-btn')));
    await tester.pump(const Duration(milliseconds: 150));
    expect(vc.active, false);
    expect(bridge.ended, true);

    // Turning back ON restores preference
    await tester.tap(find.byKey(const Key('settings-voice-call-overlay')));
    await tester.pump(const Duration(milliseconds: 150));
    expect(ctrl.showVoiceCallOverlay, true);
    expect((await SharedPreferences.getInstance()).getBool('herdr.showVoiceCallOverlay'), true);
    await vc.endCall();
    await tester.pump();
  });

  testWidgets('Gemini API usage/cost tracking + ComposerBar in-call status & hangup (overlay + input bar)', (tester) async {
    SharedPreferences.setMockInitialValues({});
    final sec = _InMemorySecureStore();
    final tr = _MockRemoteTransport();
    final ctrl = HerdrAppController(liveTransport: tr, demoTransport: tr, secureStore: sec, initialDemoMode: false);
    await ctrl.init(enablePolling: false);
    await ctrl.setGeminiApiKey('AIzaSy_CostAndComposer_1234');

    final bridge = _FakeVoiceBridge();
    final live = _FakeVoiceLiveTransport();
    final vc = MobileVoiceCallController(ctrl, bridge: bridge, liveTransport: live);
    addTearDown(() async {
      await vc.endCall();
      vc.dispose();
      ctrl.dispose();
      await tr.sseCtrl.close();
    });

    await vc.startCall();
    expect(vc.active, true);
    expect(vc.mode, VoiceCallMode.geminiLive);

    // Emit cumulative Gemini usageMetadata frames -> accurate modality-weighted USD cost without double-counting
    live.emitEvent({
      'type': 'usage',
      'usageMetadata': {
        'promptTokensDetails': [
          {'modality': 'TEXT', 'tokenCount': 1000},
          {'modality': 'AUDIO', 'tokenCount': 1000},
        ],
        'responseTokensDetails': [
          {'modality': 'TEXT', 'tokenCount': 500},
          {'modality': 'AUDIO', 'tokenCount': 1000},
        ],
      },
    });
    // Expected: (1000*0.5 + 1000*3.0 + 500*2.0 + 1000*12.0) / 1e6 = $0.0165
    expect(ctrl.geminiUsage.currentCallTokens, 3500);
    expect(ctrl.geminiUsage.currentCallCostUsd, closeTo(0.0165, 1e-6));

    // Cumulative second frame with +500 input audio -> only delta added
    live.emitEvent({
      'type': 'usage',
      'usageMetadata': {
        'promptTokensDetails': [
          {'modality': 'TEXT', 'tokenCount': 1000},
          {'modality': 'AUDIO', 'tokenCount': 1500},
        ],
        'responseTokensDetails': [
          {'modality': 'TEXT', 'tokenCount': 500},
          {'modality': 'AUDIO', 'tokenCount': 1000},
        ],
      },
    });
    expect(ctrl.geminiUsage.currentCallTokens, 4000);
    expect(ctrl.geminiUsage.currentCallCostUsd, closeTo(0.0180, 1e-6));

    await tester.pumpWidget(MaterialApp(
      theme: buildHerdrTheme(Brightness.dark),
      home: Scaffold(
        body: Column(
          children: [
            Expanded(child: MobileSettingsView(controller: ctrl)),
            ComposerBar(controller: ctrl, voiceCall: vc),
          ],
        ),
      ),
    ));
    await tester.pump(const Duration(milliseconds: 150));

    // Composer shows BOTH the composer-side overlay strip AND embedded in-call status + hangup button
    expect(find.byKey(const Key('composer-voice-call-overlay')), findsOneWidget);
    expect(find.byKey(const Key('composer-voice-overlay-hangup-btn')), findsOneWidget);
    expect(find.byKey(const Key('composer-voice-status-bar')), findsOneWidget);
    expect(find.byKey(const Key('composer-voice-hangup-btn')), findsOneWidget);
    expect(find.textContaining('\$0.018'), findsWidgets);

    // When overlay display option is turned OFF, composer overlay hides,
    // while embedded composer in-call status bar + hangup button stay visible!
    ctrl.setShowVoiceCallOverlay(false);
    await tester.pump(const Duration(milliseconds: 150));
    expect(find.byKey(const Key('composer-voice-call-overlay')), findsNothing);
    expect(find.byKey(const Key('composer-voice-status-bar')), findsOneWidget);
    expect(find.byKey(const Key('composer-voice-hangup-btn')), findsOneWidget);

    // Tapping hangup inside composer ends the call cleanly
    await tester.tap(find.byKey(const Key('composer-voice-hangup-btn')));
    await tester.pump(const Duration(milliseconds: 150));
    expect(vc.active, false);
    expect(find.byKey(const Key('composer-voice-status-bar')), findsNothing);

    // Settings displays Gemini API cost card & reset works
    await tester.scrollUntilVisible(
      find.byKey(const Key('settings-gemini-cost-card')),
      260,
      scrollable: find.byType(Scrollable).first,
    );
    await tester.pump(const Duration(milliseconds: 150));
    expect(find.byKey(const Key('settings-gemini-cost-card')), findsOneWidget);
    expect(find.byKey(const Key('settings-gemini-cost-today')), findsOneWidget);
    await tester.tap(find.byKey(const Key('settings-gemini-cost-reset-btn')));
    await tester.pump(const Duration(milliseconds: 150));
    expect(ctrl.geminiUsage.totalTokens, 0);
    expect(ctrl.geminiUsage.totalCostUsd, 0.0);
    await vc.endCall();
    await tester.pump();
  });

  testWidgets('biometric lock shields chat/session content until authenticated, re-locks on background & persists', (tester) async {
    SharedPreferences.setMockInitialValues({});
    final sec = _InMemorySecureStore();
    final bio = _FakeBiometricLock();
    final tr = _MockRemoteTransport();
    final ctrl = HerdrAppController(
      liveTransport: tr,
      demoTransport: tr,
      secureStore: sec,
      biometricLock: bio,
      initialDemoMode: true,
    );
    await ctrl.init(enablePolling: false);
    addTearDown(() async {
      ctrl.dispose();
      await tr.sseCtrl.close();
    });

    await tester.pumpWidget(MaterialApp(
      theme: buildHerdrTheme(Brightness.dark),
      home: Scaffold(
        body: Stack(
          children: [
            MobileSettingsView(controller: ctrl),
            BiometricLockOverlay(controller: ctrl),
          ],
        ),
      ),
    ));
    await tester.pumpAndSettle();

    expect(ctrl.biometricLockEnabled, false);
    expect(ctrl.isBiometricLocked, false);
    expect(find.byKey(const Key('biometric-lock-overlay')), findsNothing);

    // Enable biometric lock via Settings -> authenticates, persists, sets FLAG_SECURE
    await tester.scrollUntilVisible(
      find.byKey(const Key('settings-biometric-lock')),
      260,
      scrollable: find.byType(Scrollable).first,
    );
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('settings-biometric-lock')));
    await tester.pumpAndSettle();
    expect(bio.authCalls, 1);
    expect(ctrl.biometricLockEnabled, true);
    expect(bio.secureScreen, true);
    expect((await SharedPreferences.getInstance()).getBool('herdr.biometricLockEnabled'), true);

    // Simulate app moving to background -> immediately covers UI with BiometricLockOverlay
    ctrl.lockForBiometricPrivacy();
    await tester.pumpAndSettle();
    expect(ctrl.isBiometricLocked, true);
    expect(find.byKey(const Key('biometric-lock-overlay')), findsOneWidget);

    // Failed biometric auth keeps overlay locked and surfaces error
    bio.nextAuthOk = false;
    bio.nextError = '지문이 일치하지 않습니다.';
    await tester.tap(find.byKey(const Key('biometric-unlock-btn')));
    await tester.pumpAndSettle();
    expect(ctrl.isBiometricLocked, true);
    expect(find.byKey(const Key('biometric-lock-error')), findsOneWidget);

    // Successful biometric auth unlocks and removes overlay
    bio.nextAuthOk = true;
    await tester.tap(find.byKey(const Key('biometric-unlock-btn')));
    await tester.pumpAndSettle();
    expect(ctrl.isBiometricLocked, false);
    expect(find.byKey(const Key('biometric-lock-overlay')), findsNothing);

    // Fresh app startup with biometricLockEnabled=true starts locked automatically
    final ctrl2 = HerdrAppController(
      liveTransport: tr,
      demoTransport: tr,
      secureStore: sec,
      biometricLock: bio,
      initialDemoMode: true,
    );
    await ctrl2.init(enablePolling: false);
    expect(ctrl2.biometricLockEnabled, true);
    expect(ctrl2.isBiometricLocked, true);
    ctrl2.dispose();
  });
}
