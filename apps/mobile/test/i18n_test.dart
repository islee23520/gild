import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:herdr_chat_mobile/src/app_controller.dart';
import 'package:herdr_chat_mobile/src/i18n.dart';
import 'package:herdr_chat_mobile/src/theme.dart';
import 'package:herdr_chat_mobile/src/widgets/mobile_settings_view.dart';
import 'package:shared_preferences/shared_preferences.dart';

void main() {
  test('HerdrPalette.dark activeSessionFill has clear luminance separation from dark chrome', () {
    const p = HerdrPalette.dark;
    expect(p.activeSessionFill.computeLuminance() - p.chrome.computeLuminance(), greaterThan(0.03));
    expect(p.activeSessionBorder.a, greaterThanOrEqualTo(0.6));
  });

  test('GildI18n has complete EN / KO / JA key parity and resolves auto system locales', () {
    final enKeys = GildI18n.catalog['en']!.keys.toList()..sort();
    expect(enKeys.length, greaterThanOrEqualTo(20));
    for (final lang in ['ko', 'ja']) {
      final keys = GildI18n.catalog[lang]!.keys.toList()..sort();
      expect(keys, equals(enKeys), reason: 'Key mismatch in $lang');
    }

    expect(resolveAppLocaleCode('auto', systemLocale: const Locale('ko', 'KR')), 'ko');
    expect(resolveAppLocaleCode('auto', systemLocale: const Locale('ja', 'JP')), 'ja');
    expect(resolveAppLocaleCode('auto', systemLocale: const Locale('en', 'US')), 'en');
    expect(resolveAppLocaleCode('auto', systemLocale: const Locale('fr', 'FR')), 'en');
    expect(resolveAppLocaleCode('ja', systemLocale: const Locale('en', 'US')), 'ja');

    expect(GildI18n.t('br.emptyTitle', localePref: 'en', vars: {'scope': 'Global'}), 'Global Isolated Browser');
    expect(GildI18n.t('br.emptyTitle', localePref: 'ko', vars: {'scope': '글로벌'}), '글로벌 격리 브라우저');
    expect(GildI18n.t('br.emptyTitle', localePref: 'ja', vars: {'scope': 'グローバル'}), 'グローバル 分離ブラウザ');

    expect(resolveVoiceBcp47Locale('ko'), 'ko-KR');
    expect(resolveVoiceBcp47Locale('en'), 'en-US');
    expect(resolveVoiceBcp47Locale('ja'), 'ja-JP');
    expect(resolveVoiceBcp47Locale('auto'), 'ko-KR');
    expect(resolveVoiceBcp47Locale('auto', systemLocale: const Locale('en', 'US')), 'en-US');
    expect(resolveVoiceBcp47Locale('auto', systemLocale: const Locale('ja', 'JP')), 'ja-JP');
    expect(resolveVoiceBcp47Locale('auto', systemLocale: const Locale('fr', 'FR')), 'ko-KR');
  });

  testWidgets('MobileSettingsView switches appLocale across auto/en/ko/ja', (tester) async {
    SharedPreferences.setMockInitialValues({});
    final ctrl = HerdrAppController(initialDemoMode: true);
    addTearDown(ctrl.dispose);

    await tester.pumpWidget(
      ListenableBuilder(
        listenable: ctrl,
        builder: (context, _) => MaterialApp(
          theme: buildHerdrTheme(Brightness.dark),
          home: Scaffold(body: MobileSettingsView(controller: ctrl)),
        ),
      ),
    );
    await tester.pumpAndSettle();

    expect(find.byKey(const Key('settings-locale-auto')), findsOneWidget);
    expect(find.byKey(const Key('settings-locale-en')), findsOneWidget);
    expect(find.byKey(const Key('settings-locale-ko')), findsOneWidget);
    expect(find.byKey(const Key('settings-locale-ja')), findsOneWidget);

    await tester.tap(find.byKey(const Key('settings-locale-ja')));
    await tester.pumpAndSettle();
    expect(ctrl.appLocale, 'ja');
    expect(find.text('言語 / Language'), findsOneWidget);

    await tester.tap(find.byKey(const Key('settings-locale-en')));
    await tester.pumpAndSettle();
    expect(ctrl.appLocale, 'en');
    expect(find.text('Language'), findsOneWidget);
  });
}
