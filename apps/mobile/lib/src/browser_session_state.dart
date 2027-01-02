import 'dart:convert';
import 'dart:ui';
import 'package:flutter/foundation.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:webview_flutter/webview_flutter.dart';
import 'app_controller.dart';
import 'desktop_platform.dart';

const String _kBrowserSessionKey = 'gild_mobile_browser_session_v2';
const String kDesktopBrowserUserAgent =
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 '
    '(KHTML, like Gecko) Version/18.2 Safari/605.1.15';
const String kSlackWebUrl = 'https://app.slack.com/client';
const String kDiscordWebUrl = 'https://discord.com/app';

const Set<String> _kAllowedSchemes = {'', 'http', 'https', 'about', 'data', 'blob'};

String normalizeMobileBrowserUrl(String raw) {
  final s = raw.trim();
  if (s.isEmpty) return '';
  if (RegExp(r'^https?://', caseSensitive: false).hasMatch(s)) return s;
  if (RegExp(r'^(?:localhost|127\.0\.0\.1|(?:\d{1,3}\.){3}\d{1,3})(?::\d+)?(?:/.*)?$', caseSensitive: false).hasMatch(s) ||
      RegExp(r'^[a-zA-Z0-9-]+:\d+(?:/.*)?$').hasMatch(s)) {
    return 'http://$s';
  }
  if (!RegExp(r'\s').hasMatch(s) && s.contains('.')) {
    return 'https://$s';
  }
  return 'https://www.google.com/search?q=${Uri.encodeQueryComponent(s)}';
}

class MobileBrowserTab {
  MobileBrowserTab({required this.id, this.url = '', this.title = ''});

  final String id;
  String url;
  String title;
  int progress = 0;
  bool loading = false;
  bool canGoBack = false;
  bool canGoForward = false;
  String error = '';
  WebViewController? webController;
  String _loadedUrl = '';
  bool _desktopUa = true;

  String get displayTitle {
    if (title.trim().isNotEmpty) return title.trim();
    if (url.trim().isNotEmpty) {
      final u = Uri.tryParse(url);
      if (u != null && u.host.isNotEmpty) return u.host;
      return url.trim();
    }
    return '새 탭';
  }

  WebViewController? ensureController({
    required VoidCallback onUpdate,
    required bool desktopUserAgent,
    VoidCallback? onUrlCommitted,
  }) {
    final existing = webController;
    if (existing != null) {
      if (_desktopUa != desktopUserAgent) {
        _desktopUa = desktopUserAgent;
        existing.setUserAgent(desktopUserAgent ? kDesktopBrowserUserAgent : null);
      }
      if (url.isNotEmpty && _loadedUrl != url) {
        _loadedUrl = url;
        existing.loadRequest(Uri.parse(url));
      }
      return existing;
    }
    if (!isEmbeddedWebViewSupported || WebViewPlatform.instance == null) return null;
    _desktopUa = desktopUserAgent;
    final ctrl = WebViewController()
      ..setJavaScriptMode(JavaScriptMode.unrestricted)
      ..setBackgroundColor(const Color(0xFF0D1017))
      ..enableZoom(true)
      ..setUserAgent(desktopUserAgent ? kDesktopBrowserUserAgent : null);
    ctrl.setNavigationDelegate(
      NavigationDelegate(
        onNavigationRequest: (request) {
          final uri = Uri.tryParse(request.url);
          final scheme = (uri?.scheme ?? '').toLowerCase();
          if (!_kAllowedSchemes.contains(scheme)) {
            return NavigationDecision.prevent;
          }
          return NavigationDecision.navigate;
        },
        onProgress: (p) {
          progress = p.clamp(0, 100);
          loading = progress < 100;
          onUpdate();
        },
        onPageStarted: (nextUrl) {
          if (nextUrl.isNotEmpty) {
            url = nextUrl;
            _loadedUrl = nextUrl;
          }
          loading = true;
          error = '';
          onUpdate();
          onUrlCommitted?.call();
        },
        onUrlChange: (change) {
          final nextUrl = change.url ?? '';
          if (nextUrl.isNotEmpty && nextUrl != url) {
            url = nextUrl;
            _loadedUrl = nextUrl;
            onUpdate();
            onUrlCommitted?.call();
          }
        },
        onPageFinished: (finishedUrl) async {
          if (finishedUrl.isNotEmpty) {
            url = finishedUrl;
            _loadedUrl = finishedUrl;
          }
          loading = false;
          progress = 100;
          try {
            final t = await ctrl.getTitle();
            if (t != null && t.trim().isNotEmpty) title = t.trim();
            canGoBack = await ctrl.canGoBack();
            canGoForward = await ctrl.canGoForward();
          } catch (_) {}
          onUpdate();
          onUrlCommitted?.call();
        },
        onWebResourceError: (err) {
          if (err.isForMainFrame == false) return;
          if (err.errorCode == -999 || err.errorCode == 102) return;
          loading = false;
          error = err.description.isNotEmpty ? err.description : '페이지를 불러오지 못했습니다.';
          onUpdate();
        },
      ),
    );
    webController = ctrl;
    if (url.isNotEmpty && _loadedUrl != url) {
      _loadedUrl = url;
      ctrl.loadRequest(Uri.parse(url));
    }
    return ctrl;
  }

