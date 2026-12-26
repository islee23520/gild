import 'dart:async';
import 'package:flutter/material.dart';
import 'src/app_controller.dart';
import 'src/home_screen.dart';
import 'src/theme.dart';

Future<void> main() async {
  WidgetsFlutterBinding.ensureInitialized();
  final controller = HerdrAppController();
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
        title: 'gonow',
        debugShowCheckedModeBanner: false,
        themeMode: controller.themeMode,
        theme: buildHerdrTheme(Brightness.light, presetId: controller.themePreset),
        darkTheme: buildHerdrTheme(Brightness.dark, presetId: controller.themePreset),
        home: HerdrHomeScreen(controller: controller),
      ),
    );
  }
}
