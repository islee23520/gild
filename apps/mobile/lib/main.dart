import 'dart:async';
import 'package:flutter/material.dart';
import 'src/app_controller.dart';
import 'src/home_screen.dart';
import 'src/oss_licenses_data.dart';
import 'src/widgets/setup_onboarding_screen.dart';

Future<void> main() async {
  WidgetsFlutterBinding.ensureInitialized();
  registerGildThirdPartyLicenses();
  final controller = HerdrAppController(showOnboardingIfFresh: true);
  await controller.loadSavedPrefs();
  unawaited(controller.init());
  runApp(HerdrChatMobileApp(controller: controller));
}

class HerdrChatMobileApp extends StatelessWidget {
  const HerdrChatMobileApp({super.key, required this.controller});
  final HerdrAppController controller;

  @override
  Widget build(BuildContext context) {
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