  Future<void> load(
    String nextUrl, {
    required VoidCallback onUpdate,
    required bool desktopUserAgent,
    VoidCallback? onUrlCommitted,
  }) async {
    url = nextUrl;
    error = '';
    loading = true;
    progress = 15;
    onUpdate();
    final ctrl = ensureController(
      onUpdate: onUpdate,
      desktopUserAgent: desktopUserAgent,
      onUrlCommitted: onUrlCommitted,
    );
    if (ctrl != null) {
      try {
        _loadedUrl = nextUrl;
        await ctrl.loadRequest(Uri.parse(nextUrl));
      } catch (e) {
        loading = false;
        error = '$e';
        onUpdate();
      }
    } else {
      _loadedUrl = nextUrl;
      loading = false;
      progress = 100;
      onUpdate();
    }
  }
}

/// Unified browser session state owned by [HerdrAppController] so Right Sidebar,
/// iPad Center Main Panel, and Phone Fullscreen share the exact same live tabs,
/// persistent login/cookies/cache, and 2-pane Split View (e.g. Slack + Discord).
class MobileBrowserSessionState extends ChangeNotifier {
  MobileBrowserSessionState(this.app);

  final HerdrAppController app;

  String engineMode = 'native';
  String scopeMode = 'workspace';
  String remoteUrl = '';
  String remoteTitle = '';
  String cdpUrl = '';
  String sessionName = 'gild-global';
  String snapshot = '';
  String error = '';
  bool readOnly = false;
  bool busy = false;
  bool snapOpen = false;
  bool initialized = false;
  bool splitMode = false;
  bool desktopUserAgent = true;
  int imgW = 1280;
  int imgH = 800;
  Uint8List? frameBytes;
  final List<MobileBrowserTab> tabs = [MobileBrowserTab(id: 'tab-1')];
  int activeTabIndex = 0;
  int secondaryTabIndex = 1;
  int focusedPane = 0;
  int _tabSeq = 1;
  bool _disposed = false;

  MobileBrowserTab get activeTab => tabs[activeTabIndex.clamp(0, tabs.length - 1)];

  int get resolvedSecondaryIndex {
    if (tabs.length < 2) return 0;
    final idx = secondaryTabIndex.clamp(0, tabs.length - 1);
    if (idx == activeTabIndex) return activeTabIndex == 0 ? 1 : 0;
    return idx;
  }

  MobileBrowserTab get secondaryTab => tabs[resolvedSecondaryIndex];

  MobileBrowserTab get focusedTab =>
      (splitMode && focusedPane == 1 && tabs.length >= 2) ? secondaryTab : activeTab;

