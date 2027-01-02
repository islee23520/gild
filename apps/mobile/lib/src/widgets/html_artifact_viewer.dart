import 'dart:convert';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:webview_flutter/webview_flutter.dart';

import '../app_controller.dart';
import '../desktop_platform.dart';
import '../theme.dart';

final RegExp _kHtmlExtRe = RegExp(r'\.html?(?:[?#].*)?$', caseSensitive: false);
final RegExp _kHtmlTitleRe = RegExp(r'<title[^>]*>(.*?)</title>', caseSensitive: false, dotAll: true);
final RegExp _kHtmlBodyRe = RegExp(r'<body[^>]*>(.*?)</body>', caseSensitive: false, dotAll: true);
final RegExp _kHtmlStripBlockRe = RegExp(
  r'<(script|style|noscript|svg|head)\b[^>]*>.*?</\1>|<!--.*?-->',
  caseSensitive: false,
  dotAll: true,
);
final RegExp _kHtmlLineBreakRe = RegExp(
  r'<(?:br\s*/?|/(?:p|div|li|tr|h[1-6]|section|article|header|footer|blockquote|pre))>',
  caseSensitive: false,
);
final RegExp _kHtmlTagRe = RegExp(r'<[^>]+>');
final RegExp _kMultiSpaceRe = RegExp(r'[ \t\r]+');
final RegExp _kMultiNewlineRe = RegExp(r'\n{3,}');

/// Returns true when [path] ends with `.html` or `.htm` (ignoring query/fragment).
bool isHtmlArtifactPath(String path) {
  final trimmed = path.trim();
  if (trimmed.isEmpty) return false;
  return _kHtmlExtRe.hasMatch(trimmed);
}

/// Returns true when artifact metadata [a] represents an HTML document.
bool isHtmlArtifactMap(Map<String, dynamic> a) {
  final kind = (a['kind'] ?? '').toString().trim().toLowerCase();
  if (kind == 'html') return true;
  final path = (a['path'] ?? '').toString();
  if (isHtmlArtifactPath(path)) return true;
  final name = (a['name'] ?? '').toString();
  return isHtmlArtifactPath(name);
}

String _decodeBasicEntities(String input) {
  return input
      .replaceAll('&nbsp;', ' ')
      .replaceAll('&amp;', '&')
      .replaceAll('&lt;', '<')
      .replaceAll('&gt;', '>')
      .replaceAll('&quot;', '"')
      .replaceAll('&#39;', "'")
      .replaceAll('&apos;', "'");
}

/// Extracts the `<title>` text from [html], or returns an empty string.
String extractHtmlTitle(String html) {
  final m = _kHtmlTitleRe.firstMatch(html);
  if (m == null) return '';
  return _decodeBasicEntities(m.group(1) ?? '')
      .replaceAll(RegExp(r'\s+'), ' ')
      .trim();
}

/// Strips scripts, styles, and tags from [html] to produce a bounded readable preview.
String extractHtmlReadableSummary(String html, {int maxChars = 1200}) {
  if (html.trim().isEmpty) return '';
  final bodyMatch = _kHtmlBodyRe.firstMatch(html);
  final scope = bodyMatch != null ? (bodyMatch.group(1) ?? '') : html;
  final withoutHidden = scope.replaceAll(_kHtmlStripBlockRe, ' ');
  final withBreaks = withoutHidden.replaceAll(_kHtmlLineBreakRe, '\n');
  final stripped = _decodeBasicEntities(withBreaks.replaceAll(_kHtmlTagRe, ' '));
  final normalized = stripped
      .split('\n')
      .map((line) => line.replaceAll(_kMultiSpaceRe, ' ').trim())
      .where((line) => line.isNotEmpty)
      .join('\n')
      .replaceAll(_kMultiNewlineRe, '\n\n')
      .trim();
  if (normalized.length <= maxChars) return normalized;
  return '${normalized.substring(0, maxChars).trimRight()}…';
}

