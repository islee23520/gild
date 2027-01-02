import 'dart:async';
import 'dart:ui' show AppExitResponse;
import 'package:flutter/material.dart';
import 'src/app_controller.dart';
import 'src/desktop_daemon.dart';
import 'src/desktop_platform.dart';
import 'src/home_screen.dart';
import 'src/models.dart';
import 'src/oss_licenses_data.dart';
import 'src/widgets/setup_onboarding_screen.dart';

final DesktopDaemonManager _desktopDaemon = DesktopDaemonManager();

Future<void> main() async {
  WidgetsFlutterBinding.ensureInitialized();
  registerGildThirdPartyLicenses();

  DesktopDaemonHandle? localDaemon;
  if (isDesktopHost) {
    localDaemon = await _desktopDaemon.ensureLocalDaemon();
  }

  final controller = HerdrAppController(
    showOnboardingIfFresh: !isDesktopHost || localDaemon == null,
  );
  await controller.loadSavedPrefs();
  if (isDesktopHost && localDaemon != null) {
    final cur = controller.activeProfile;
    if (cur.cleanBaseUrl.isEmpty || cur.cleanBaseUrl == 'http://127.0.0.1:4178') {
      await controller.connectGateway(
        GatewayProfile(
          name: 'Local Gild Daemon',
          baseUrl: localDaemon.baseUrl,
          token: cur.token,
        ),
        useDemo: false,
      );
    }
  }
  unawaited(controller.init());
  runApp(HerdrChatMobileApp(
    controller: controller,
    daemonManager: isDesktopHost ? _desktopDaemon : null,
  ));
}

class HerdrChatMobileApp extends StatefulWidget {
  const HerdrChatMobileApp({
    super.key,
    required this.controller,
    this.daemonManager,
  });
  final HerdrAppController controller;
  final DesktopDaemonManager? daemonManager;

  @override
  State<HerdrChatMobileApp> createState() => _HerdrChatMobileAppState();
}

class _HerdrChatMobileAppState extends State<HerdrChatMobileApp> {
  AppLifecycleListener? _lifecycle;

  @override
  void initState() {
    super.initState();
    final dm = widget.daemonManager;
    if (dm != null) {
      _lifecycle = AppLifecycleListener(
        onExitRequested: () async {
          await dm.shutdown();
          return AppExitResponse.exit;
        },
      );
    }
  }

  @override
  void dispose() {
    _lifecycle?.dispose();
    unawaited(widget.daemonManager?.shutdown());
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final controller = widget.controller;
    return ValueListenableBuilder<int>(
      valueListenable: controller.channels.theme,
      builder: (_, _, _) => MaterialApp(
        title: 'Gild',
        debugShowCheckedModeBanner: false,
        themeMode: controller.effectiveThemeMode,
        theme: controller.buildActiveTheme(Brightness.light),
        darkTheme: controller.buildActiveTheme(Brightness.dark),
        home: ValueListenableBuilder<int>(
          valueListenable: controller.channels.chrome,
          builder: (_, _, _) => controller.showOnboarding
              ? SetupOnboardingScreen(controller: controller, isFirstLaunch: true)
              : HerdrHomeScreen(controller: controller),
        ),
      ),
    );
  }
}