  String get url => engineMode == 'native' ? focusedTab.url : remoteUrl;
  set url(String v) {
    if (engineMode == 'native') {
      focusedTab.url = v;
    } else {
      remoteUrl = v;
    }
  }

  String get title => engineMode == 'native' ? focusedTab.title : remoteTitle;
  set title(String v) {
    if (engineMode == 'native') {
      focusedTab.title = v;
    } else {
      remoteTitle = v;
    }
  }

  void _emit() {
    if (!_disposed) notifyListeners();
  }

  WebViewController? ensureTabController(MobileBrowserTab tab) => tab.ensureController(
        onUpdate: _emit,
        desktopUserAgent: desktopUserAgent,
        onUrlCommitted: _persistSession,
      );

  String resolveScope({bool forceGlobal = false}) {
    final s = app.activeSession;
    if (forceGlobal || scopeMode == 'global' || s == null || s.isDori) return 'global';
    final raw = s.workspace.trim().isNotEmpty ? s.workspace : s.effectiveName;
    final slug = raw
        .toLowerCase()
        .replaceAll(RegExp(r'^#+\s*'), '')
        .replaceAll(RegExp(r'[^a-z0-9_-]+'), '-')
        .replaceAll(RegExp(r'^-+|-+$'), '');
    return 'ws:${slug.isEmpty ? 'workspace' : slug.substring(0, slug.length > 36 ? 36 : slug.length)}';
  }

  Future<void> ensureLoaded({bool forceGlobal = false}) async {
    if (forceGlobal || app.activeSession?.isDori == true) {
      scopeMode = 'global';
    }
    if (initialized) return;
    initialized = true;
    await _restoreSession();
    if (engineMode == 'remote') {
      await loadState(forceGlobal: forceGlobal);
    }
  }

  Future<void> _restoreSession() async {
    if (tabs.length != 1 || tabs.first.url.trim().isNotEmpty) return;
    try {
      final prefs = await SharedPreferences.getInstance();
      final raw = prefs.getString(_kBrowserSessionKey) ?? '';
      if (raw.isEmpty) return;
      final parsed = jsonDecode(raw);
      if (parsed is! Map) return;
      final savedTabs = (parsed['tabs'] as List? ?? const [])
          .whereType<Map>()
          .map((m) => MobileBrowserTab(
                id: '${m['id'] ?? 'tab-${++_tabSeq}'}',
                url: '${m['url'] ?? ''}',
                title: '${m['title'] ?? ''}',
              ))
          .toList();
      if (savedTabs.isNotEmpty) {
        tabs
          ..clear()
          ..addAll(savedTabs);
        _tabSeq = tabs.length + 1;
        activeTabIndex = (parsed['activeTabIndex'] as int? ?? 0).clamp(0, tabs.length - 1);
        secondaryTabIndex = (parsed['secondaryTabIndex'] as int? ?? (tabs.length > 1 ? 1 : 0))
            .clamp(0, tabs.length - 1);
        splitMode = parsed['splitMode'] == true && tabs.length >= 2;
      }
      if (parsed['desktopUserAgent'] is bool) {
        desktopUserAgent = parsed['desktopUserAgent'] as bool;
      }
      _emit();
    } catch (_) {}
  }

  Future<void> _persistSession() async {
    try {
      final prefs = await SharedPreferences.getInstance();
      final payload = {
        'tabs': [
          for (final t in tabs) {'id': t.id, 'url': t.url, 'title': t.title},
        ],
        'activeTabIndex': activeTabIndex,
        'secondaryTabIndex': secondaryTabIndex,
        'splitMode': splitMode,
        'desktopUserAgent': desktopUserAgent,
      };
      await prefs.setString(_kBrowserSessionKey, jsonEncode(payload));
    } catch (_) {}
  }

  void setEngineMode(String next, {bool forceGlobal = false}) {
    final mode = next == 'remote' ? 'remote' : 'native';
    if (engineMode == mode) return;
    engineMode = mode;
    error = '';
    _emit();
    if (mode == 'remote' && frameBytes == null) {
      loadState(forceGlobal: forceGlobal);
    }
  }

