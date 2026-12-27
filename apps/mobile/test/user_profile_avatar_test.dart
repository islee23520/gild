import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:herdr_chat_mobile/src/api_client.dart';
import 'package:herdr_chat_mobile/src/app_controller.dart';
import 'package:herdr_chat_mobile/src/main_agent_icon.dart';
import 'package:herdr_chat_mobile/src/models.dart';
import 'package:herdr_chat_mobile/src/teammate_avatars.dart';
import 'package:herdr_chat_mobile/src/theme.dart';
import 'package:herdr_chat_mobile/src/widgets/chat_feed_view.dart';
import 'package:herdr_chat_mobile/src/widgets/mobile_settings_view.dart';
import 'package:herdr_chat_mobile/src/widgets/sessions_drawer.dart';
import 'package:herdr_chat_mobile/src/widgets/user_profile_avatar.dart';

final Uint8List _kSamplePng = Uint8List.fromList(const [
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
  0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4,
  0x89, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x44, 0x41,
  0x54, 0x78, 0x9c, 0x63, 0x60, 0xf8, 0xcf, 0x00,
  0x00, 0x02, 0x01, 0x01, 0x00, 0x18, 0xdd, 0x8d,
  0x02, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e,
  0x44, 0xae, 0x42, 0x60, 0x82,
]);

