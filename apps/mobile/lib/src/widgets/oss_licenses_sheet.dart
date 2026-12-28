import 'package:flutter/material.dart';
import '../app_controller.dart';
import '../oss_licenses_data.dart';
import '../theme.dart';

Future<void> openOssLicensesPage(BuildContext context) {
  registerGildThirdPartyLicenses();
  return Navigator.of(context).push(
    MaterialPageRoute<void>(
      builder: (_) => const OssLicensesPage(),
    ),
  );
}

class OssLicensesPage extends StatelessWidget {
  const OssLicensesPage({super.key});

  @override
  Widget build(BuildContext context) {
    final p = HerdrPalette.of(context);
    final categories = <String, List<OssAttributionEntry>>{};
    for (final entry in kGildStackAndOssEntries) {
      categories.putIfAbsent(entry.category, () => []).add(entry);
    }

    return Scaffold(
      key: const Key('oss-licenses-page'),
      backgroundColor: p.bg,
      appBar: AppBar(
        backgroundColor: p.chrome,
        foregroundColor: p.fg,
        elevation: 0,
        title: const Text(
          '오픈소스 라이선스 · 사용 기술',
          style: TextStyle(fontSize: 15.5, fontWeight: FontWeight.w700),
        ),
      ),
      body: ListView(
        padding: const EdgeInsets.fromLTRB(14, 14, 14, 28),
        children: [
          Container(
            padding: const EdgeInsets.all(14),
            decoration: BoxDecoration(
              color: p.raised,
              borderRadius: BorderRadius.circular(14),
              border: Border.all(color: p.border),
            ),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Row(
                  children: [
                    Icon(Icons.balance_rounded, size: 18, color: p.accent),
                    const SizedBox(width: 8),
                    Expanded(
                      child: Text(
                        'Gild v$kAppVersion ($kGildLicenseSummary)',
                        style: TextStyle(color: p.fg, fontSize: 14, fontWeight: FontWeight.w700),
                      ),
                    ),
                  ],
                ),
                const SizedBox(height: 6),
                Text(
                  'Gild는 Herdr(herdr-app · hc), Doriterm(doriface-host), Rust, Node.js, Python, Flutter 및 아래 오픈소스 소프트웨어 위에 구축되었습니다.',
                  style: TextStyle(color: p.muted, fontSize: 12, height: 1.45),
                ),
                const SizedBox(height: 12),
                SizedBox(
                  width: double.infinity,
                  child: FilledButton.tonalIcon(
                    key: const Key('oss-open-flutter-license-page-btn'),
                    onPressed: () => showLicensePage(
                      context: context,
                      applicationName: 'Gild',
                      applicationVersion: 'v$kAppVersion',
                      applicationLegalese:
                          'Licensed under the Apache License, Version 2.0.\n'
                          'Includes third-party open-source packages and notices.',
                    ),
                    icon: const Icon(Icons.description_outlined, size: 17),
                    label: const Text(
                      '전체 오픈소스 라이선스 전문 보기',
                      style: TextStyle(fontSize: 12.5, fontWeight: FontWeight.w700),
                    ),
                  ),
                ),
              ],
            ),
          ),
          const SizedBox(height: 14),
          for (final group in categories.entries) ...[
            Padding(
              padding: const EdgeInsets.only(left: 4, bottom: 8, top: 4),
              child: Text(
                group.key,
                style: TextStyle(color: p.muted, fontSize: 11.5, fontWeight: FontWeight.w700),
              ),
            ),
            Container(
              margin: const EdgeInsets.only(bottom: 12),
              decoration: BoxDecoration(
                color: p.raised,
                borderRadius: BorderRadius.circular(14),
                border: Border.all(color: p.border),
              ),
              child: Column(
                children: [
                  for (var i = 0; i < group.value.length; i++) ...[
                    if (i > 0) Divider(height: 1, color: p.border),
                    Padding(
                      padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 11),
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Row(
                            crossAxisAlignment: CrossAxisAlignment.start,
                            children: [
                              Expanded(
                                child: Text(
                                  group.value[i].name,
                                  style: TextStyle(color: p.fg, fontSize: 13, fontWeight: FontWeight.w700),
                                ),
                              ),
                              const SizedBox(width: 8),
                              Container(
                                padding: const EdgeInsets.symmetric(horizontal: 7, vertical: 2),
                                decoration: BoxDecoration(
                                  color: p.accent.withValues(alpha: 0.14),
                                  borderRadius: BorderRadius.circular(999),
                                  border: Border.all(color: p.accent.withValues(alpha: 0.35)),
                                ),
                                child: Text(
                                  group.value[i].license,
                                  style: TextStyle(color: p.accent, fontSize: 10.5, fontWeight: FontWeight.w700),
                                ),
                              ),
                            ],
                          ),
                          const SizedBox(height: 4),
                          Text(
                            group.value[i].role,
                            style: TextStyle(color: p.muted, fontSize: 11.5, height: 1.4),
                          ),
                        ],
                      ),
                    ),
                  ],
                ],
              ),
            ),
          ],
          Padding(
            padding: const EdgeInsets.symmetric(horizontal: 4, vertical: 6),
            child: Text(
              kGildOssDisclaimer,
              style: TextStyle(color: p.dim, fontSize: 11, height: 1.45),
            ),
          ),
        ],
      ),
    );
  }
}