  void setScopeMode(String nextMode, {bool forceGlobal = false}) {
    if (scopeMode == nextMode) return;
    scopeMode = nextMode;
    frameBytes = null;
    _emit();
    if (engineMode == 'remote') loadState(forceGlobal: forceGlobal);
  }

  void focusPane(int pane) {
    final next = (pane == 1 && splitMode && tabs.length >= 2) ? 1 : 0;
    if (focusedPane == next) return;
    focusedPane = next;
    _emit();
  }

  void toggleSplitMode() {
    if (!splitMode) {
      if (tabs.length < 2) {
        _tabSeq += 1;
        tabs.add(MobileBrowserTab(id: 'tab-$_tabSeq'));
      }
      secondaryTabIndex = activeTabIndex == 0 ? 1 : 0;
      splitMode = true;
      focusedPane = 0;
    } else {
      splitMode = false;
      focusedPane = 0;
    }
    _persistSession();
    _emit();
  }

  void selectSecondaryTab(int index) {
    if (index < 0 || index >= tabs.length) return;
    if (index == activeTabIndex && tabs.length >= 2) {
      final prevSecondary = resolvedSecondaryIndex;
      activeTabIndex = prevSecondary;
      secondaryTabIndex = index;
    } else {
      secondaryTabIndex = index;
    }
    focusedPane = 1;
    _persistSession();
    _emit();
  }

  void addTab({String initialUrl = ''}) {
    _tabSeq += 1;
    tabs.add(MobileBrowserTab(id: 'tab-$_tabSeq'));
    if (splitMode && focusedPane == 1) {
      secondaryTabIndex = tabs.length - 1;
    } else {
      activeTabIndex = tabs.length - 1;
      focusedPane = 0;
    }
    _persistSession();
    _emit();
    if (initialUrl.trim().isNotEmpty) openNativeUrl(initialUrl);
  }

  void selectTab(int index) {
    if (index < 0 || index >= tabs.length) return;
    if (splitMode) {
      if (focusedPane == 1) {
        selectSecondaryTab(index);
        return;
      }
      if (index == resolvedSecondaryIndex) {
        secondaryTabIndex = activeTabIndex;
      }
      activeTabIndex = index;
      focusedPane = 0;
    } else {
      if (index == activeTabIndex) return;
      activeTabIndex = index;
    }
    _persistSession();
    _emit();
  }

  void closeTab(int index) {
    if (index < 0 || index >= tabs.length) return;
    if (tabs.length == 1) {
      tabs[0] = MobileBrowserTab(id: 'tab-${++_tabSeq}');
      activeTabIndex = 0;
      secondaryTabIndex = 0;
      splitMode = false;
      focusedPane = 0;
      _persistSession();
      _emit();
      return;
    }
    tabs.removeAt(index);
    if (activeTabIndex >= tabs.length) activeTabIndex = tabs.length - 1;
    if (secondaryTabIndex >= tabs.length) secondaryTabIndex = tabs.length - 1;
    if (tabs.length < 2) {
      splitMode = false;
      focusedPane = 0;
    } else if (secondaryTabIndex == activeTabIndex) {
      secondaryTabIndex = activeTabIndex == 0 ? 1 : 0;
    }
    _persistSession();
    _emit();
  }

  Future<void> toggleUserAgent() async {
    desktopUserAgent = !desktopUserAgent;
    await _persistSession();
    _emit();
    for (final t in tabs) {
      final ctrl = t.webController;
      if (ctrl != null) {
        await ctrl.setUserAgent(desktopUserAgent ? kDesktopBrowserUserAgent : null);
        if (t.url.isNotEmpty) {
          try {
            await ctrl.reload();
          } catch (_) {}
        }
      }
    }
  }