/// Returns true when [html] is an Unreal Engine Automation Test Results template requiring `/bower_components/`.
bool isUnrealReportHtml(String html) =>
    html.contains('/bower_components/dustjs-linkedin/') ||
    (html.contains('Automation Test Results') && html.contains('/bower_components/'));

String _escUeHtml(Object? v) => '$v'
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');

/// Builds a self-contained responsive HTML report from Unreal Engine's `index.json`.
String? buildUnrealReportHtml(String rawJson, String fileName) {
  Map<String, dynamic>? r;
  try {
    final clean = rawJson.startsWith('\uFEFF') ? rawJson.substring(1) : rawJson;
    final dec = jsonDecode(clean);
    if (dec is Map) r = Map<String, dynamic>.from(dec);
  } catch (_) {
    return null;
  }
  if (r == null) return null;
  final ok = (r['succeeded'] as num?)?.toInt() ?? 0;
  final warn = (r['succeededWithWarnings'] as num?)?.toInt() ?? 0;
  final fail = (r['failed'] as num?)?.toInt() ?? 0;
  final notRun = (r['notRun'] as num?)?.toInt() ?? 0;
  final dur = ((r['totalDuration'] as num?)?.toDouble() ?? 0.0).toStringAsFixed(2);
  final created = _escUeHtml(r['reportCreatedOn'] ?? '');
  final devices = (r['devices'] as List? ?? const []).whereType<Map>().toList();
  final tests = (r['tests'] as List? ?? const []).whereType<Map>().toList();
  final tone = fail > 0 ? '#ef4444' : (warn > 0 ? '#f59e0b' : '#22c55e');
  final devHtml = devices.map((d) {
    final bits = [d['platform'], d['oSVersion'], d['gPU'], d['cPUModel'], d['rAMInGB'] != null ? '${d['rAMInGB']}GB' : null, d['renderMode']]
        .map((e) => '${e ?? ''}'.trim()).where((e) => e.isNotEmpty).join(' · ');
    return '<div class="card"><b>${_escUeHtml(d['deviceName'] ?? 'Device')}</b><div class="m">${_escUeHtml(bits)}</div></div>';
  }).join();
  final testHtml = tests.map((t) {
    final st = '${t['state'] ?? ''}';
    final isFail = st.toLowerCase().contains('fail');
    final color = isFail ? '#ef4444' : (((t['warnings'] as num?) ?? 0) > 0 ? '#f59e0b' : '#22c55e');
    final tdur = ((t['duration'] as num?)?.toDouble() ?? 0.0).toStringAsFixed(3);
    final entries = (t['entries'] as List? ?? const []).whereType<Map>().take(40).map((e) {
      final ev = e['event'] is Map ? e['event'] as Map : e;
      return '<div class="m">${_escUeHtml(ev['type'] ?? 'Info')}: ${_escUeHtml(ev['message'] ?? '')}</div>';
    }).join();
    return '<details open class="card" style="border-left:3px solid $color"><summary><b>${_escUeHtml(t['testDisplayName'] ?? t['fullTestPath'] ?? 'Test')}</b> <span style="color:$color;font-weight:700">${_escUeHtml(st)}</span> <span class="m">${tdur}s</span></summary><div class="m" style="margin-top:4px;font-family:monospace">${_escUeHtml(t['fullTestPath'] ?? '')}</div>$entries</details>';
  }).join();
  return '<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>body{margin:0;padding:14px;background:#0f1117;color:#e8edf5;font-family:-apple-system,BlinkMacSystemFont,sans-serif;line-height:1.45}.grid{display:grid;grid-template-columns:repeat(4,1fr);gap:8px;margin:10px 0}.card{background:#171b24;border:1px solid #283042;border-radius:10px;padding:10px 12px;margin-bottom:8px}.v{font-size:20px;font-weight:800}.m{color:#9aa6bd;font-size:12px;word-break:break-word}summary{cursor:pointer}</style></head><body><div class="card" style="display:flex;justify-content:space-between;align-items:center"><div><b>Unreal Automation Test Results</b><div class="m">${_escUeHtml(fileName)} · $created · ${dur}s</div></div><span style="background:$tone;color:#fff;padding:4px 10px;border-radius:999px;font-size:12px;font-weight:700">${fail > 0 ? 'FAILED' : 'PASSED'}</span></div><div class="grid"><div class="card"><div class="v" style="color:#22c55e">$ok</div><div class="m">Succeeded</div></div><div class="card"><div class="v" style="color:#f59e0b">$warn</div><div class="m">Warnings</div></div><div class="card"><div class="v" style="color:#ef4444">$fail</div><div class="m">Failed</div></div><div class="card"><div class="v">$notRun</div><div class="m">Not Run</div></div></div>$devHtml$testHtml</body></html>';
}

