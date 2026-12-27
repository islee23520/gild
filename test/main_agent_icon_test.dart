import 'dart:async';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:herdr_chat_mobile/main.dart';
import 'package:herdr_chat_mobile/src/api_client.dart';
import 'package:herdr_chat_mobile/src/app_controller.dart';
import 'package:herdr_chat_mobile/src/main_agent_icon.dart';
import 'package:herdr_chat_mobile/src/models.dart';
import 'package:herdr_chat_mobile/src/widgets/dori_avatar_badge.dart';
import 'package:herdr_chat_mobile/src/widgets/main_agent_icon_badge.dart';

class _PrefsRecordingTransport extends DemoHerdrTransport {
  final List<Map<String, dynamic>> postedPrefs = [];

  @override
  Future<Map<String, dynamic>> postJson(GatewayProfile profile, String path, Map<String, dynamic> body) async {
    if (path == '/api/prefs') postedPrefs.add(Map<String, dynamic>.from(body));
    return super.postJson(profile, path, body);
  }
}

void main() {
  const channel = MethodChannel(kAppIconChannelName);

  setUp(() {
    SharedPreferences.setMockInitialValues(<String, Object>{});
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger.setMockMethodCallHandler(channel, null);
  });

  tearDown(() {
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger.setMockMethodCallHandler(channel, null);
  });

  test('kMainAgentIconPresets defines canonical neutral IDs and valid iOS/Android targets', () {
    expect(kMainAgentIconPresets.map((p) => p.id).toList(), ['default', 'agy', 'codex', 'claude', 'omo']);
    expect(mainAgentIconPresetOf('default').iosIconName, isNull);
    expect(mainAgentIconPresetOf('agy').iosIconName, 'AppIconAgy');
    expect(mainAgentIconPresetOf('codex').iosIconName, 'AppIconCodex');
    expect(mainAgentIconPresetOf('claude').iosIconName, 'AppIconClaude');
    expect(mainAgentIconPresetOf('omo').iosIconName, 'AppIconOmo');
    expect(mainAgentIconPresetOf('default').androidAlias, '.MainActivityDefault');
    expect(mainAgentIconPresetOf('omo').androidAlias, '.MainActivityOmo');

    expect(normalizeMainAgentIconId('  AGY '), 'agy');
    expect(normalizeMainAgentIconId('CoDeX'), 'codex');
    expect(normalizeMainAgentIconId(''), 'default');
    expect(normalizeMainAgentIconId(null), 'default');
    expect(normalizeMainAgentIconId('unknown-preset'), 'default');
  });

  test('AppIconChannel handles iOS immediate switch, Android deferred onStop switch, MissingPlugin, and native errors', () async {
    const iconBridge = AppIconChannel();

    expect(await iconBridge.isSupported(), isFalse);
    expect(await iconBridge.getCurrentIcon(), isNull);
    final noPlugin = await iconBridge.applyPreset('agy');
    expect(noPlugin.ok, isTrue);
    expect(noPlugin.supported, isFalse);
    expect(noPlugin.applied, isFalse);
    expect(noPlugin.presetId, 'agy');

    String? lastSentPreset;
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger.setMockMethodCallHandler(channel, (call) async {
      if (call.method == 'isSupported') return true;
      if (call.method == 'getCurrentIcon') return lastSentPreset ?? 'default';
      if (call.method == 'setIcon') {
        lastSentPreset = (call.arguments as Map?)?['preset']?.toString();
        return {'ok': true, 'supported': true, 'applied': true, 'deferred': false, 'preset': lastSentPreset};
      }
      return null;
    });
    expect(await iconBridge.isSupported(), isTrue);
    final iosRes = await iconBridge.applyPreset('CLAUDE');
    expect(lastSentPreset, 'claude');
    expect(iosRes.ok, isTrue);
    expect(iosRes.applied, isTrue);
    expect(iosRes.deferred, isFalse);
    expect(iosRes.presetId, 'claude');
    expect(await iconBridge.getCurrentIcon(), 'claude');

    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger.setMockMethodCallHandler(channel, (call) async {
      if (call.method == 'setIcon') {
        final preset = (call.arguments as Map?)?['preset']?.toString();
        return {'ok': true, 'supported': true, 'applied': false, 'deferred': true, 'preset': preset};
      }
      return null;
    });
    final androidRes = await iconBridge.applyPreset('codex');
    expect(androidRes.ok, isTrue);
    expect(androidRes.applied, isFalse);
    expect(androidRes.deferred, isTrue);
    expect(androidRes.message, contains('백그라운드'));

    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger.setMockMethodCallHandler(channel, (call) async {
      throw PlatformException(code: 'ICON_ERR', message: 'busy');
    });
    final errRes = await iconBridge.applyPreset('omo');
    expect(errRes.ok, isFalse);
    expect(errRes.error, 'busy');
  });

  test('HerdrAppController reconciles fresh init from native icon, persists across restarts, and drops stale out-of-order sync results', () async {
    final firstCompleter = Completer<Map<String, dynamic>>();
    final calls = <String>[];
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger.setMockMethodCallHandler(channel, (call) async {
      if (call.method == 'getCurrentIcon') return 'claude';
      if (call.method == 'setIcon') {
        final preset = '${(call.arguments as Map?)?['preset']}';
        calls.add(preset);
        if (preset == 'agy') return firstCompleter.future;
        return {'ok': true, 'supported': true, 'applied': true, 'deferred': false, 'preset': preset};
      }
      return null;
    });

    final transport = _PrefsRecordingTransport();
    final ctrl1 = HerdrAppController(demoTransport: transport, initialDemoMode: true);
    await ctrl1.init(enablePolling: false);
    // Fresh SharedPreferences reconciles with active OS icon ('claude')
    expect(ctrl1.mainAgentIcon, 'claude');

    // Concurrent calls: 'agy' hangs while 'codex' finishes first; UI updates optimistically and late 'agy' cannot clobber 'codex'
    final composerBumpsBefore = ctrl1.channels.composer.value;
    final agyFuture = ctrl1.setMainAgentIcon('AGY');
    expect(ctrl1.mainAgentIcon, 'agy');
    expect(ctrl1.channels.composer.value, greaterThan(composerBumpsBefore));

    final codexRes = await ctrl1.setMainAgentIcon('codex');
    expect(codexRes.presetId, 'codex');
    expect(ctrl1.mainAgentIcon, 'codex');
    expect(ctrl1.lastAppIconSync?.presetId, 'codex');

    firstCompleter.complete({'ok': false, 'supported': true, 'applied': false, 'deferred': false, 'preset': 'agy', 'error': 'stale'});
    await agyFuture;
    expect(ctrl1.mainAgentIcon, 'codex');
    expect(ctrl1.lastAppIconSync?.presetId, 'codex');
    expect(ctrl1.lastAppIconSync?.ok, isTrue);
    expect(transport.postedPrefs.last['mainAgentIcon'], 'codex');
    final demoState = await transport.getJson(ctrl1.activeProfile, '/api/state');
    expect((demoState['prefs'] as Map)['mainAgentIcon'], 'codex');
    ctrl1.dispose();

    // Persisted 'codex' overrides native 'claude' on next cold start
    final ctrl2 = HerdrAppController(demoTransport: transport, initialDemoMode: true);
    await ctrl2.init(enablePolling: false);
    expect(ctrl2.mainAgentIcon, 'codex');
    ctrl2.dispose();
  });

  testWidgets('Topbar preset sheet, Direct Bot feed/composer, and Direct Bot hub reflect icon preset immediately', (tester) async {
    tester.view.physicalSize = const Size(430, 932);
    tester.view.devicePixelRatio = 1.0;
    addTearDown(tester.view.resetPhysicalSize);

    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger.setMockMethodCallHandler(channel, (call) async {
      if (call.method == 'getCurrentIcon') return 'default';
      if (call.method == 'setIcon') {
        final preset = '${(call.arguments as Map?)?['preset']}';
        return {'ok': true, 'supported': true, 'applied': false, 'deferred': true, 'preset': preset};
      }
      return null;
    });

    final ctrl = HerdrAppController(initialDemoMode: true);
    await ctrl.init(enablePolling: false);
    addTearDown(ctrl.dispose);

    await tester.pumpWidget(HerdrChatMobileApp(controller: ctrl));
    await tester.pumpAndSettle();

    await tester.tap(find.byKey(const Key('session-actions-more-btn')));
    await tester.pumpAndSettle();
    await tester.tap(find.text('앱 아이콘 프리셋'));
    await tester.pumpAndSettle();
    expect(find.byKey(const ValueKey('main-agent-icon-option-agy')), findsOneWidget);
    expect(find.byKey(const ValueKey('main-agent-icon-option-omo')), findsOneWidget);

    await tester.tap(find.byKey(const ValueKey('main-agent-icon-option-codex')));
    await tester.pumpAndSettle();
    expect(ctrl.mainAgentIcon, 'codex');
    expect(find.byKey(const Key('app-icon-sheet-feedback')), findsOneWidget);
    expect(find.textContaining('백그라운드'), findsOneWidget);

    Navigator.of(tester.element(find.byKey(const ValueKey('main-agent-icon-option-codex')))).pop();
    await tester.pumpAndSettle();
    await ctrl.selectSession('dori://local');
    await tester.pumpAndSettle();

    // Direct Bot face & app icon both switch to the chosen preset ('codex') immediately
    final badges = tester.widgetList<MainAgentIconBadge>(find.byType(MainAgentIconBadge));
    expect(badges.length, greaterThanOrEqualTo(3));
    expect(badges.every((b) => b.presetId == 'codex'), isTrue);

    await tester.tap(find.byKey(const Key('mobile-nav-changes')));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('main-agent-icon-picker-section')), findsOneWidget);
    await tester.tap(find.byKey(const ValueKey('main-agent-icon-chip-omo')));
    await tester.pumpAndSettle();
    expect(ctrl.mainAgentIcon, 'omo');
    final doriBadges = tester.widgetList<MainAgentIconBadge>(
      find.descendant(of: find.byKey(const Key('mobile-nav-direct')), matching: find.byType(MainAgentIconBadge)),
    );
    expect(doriBadges.isNotEmpty, isTrue);
    expect(doriBadges.every((b) => b.presetId == 'omo'), isTrue);
  });

  testWidgets('iPad layout updates both Direct Bot face and OS app icon preset together and clears custom photo override', (tester) async {
    tester.view.physicalSize = const Size(1180, 820);
    tester.view.devicePixelRatio = 1.0;
    addTearDown(tester.view.resetPhysicalSize);

    final appliedPresets = <String>[];
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger.setMockMethodCallHandler(channel, (call) async {
      if (call.method == 'getCurrentIcon') return 'default';
      if (call.method == 'setIcon') {
        final preset = '${(call.arguments as Map?)?['preset']}';
        appliedPresets.add(preset);
        return {'ok': true, 'supported': true, 'applied': true, 'deferred': false, 'preset': preset};
      }
      return null;
    });

    final ctrl = HerdrAppController(initialDemoMode: true);
    await ctrl.init(enablePolling: false);
    addTearDown(ctrl.dispose);

    // Simulate previously uploaded custom photo
    await ctrl.uploadCustomDoriAvatarBytes(Uint8List.fromList(List<int>.filled(32, 7)));
    expect(ctrl.customDoriAvatarVersion, greaterThan(0));

    await tester.pumpWidget(HerdrChatMobileApp(controller: ctrl));
    await tester.pumpAndSettle();

    // Open the real iPad UI icon picker via session actions -> 앱 아이콘 프리셋 and tap 'claude'
    expect(find.byKey(const Key('session-actions-more-btn')), findsOneWidget);
    await tester.tap(find.byKey(const Key('session-actions-more-btn')));
    await tester.pumpAndSettle();

    final presetAction = find.text('앱 아이콘 프리셋');
    expect(presetAction, findsOneWidget);
    await tester.ensureVisible(presetAction);
    await tester.tap(presetAction);
    await tester.pumpAndSettle();

    final claudeOption = find.byKey(const ValueKey('main-agent-icon-option-claude'));
    expect(claudeOption, findsOneWidget);
    await tester.ensureVisible(claudeOption);
    await tester.tap(claudeOption);
    await tester.pumpAndSettle();

    expect(appliedPresets, contains('claude'));
    expect(ctrl.mainAgentIcon, 'claude');
    expect(ctrl.customDoriAvatarVersion, 0);

    // Dismiss the icon sheet and verify visible iPad DoriAvatarBadge widgets switched to 'claude'
    Navigator.of(tester.element(claudeOption)).pop();
    await tester.pumpAndSettle();

    final padDoriAvatars = find.byType(DoriAvatarBadge);
    expect(padDoriAvatars, findsWidgets);
    final padDoriBadges = tester.widgetList<MainAgentIconBadge>(
      find.descendant(of: padDoriAvatars, matching: find.byType(MainAgentIconBadge)),
    );
    expect(padDoriBadges.isNotEmpty, isTrue);
    expect(padDoriBadges.every((b) => b.presetId == 'claude'), isTrue);

    // Also switch to Direct Bot session on iPad and verify feed/composer/sidebar/focus strip DoriAvatarBadges
    await ctrl.selectSession('dori://local');
    await tester.pumpAndSettle();
    final directDoriAvatars = find.byType(DoriAvatarBadge);
    expect(directDoriAvatars, findsWidgets);
    final directDoriBadges = tester.widgetList<MainAgentIconBadge>(
      find.descendant(of: directDoriAvatars, matching: find.byType(MainAgentIconBadge)),
    );
    expect(directDoriBadges.length, greaterThanOrEqualTo(2));
    expect(directDoriBadges.every((b) => b.presetId == 'claude'), isTrue);
  });
}