void main() {
  const iconChannel = MethodChannel(kAppIconChannelName);

  setUp(() {
    SharedPreferences.setMockInitialValues(<String, Object>{});
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
        .setMockMethodCallHandler(iconChannel, null);
  });

  tearDown(() {
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
        .setMockMethodCallHandler(iconChannel, null);
  });

  test('HttpHerdrTransport.userAvatarUrl builds versioned path without leaking permanent token and hides URL under E2EE', () {
    const profile = GatewayProfile(
      name: 'Relay',
      baseUrl: 'https://relay.example.test',
      token: 'secret-permanent-token',
    );
    final plain = HttpHerdrTransport();
    addTearDown(plain.close);
    final url = plain.userAvatarUrl(profile, 12345);
    expect(url, 'https://relay.example.test/api/user-avatar?v=12345');
    expect(url, isNot(contains('secret-permanent-token')));

    final strict = HttpHerdrTransport(requireE2ee: true);
    addTearDown(strict.close);
    expect(strict.userAvatarUrl(profile, 12345), '');
  });

  testWidgets('UserProfileAvatar renders circular widget cleanly with default fallback', (tester) async {
    final ctrl = HerdrAppController(initialDemoMode: true);
    addTearDown(ctrl.dispose);
    await ctrl.init(enablePolling: false);

    await tester.pumpWidget(MaterialApp(
      theme: buildHerdrTheme(Brightness.dark),
      home: Scaffold(
        body: Center(child: UserProfileAvatar(controller: ctrl, size: 36)),
      ),
    ));
    await tester.pumpAndSettle();

    final avatarFinder = find.byType(UserProfileAvatar);
    expect(avatarFinder, findsOneWidget);
    expect(tester.getSize(avatarFinder), const Size(36, 36));
    expect(find.descendant(of: avatarFinder, matching: find.byType(ClipOval)), findsOneWidget);
    expect(tester.takeException(), isNull);
  });

  testWidgets('ChatFeedView renders user turns with left UserProfileAvatar aligned pixel-for-pixel with agent turns', (tester) async {
    tester.view.devicePixelRatio = 1.0;
    tester.view.physicalSize = const Size(430, 840);
    addTearDown(tester.view.reset);

    final ctrl = HerdrAppController(initialDemoMode: true);
    addTearDown(ctrl.dispose);
    await ctrl.init(enablePolling: false);
    await ctrl.selectSession('t1');

    await tester.pumpWidget(MaterialApp(
      theme: buildHerdrTheme(Brightness.dark),
      home: Scaffold(body: ChatFeedView(controller: ctrl)),
    ));
    await tester.pumpAndSettle();

    final userRowFinder = find.byKey(const ValueKey('msg-user-bubble-0'));
    expect(userRowFinder, findsOneWidget);

    final userAvatarFinder = find.descendant(
      of: userRowFinder,
      matching: find.byType(UserProfileAvatar),
    );
    expect(userAvatarFinder, findsOneWidget);

    final agentAvatarFinder = find.byType(TeammateAvatarBadge).first;
    expect(agentAvatarFinder, findsOneWidget);

    final userAvatarRect = tester.getRect(userAvatarFinder);
    final agentAvatarRect = tester.getRect(agentAvatarFinder);
    expect(userAvatarRect.left, closeTo(agentAvatarRect.left, 0.5));
    expect(userAvatarRect.width, closeTo(agentAvatarRect.width, 0.5));

    final userLabelFinder = find.descendant(of: userRowFinder, matching: find.text('나'));
    expect(userLabelFinder, findsOneWidget);
    final agentBubbleFinder = find.byKey(const ValueKey('msg-agent-bubble-1'));
    expect(agentBubbleFinder, findsOneWidget);

    expect(
      tester.getRect(userLabelFinder).left,
      closeTo(tester.getRect(agentBubbleFinder).left, 0.5),
    );
    expect(tester.takeException(), isNull);
  });

  testWidgets('MobileSettingsView shows 내 프로필 사진 controls and supports upload + reset', (tester) async {
    tester.view.devicePixelRatio = 1.0;
    tester.view.physicalSize = const Size(430, 900);
    addTearDown(tester.view.reset);

    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger.setMockMethodCallHandler(
      iconChannel,
      (call) async {
        if (call.method == 'pickAvatarImage') {
          return {'bytes': _kSamplePng, 'mime': 'image/png'};
        }
        return null;
      },
    );

    final ctrl = HerdrAppController(initialDemoMode: true);
    addTearDown(ctrl.dispose);
    await ctrl.init(enablePolling: false);

    await tester.pumpWidget(MaterialApp(
      theme: buildHerdrTheme(Brightness.dark),
      home: Scaffold(body: MobileSettingsView(controller: ctrl)),
    ));
    await tester.pumpAndSettle();

    final listView = find.byKey(const Key('mobile-settings-view'));
    final profileCard = find.byKey(const Key('settings-user-profile-card'));
    await tester.scrollUntilVisible(profileCard, 250, scrollable: find.descendant(of: listView, matching: find.byType(Scrollable)).first);
    await tester.pumpAndSettle();

    expect(find.text('내 프로필 사진'), findsOneWidget);
    expect(find.descendant(of: profileCard, matching: find.byType(UserProfileAvatar)), findsOneWidget);

    final uploadBtn = find.byKey(const Key('settings-user-avatar-upload-btn'));
    final resetBtn = find.byKey(const Key('settings-user-avatar-reset-btn'));
    expect(uploadBtn, findsOneWidget);
    expect(resetBtn, findsOneWidget);
    expect(tester.widget<OutlinedButton>(resetBtn).onPressed, isNull);

    await tester.ensureVisible(uploadBtn);
    await tester.tap(uploadBtn);
    await tester.pumpAndSettle();

    expect(ctrl.hasCustomUserAvatar, isTrue);
    expect(ctrl.userAvatarVersion, greaterThan(0));
    expect(tester.widget<OutlinedButton>(resetBtn).onPressed, isNotNull);

    await tester.ensureVisible(resetBtn);
    await tester.tap(resetBtn);
    await tester.pumpAndSettle();

    expect(ctrl.hasCustomUserAvatar, isFalse);
    expect(ctrl.userAvatarVersion, 0);
    expect(tester.widget<OutlinedButton>(resetBtn).onPressed, isNull);
    expect(tester.takeException(), isNull);
  });

  testWidgets('Narrow iPad permanent SessionsDrawer (~185px) never crushes session names or overflows on Spaces & Agents tabs', (tester) async {
    tester.view.devicePixelRatio = 1.0;
    tester.view.physicalSize = const Size(820, 760);
    addTearDown(tester.view.reset);

    final ctrl = HerdrAppController(initialDemoMode: true);
    addTearDown(ctrl.dispose);
    await ctrl.init(enablePolling: false);

    final widthNotifier = ValueNotifier<double>(185.0);
    addTearDown(widthNotifier.dispose);

    await tester.pumpWidget(MaterialApp(
      theme: buildHerdrTheme(Brightness.dark),
      home: Scaffold(
        body: Row(
          children: [
            SessionsDrawer(
              controller: ctrl,
              isPermanent: true,
              widthNotifier: widthNotifier,
              screenWidth: 820,
            ),
            const Expanded(child: SizedBox()),
          ],
        ),
      ),
    ));
    await tester.pumpAndSettle();

    expect(tester.getSize(find.byKey(const Key('pad-sessions-sidebar'))).width, closeTo(185.0, 0.5));
    final spaceRow = find.byKey(const Key('drawer-space-herdr-chat-mobile'));
    expect(spaceRow, findsOneWidget);
    final spaceTitle = find.descendant(of: spaceRow, matching: find.text('herdr-chat-mobile'));
    expect(tester.getSize(spaceTitle).width, greaterThanOrEqualTo(60.0));
    expect(tester.takeException(), isNull);

    // Switch to Agents tab where remote machine + sub-agents + status + pin share the row
    await tester.tap(find.byKey(const Key('drawer-tab-agents')));
    await tester.pumpAndSettle();

    final agentRow1 = find.byKey(const Key('drawer-agent-t1'));
    final agentRow2 = find.byKey(const Key('drawer-agent-workstation-a/t5'));
    expect(agentRow1, findsOneWidget);
    expect(agentRow2, findsOneWidget);

    final title1 = find.descendant(of: agentRow1, matching: find.byType(Text)).first;
    final title2 = find.descendant(of: agentRow2, matching: find.byType(Text)).first;
    expect(tester.getSize(title1).width, greaterThanOrEqualTo(50.0));
    expect(tester.getSize(title2).width, greaterThanOrEqualTo(50.0));
    expect(tester.takeException(), isNull);
  });
}
