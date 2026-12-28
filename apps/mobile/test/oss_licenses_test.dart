import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:herdr_chat_mobile/src/app_controller.dart';
import 'package:herdr_chat_mobile/src/oss_licenses_data.dart';
import 'package:herdr_chat_mobile/src/widgets/mobile_settings_view.dart';
import 'package:shared_preferences/shared_preferences.dart';

void main() {
  test('registerGildThirdPartyLicenses registers Herdr, Lucide, Three.js, and Rust notices', () async {
    registerGildThirdPartyLicenses();
    final packages = <String>{};
    await for (final entry in LicenseRegistry.licenses) {
      packages.addAll(entry.packages);
    }
    expect(packages, contains('Gild'));
    expect(packages, contains('Herdr (herdr-app & herdr-core / hc)'));
    expect(packages, contains('Lucide Icons'));
    expect(packages, contains('Three.js'));
    expect(packages, contains('gildd Rust Crates'));
  });

  testWidgets('Settings opens OssLicensesPage with Herdr, Doriterm, and Flutter LicensePage entry', (tester) async {
    SharedPreferences.setMockInitialValues({});
    final controller = HerdrAppController(initialDemoMode: true);
    await controller.loadSavedPrefs();
    await controller.init(enablePolling: false);
    addTearDown(controller.dispose);

    await tester.pumpWidget(
      MaterialApp(
        theme: controller.buildActiveTheme(Brightness.dark),
        home: Scaffold(body: MobileSettingsView(controller: controller)),
      ),
    );
    await tester.pumpAndSettle();

    final tile = find.byKey(const Key('settings-oss-licenses-btn'));
    await tester.scrollUntilVisible(tile, 300, scrollable: find.byType(Scrollable).first);
    await tester.pumpAndSettle();
    expect(tile, findsOneWidget);

    await tester.tap(tile);
    await tester.pumpAndSettle();

    expect(find.byKey(const Key('oss-licenses-page')), findsOneWidget);
    expect(find.textContaining('Herdr (herdr-app · herdr-core hc)'), findsOneWidget);
    expect(find.textContaining('Doriterm (doriface-host)'), findsOneWidget);
    expect(find.byKey(const Key('oss-open-flutter-license-page-btn')), findsOneWidget);
  });
}
