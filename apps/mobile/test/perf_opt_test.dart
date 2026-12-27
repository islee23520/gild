import 'dart:async';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:herdr_chat_mobile/main.dart';
import 'package:herdr_chat_mobile/src/api_client.dart';
import 'package:herdr_chat_mobile/src/app_controller.dart';
import 'package:herdr_chat_mobile/src/models.dart';

class _CountingDemoTransport extends DemoHerdrTransport {
  int chatCalls = 0;
  int stateCalls = 0;
  int sideCalls = 0;
  bool closed = false;
  final StreamController<Map<String, dynamic>> sse = StreamController<Map<String, dynamic>>.broadcast();
  int sseSubscriptions = 0;

  @override
  Future<Map<String, dynamic>> getJson(GatewayProfile profile, String pathWithQuery) async {
    if (pathWithQuery.startsWith('/api/chat')) chatCalls += 1;
    if (pathWithQuery == '/api/state') stateCalls += 1;
    if (pathWithQuery.startsWith('/api/git') || pathWithQuery.startsWith('/api/dags')) sideCalls += 1;
    return super.getJson(profile, pathWithQuery);
  }

  @override
  Stream<Map<String, dynamic>> subscribeEvents(GatewayProfile profile, {String deviceId = ''}) {
    sseSubscriptions += 1;
    return sse.stream;
  }

  @override
  void close() {
    closed = true;
    sse.close();
  }
}

void main() {
  setUp(() {
    SharedPreferences.setMockInitialValues(<String, Object>{});
  });

  test('HerdrAppController suppresses redundant notifyListeners rebuilds on identical poll snapshots', () async {
    final mock = _CountingDemoTransport();
    final ctrl = HerdrAppController(liveTransport: mock, demoTransport: mock, initialDemoMode: true);
    await ctrl.init(enablePolling: false);

    var notifications = 0;
    ctrl.addListener(() => notifications += 1);

    // Repeat identical polls: zero widget rebuilds should be triggered!
    await ctrl.refreshStateOnly();
    await ctrl.refreshActiveChat();
    await ctrl.refreshSidePanels();
    await ctrl.refreshActiveChat();
    expect(notifications, 0);
    expect(mock.chatCalls, greaterThanOrEqualTo(3));

    // Sending a message mutates turns -> must emit!
    await ctrl.sendMessage('성능 회귀 테스트');
    expect(notifications, greaterThan(0));

    ctrl.dispose();
    expect(mock.closed, isTrue);
  });

  test('HerdrAppController pauses SSE/polling when backgrounded and resumes cleanly on foreground', () async {
    final mock = _CountingDemoTransport();
    final ctrl = HerdrAppController(liveTransport: mock, demoTransport: mock, initialDemoMode: false);
    await ctrl.init(enablePolling: true);
    expect(mock.sseSubscriptions, 1);
    final beforePauseState = mock.stateCalls;

    // Backgrounding cancels SSE & periodic polling
    ctrl.setAppActive(false);
    mock.sse.add({'type': 'state'});
    await Future<void>.delayed(const Duration(milliseconds: 20));
    expect(mock.stateCalls, beforePauseState);

    // Foregrounding resumes SSE & refreshes immediately
    ctrl.setAppActive(true);
    await Future<void>.delayed(const Duration(milliseconds: 20));
    expect(mock.sseSubscriptions, 2);
    expect(mock.stateCalls, greaterThan(beforePauseState));

    ctrl.dispose();
  });

  test('Scoped UiChannels isolate composer typing and inspector tab switches from feed/status/chrome rebuilds', () async {
    final mock = _CountingDemoTransport();
    final ctrl = HerdrAppController(liveTransport: mock, demoTransport: mock, initialDemoMode: true);
    await ctrl.init(enablePolling: false);

    var chrome = 0, feed = 0, status = 0, composer = 0, inspector = 0, theme = 0;
    ctrl.channels.chrome.addListener(() => chrome++);
    ctrl.channels.feed.addListener(() => feed++);
    ctrl.channels.status.addListener(() => status++);
    ctrl.channels.composer.addListener(() => composer++);
    ctrl.channels.inspector.addListener(() => inspector++);
    ctrl.channels.theme.addListener(() => theme++);

    // Typing 10 characters must ONLY notify composer channel (0 feed/status/chrome/inspector/theme rebuilds!)
    for (var i = 0; i < 10; i++) {
      ctrl.updateDraft('hello $i');
    }
    expect(composer, 10);
    expect(feed, 0);
    expect(status, 0);
    expect(chrome, 0);
    expect(inspector, 0);
    expect(theme, 0);

    // Switching inspector tab must ONLY notify inspector channel
    ctrl.setInspectorTab(InspectorTab.git);
    expect(inspector, 1);
    expect(feed, 0);
    expect(status, 0);
    expect(chrome, 0);
    expect(composer, 10);

    // Switching theme must notify theme + chrome, leaving feed/composer untouched
    ctrl.setThemeMode(ThemeMode.dark);
    expect(theme, 1);
    expect(chrome, 1);
    expect(feed, 0);
    expect(composer, 10);

    ctrl.dispose();
  });

  testWidgets('Typing in HerdrChatMobileApp composer triggers 0 feed/status/inspector channel rebuilds', (tester) async {
    final mock = _CountingDemoTransport();
    final ctrl = HerdrAppController(liveTransport: mock, demoTransport: mock, initialDemoMode: true);
    await ctrl.init(enablePolling: false);

    await tester.pumpWidget(HerdrChatMobileApp(controller: ctrl));
    await tester.pumpAndSettle();

    final feedBefore = ctrl.channels.feed.value;
    final statusBefore = ctrl.channels.status.value;
    final chromeBefore = ctrl.channels.chrome.value;
    final inspectorBefore = ctrl.channels.inspector.value;
    final composerBefore = ctrl.channels.composer.value;

    await tester.enterText(find.byKey(const Key('chat-composer-input')), 'Direct Bot 리빌드 격리 테스트');
    await tester.pump();

    expect(ctrl.channels.composer.value, greaterThan(composerBefore));
    expect(ctrl.channels.feed.value, feedBefore);
    expect(ctrl.channels.status.value, statusBefore);
    expect(ctrl.channels.chrome.value, chromeBefore);
    expect(ctrl.channels.inspector.value, inspectorBefore);

    await tester.pump(const Duration(milliseconds: 500));
    ctrl.dispose();
  });
}
