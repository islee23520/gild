import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:herdr_chat_mobile/src/api_client.dart';
import 'package:herdr_chat_mobile/src/app_controller.dart';
import 'package:herdr_chat_mobile/src/models.dart';
import 'package:herdr_chat_mobile/src/theme.dart';
import 'package:herdr_chat_mobile/src/widgets/artifact_preview_sheet.dart';
import 'package:herdr_chat_mobile/src/widgets/html_artifact_viewer.dart';
import 'package:herdr_chat_mobile/src/widgets/markdown_view.dart';
import 'package:shared_preferences/shared_preferences.dart';

const String _kSampleHtml = '''
<!DOCTYPE html>
<html lang="ko">
<head>
  <meta charset="utf-8" />
  <title>Build &amp; Telemetry Report</title>
  <style>body { background: #0c0d10; color: #f2f3f5; }</style>
  <script>console.log("hidden script payload");</script>
</head>
<body>
  <h1>Release Summary</h1>
  <p>All 42 checks passed with zero regressions.</p>
  <a href="https://example.com/details">External details</a>
</body>
</html>
''';

class _HtmlArtifactDemoTransport extends DemoHerdrTransport {
  @override
  Future<Map<String, dynamic>> getJson(GatewayProfile profile, String pathWithQuery) async {
    if (pathWithQuery.startsWith('/api/artifact')) {
      final uri = Uri.parse('http://local$pathWithQuery');
      final p = uri.queryParameters['path'] ?? '';
      if (isHtmlArtifactPath(p)) {
        return {'content': _kSampleHtml};
      }
      return {'content': '# Markdown Doc\n\nPlain markdown body.'};
    }
    return super.getJson(profile, pathWithQuery);
  }
}

