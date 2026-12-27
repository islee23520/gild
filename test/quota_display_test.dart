import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:herdr_chat_mobile/main.dart';
import 'package:herdr_chat_mobile/src/app_controller.dart';
import 'package:herdr_chat_mobile/src/demo_transport.dart';
import 'package:herdr_chat_mobile/src/models.dart';
import 'package:shared_preferences/shared_preferences.dart';

void main() {
  setUp(() {
    SharedPreferences.setMockInitialValues(<String, Object>{});
  });

  test('NativeInspectorState filters weekly quotas, normalizes labels, and sanitizes model', () {
    final st = NativeInspectorState.fromJson({
      'provider': 'agy',
      'model': '███████   Gemini Neon (High)',
      'cycleMode': 'accept-edits',
      'ctxPct': 42,
      'quotas': [
        {'label': 'G5h', 'pct': 97, 'reset': '4h30m'},
        {'label': 'G7d', 'pct': 32, 'reset': '5h18m'},
        {'label': '3P7d', 'pct': 0, 'reset': '50m'},
        {'label': 'codex 7d', 'pct': 82, 'reset': '6d6h'},
        {'label': 'claude 7d', 'pct': 64, 'reset': '3d2h'},
      ],
      'statuslinePrefs': {'quota_window': 'weekly', 'show_reset': true},
    }, 'agy');

    expect(st.cleanModel, 'Gemini Neon (High)');
    expect(st.compactModel, 'Neon (High)');
    expect(st.visibleQuotas.map((q) => q.label).toList(), ['G7d', '3P7d', 'Codex 7d', 'Claude 7d']);
    expect(st.visibleQuotas.first.reset, '5h18m');
  });

  testWidgets('Phone layout renders compact MobileQuotaStrip with Ctx and Quotas and Tools overview shows quota card', (tester) async {
    tester.view.physicalSize = const Size(430, 932);
    tester.view.devicePixelRatio = 1.0;
    addTearDown(tester.view.resetPhysicalSize);

    final ctrl = HerdrAppController(initialDemoMode: true);
    await ctrl.init(enablePolling: false);
    addTearDown(ctrl.dispose);

    await tester.pumpWidget(HerdrChatMobileApp(controller: ctrl));
    await tester.pumpAndSettle();

    expect(find.byKey(const Key('mobile-quota-strip')), findsOneWidget);
    expect(find.byKey(const Key('quota-strip-ctx-pill')), findsOneWidget);
    expect(find.textContaining('G7d'), findsWidgets);

    await tester.tap(find.byKey(const Key('mobile-nav-changes')));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('inspector-quota-card')), findsOneWidget);
  });

  test('Terminal viewMode stays sticky across desktop-sync state refreshes reporting chat', () async {
    final transport = _DesktopSyncViewModeTransport();
    final ctrl = HerdrAppController(liveTransport: transport, initialDemoMode: false);
    await ctrl.init(enablePolling: false);
    addTearDown(ctrl.dispose);

    ctrl.setViewMode(ChatViewMode.terminal);
    expect(ctrl.activeViewMode, ChatViewMode.terminal);

    await ctrl.refreshStateOnly(forceSync: true);
    expect(ctrl.globalViewMode, ChatViewMode.terminal);
    expect(ctrl.activeViewMode, ChatViewMode.terminal);
    expect(transport.postedViewModePrefs, isEmpty);
  });
}

class _DesktopSyncViewModeTransport extends DemoHerdrTransport {
  final List<Map<String, dynamic>> postedViewModePrefs = [];

  @override
  Future<Map<String, dynamic>> getJson(GatewayProfile profile, String path) async {
    final res = await super.getJson(profile, path);
    if (path.startsWith('/api/state')) {
      return {
        ...res,
        'desktopSettings': {
          'theme': 'dark',
          'verbose': true,
          'viewMode': 'chat',
          'syncedAt': DateTime.now().millisecondsSinceEpoch + 60000,
          'sources': ['desktop-1'],
        },
      };
    }
    return res;
  }

  @override
  Future<Map<String, dynamic>> postJson(GatewayProfile profile, String path, Map<String, dynamic> body) async {
    if (path == '/api/prefs' && body.containsKey('viewMode')) {
      postedViewModePrefs.add(body);
    }
    return super.postJson(profile, path, body);
  }
}