  Future<void> openSlackAndDiscordSplit() async {
    engineMode = 'native';
    error = '';
    while (tabs.length < 2) {
      _tabSeq += 1;
      tabs.add(MobileBrowserTab(id: 'tab-$_tabSeq'));
    }
    tabs[0].title = 'Slack';
    tabs[1].title = 'Discord';
    activeTabIndex = 0;
    secondaryTabIndex = 1;
    splitMode = true;
    focusedPane = 0;
    _emit();
    await Future.wait([
      tabs[0].load(
        kSlackWebUrl,
        onUpdate: _emit,
        desktopUserAgent: desktopUserAgent,
        onUrlCommitted: _persistSession,
      ),
      tabs[1].load(
        kDiscordWebUrl,
        onUpdate: _emit,
        desktopUserAgent: desktopUserAgent,
        onUrlCommitted: _persistSession,
      ),
    ]);
    await _persistSession();
  }

  Future<void> openNativeUrl(String raw, {MobileBrowserTab? targetTab}) async {
    final normalized = normalizeMobileBrowserUrl(raw);
    if (normalized.isEmpty) return;
    final tab = targetTab ?? focusedTab;
    await tab.load(
      normalized,
      onUpdate: _emit,
      desktopUserAgent: desktopUserAgent,
      onUrlCommitted: _persistSession,
    );
    await _persistSession();
  }

  Future<void> clearBrowserSessionData() async {
    if (WebViewPlatform.instance != null) {
      try {
        await WebViewCookieManager().clearCookies();
      } catch (_) {}
    }
    for (final t in tabs) {
      final ctrl = t.webController;
      if (ctrl != null) {
        try {
          await ctrl.clearCache();
          await ctrl.clearLocalStorage();
        } catch (_) {}
      }
    }
    error = '';
    _emit();
  }

  Future<void> goBack({bool forceGlobal = false}) async {
    if (engineMode == 'remote') return runAction({'action': 'back'}, forceGlobal: forceGlobal);
    final tab = focusedTab;
    final ctrl = tab.webController;
    if (ctrl != null && await ctrl.canGoBack()) {
      await ctrl.goBack();
      tab.canGoBack = await ctrl.canGoBack();
      tab.canGoForward = await ctrl.canGoForward();
      _emit();
    }
  }

  Future<void> goForward({bool forceGlobal = false}) async {
    if (engineMode == 'remote') return runAction({'action': 'forward'}, forceGlobal: forceGlobal);
    final tab = focusedTab;
    final ctrl = tab.webController;
    if (ctrl != null && await ctrl.canGoForward()) {
      await ctrl.goForward();
      tab.canGoBack = await ctrl.canGoBack();
      tab.canGoForward = await ctrl.canGoForward();
      _emit();
    }
  }

  Future<void> reloadOrStop({bool forceGlobal = false}) async {
    if (engineMode == 'remote') return runAction({'action': 'reload'}, forceGlobal: forceGlobal);
    final tab = focusedTab;
    if (tab.url.isEmpty) return;
    final ctrl = ensureTabController(tab);
    if (ctrl == null) return;
    tab.error = '';
    tab.loading = true;
    _emit();
    try {
      await ctrl.reload();
    } catch (e) {
      tab.loading = false;
      tab.error = '$e';
      _emit();
    }
  }

  Future<void> toggleReadOnly({bool forceGlobal = false}) async {
    if (engineMode == 'remote') {
      return runAction({'action': 'set-readonly', 'readOnly': !readOnly}, forceGlobal: forceGlobal);
    }
    readOnly = !readOnly;
    _emit();
  }

  void toggleSnapshot({bool forceGlobal = false}) {
    snapOpen = !snapOpen;
    _emit();
    if (snapOpen && engineMode == 'remote') runAction({'action': 'snapshot'}, forceGlobal: forceGlobal);
  }