enum _HtmlViewMode { render, source }

/// Native WebView HTML page viewer (`[렌더 | 소스]`) with headless test fallback.
class HtmlArtifactViewer extends StatefulWidget {
  const HtmlArtifactViewer({
    super.key,
    required this.htmlContent,
    required this.title,
    this.path,
    this.controller,
    this.machine,
    this.onCopySource,
  });

  final String htmlContent;
  final String title;
  final String? path;
  final HerdrAppController? controller;
  final String? machine;
  final VoidCallback? onCopySource;

  @override
  State<HtmlArtifactViewer> createState() => _HtmlArtifactViewerState();
}

class _HtmlArtifactViewerState extends State<HtmlArtifactViewer> {
  _HtmlViewMode _mode = _HtmlViewMode.render;
  WebViewController? _controller;
  bool _loading = false;
  String? _loadError;
  int _reloadSeq = 0;

  bool get _hasNativeWebView => WebViewPlatform.instance != null;

  @override
  void initState() {
    super.initState();
    if (_hasNativeWebView) {
      _initWebView();
    }
  }

  @override
  void didUpdateWidget(covariant HtmlArtifactViewer oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.htmlContent != widget.htmlContent || oldWidget.path != widget.path) {
      if (_controller != null) {
        _loadHtml();
      } else if (_hasNativeWebView) {
        _initWebView();
      }
    }
  }

  void _initWebView() {
    if (!isEmbeddedWebViewSupported) {
      if (mounted) {
        setState(() {
          _loading = false;
          _loadError = '현재 OS에서는 텍스트 요약 또는 외부 브라우저로 HTML을 확인할 수 있습니다.';
        });
      }
      return;
    }
    final ctrl = WebViewController()
      ..setJavaScriptMode(JavaScriptMode.unrestricted)
      ..setBackgroundColor(const Color(0x00000000))
      ..setNavigationDelegate(
        NavigationDelegate(
          onPageStarted: (_) {
            if (!mounted) return;
            setState(() {
              _loading = true;
              _loadError = null;
            });
          },
          onPageFinished: (_) {
            if (!mounted) return;
            setState(() => _loading = false);
          },
          onWebResourceError: (err) {
            if (err.isForMainFrame == false) return;
            if (!mounted) return;
            setState(() {
              _loading = false;
              _loadError = err.description;
            });
          },
          onNavigationRequest: (NavigationRequest request) {
            final raw = request.url.trim();
            final lower = raw.toLowerCase();
            if (lower.isEmpty ||
                lower == 'about:blank' ||
                lower.startsWith('about:') ||
                lower.startsWith('data:') ||
                lower.startsWith('blob:')) {
              return NavigationDecision.navigate;
            }
            if (lower.startsWith('http://') || lower.startsWith('https://')) {
              final base = widget.controller?.activeProfile.cleanBaseUrl.toLowerCase() ?? '';
              if (base.isNotEmpty && lower.startsWith('$base/api/html-asset/')) {
                return NavigationDecision.navigate;
              }
              if (request.isMainFrame) {
                _interceptExternalUrl(raw);
              }
              return NavigationDecision.prevent;
            }
            return NavigationDecision.prevent;
          },
        ),
      );
    _controller = ctrl;
    _loadHtml();
  }

  Future<void> _loadHtml() async {
    final ctrl = _controller;
    if (ctrl == null) return;
    _loading = true;
    _loadError = null;
    final app = widget.controller;
    final rawPath = (widget.path ?? '').trim().replaceAll('\\', '/');
    final effMachine = (widget.machine ?? '').trim().isNotEmpty ? widget.machine!.trim() : (app?.activeSession?.machine ?? '');
    if (app != null && !app.demoMode && isUnrealReportHtml(widget.htmlContent) && rawPath.contains('/')) {
      final slash = rawPath.lastIndexOf('/');
      final dirOrig = (widget.path ?? '').trim();
      final sep = dirOrig.contains('\\') ? '\\' : '/';
      final idxSep = dirOrig.lastIndexOf(sep);
      final siblingJson = idxSep > 0 ? '${dirOrig.substring(0, idxSep)}${sep}index.json' : 'index.json';
      try {
        final jsonText = await app.readArtifactPreview(siblingJson, machine: effMachine.isNotEmpty ? effMachine : null, machinePinned: effMachine.isNotEmpty);
        final adapted = buildUnrealReportHtml(jsonText, rawPath.substring(slash + 1));
        if (adapted != null && mounted) {
          await ctrl.loadHtmlString(adapted);
          return;
        }
      } catch (_) {}
    }
    if (app != null && !app.demoMode && !app.isE2eeMediaActive && rawPath.contains('/') && app.activeProfile.cleanBaseUrl.isNotEmpty) {
      final slash = rawPath.lastIndexOf('/');
      final dir = slash > 0 ? rawPath.substring(0, slash) : '/';
      final file = rawPath.substring(slash + 1);
      final b64Dir = base64Url.encode(utf8.encode(dir)).replaceAll('=', '');
      final ticket = await app.refreshMediaTicket();
      final qp = <String, String>{
        if (effMachine.isNotEmpty) 'machine': effMachine,
        if (ticket != null && ticket.isNotEmpty) 'ticket': ticket,
      };
      final uri = Uri.parse('${app.activeProfile.cleanBaseUrl}/api/html-asset/$b64Dir/${Uri.encodeComponent(file)}').replace(queryParameters: qp.isEmpty ? null : qp);
      final hasTicket = ticket != null && ticket.isNotEmpty;
      final tok = app.activeProfile.token.trim();
      final headers = (!hasTicket && tok.isNotEmpty) ? {'Authorization': 'Bearer $tok'} : const <String, String>{};
      if (!mounted) return;
      await ctrl.loadRequest(uri, headers: headers);
      return;
    }
    await ctrl.loadHtmlString(widget.htmlContent);
  }

  void _interceptExternalUrl(String url) {
    Clipboard.setData(ClipboardData(text: url));
    if (!mounted) return;
    ScaffoldMessenger.maybeOf(context)?.showSnackBar(
      SnackBar(
        content: Text('외부 링크 복사됨: $url', maxLines: 2, overflow: TextOverflow.ellipsis),
        duration: const Duration(seconds: 2),
      ),
    );
  }

  void _reload() {
    HapticFeedback.selectionClick();
    if (_controller != null) {
      setState(() {
        _loading = true;
        _loadError = null;
        _reloadSeq += 1;
      });
      _loadHtml();
    } else {
      setState(() => _reloadSeq += 1);
    }
  }

  void _copySource() {
    Clipboard.setData(ClipboardData(text: widget.htmlContent));
    widget.onCopySource?.call();
    if (!mounted) return;
    ScaffoldMessenger.maybeOf(context)?.showSnackBar(
      const SnackBar(
        content: Text('HTML 소스 복사됨'),
        duration: Duration(seconds: 2),
      ),
    );
  }

  Widget _modeSegment(HerdrPalette p, Key key, String label, _HtmlViewMode target) {
    final active = _mode == target;
    return InkWell(
      key: key,
      onTap: () {
        if (_mode == target) return;
        HapticFeedback.selectionClick();
        setState(() => _mode = target);
      },
      borderRadius: BorderRadius.circular(7),
      child: AnimatedContainer(
        duration: const Duration(milliseconds: 140),
        padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 4),
        decoration: BoxDecoration(
          color: active ? p.segActive : Colors.transparent,
          borderRadius: BorderRadius.circular(7),
        ),
        child: Text(
          label,
          style: TextStyle(
            color: active ? p.fg : p.dim,
            fontSize: 11.5,
            fontWeight: active ? FontWeight.w600 : FontWeight.w500,
          ),
        ),
      ),
    );
  }

  Widget _quietAction({
    required HerdrPalette p,
    required Key key,
    required IconData icon,
    required String tooltip,
    required VoidCallback onTap,
    String? label,
  }) {
    return Tooltip(
      message: tooltip,
      child: InkWell(
        key: key,
        onTap: onTap,
        borderRadius: BorderRadius.circular(7),
        child: Padding(
          padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 5),
          child: Row(
            mainAxisSize: MainAxisSize.min,
            children: [
              Icon(icon, size: 14, color: p.muted),
              if (label != null) ...[
                const SizedBox(width: 4),
                Text(
                  label,
                  style: TextStyle(
                    color: p.muted,
                    fontSize: 11.5,
                    fontWeight: FontWeight.w600,
                  ),
                ),
              ],
            ],
          ),
        ),
      ),
    );
  }

  Widget _buildRenderPane(HerdrPalette p) {
    final ctrl = _controller;
    if (ctrl != null) {
      return Container(
        key: const Key('html-viewer-render-pane'),
        color: p.bg,
        child: Stack(
          children: [
            Positioned.fill(
              child: WebViewWidget(
                key: ValueKey('html-webview-$_reloadSeq'),
                controller: ctrl,
              ),
            ),
            if (_loading)
              Positioned(
                top: 0,
                left: 0,
                right: 0,
                child: LinearProgressIndicator(
                  minHeight: 2,
                  color: p.fg,
                  backgroundColor: p.hairline,
                ),
              ),
            if (_loadError != null)
              Positioned(
                left: 12,
                right: 12,
                bottom: 12,
                child: Container(
                  padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 9),
                  decoration: BoxDecoration(
                    color: p.surface,
                    borderRadius: BorderRadius.circular(10),
                    border: Border.all(color: p.hairline),
                  ),
                  child: Row(
                    children: [
                      Icon(Icons.error_outline_rounded, size: 16, color: p.red),
                      const SizedBox(width: 8),
                      Expanded(
                        child: Text(
                          'HTML 렌더링 오류: $_loadError',
                          maxLines: 2,
                          overflow: TextOverflow.ellipsis,
                          style: TextStyle(color: p.fg, fontSize: 12),
                        ),
                      ),
                      TextButton(
                        onPressed: _reload,
                        child: const Text('다시 시도', style: TextStyle(fontSize: 11.5)),
                      ),
                    ],
                  ),
                ),
              ),
          ],
        ),
      );
    }

    final parsedTitle = extractHtmlTitle(widget.htmlContent);
    final displayTitle = parsedTitle.isNotEmpty ? parsedTitle : widget.title;
    final summary = extractHtmlReadableSummary(widget.htmlContent);
    final cleanPath = (widget.path ?? '').trim();

    return Container(
      key: const Key('html-viewer-headless-fallback'),
      color: p.bg,
      width: double.infinity,
      height: double.infinity,
      child: SingleChildScrollView(
        padding: const EdgeInsets.all(14),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Container(
              width: double.infinity,
              padding: const EdgeInsets.all(12),
              decoration: BoxDecoration(
                color: p.surface,
                borderRadius: BorderRadius.circular(10),
                border: Border.all(color: p.hairline),
              ),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Row(
                    children: [
                      Icon(Icons.language_rounded, size: 15, color: p.muted),
                      const SizedBox(width: 7),
                      Expanded(
                        child: Text(
                          displayTitle,
                          key: const Key('html-viewer-fallback-title'),
                          maxLines: 2,
                          overflow: TextOverflow.ellipsis,
                          style: TextStyle(
                            color: p.fg,
                            fontSize: 13.5,
                            fontWeight: FontWeight.w700,
                          ),
                        ),
                      ),
                      const SizedBox(width: 6),
                      Container(
                        padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 2),
                        decoration: BoxDecoration(
                          color: p.tonalWash,
                          borderRadius: BorderRadius.circular(5),
                        ),
                        child: Text(
                          'HTML',
                          style: TextStyle(
                            color: p.muted,
                            fontSize: 10,
                            fontFamily: 'monospace',
                            fontWeight: FontWeight.w700,
                          ),
                        ),
                      ),
                    ],
                  ),
                  if (cleanPath.isNotEmpty) ...[
                    const SizedBox(height: 5),
                    Text(
                      cleanPath,
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: TextStyle(
                        color: p.dim,
                        fontSize: 11,
                        fontFamily: 'monospace',
                      ),
                    ),
                  ],
                  const SizedBox(height: 8),
                  Row(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Padding(
                        padding: const EdgeInsets.only(top: 1),
                        child: Icon(Icons.phone_iphone_rounded, size: 13, color: p.dim),
                      ),
                      const SizedBox(width: 5),
                      Expanded(
                        child: Text(
                          '실기기 WebView에서 인터랙티브 HTML로 렌더링됩니다',
                          key: const Key('html-viewer-fallback-hint'),
                          style: TextStyle(color: p.dim, fontSize: 11.5, height: 1.35),
                        ),
                      ),
                    ],
                  ),
                ],
              ),
            ),
            const SizedBox(height: 12),
            SelectionArea(
              child: Text(
                summary.isNotEmpty
                    ? summary
                    : '표시할 텍스트 요약이 없습니다. 상단 [소스] 탭에서 원본 HTML을 확인할 수 있습니다.',
                key: const Key('html-viewer-fallback-summary'),
                style: TextStyle(
                  color: summary.isNotEmpty ? p.fg : p.dim,
                  fontSize: 13,
                  height: 1.5,
                ),
              ),
            ),
          ],
        ),
      ),
    );
  }

  Widget _buildSourcePane(HerdrPalette p) {
    final source = widget.htmlContent.isEmpty ? '(빈 HTML 문서)' : widget.htmlContent;
    return Container(
      key: const Key('html-viewer-source-pane'),
      color: p.bg,
      width: double.infinity,
      height: double.infinity,
      child: SelectionArea(
        child: SingleChildScrollView(
          padding: const EdgeInsets.all(14),
          child: SingleChildScrollView(
            scrollDirection: Axis.horizontal,
            child: Text(
              source,
              key: const Key('html-viewer-source-text'),
              style: TextStyle(
                color: p.fg,
                fontFamily: 'monospace',
                fontSize: 12,
                height: 1.5,
              ),
            ),
          ),
        ),
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final p = HerdrPalette.of(context);
    return Column(
      key: const Key('html-artifact-viewer'),
      children: [
        Container(
          padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 7),
          decoration: BoxDecoration(
            color: p.chrome,
            border: Border(bottom: BorderSide(color: p.hairline)),
          ),
          child: Row(
            children: [
              Container(
                key: const Key('html-viewer-mode-toggle'),
                padding: const EdgeInsets.all(2),
                decoration: BoxDecoration(
                  color: p.surface,
                  borderRadius: BorderRadius.circular(9),
                  border: Border.all(color: p.hairline),
                ),
                child: Row(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    _modeSegment(p, const Key('html-viewer-tab-render'), '렌더', _HtmlViewMode.render),
                    _modeSegment(p, const Key('html-viewer-tab-source'), '소스', _HtmlViewMode.source),
                  ],
                ),
              ),
              const Spacer(),
              _quietAction(
                p: p,
                key: const Key('html-viewer-reload-btn'),
                icon: Icons.refresh_rounded,
                tooltip: '새로고침',
                onTap: _reload,
              ),
              const SizedBox(width: 2),
              _quietAction(
                p: p,
                key: const Key('html-viewer-copy-btn'),
                icon: Icons.content_copy_rounded,
                tooltip: 'HTML 소스 복사',
                label: '복사',
                onTap: _copySource,
              ),
            ],
          ),
        ),
        Expanded(
          child: _mode == _HtmlViewMode.render ? _buildRenderPane(p) : _buildSourcePane(p),
        ),
      ],
    );
  }
}
