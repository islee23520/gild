import 'dart:convert';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:herdr_chat_mobile/src/app_controller.dart';
import 'package:herdr_chat_mobile/src/home_screen.dart';
import 'package:herdr_chat_mobile/src/main_agent_icon.dart';
import 'package:herdr_chat_mobile/src/models.dart';
import 'package:herdr_chat_mobile/src/prefs_store.dart';
import 'package:herdr_chat_mobile/src/secure_store.dart';
import 'package:herdr_chat_mobile/src/teammate_avatars.dart';
import 'package:herdr_chat_mobile/src/theme.dart';
import 'package:herdr_chat_mobile/src/viewport_layout.dart';

class _MemSecureStore extends SecureStoreChannel {
  _MemSecureStore([Map<String, String>? seed])
      : _data = Map<String, String>.from(seed ?? const {}),
        super(null, true);
  final Map<String, String> _data;

  @override
  Future<String?> read(String key) async => _data[key];

  @override
  Future<bool> write(String key, String value) async {
    _data[key] = value;
    return true;
  }

  @override
  Future<bool> delete(String key) async {
    _data.remove(key);
    return true;
  }
}

class _ReadFailingSecureStore extends SecureStoreChannel {
  _ReadFailingSecureStore() : super(null, true);

  @override
  Future<String?> read(String key) async => null;

  @override
  Future<bool> write(String key, String value) async => true;

  @override
  Future<bool> delete(String key) async => true;
}