void main() {
  setUp(() {
    SharedPreferences.setMockInitialValues(<String, Object>{});
  });

  test('isHtmlArtifactPath and isHtmlArtifactMap detect html/htm paths with query or fragment and reject others', () {
    expect(isHtmlArtifactPath('/tmp/report.html'), isTrue);
    expect(isHtmlArtifactPath('/tmp/index.htm'), isTrue);
    expect(isHtmlArtifactPath('/tmp/PREVIEW.HTML'), isTrue);
    expect(isHtmlArtifactPath('/tmp/report.html?v=1'), isTrue);
    expect(isHtmlArtifactPath('/tmp/report.htm#section-2'), isTrue);
    expect(isHtmlArtifactPath('/tmp/report.html?v=1#top'), isTrue);

    expect(isHtmlArtifactPath('/tmp/notes.md'), isFalse);
    expect(isHtmlArtifactPath('/tmp/shot.png'), isFalse);
    expect(isHtmlArtifactPath('/tmp/report.html.bak'), isFalse);
    expect(isHtmlArtifactPath(''), isFalse);
    expect(isHtmlArtifactPath('   '), isFalse);

    expect(isHtmlArtifactMap({'kind': 'html', 'path': '/tmp/noext'}), isTrue);
    expect(isHtmlArtifactMap({'kind': 'HTML', 'path': '/tmp/noext'}), isTrue);
    expect(isHtmlArtifactMap({'kind': 'file', 'path': '/tmp/report.html?v=1'}), isTrue);
    expect(isHtmlArtifactMap({'kind': 'file', 'name': 'summary.htm', 'path': '/tmp/raw'}), isTrue);
    expect(isHtmlArtifactMap({'kind': 'markdown', 'path': '/tmp/plan.md'}), isFalse);
    expect(isHtmlArtifactMap({'kind': 'image', 'path': '/tmp/shot.png'}), isFalse);

    expect(extractHtmlTitle(_kSampleHtml), 'Build & Telemetry Report');
    final summary = extractHtmlReadableSummary(_kSampleHtml);
    expect(summary, contains('Release Summary'));
    expect(summary, contains('All 42 checks passed with zero regressions.'));
    expect(summary, isNot(contains('hidden script payload')));
    expect(summary, isNot(contains('background: #0c0d10')));
  });

  Future<void> verifyViewerAtViewport(WidgetTester tester, Size size) async {
    tester.view.physicalSize = size;
    tester.view.devicePixelRatio = 1.0;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);

    String? copiedText;
    var copyCallbackCalled = false;
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
        .setMockMethodCallHandler(SystemChannels.platform, (call) async {
      if (call.method == 'Clipboard.setData') {
        copiedText = (call.arguments as Map?)?['text']?.toString();
      }
      return null;
    });
    addTearDown(() => TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
        .setMockMethodCallHandler(SystemChannels.platform, null));

    await tester.pumpWidget(
      MaterialApp(
        theme: ThemeData.dark().copyWith(extensions: const [HerdrPalette.dark]),
        home: Scaffold(
          body: HtmlArtifactViewer(
            htmlContent: _kSampleHtml,
            title: 'report.html',
            path: '/tmp/report.html',
            onCopySource: () => copyCallbackCalled = true,
          ),
        ),
      ),
    );
    await tester.pumpAndSettle();

    // Default 렌더 tab renders headless fallback cleanly with zero exceptions/overflow
    expect(tester.takeException(), isNull);
    expect(find.byKey(const Key('html-viewer-mode-toggle')), findsOneWidget);
    expect(find.byKey(const Key('html-viewer-headless-fallback')), findsOneWidget);
    expect(find.text('Build & Telemetry Report'), findsOneWidget);
    expect(find.textContaining('All 42 checks passed'), findsOneWidget);
    expect(find.text('실기기 WebView에서 인터랙티브 HTML로 렌더링됩니다'), findsOneWidget);

    // Tapping 소스 switches to selectable monospace HTML source
    await tester.tap(find.byKey(const Key('html-viewer-tab-source')));
    await tester.pumpAndSettle();
    expect(tester.takeException(), isNull);
    expect(find.byKey(const Key('html-viewer-source-pane')), findsOneWidget);
    expect(find.byType(SelectionArea), findsOneWidget);
    final srcText = tester.widget<Text>(find.byKey(const Key('html-viewer-source-text')));
    expect(srcText.data, _kSampleHtml);
    expect(srcText.style?.fontFamily, 'monospace');

    // Tapping 복사 copies raw HTML to clipboard
    await tester.tap(find.byKey(const Key('html-viewer-copy-btn')));
    await tester.pumpAndSettle();
    expect(copiedText, _kSampleHtml);
    expect(copyCallbackCalled, isTrue);

    // Tapping 렌더 switches back cleanly
    await tester.tap(find.byKey(const Key('html-viewer-tab-render')));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('html-viewer-headless-fallback')), findsOneWidget);
    expect(tester.takeException(), isNull);
  }

  testWidgets('HtmlArtifactViewer renders cleanly on 390x844 phone with Render/Source toggle and copy', (tester) async {
    await verifyViewerAtViewport(tester, const Size(390, 844));
  });

  testWidgets('HtmlArtifactViewer renders cleanly on 1024x768 iPad with Render/Source toggle and copy', (tester) async {
    await verifyViewerAtViewport(tester, const Size(1024, 768));
  });

  testWidgets('showArtifactPreviewSheet routes .html artifacts to HtmlArtifactViewer with HTML badge and keeps .md on MarkdownBlockView', (tester) async {
    tester.view.physicalSize = const Size(390, 844);
    tester.view.devicePixelRatio = 1.0;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);

    final ctrl = HerdrAppController(
      demoTransport: _HtmlArtifactDemoTransport(),
      initialDemoMode: true,
    );
    await ctrl.init(enablePolling: false);
    addTearDown(ctrl.dispose);

    await tester.pumpWidget(
      MaterialApp(
        theme: ThemeData.dark().copyWith(extensions: const [HerdrPalette.dark]),
        home: Builder(
          builder: (ctx) => Scaffold(
            body: Column(
              children: [
                ElevatedButton(
                  key: const Key('open-html-sheet'),
                  onPressed: () => showArtifactPreviewSheet(
                    ctx,
                    ctrl,
                    HerdrPalette.of(ctx),
                    'report.html',
                    '/tmp/report.html',
                    null,
                  ),
                  child: const Text('open-html'),
                ),
                ElevatedButton(
                  key: const Key('open-md-sheet'),
                  onPressed: () => showArtifactPreviewSheet(
                    ctx,
                    ctrl,
                    HerdrPalette.of(ctx),
                    'notes.md',
                    '/tmp/notes.md',
                    null,
                  ),
                  child: const Text('open-md'),
                ),
              ],
            ),
          ),
        ),
      ),
    );
    await tester.pumpAndSettle();

    // Open HTML artifact sheet -> routes to HtmlArtifactViewer with HTML badge
    await tester.tap(find.byKey(const Key('open-html-sheet')));
    await tester.pumpAndSettle();
    expect(tester.takeException(), isNull);
    expect(find.byKey(const Key('artifact-sheet-html-badge')), findsOneWidget);
    expect(find.byType(HtmlArtifactViewer), findsOneWidget);
    expect(find.byType(MarkdownBlockView), findsNothing);
    expect(find.text('Build & Telemetry Report'), findsOneWidget);

    // Close HTML sheet
    Navigator.of(tester.element(find.byType(HtmlArtifactViewer))).pop();
    await tester.pumpAndSettle();

    // Open Markdown artifact sheet -> still uses MarkdownBlockView without HTML badge
    await tester.tap(find.byKey(const Key('open-md-sheet')));
    await tester.pumpAndSettle();
    expect(tester.takeException(), isNull);
    expect(find.byKey(const Key('artifact-sheet-html-badge')), findsNothing);
    expect(find.byType(HtmlArtifactViewer), findsNothing);
    expect(find.byType(MarkdownBlockView), findsOneWidget);
    expect(find.text('Markdown Doc'), findsOneWidget);

    await tester.pumpWidget(const SizedBox.shrink());
  });
}