  Future<Map<String, dynamic>> extractNativePageContext() async {
    final tab = focusedTab;
    final base = <String, dynamic>{
      'scope': resolveScope(),
      'sessionName': 'mobile-webview',
      'readOnly': readOnly,
      'url': tab.url,
      'title': tab.title,
      'snapshot': '',
    };
    final ctrl = tab.webController;
    if (ctrl == null || tab.url.isEmpty) return base;
    const js = r'''(() => {
      try {
        const sel = String(window.getSelection ? window.getSelection() : '').trim().slice(0, 500);
        const text = String(document.body?.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 1400);
        const els = Array.from(document.querySelectorAll('h1,h2,button,a[href],input,textarea,[role="button"]'))
          .slice(0, 24)
          .map((el) => `${el.tagName.toLowerCase()}: ${(el.innerText || el.getAttribute('aria-label') || el.getAttribute('placeholder') || el.getAttribute('href') || '').trim().slice(0, 60)}`)
          .filter((s) => s.length > 4);
        return JSON.stringify({ title: document.title || '', url: location.href || '', selection: sel, excerpt: text, interactive: els });
      } catch (e) { return JSON.stringify({ error: String(e) }); }
    })()''';
    try {
      final raw = await ctrl.runJavaScriptReturningResult(js);
      var str = '$raw'.trim();
      if (str.startsWith('"') && str.endsWith('"')) {
        str = jsonDecode(str) as String;
      }
      final parsed = jsonDecode(str);
      if (parsed is Map) {
        final parts = <String>[];
        if ('${parsed['selection'] ?? ''}'.trim().isNotEmpty) {
          parts.add('Selection: ${parsed['selection']}');
        }
        if ('${parsed['excerpt'] ?? ''}'.trim().isNotEmpty) {
          parts.add('Text: ${parsed['excerpt']}');
        }
        if (parsed['interactive'] is List && (parsed['interactive'] as List).isNotEmpty) {
          parts.add('Elements:\n${(parsed['interactive'] as List).join('\n')}');
        }
        return {
          ...base,
          'url': '${parsed['url'] ?? tab.url}',
          'title': '${parsed['title'] ?? tab.title}',
          'snapshot': parts.join('\n'),
        };
      }
    } catch (_) {}
    return base;
  }

  Future<void> loadState({bool forceGlobal = false}) async {
    if (busy) return;
    busy = true;
    error = '';
    _emit();
    try {
      final res = await app.fetchBrowserState(resolveScope(forceGlobal: forceGlobal));
      if (_disposed) return;
      _applyResponse(res);
    } catch (e) {
      if (!_disposed) error = '$e';
    } finally {
      busy = false;
      _emit();
    }
  }

  Future<void> runAction(Map<String, dynamic> payload, {bool forceGlobal = false}) async {
    if (busy) return;
    busy = true;
    error = '';
    _emit();
    try {
      final res = await app.sendBrowserAction({
        'scope': resolveScope(forceGlobal: forceGlobal),
        'actor': 'human',
        ...payload,
      });
      if (_disposed) return;
      _applyResponse(res);
    } catch (e) {
      if (!_disposed) error = '$e';
    } finally {
      busy = false;
      _emit();
    }
  }

  void _applyResponse(Map<String, dynamic> res) {
    final b64 = '${res['frameBase64'] ?? ''}';
    Uint8List? bytes;
    if (b64.isNotEmpty) {
      try {
        bytes = base64Decode(b64);
      } catch (_) {}
    }
    if ('${res['sessionName'] ?? ''}'.isNotEmpty) sessionName = '${res['sessionName']}';
    if ('${res['url'] ?? ''}'.isNotEmpty) remoteUrl = '${res['url']}';
    if ('${res['title'] ?? ''}'.isNotEmpty) remoteTitle = '${res['title']}';
    if ('${res['cdpUrl'] ?? ''}'.isNotEmpty) cdpUrl = '${res['cdpUrl']}';
    if (res['readOnly'] is bool) readOnly = res['readOnly'] == true;
    if (res['snapshot'] != null) snapshot = '${res['snapshot']}';
    if (res['width'] is num) imgW = (res['width'] as num).toInt();
    if (res['height'] is num) imgH = (res['height'] as num).toInt();
    if (bytes != null) frameBytes = bytes;
  }

  @override
  void dispose() {
    _disposed = true;
    super.dispose();
  }
}