void main() {
  setUp(() {
    SharedPreferences.setMockInitialValues(<String, Object>{});
  });

  test('loadSavedLocalState recovers SecureStore token even if active profile became stale/demo and drafts are corrupt', () async {
    SharedPreferences.setMockInitialValues(<String, Object>{
      'herdr.profiles': jsonEncode([
        {'name': 'Local / Tailscale Gateway', 'baseUrl': 'http://127.0.0.1:4178', 'token': ''},
      ]),
      'herdr.activeBaseUrl': 'http://127.0.0.1:4178',
      'herdr.demoMode': true,
      'herdr.drafts': '{not-valid-json',
    });
    final store = _MemSecureStore({
      'herdr.profile_tokens.v1': jsonEncode({
        'https://relay.example.test/gonow-relay': 'hcm_recovered_live_token',
      }),
    });

    final loaded = await loadSavedLocalState(
      true,
      store: store,
      defaultRelayUrl: 'https://relay.example.test/gonow-relay',
      defaultRelayName: 'HTTPS Relay Hub',
    );
    expect(loaded, isNotNull);
    expect(loaded!.activeProfile.cleanBaseUrl, 'https://relay.example.test/gonow-relay');
    expect(loaded.activeProfile.token, 'hcm_recovered_live_token');
    expect(loaded.demoMode, isFalse);
  });

  test('loadSavedLocalState heals stale unauthenticated HTTPS Relay Hub URL to current build defaultRelayUrl', () async {
    SharedPreferences.setMockInitialValues(<String, Object>{
      'herdr.profiles': jsonEncode([
        {'name': 'HTTPS Relay Hub', 'baseUrl': 'https://old-broken.example.test', 'token': ''},
      ]),
      'herdr.activeBaseUrl': 'https://old-broken.example.test',
      'herdr.demoMode': true,
    });
    final store = _MemSecureStore();

    final loaded = await loadSavedLocalState(
      true,
      store: store,
      defaultRelayUrl: 'https://relay.example.test/gonow-relay',
      defaultRelayName: 'HTTPS Relay Hub',
    );
    expect(loaded, isNotNull);
    expect(loaded!.activeProfile.cleanBaseUrl, 'https://relay.example.test/gonow-relay');
    expect(loaded.activeProfile.token, isEmpty);
  });

  test('persistLocalState keeps plaintext fallback when SecureStore read-back verification fails', () async {
    final brokenStore = _ReadFailingSecureStore();
    const prof = GatewayProfile(name: 'HTTPS Relay Hub', baseUrl: 'https://relay.example.test/gonow-relay', token: 'hcm_must_not_vanish');
    await persistLocalState(
      profiles: const [prof],
      activeProfile: prof,
      demoMode: false,
      themeMode: ThemeMode.dark,
      verbose: true,
      mainAgentIcon: 'default',
      drafts: const {},
      saveTokens: true,
      explicitDemo: false,
      store: brokenStore,
    );

    final loaded = await loadSavedLocalState(
      true,
      store: brokenStore,
      defaultRelayUrl: 'https://relay.example.test/gonow-relay',
      defaultRelayName: 'HTTPS Relay Hub',
    );
    expect(loaded, isNotNull);
    expect(loaded!.activeProfile.token, 'hcm_must_not_vanish');
    expect(loaded.demoMode, isFalse);
  });

  test('Phone form factors lock strictly to portraitUp while Tablets unlock all orientations', () {
    expect(isPhoneFormFactor(const Size(390, 844)), isTrue);
    expect(isPhoneFormFactor(const Size(412, 915)), isTrue);
    expect(isPhoneFormFactor(const Size(290, 310)), isTrue);
    expect(preferredOrientationsForSize(const Size(390, 844)), [DeviceOrientation.portraitUp]);

    expect(isPhoneFormFactor(const Size(768, 1024)), isFalse);
    expect(isPhoneFormFactor(const Size(1180, 820)), isFalse);
    expect(preferredOrientationsForSize(const Size(1180, 820)).length, 4);
  });

  test('All 8 teammates and 5 GoNow presets use colored studio backgrounds instead of harsh white', () {
    for (final tm in kTeammateCast) {
      expect(tm.bgColor, isNot(const Color(0xFFFFFFFF)));
      expect(tm.bgColor, isNot(const Color(0xFFF3F6FA)));
    }
    for (final preset in kMainAgentIconPresets) {
      expect(preset.surfaceColor, isNot(const Color(0xFFFFFFFF)));
      expect(preset.surfaceColor, isNot(const Color(0xFFF6F8FB)));
    }
  });

  testWidgets('Tablet landscape (1180x820) renders Desktop-like 3-pane layout with collapsible left sidebar & permanent inspector', (tester) async {
    final c = HerdrAppController(initialDemoMode: true);
    addTearDown(c.dispose);
    await c.init(enablePolling: false);

    tester.view.devicePixelRatio = 1.0;
    tester.view.physicalSize = const Size(1180, 820);
    addTearDown(tester.view.reset);

    await tester.pumpWidget(MaterialApp(
      theme: buildHerdrTheme(Brightness.dark),
      home: HerdrHomeScreen(controller: c),
    ));
    await tester.pumpAndSettle();

    expect(c.viewportSpec?.tier, ViewportTier.wideDesktop);
    expect(find.byKey(const Key('pad-toggle-sidebar-btn')), findsOneWidget);
    expect(find.byKey(const Key('pad-sessions-sidebar')), findsOneWidget);
    expect(find.byKey(const Key('pad-sidebar-scrub-bar')), findsOneWidget);
    expect(find.byKey(const Key('pad-machine-rail')), findsNothing);
    expect(find.byKey(const Key('session-feed-bar')), findsNothing);
    expect(find.byKey(const Key('topbar-chat-term-toggle')), findsOneWidget);
    expect(find.byKey(const Key('pad-settings-btn')), findsOneWidget);
    // Right Inspector starts closed by default on iPad
    expect(find.byKey(const Key('tools-horizontal-swipe-zone')), findsNothing);
    expect(tester.takeException(), isNull);

    // Toggle Right Inspector open & closed
    await tester.tap(find.byKey(const Key('open-inspector-drawer-btn')));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('tools-horizontal-swipe-zone')), findsOneWidget);
    await tester.tap(find.byKey(const Key('open-inspector-drawer-btn')));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('tools-horizontal-swipe-zone')), findsNothing);

    // Collapse & restore left sidebar like Desktop (shows top quick strip when collapsed)
    await tester.tap(find.byKey(const Key('pad-toggle-sidebar-btn')));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('pad-sessions-sidebar')), findsNothing);
    expect(find.byKey(const Key('pad-top-quick-strip')), findsOneWidget);
    expect(tester.takeException(), isNull);

    await tester.tap(find.byKey(const Key('pad-toggle-sidebar-btn')));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('pad-sessions-sidebar')), findsOneWidget);
    expect(find.byKey(const Key('pad-top-quick-strip')), findsNothing);
    expect(tester.takeException(), isNull);

    // Open Settings modal sheet from iPad Top Bar
    await tester.tap(find.byKey(const Key('pad-settings-btn')));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('pad-settings-sheet')), findsOneWidget);
    expect(tester.takeException(), isNull);
  });
}
