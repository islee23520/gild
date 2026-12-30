import 'dart:math' as math;
import 'dart:typed_data';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:herdr_chat_mobile/src/app_controller.dart';
import 'package:herdr_chat_mobile/src/home_screen.dart';
import 'package:herdr_chat_mobile/src/models.dart';
import 'package:herdr_chat_mobile/src/theme.dart';
import 'package:herdr_chat_mobile/src/voice_call_controller.dart';
import 'package:herdr_chat_mobile/src/widgets/html_artifact_viewer.dart';
import 'package:herdr_chat_mobile/src/widgets/thread_inbox_view.dart';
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

    // Unified browser session preserves URL/title across Side Panel <-> Main Panel
    c.browserSession
      ..url = 'https://example.com/ue'
      ..title = 'UE Report'
      ..readOnly = true;
    await tester.pumpAndSettle();

    await tester.tap(find.byKey(const Key('mb-br-open-main')));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('mobile-browser-main-panel')), findsOneWidget);
    expect(find.byKey(const Key('mb-br-back-chat')), findsOneWidget);
    expect(find.byKey(const Key('mobile-browser-in-main-banner')), findsOneWidget);
    expect(c.browserSession.url, 'https://example.com/ue');

    await tester.tap(find.byKey(const Key('mb-br-return-side')));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('mobile-browser-main-panel')), findsNothing);
    expect(find.byKey(const Key('mb-br-open-main')), findsOneWidget);
    expect(c.browserSession.url, 'https://example.com/ue');
    expect(tester.takeException(), isNull);
  });

  test('buildUnrealReportHtml renders Unreal Automation Test Results from UTF-8 BOM index.json', () {
    const rawHtml = '<!doctype html><html><head><title>Automation Test Results</title><script src="/bower_components/dustjs-linkedin/dist/dust-full.min.js"></script></head></html>';
    expect(isUnrealReportHtml(rawHtml), isTrue);
    expect(isUnrealReportHtml('<html><body>Normal</body></html>'), isFalse);

    const rawJson = '\uFEFF{"reportCreatedOn":"2026.12.30-11.28.53","succeeded":3,"succeededWithWarnings":0,"failed":0,"notRun":0,"totalDuration":9.73,"devices":[{"deviceName":"WIN-GPU","gPU":"RTX 4080","platform":"WindowsEditor"}],"tests":[{"testDisplayName":"HeroSlots","fullTestPath":"Sad.HeroSlots","state":"Success","duration":9.136}]}';
    final out = buildUnrealReportHtml(rawJson, 'index.html');
    expect(out, isNotNull);
    expect(out, contains('Unreal Automation Test Results'));
    expect(out, contains('HeroSlots'));
    expect(out, contains('WIN-GPU'));
    expect(out, contains('PASSED'));
  });

  testWidgets('Phone ThreadInboxView shows dedicated gesture-scroll zone on normal screens and hides it on small viewports', (tester) async {
    final c = HerdrAppController(initialDemoMode: true);
    await c.init(enablePolling: false);
    addTearDown(c.dispose);

    // Normal phone size: shows dedicated gesture-scroll button zone and steps focus on tap.
    tester.view.devicePixelRatio = 1.0;
    tester.view.physicalSize = const Size(412, 860);
    addTearDown(tester.view.reset);

    await tester.pumpWidget(MaterialApp(
      theme: buildHerdrTheme(Brightness.dark),
      home: Scaffold(body: ThreadInboxView(controller: c, isPad: false)),
    ));
    await tester.pumpAndSettle();

    expect(find.byKey(const Key('mobile-inbox-gesture-scroll-zone')), findsOneWidget);
    final zoneRect = tester.getRect(find.byKey(const Key('mobile-inbox-gesture-scroll-zone')));
    expect(zoneRect.top, greaterThan(430), reason: 'gesture-scroll zone should sit in bottom one-handed thumb area');
    expect(zoneRect.left, greaterThanOrEqualTo(56), reason: 'must stay clear of Android left edge-back gesture');
    expect(412 - zoneRect.right, greaterThanOrEqualTo(56), reason: 'must stay clear of Android right edge-back gesture');
    final before = c.activeAddress;
    await tester.tap(find.byKey(const Key('mobile-inbox-gesture-down')));
    await tester.pumpAndSettle();
    expect(c.activeAddress, isNot(before));

    // Compact/small viewport: hides gesture-scroll zone so user uses pure normal scroll + tap.
    tester.view.physicalSize = const Size(320, 320);
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('mobile-inbox-gesture-scroll-zone')), findsNothing);
    expect(tester.takeException(), isNull);
  });

  testWidgets('Galaxy Z Flip cover screen opens CoverCardDeck hybrid, supports card step + full UI toggle, and resets on unfold', (tester) async {
    final c = HerdrAppController(initialDemoMode: true);
    await c.init(enablePolling: false);
    addTearDown(c.dispose);

    tester.view.devicePixelRatio = 1.0;
    tester.view.physicalSize = const Size(360, 374);
    addTearDown(tester.view.reset);

    await tester.pumpWidget(MaterialApp(
      theme: buildHerdrTheme(Brightness.dark),
      home: HerdrHomeScreen(controller: c),
    ));
    await tester.pumpAndSettle();

    // Folded Flip5 Cover Screen renders CoverCardDeck (no 5-tab bottom dock, no AppBar)
    expect(find.byKey(const ValueKey('phone-shell-cover')), findsOneWidget);
    expect(find.byKey(const Key('cover-card-deck')), findsOneWidget);
    expect(find.byKey(const Key('cover-quick-call-btn')), findsOneWidget);
    expect(find.byKey(const Key('mobile-bottom-nav')), findsNothing);

    // Step to next card via cutout-safe button
    await tester.tap(find.byKey(const Key('cover-card-next')));
    await tester.pumpAndSettle();

    // Switch into full phone UI via "전체 UI ↗" and return via "카드"
    await tester.tap(find.byKey(const Key('cover-open-full-ui-btn')));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('cover-card-deck')), findsNothing);
    expect(find.byKey(const Key('cover-return-deck-btn')), findsOneWidget);

    await tester.tap(find.byKey(const Key('cover-return-deck-btn')));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('cover-card-deck')), findsOneWidget);

    // Unfold to full phone screen -> normal phone shell restored cleanly
    tester.view.physicalSize = const Size(412, 915);
    await tester.pumpAndSettle();
    expect(find.byKey(const ValueKey('phone-shell-phone')), findsOneWidget);
    expect(find.byKey(const Key('cover-card-deck')), findsNothing);
    expect(find.byKey(const Key('mobile-bottom-nav')), findsOneWidget);
    expect(tester.takeException(), isNull);
  });

  test('mergeVoiceSentenceDelta combines streaming STT chunks into coherent sentences', () {
    expect(mergeVoiceSentenceDelta('', '안녕'), '안녕');
    expect(mergeVoiceSentenceDelta('안녕', '하세요'), '안녕하세요');
    expect(mergeVoiceSentenceDelta('안녕하세요', '안녕하세요 오늘 일정 알려줘'), '안녕하세요 오늘 일정 알려줘');
    expect(mergeVoiceSentenceDelta('hello', 'world'), 'hello world');
  });

  test('DagWorkspaceState honors v4.5.0 seq freshness gate and focusHint primaryRun selection', () {
    final newer = DagWorkspaceState.fromJson({
      'maxSeq': 12,
      'runs': [
        {'key': 'old-run', 'name': 'Old', 'status': 'running', 'seq': 6, 'updatedAtIso': '2026-12-30T12:00:06Z'},
        {
          'key': 'wf-new', 'name': 'Workflow New', 'status': 'running', 'seq': 12,
          'updatedAtIso': '2026-12-30T12:00:12Z',
          'focusHint': {'version': 1, 'target_key': 'wf-new', 'target_node': 'n2', 'kind': 'started', 'seq': 12},
        },
      ],
    });
    final stale = DagWorkspaceState.fromJson({
      'maxSeq': 9,
      'runs': [
        {'key': 'old-run', 'name': 'Old', 'status': 'completed', 'seq': 9},
      ],
    });
    expect(newer.primaryRun?['key'], 'wf-new');
    expect(newer.latestFocusHint?['target_node'], 'n2');
    expect(newer.chooseNewer(stale).maxSeq, 12);
    expect(stale.chooseNewer(newer).maxSeq, 12);
  });
}
