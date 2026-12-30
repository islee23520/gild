import 'dart:math' as math;
import 'dart:typed_data';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:herdr_chat_mobile/src/app_controller.dart';
import 'package:herdr_chat_mobile/src/home_screen.dart';
import 'package:herdr_chat_mobile/src/models.dart';
import 'package:herdr_chat_mobile/src/theme.dart';
import 'package:herdr_chat_mobile/src/voice_call_controller.dart';
import 'package:shared_preferences/shared_preferences.dart';

Uint8List _synthSinePcm16({required double freqHz, required double amp, int samples = 640, int sampleRate = 16000}) {
  final out = Uint8List(samples * 2);
  for (var i = 0; i < samples; i++) {
    final s = (math.sin(2.0 * math.pi * freqHz * i / sampleRate) * amp * 32767.0).round().clamp(-32768, 32767);
    out[i * 2] = s & 0xFF;
    out[i * 2 + 1] = (s >> 8) & 0xFF;
  }
  return out;
}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  setUp(() {
    SharedPreferences.setMockInitialValues({});
  });

  test('matchVoiceSessionQuery matches Korean/English session names and local switch intents', () {
    const sessions = [
      TerminalSession(address: 'dori://local', name: 'Direct Bot', workspace: 'direct', provider: 'dori', isAgent: true, isDori: true),
      TerminalSession(address: 'omarchy/t1', name: 'cura-platform', workspace: 'cura-platform', provider: 'agy', isAgent: true, machine: 'omarchy'),
      TerminalSession(address: 'local/t2', name: 'gild', workspace: 'gild', provider: 'codex', isAgent: true),
    ];

    expect(matchVoiceSessionQuery(sessions, '큐라 플랫폼 세션으로 이동해 줘')?.address, 'omarchy/t1');
    expect(matchVoiceSessionQuery(sessions, '길드')?.address, 'local/t2');
    expect(matchVoiceSessionQuery(sessions, '도리')?.address, 'dori://local');
    expect(parseLocalSwitchSessionIntent('큐라 플랫폼 세션으로 이동해 줘'), '큐라 플랫폼');
    expect(parseLocalSwitchSessionIntent('switch to cura platform session'), 'cura platform');
  });

  test('VoiceFocusGate suppresses quiet ambient noise and enforces enrolled OwnerVoiceprint', () {
    final quietNoise = _synthSinePcm16(freqHz: 220, amp: 0.01);
    final ownerVoice = _synthSinePcm16(freqHz: 140, amp: 0.25);
    final otherVoice = _synthSinePcm16(freqHz: 340, amp: 0.25);

    final gate = VoiceFocusGate(enabled: true);
    final quietRes = gate.process(quietNoise, 0.01);
    expect(quietRes.passedGate, isFalse);
    expect(quietRes.effectiveRms, 0.0);

    final vp = OwnerVoiceprint.extractFromChunks(List.generate(12, (_) => ownerVoice));
    expect(vp, isNotNull);
    expect(vp!.medianF0Hz, inInclusiveRange(125, 155));

    gate.voiceprint = vp;
    gate.reset();
    final mismatchRes = gate.process(otherVoice, 0.25);
    expect(mismatchRes.passedGate, isFalse);

    final matchRes = gate.process(ownerVoice, 0.25);
    expect(matchRes.passedGate, isTrue);
    expect(matchRes.effectiveRms, greaterThan(0.1));
  });

  testWidgets('iPad opens Browser and Remote View inside center Main Panel and returns cleanly to chat', (tester) async {
    final c = HerdrAppController(initialDemoMode: true);
    await c.init(enablePolling: false);
    addTearDown(c.dispose);

    tester.view.devicePixelRatio = 1.0;
    tester.view.physicalSize = const Size(1280, 820);
    addTearDown(tester.view.reset);

    await tester.pumpWidget(MaterialApp(
      theme: buildHerdrTheme(Brightness.dark),
      home: HerdrHomeScreen(controller: c),
    ));
    await tester.pumpAndSettle();

    // True Desktop 1:1 3-column shell: no global AppBar, no 34px INSPECT rail.
    expect(find.byType(AppBar), findsNothing);
    expect(find.byKey(const Key('pad-collapsed-inspector-rail')), findsNothing);
    expect(find.byKey(const Key('pad-main-header')), findsOneWidget);

    // Open permanent right inspector on wide iPad -> switch to Browser -> open in Main Panel.
    await tester.tap(find.byKey(const Key('open-inspector-drawer-btn')));
    await tester.pumpAndSettle();
    c.setInspectorTab(InspectorTab.browser);
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('mb-br-open-main')), findsOneWidget);

    await tester.tap(find.byKey(const Key('mb-br-open-main')));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('mobile-browser-main-panel')), findsOneWidget);
    expect(find.byKey(const Key('mb-br-back-chat')), findsOneWidget);

    await tester.tap(find.byKey(const Key('mb-br-back-chat')));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('mobile-browser-main-panel')), findsNothing);
    expect(tester.takeException(), isNull);
  });
}
