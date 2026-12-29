import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:herdr_chat_mobile/main.dart';
import 'package:herdr_chat_mobile/src/app_controller.dart';
import 'package:herdr_chat_mobile/src/models.dart';
import 'package:herdr_chat_mobile/src/prefs_store.dart';
import 'package:herdr_chat_mobile/src/setup_guide_model.dart';
import 'package:herdr_chat_mobile/src/widgets/mobile_settings_view.dart';
import 'package:shared_preferences/shared_preferences.dart';

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  group('setup_guide_model prompt builders', () {
    test('hostedMesh steps embed relay origin, pairing code, and OS-specific install commands', () {
      const unixCfg = SetupGuideConfig(
        relayUrl: 'https://relay.example.dev/gild-relay',
        pairingCode: '482913',
        hostOs: HostOsChoice.unix,
      );
      final unixSteps = buildSetupSteps(SetupScenario.hostedMesh, unixCfg);
      expect(unixSteps.length, 5);
      expect(unixSteps[2].agentPrompt, contains('https://relay.example.dev'));
      expect(unixSteps[2].agentPrompt, contains('curl -fsSL https://relay.example.dev/install.sh | bash'));
      expect(unixSteps[2].agentPrompt, contains('gild-host start --pair 482913'));
      expect(unixSteps[3].agentPrompt, contains('doriface-host mesh invite'));
      expect(unixSteps[3].agentPrompt, contains('doriface-host mesh join'));
      expect(unixSteps[4].badge, 'VOICE KEY');
      expect(unixSteps[4].title, contains('Gemini API'));
      expect(unixSteps[4].checklist.join('\n'), contains('aistudio.google.com/apikey'));
      expect(unixSteps[4].action, SetupStepAction.geminiVoiceKey);

      const winCfg = SetupGuideConfig(
        relayUrl: 'https://relay.example.dev/gild-relay',
        pairingCode: '991204',
        hostOs: HostOsChoice.windows,
      );
      final winSteps = buildSetupSteps(SetupScenario.hostedMesh, winCfg);
      expect(winSteps[2].shellCommand, contains('irm https://relay.example.dev/install.ps1 | iex'));
      expect(winSteps[2].shellCommand, contains('gild-host start --pair 991204'));
    });

    test('selfHost steps tailor agent prompts for Docker Compose vs Fly.io with user domain and login', () {
      const dockerCfg = SetupGuideConfig(
        relayUrl: 'https://relay.example.dev',
        selfHostDomain: 'gild.myteam.io',
        githubLogin: '@alice-dev',
        selfHostPlatform: SelfHostPlatform.docker,
      );
      final dockerSteps = buildSetupSteps(SetupScenario.selfHost, dockerCfg);
      expect(dockerSteps.length, 5);
      expect(dockerSteps[2].agentPrompt, contains('docker compose up -d --build'));
      expect(dockerSteps[2].agentPrompt, contains('https://gild.myteam.io'));
      expect(dockerSteps[2].agentPrompt, contains('HERDR_ADMIN_LOGINS=alice-dev'));
      expect(dockerSteps[2].agentPrompt, contains('HERDR_REQUIRE_E2EE=1'));
      expect(dockerSteps[2].agentPrompt, contains('HERDR_SAAS_RELAY_ONLY=1'));
      expect(dockerSteps[3].agentPrompt, contains('https://gild.myteam.io/install.sh'));
      expect(dockerSteps[4].badge, 'VOICE KEY');
      expect(dockerSteps[4].checklist.join('\n'), contains('aistudio.google.com/apikey'));

      const flyCfg = SetupGuideConfig(
        relayUrl: 'https://relay.example.dev',
        selfHostDomain: 'https://alice-gild.fly.dev',
        githubLogin: 'alice-dev',
        selfHostPlatform: SelfHostPlatform.flyIo,
      );
      final flySteps = buildSetupSteps(SetupScenario.selfHost, flyCfg);
      expect(flySteps[2].agentPrompt, contains('fly launch --copy-config --no-deploy'));
      expect(flySteps[2].agentPrompt, contains('fly deploy'));
      expect(flySteps[2].agentPrompt, contains('https://alice-gild.fly.dev'));
    });
  });

  group('first-launch onboarding flow', () {
    setUp(() {
      SharedPreferences.setMockInitialValues({});
    });

    testWidgets('fresh launch shows SetupOnboardingScreen instead of booting straight into demo', (tester) async {
      final copied = <String>[];
      TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger.setMockMethodCallHandler(
        SystemChannels.platform,
        (call) async {
          if (call.method == 'Clipboard.setData') {
            final args = call.arguments as Map?;
            copied.add('${args?['text'] ?? ''}');
          }
          return null;
        },
      );
      addTearDown(() {
        TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger.setMockMethodCallHandler(
          SystemChannels.platform,
          null,
        );
      });

      final ctrl = HerdrAppController(showOnboardingIfFresh: true);
      await ctrl.loadSavedPrefs();
      await ctrl.init(enablePolling: false);

      expect(ctrl.showOnboarding, isTrue);
      expect(ctrl.demoMode, isFalse);

      await tester.pumpWidget(HerdrChatMobileApp(controller: ctrl));
      await tester.pumpAndSettle();

      expect(find.byKey(const Key('setup-onboarding-screen')), findsOneWidget);
      expect(find.byKey(const Key('scenario-hosted-mesh-card')), findsOneWidget);
      expect(find.byKey(const Key('scenario-self-host-card')), findsOneWidget);
      expect(find.byKey(const Key('setup-github-login-btn')), findsOneWidget);

      // Switch to Self-Host scenario and customize domain + GitHub login
      await tester.tap(find.byKey(const Key('scenario-self-host-card')));
      await tester.pumpAndSettle();
      final flyBtn = find.byKey(const Key('setup-platform-flyIo'));
      await tester.ensureVisible(flyBtn);
      await tester.tap(flyBtn);
      await tester.pumpAndSettle();
      await tester.ensureVisible(find.byKey(const Key('setup-self-domain-input')));
      await tester.enterText(find.byKey(const Key('setup-self-domain-input')), 'gild.custom.dev');
      await tester.ensureVisible(find.byKey(const Key('setup-self-login-input')));
      await tester.enterText(find.byKey(const Key('setup-self-login-input')), 'builder-user');
      await tester.pumpAndSettle();

      // Jump directly to Step 3 (Agent Prompt card) and copy prompt
      final pill3 = find.byKey(const Key('setup-step-pill-3'));
      await tester.ensureVisible(pill3);
      await tester.tap(pill3);
      await tester.pumpAndSettle();
      final copyBtn = find.byKey(const Key('agent-prompt-3-copy-btn'));
      await tester.ensureVisible(copyBtn);
      await tester.tap(copyBtn);
      await tester.pump();

      expect(copied, isNotEmpty);
      expect(copied.last, contains('fly deploy'));
      expect(copied.last, contains('https://gild.custom.dev'));
      expect(copied.last, contains('builder-user'));

      // Explicitly choosing Demo exits onboarding and persists onboardingDone
      await tester.tap(find.byKey(const Key('onboarding-try-demo-btn')));
      await tester.pump(const Duration(seconds: 2));
      await tester.pumpAndSettle();
      expect(ctrl.showOnboarding, isFalse);
      expect(ctrl.demoMode, isTrue);
      expect(find.byKey(const Key('setup-onboarding-screen')), findsNothing);

      // Next cold launch remembers onboardingDone and skips onboarding
      final ctrl2 = HerdrAppController(showOnboardingIfFresh: true);
      await ctrl2.loadSavedPrefs();
      expect(ctrl2.showOnboarding, isFalse);
      expect(ctrl2.onboardingDone, isTrue);
      ctrl.dispose();
      ctrl2.dispose();
    });

    test('returning authenticated user skips onboarding automatically', () async {
      await persistLocalState(
        profiles: const [GatewayProfile(name: 'Relay', baseUrl: 'https://relay.example.dev', token: 'tok_saved')],
        activeProfile: const GatewayProfile(name: 'Relay', baseUrl: 'https://relay.example.dev', token: 'tok_saved'),
        demoMode: false,
        themeMode: ThemeMode.dark,
        verbose: true,
        mainAgentIcon: 'gild',
        drafts: const {},
        saveTokens: true,
        explicitDemo: false,
      );
      final ctrl = HerdrAppController(showOnboardingIfFresh: true);
      await ctrl.loadSavedPrefs();
      expect(ctrl.showOnboarding, isFalse);
      expect(ctrl.onboardingDone, isTrue);
      expect(ctrl.demoMode, isFalse);
      ctrl.dispose();
    });

    testWidgets('Settings view opens SetupOnboardingScreen on demand', (tester) async {
      final ctrl = HerdrAppController(initialDemoMode: true);
      await ctrl.init(enablePolling: false);

      await tester.pumpWidget(
        MaterialApp(
          home: Scaffold(body: MobileSettingsView(controller: ctrl)),
        ),
      );
      await tester.pumpAndSettle();

      final guideTile = find.byKey(const Key('settings-setup-guide-btn'));
      await tester.scrollUntilVisible(guideTile, 200, scrollable: find.byType(Scrollable).first);
      await tester.ensureVisible(guideTile);
      await tester.pumpAndSettle();
      await tester.tap(guideTile);
      await tester.pumpAndSettle();

      expect(find.byKey(const Key('setup-onboarding-screen')), findsOneWidget);
      expect(find.byKey(const Key('setup-guide-close-btn')), findsOneWidget);
      ctrl.dispose();
    });
  });
}
