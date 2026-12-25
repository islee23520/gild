import 'package:flutter/material.dart';
import 'src/app_controller.dart';
import 'src/home_screen.dart';
import 'src/theme.dart';

void main() {
  WidgetsFlutterBinding.ensureInitialized();
  final controller = HerdrAppController();
  controller.init();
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
        title: 'Direct Bot',
        debugShowCheckedModeBanner: false,
        themeMode: controller.themeMode,
        theme: buildHerdrTheme(Brightness.light),
        darkTheme: buildHerdrTheme(Brightness.dark),
        home: HerdrHomeScreen(controller: controller),
      ),
    );
  }
}
