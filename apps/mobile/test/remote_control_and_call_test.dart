import 'dart:async';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:herdr_chat_mobile/src/api_client.dart';
import 'package:herdr_chat_mobile/src/app_controller.dart';
import 'package:herdr_chat_mobile/src/models.dart';
import 'package:herdr_chat_mobile/src/voice_call_controller.dart';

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
  bool listening = false;
  bool muted = false;
  bool speaker = true;
  bool ended = false;
  final List<String> spoken = [];

  @override
  void setHandler(Future<dynamic> Function(MethodCall call)? handler) => _handler = handler;
  @override
  Future<bool> requestPermission() async => permGranted;
  @override
  Future<bool> startListening({String locale = 'ko-KR'}) async { listening = true; return true; }
  @override
  Future<void> stopListening() async { listening = false; }
  @override
  Future<bool> speak(String text, {String locale = 'ko-KR'}) async { spoken.add(text); return true; }
  @override
  Future<void> stopSpeaking() async {}
  @override
  Future<bool> setSpeaker(bool enabled) async { speaker = enabled; return speaker; }
  @override
  Future<bool> setMuted(bool next) async { muted = next; return muted; }
  @override
  Future<void> endSession() async { listening = false; ended = true; }

  Future<void> emit(String method, [dynamic args]) async => _handler?.call(MethodCall(method, args));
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
    final vc = MobileVoiceCallController(ctrl, bridge: bridge);
    await vc.startCall();
    expect(vc.active, true);
    expect(vc.expanded, true);
    expect(vc.phase, VoiceCallPhase.listening);
    expect(bridge.listening, true);

    await vc.toggleMute();
    expect(vc.muted, true);
    expect(bridge.muted, true);
    await vc.toggleMute();
    expect(vc.muted, false);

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

  test('HttpHerdrTransport resolveImageUrl never leaks permanent token in URL', () {
    final tr = HttpHerdrTransport();
    const prof = GatewayProfile(name: 'Relay', baseUrl: 'https://relay.example.test/gonow-relay', token: 'hcm_super_secret_token');
    final url = tr.resolveImageUrl(prof, '/tmp/a.png', null);
    expect(url.contains('token='), false);
    expect(url.contains('hcm_super_secret_token'), false);
    tr.close();
  });
}
