import 'package:flutter/material.dart';
import 'package:webview_flutter/webview_flutter.dart';
import '../app_controller.dart';
import '../browser_session_state.dart';
import '../theme.dart';
import 'remote_view_page.dart';

String resolveMobileBrowserScope(HerdrAppController c, String mode) {
  final s = c.activeSession;
  if (mode == 'global' || s == null || s.isDori) return 'global';
  final raw = s.workspace.trim().isNotEmpty ? s.workspace : s.effectiveName;
  final slug = raw.toLowerCase().replaceAll(RegExp(r'^#+\s*'), '').replaceAll(RegExp(r'[^a-z0-9_-]+'), '-').replaceAll(RegExp(r'^-+|-+$'), '');
  return 'ws:${slug.isEmpty ? 'workspace' : slug.substring(0, slug.length > 36 ? 36 : slug.length)}';
}

String formatMobileBrowserContext(Map<String, dynamic> state) {
  final scope = '${state['scope'] ?? 'global'}';
  final sess = '${state['sessionName'] ?? 'mobile-webview'}';
  final ro = state['readOnly'] == true;
  final isNative = sess == 'mobile-webview';
  final lines = <String>[
    '[Gild Browser Context · ${isNative ? '내장 브라우저' : (scope == 'global' ? '글로벌 격리 브라우저' : '워크스페이스 공용 ($scope)')}]',
    if (!isNative) '- Session: $sess (`agent-browser --session $sess snapshot -i`)',
    '- Mode: ${ro ? '보기 전용 (Read-Only)' : '제어 허용 (Read/Write)'}',
    if ('${state['url'] ?? ''}'.isNotEmpty) '- URL: ${state['url']}',
    if ('${state['title'] ?? ''}'.isNotEmpty) '- Title: ${state['title']}',
    if ('${state['cdpUrl'] ?? ''}'.isNotEmpty) '- CDP: ${state['cdpUrl']}',
    if ('${state['snapshot'] ?? ''}'.trim().isNotEmpty)
      '- Page Context:\n```\n${'${state['snapshot']}'.trim()}\n```',
  ];
  return lines.join('\n');
}

class BrowserInspectorPanel extends StatefulWidget {
  const BrowserInspectorPanel({
    super.key,
    required this.controller,
    this.forceGlobal = false,
    this.isMainPanel = false,
    this.browserInMainPanel = false,
    this.onOpenInMain,
    this.onCloseMain,
    this.onDockToSide,
  });
  final HerdrAppController controller;
  final bool forceGlobal;
  final bool isMainPanel;
  final bool browserInMainPanel;
  final VoidCallback? onOpenInMain;
  final VoidCallback? onCloseMain;
  final VoidCallback? onDockToSide;

  @override
  State<BrowserInspectorPanel> createState() => _BrowserInspectorPanelState();
}

class _BrowserInspectorPanelState extends State<BrowserInspectorPanel> {
  final TextEditingController _urlCtrl = TextEditingController();
  final TextEditingController _typeCtrl = TextEditingController();
  final FocusNode _urlFocus = FocusNode();

  static const _quickSites = <(String, String)>[
    ('Slack', kSlackWebUrl),
    ('Discord', kDiscordWebUrl),
    ('GitHub', 'https://github.com'),
    ('Google', 'https://www.google.com'),
    ('localhost:3000', 'http://localhost:3000'),
    ('localhost:5173', 'http://localhost:5173'),
  ];

  MobileBrowserSessionState get _st => widget.controller.browserSession;
  String get _scope => _st.resolveScope(forceGlobal: widget.forceGlobal);

  @override
  void initState() {
    super.initState();
    _st.addListener(_syncUrlField);
    if (_st.url.isNotEmpty) _urlCtrl.text = _st.url;
    _st.ensureLoaded(forceGlobal: widget.forceGlobal);
  }

  void _syncUrlField() {
    if (!mounted || _urlFocus.hasFocus) return;
    if (_urlCtrl.text != _st.url) _urlCtrl.text = _st.url;
  }

  @override
  void dispose() {
    _st.removeListener(_syncUrlField);
    _urlFocus.dispose();
    _urlCtrl.dispose();
    _typeCtrl.dispose();
    super.dispose();
  }

  Future<void> _openUrl(String raw, {MobileBrowserTab? targetTab}) async {
    final trimmed = raw.trim();
    if (trimmed.isEmpty) return;
    _urlFocus.unfocus();
    if (_st.engineMode == 'native') {
      final normalized = normalizeMobileBrowserUrl(trimmed);
      if (normalized.isEmpty) return;
      if (targetTab == null || targetTab == _st.focusedTab) {
        _urlCtrl.text = normalized;
      }
      await _st.openNativeUrl(normalized, targetTab: targetTab);
    } else {
      await _st.runAction({'action': 'open', 'url': trimmed}, forceGlobal: widget.forceGlobal);
    }
  }

  Future<void> _confirmClearSession() async {
    final ok = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: const Text('로그인 · 캐시 초기화'),
        content: const Text('내장 브라우저의 로그인 쿠키와 캐시 데이터를 모두 삭제할까요?'),
        actions: [
          TextButton(onPressed: () => Navigator.of(ctx).pop(false), child: const Text('취소')),
          FilledButton(onPressed: () => Navigator.of(ctx).pop(true), child: const Text('초기화')),
        ],
      ),
    );
    if (ok != true || !mounted) return;
    await _st.clearBrowserSessionData();
    if (!mounted) return;
    ScaffoldMessenger.of(context).showSnackBar(
      const SnackBar(content: Text('내장 브라우저 쿠키와 캐시를 초기화했습니다.'), duration: Duration(seconds: 2)),
    );
  }

  Future<void> _sendContext() async {
    Map<String, dynamic> ctxMap;
    if (_st.engineMode == 'native') {
      ctxMap = await _st.extractNativePageContext();
    } else {
      await _st.runAction({'action': 'snapshot'}, forceGlobal: widget.forceGlobal);
      ctxMap = {
        'scope': _scope,
        'sessionName': _st.sessionName,
        'readOnly': _st.readOnly,
        'url': _st.url,
        'title': _st.title,
        'cdpUrl': _st.cdpUrl,
        'snapshot': _st.snapshot,
      };
    }
    if (!mounted) return;
    await widget.controller.sendMessage(formatMobileBrowserContext(ctxMap));
    if (!mounted) return;
    ScaffoldMessenger.of(context).showSnackBar(
      const SnackBar(content: Text('브라우저 맥락을 대화로 전송했습니다.'), duration: Duration(seconds: 2)),
    );
  }

  @override
  Widget build(BuildContext context) => ListenableBuilder(listenable: _st, builder: (ctx, _) => _buildBody(ctx));

  Widget _buildBody(BuildContext context) {
    final p = HerdrPalette.of(context);
    final isDori = widget.forceGlobal || widget.controller.activeSession?.isDori == true;
    final isNative = _st.engineMode == 'native';
    final tab = _st.focusedTab;

    if (!widget.isMainPanel && widget.browserInMainPanel) {
      return Center(
        key: const Key('mobile-browser-in-main-banner'),
        child: Padding(
          padding: const EdgeInsets.all(20),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              Icon(Icons.public_rounded, size: 28, color: p.accent),
              const SizedBox(height: 8),
              Text('메인 패널에서 브라우저 실행 중', style: TextStyle(color: p.fg, fontSize: 13, fontWeight: FontWeight.w700)),
              const SizedBox(height: 4),
              Text(
                _st.title.isNotEmpty ? _st.title : (_st.url.isNotEmpty ? _st.url : tab.displayTitle),
                maxLines: 2,
                overflow: TextOverflow.ellipsis,
                textAlign: TextAlign.center,
                style: TextStyle(color: p.muted, fontSize: 11.5),
              ),
              const SizedBox(height: 12),
              FilledButton.icon(
                key: const Key('mb-br-return-side'),
                onPressed: widget.onDockToSide,
                icon: const Icon(Icons.view_sidebar_outlined, size: 15),
                label: const Text('사이드바로 가져오기', style: TextStyle(fontSize: 12, fontWeight: FontWeight.w600)),
              ),
            ],
          ),
        ),
      );
    }

    Widget pill(Key key, String label, bool active, VoidCallback onTap, {IconData? icon, Color? tone}) {
      final c = tone ?? p.green;
      return InkWell(
        key: key,
        onTap: onTap,
        borderRadius: BorderRadius.circular(6),
        child: Container(
          padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 4),
          decoration: BoxDecoration(
            color: active ? c.withValues(alpha: 0.16) : p.surface,
            borderRadius: BorderRadius.circular(6),
            border: Border.all(color: active ? c : p.hairline),
          ),
          child: Row(
            mainAxisSize: MainAxisSize.min,
            children: [
              if (icon != null) ...[Icon(icon, size: 12, color: active ? c : p.muted), const SizedBox(width: 4)],
              Text(label, style: TextStyle(color: active ? c : p.muted, fontSize: 11, fontWeight: FontWeight.w600)),
            ],
          ),
        ),
      );
    }

    void openInMainOrFullscreen() {
      if (widget.onOpenInMain != null) {
        widget.onOpenInMain!();
        return;
      }
      Navigator.of(context).push(
        MaterialPageRoute<void>(
          builder: (routeCtx) => Scaffold(
            backgroundColor: p.bg,
            body: SafeArea(
              child: BrowserInspectorPanel(
                controller: widget.controller,
                forceGlobal: widget.forceGlobal,
                isMainPanel: true,
                onCloseMain: () => Navigator.of(routeCtx).pop(),
              ),
            ),
          ),
        ),
      );
    }

    return Column(
      key: Key(widget.isMainPanel ? 'mobile-browser-main-panel' : 'mobile-browser-panel'),
      children: [
        if (widget.isMainPanel)
          Container(
            height: 42,
            padding: const EdgeInsets.symmetric(horizontal: 10),
            decoration: BoxDecoration(color: p.chrome, border: Border(bottom: BorderSide(color: p.hairline))),
            child: Row(
              children: [
                InkWell(
                  key: const Key('mb-br-back-chat'),
                  onTap: widget.onCloseMain,
                  borderRadius: BorderRadius.circular(6),
                  child: Container(
                    padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 4),
                    decoration: BoxDecoration(color: p.raised, borderRadius: BorderRadius.circular(6), border: Border.all(color: p.hairline)),
                    child: Row(
                      mainAxisSize: MainAxisSize.min,
                      children: [
                        Icon(Icons.chevron_left_rounded, size: 15, color: p.fg),
                        const SizedBox(width: 2),
                        Text('대화', style: TextStyle(color: p.fg, fontSize: 11.5, fontWeight: FontWeight.w600)),
                      ],
                    ),
                  ),
                ),
                const SizedBox(width: 8),
                Icon(Icons.public_rounded, size: 15, color: p.accent),
                const SizedBox(width: 6),
                Expanded(
                  child: Text(
                    _st.splitMode
                        ? '${_st.activeTab.displayTitle} · ${_st.secondaryTab.displayTitle}'
                        : (_st.title.isNotEmpty ? '브라우저 · ${_st.title}' : '내장 브라우저'),
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: TextStyle(color: p.fg, fontSize: 12.5, fontWeight: FontWeight.w600),
                  ),
                ),
                IconButton(tooltip: '닫기', visualDensity: VisualDensity.compact, iconSize: 17, onPressed: widget.onCloseMain, icon: Icon(Icons.close_rounded, color: p.muted)),
              ],
            ),
          ),
        if (isNative)
          Container(
            height: 34,
            padding: const EdgeInsets.symmetric(horizontal: 8),
            decoration: BoxDecoration(color: p.chrome.withValues(alpha: 0.7), border: Border(bottom: BorderSide(color: p.hairline))),
            child: Row(
              children: [
                Expanded(
                  child: ListView.separated(
                    scrollDirection: Axis.horizontal,
                    itemCount: _st.tabs.length,
                    separatorBuilder: (_, _) => const SizedBox(width: 4),
                    itemBuilder: (_, idx) {
                      final t = _st.tabs[idx];
                      final isPrimary = idx == _st.activeTabIndex;
                      final isSecondary = _st.splitMode && idx == _st.resolvedSecondaryIndex;
                      final active = isPrimary || isSecondary;
                      return InkWell(
                        key: Key('mb-br-tab-${t.id}'),
                        onTap: () => _st.selectTab(idx),
                        borderRadius: BorderRadius.circular(6),
                        child: Container(
                          constraints: const BoxConstraints(maxWidth: 145),
                          margin: const EdgeInsets.symmetric(vertical: 4),
                          padding: const EdgeInsets.symmetric(horizontal: 8),
                          decoration: BoxDecoration(
                            color: active ? p.surface : Colors.transparent,
                            borderRadius: BorderRadius.circular(6),
                            border: Border.all(
                              color: isPrimary
                                  ? p.accent.withValues(alpha: 0.7)
                                  : (isSecondary ? p.green.withValues(alpha: 0.6) : p.hairline),
                            ),
                          ),
                          child: Row(
                            mainAxisSize: MainAxisSize.min,
                            children: [
                              Icon(Icons.public_rounded, size: 11, color: isPrimary ? p.accent : (isSecondary ? p.green : p.dim)),
                              const SizedBox(width: 4),
                              Flexible(
                                child: Text(t.displayTitle, maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(color: active ? p.fg : p.muted, fontSize: 11, fontWeight: active ? FontWeight.w600 : FontWeight.w500)),
                              ),
                              if (_st.tabs.length > 1) ...[
                                const SizedBox(width: 4),
                                GestureDetector(
                                  key: Key('mb-br-close-${t.id}'),
                                  onTap: () => _st.closeTab(idx),
                                  child: Icon(Icons.close_rounded, size: 12, color: p.dim),
                                ),
                              ],
                            ],
                          ),
                        ),
                      );
                    },
                  ),
                ),
                IconButton(
                  key: const Key('mb-br-new-tab'),
                  tooltip: '새 탭',
                  visualDensity: VisualDensity.compact,
                  iconSize: 16,
                  onPressed: () => _st.addTab(),
                  icon: Icon(Icons.add_rounded, color: p.muted),
                ),
              ],
            ),
          ),
        Padding(
          padding: const EdgeInsets.fromLTRB(6, 6, 6, 4),
          child: Row(
            children: [
              IconButton(
                visualDensity: VisualDensity.compact,
                iconSize: 16,
                onPressed: (!isNative || tab.canGoBack) ? () => _st.goBack(forceGlobal: widget.forceGlobal) : null,
                icon: Icon(Icons.arrow_back_rounded, color: (!isNative || tab.canGoBack) ? p.fg : p.dim),
              ),
              if (isNative)
                IconButton(
                  visualDensity: VisualDensity.compact,
                  iconSize: 16,
                  onPressed: tab.canGoForward ? () => _st.goForward(forceGlobal: widget.forceGlobal) : null,
                  icon: Icon(Icons.arrow_forward_rounded, color: tab.canGoForward ? p.fg : p.dim),
                ),
              IconButton(
                visualDensity: VisualDensity.compact,
                iconSize: 16,
                onPressed: () => _st.reloadOrStop(forceGlobal: widget.forceGlobal),
                icon: Icon(Icons.refresh_rounded, color: p.muted),
              ),
              Expanded(
                child: TextField(
                  key: const Key('mb-br-url'),
                  controller: _urlCtrl,
                  focusNode: _urlFocus,
                  autocorrect: false,
                  enableSuggestions: false,
                  textCapitalization: TextCapitalization.none,
                  keyboardType: TextInputType.url,
                  textInputAction: TextInputAction.go,
                  style: TextStyle(color: p.fg, fontSize: 12.5),
                  onSubmitted: _openUrl,
                  decoration: InputDecoration(
                    hintText: 'URL 또는 검색어 입력…',
                    hintStyle: TextStyle(color: p.dim, fontSize: 11.5),
                    isDense: true,
                    contentPadding: const EdgeInsets.symmetric(horizontal: 10, vertical: 7),
                    filled: true,
                    fillColor: p.surface,
                    suffixIcon: _urlCtrl.text.isNotEmpty
                        ? IconButton(
                            visualDensity: VisualDensity.compact,
                            iconSize: 14,
                            onPressed: () {
                              _urlCtrl.clear();
                              _urlFocus.requestFocus();
                              setState(() {});
                            },
                            icon: Icon(Icons.close_rounded, color: p.dim),
                          )
                        : null,
                    border: OutlineInputBorder(borderRadius: BorderRadius.circular(8), borderSide: BorderSide(color: p.hairline)),
                  ),
                ),
              ),
              IconButton(
                key: const Key('mb-br-go'),
                visualDensity: VisualDensity.compact,
                iconSize: 16,
                onPressed: () => _openUrl(_urlCtrl.text),
                icon: Icon(Icons.arrow_forward_rounded, color: p.green),
              ),
            ],
          ),
        ),
        if (isNative && tab.loading)
          LinearProgressIndicator(
            value: tab.progress > 0 && tab.progress < 100 ? tab.progress / 100.0 : null,
            minHeight: 2,
            color: p.accent,
            backgroundColor: p.hairline,
          ),
        Padding(
          padding: const EdgeInsets.fromLTRB(10, 4, 10, 6),
          child: SingleChildScrollView(
            scrollDirection: Axis.horizontal,
            child: Row(
              children: [
                if (!widget.isMainPanel) ...[
                  pill(const Key('mb-br-open-main'), widget.onOpenInMain != null ? '메인 패널' : '전체 화면', false, openInMainOrFullscreen, icon: Icons.open_in_full_rounded, tone: p.accent),
                  const SizedBox(width: 5),
                ],
                if (isNative) ...[
                  pill(const Key('mb-br-split'), '2분할', _st.splitMode, () => _st.toggleSplitMode(), icon: Icons.view_column_rounded, tone: p.accent),
                  const SizedBox(width: 5),
                  pill(const Key('mb-br-ua'), _st.desktopUserAgent ? '데스크톱' : '모바일', _st.desktopUserAgent, () => _st.toggleUserAgent(), icon: _st.desktopUserAgent ? Icons.desktop_mac_rounded : Icons.smartphone_rounded, tone: p.green),
                  const SizedBox(width: 5),
                  pill(const Key('mb-br-ctx'), '맥락 전송', false, _sendContext, icon: Icons.send_rounded),
                  const SizedBox(width: 5),
                  pill(const Key('mb-br-clear-session'), '세션 초기화', false, _confirmClearSession, icon: Icons.cleaning_services_outlined, tone: p.yellow),
                  const SizedBox(width: 5),
                  pill(const Key('mb-br-engine'), '원격 세션', false, () => _st.setEngineMode('remote', forceGlobal: widget.forceGlobal), icon: Icons.cloud_outlined, tone: p.muted),
                ] else ...[
                  pill(const Key('mb-br-engine'), '내장 웹', false, () => _st.setEngineMode('native', forceGlobal: widget.forceGlobal), icon: Icons.bolt_rounded, tone: p.accent),
                  const SizedBox(width: 5),
                  pill(const Key('mb-br-global'), '글로벌', _st.scopeMode == 'global', () => _st.setScopeMode('global', forceGlobal: widget.forceGlobal), icon: Icons.public_rounded),
                  if (!isDori) ...[
                    const SizedBox(width: 5),
                    pill(const Key('mb-br-ws'), '공용', _st.scopeMode != 'global', () => _st.setScopeMode('workspace', forceGlobal: widget.forceGlobal), icon: Icons.folder_outlined),
                  ],
                  const SizedBox(width: 5),
                  pill(const Key('mb-br-ro'), _st.readOnly ? '보기 전용' : '제어 허용', _st.readOnly, () => _st.toggleReadOnly(forceGlobal: widget.forceGlobal), icon: _st.readOnly ? Icons.lock_outline : Icons.smart_toy_outlined, tone: _st.readOnly ? p.yellow : p.green),
                  const SizedBox(width: 5),
                  pill(const Key('mb-br-ctx'), '맥락 전송', false, _sendContext, icon: Icons.send_rounded),
                ],
              ],
            ),
          ),
        ),
        Expanded(
          child: isNative ? _buildNativeArea(context, p) : _buildRemoteViewport(context, p),
        ),
        if (!isNative) _buildRemoteControls(context, p, pill),
      ],
    );
  }

  Widget _buildNativeArea(BuildContext context, HerdrPalette p) {
    if (_st.splitMode && _st.tabs.length >= 2) {
      final primary = _st.activeTab;
      final secondary = _st.secondaryTab;
      return LayoutBuilder(
        key: const Key('mb-br-split-view'),
        builder: (ctx, constraints) {
          final horizontal = constraints.maxWidth >= 680;
          final pane0 = Expanded(child: _buildTabPane(ctx, p, primary, paneIndex: 0, showHeader: true));
          final pane1 = Expanded(child: _buildTabPane(ctx, p, secondary, paneIndex: 1, showHeader: true));
          final divider = Container(
            width: horizontal ? 1.5 : double.infinity,
            height: horizontal ? double.infinity : 1.5,
            color: p.hairline,
          );
          return horizontal
              ? Row(children: [pane0, divider, pane1])
              : Column(children: [pane0, divider, pane1]);
        },
      );
    }
    return IndexedStack(
      index: _st.activeTabIndex.clamp(0, _st.tabs.length - 1),
      children: [
        for (final t in _st.tabs)
          _buildTabPane(context, p, t, paneIndex: 0, showHeader: false),
      ],
    );
  }

  Widget _buildTabPane(
    BuildContext context,
    HerdrPalette p,
    MobileBrowserTab tab, {
    required int paneIndex,
    required bool showHeader,
  }) {
    final isFocused = _st.focusedPane == paneIndex;
    final body = _buildSingleTabContent(context, p, tab);
    if (!showHeader) return body;
    return Container(
      decoration: BoxDecoration(
        border: Border.all(
          color: isFocused ? p.accent.withValues(alpha: 0.7) : Colors.transparent,
          width: 1.5,
        ),
      ),
      child: Column(
        children: [
          GestureDetector(
            key: Key('mb-br-pane-header-$paneIndex'),
            onTap: () {
              _st.focusPane(paneIndex);
              _urlCtrl.text = tab.url;
            },
            child: Container(
              height: 26,
              padding: const EdgeInsets.symmetric(horizontal: 8),
              decoration: BoxDecoration(
                color: isFocused ? p.accent.withValues(alpha: 0.12) : p.chrome,
                border: Border(bottom: BorderSide(color: p.hairline)),
              ),
              child: Row(
                children: [
                  Container(
                    width: 6,
                    height: 6,
                    decoration: BoxDecoration(
                      color: isFocused ? p.accent : p.dim,
                      shape: BoxShape.circle,
                    ),
                  ),
                  const SizedBox(width: 6),
                  Expanded(
                    child: Text(
                      tab.displayTitle,
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: TextStyle(color: isFocused ? p.fg : p.muted, fontSize: 11, fontWeight: FontWeight.w600),
                    ),
                  ),
                  if (paneIndex == 1 && _st.tabs.length > 2)
                    PopupMenuButton<int>(
                      tooltip: '보조 탭 변경',
                      padding: EdgeInsets.zero,
                      icon: Icon(Icons.swap_horiz_rounded, size: 14, color: p.muted),
                      onSelected: _st.selectSecondaryTab,
                      itemBuilder: (_) => [
                        for (var i = 0; i < _st.tabs.length; i++)
                          if (i != _st.activeTabIndex)
                            PopupMenuItem<int>(value: i, child: Text(_st.tabs[i].displayTitle)),
                      ],
                    ),
                ],
              ),
            ),
          ),
          Expanded(child: body),
        ],
      ),
    );
  }

  Widget _buildSingleTabContent(BuildContext context, HerdrPalette p, MobileBrowserTab tab) {
    if (tab.url.isEmpty) {
      return Center(
        key: const Key('mb-br-start-page'),
        child: SingleChildScrollView(
          padding: const EdgeInsets.all(18),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              Icon(Icons.public_rounded, size: 30, color: p.accent),
              const SizedBox(height: 8),
              Text('Gild 내장 브라우저', style: TextStyle(color: p.fg, fontSize: 14, fontWeight: FontWeight.w700)),
              const SizedBox(height: 4),
              Text(
                '로그인·쿠키·캐시가 자동 유지되며, 2분할로 슬랙과 디스코드를 동시에 볼 수 있습니다.',
                textAlign: TextAlign.center,
                style: TextStyle(color: p.muted, fontSize: 11.5),
              ),
              const SizedBox(height: 12),
              FilledButton.icon(
                key: const Key('mb-br-slack-discord'),
                onPressed: () => _st.openSlackAndDiscordSplit(),
                icon: const Icon(Icons.view_column_rounded, size: 16),
                label: const Text('슬랙 + 디코 동시 열기', style: TextStyle(fontSize: 12, fontWeight: FontWeight.w600)),
              ),
              const SizedBox(height: 12),
              Wrap(
                spacing: 8,
                runSpacing: 8,
                alignment: WrapAlignment.center,
                children: [
                  for (final (label, target) in _quickSites)
                    ActionChip(
                      label: Text(label, style: TextStyle(color: p.fg, fontSize: 11.5, fontWeight: FontWeight.w600)),
                      backgroundColor: p.surface,
                      side: BorderSide(color: p.hairline),
                      onPressed: () => _openUrl(target, targetTab: tab),
                    ),
                ],
              ),
            ],
          ),
        ),
      );
    }
    if (tab.error.isNotEmpty) {
      return Center(
        child: Padding(
          padding: const EdgeInsets.all(20),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              Icon(Icons.wifi_off_rounded, size: 28, color: p.red),
              const SizedBox(height: 8),
              Text('페이지를 열지 못했습니다', style: TextStyle(color: p.fg, fontSize: 13.5, fontWeight: FontWeight.w700)),
              const SizedBox(height: 4),
              Text(tab.error, textAlign: TextAlign.center, style: TextStyle(color: p.muted, fontSize: 11.5)),
              const SizedBox(height: 12),
              FilledButton.icon(
                onPressed: () => _openUrl(tab.url, targetTab: tab),
                icon: const Icon(Icons.refresh_rounded, size: 15),
                label: const Text('다시 시도'),
              ),
            ],
          ),
        ),
      );
    }
    final ctrl = _st.ensureTabController(tab);
    if (ctrl == null) {
      return Center(
        key: Key('mb-br-native-fallback-${tab.id}'),
        child: Text(tab.url, style: TextStyle(color: p.muted, fontSize: 12)),
      );
    }
    return ClipRRect(
      borderRadius: BorderRadius.circular(widget.isMainPanel || _st.splitMode ? 0 : 8),
      child: WebViewWidget(key: ValueKey('wv-${tab.id}'), controller: ctrl),
    );
  }

  Widget _buildRemoteViewport(BuildContext context, HerdrPalette p) {
    return Container(
      width: double.infinity,
      margin: const EdgeInsets.symmetric(horizontal: 10),
      decoration: BoxDecoration(color: const Color(0xFF090A0D), borderRadius: BorderRadius.circular(8), border: Border.all(color: p.hairline)),
      child: LayoutBuilder(
        builder: (context, constraints) => GestureDetector(
          onTapUp: (d) {
            if (_st.frameBytes == null) return;
            final rect = computeRemoteContainRect(constraints.biggest, _st.imgW, _st.imgH);
            final norm = mapOffsetToRemoteNorm(d.localPosition, rect);
            if (norm != null) _st.runAction({'action': 'click', 'x': norm.dx, 'y': norm.dy}, forceGlobal: widget.forceGlobal);
          },
          child: _st.frameBytes != null
              ? Image.memory(_st.frameBytes!, fit: BoxFit.contain, gaplessPlayback: true)
              : Center(child: Text('원격 에이전트 브라우저 (${_st.sessionName})', style: TextStyle(color: p.muted, fontSize: 12))),
        ),
      ),
    );
  }

  Widget _buildRemoteControls(BuildContext context, HerdrPalette p, Widget Function(Key, String, bool, VoidCallback, {IconData? icon, Color? tone}) pill) {
    return Padding(
      padding: const EdgeInsets.fromLTRB(10, 6, 10, 8),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Row(
            children: [
              Expanded(
                child: TextField(
                  controller: _typeCtrl,
                  style: TextStyle(color: p.fg, fontSize: 11.5),
                  onSubmitted: (v) { if (v.isNotEmpty) { _typeCtrl.clear(); _st.runAction({'action': 'type', 'text': v}, forceGlobal: widget.forceGlobal); } },
                  decoration: InputDecoration(
                    hintText: '페이지 텍스트 입력…',
                    hintStyle: TextStyle(color: p.dim, fontSize: 11),
                    isDense: true,
                    contentPadding: const EdgeInsets.symmetric(horizontal: 8, vertical: 6),
                    filled: true,
                    fillColor: p.surface,
                    border: OutlineInputBorder(borderRadius: BorderRadius.circular(6), borderSide: BorderSide(color: p.hairline)),
                  ),
                ),
              ),
              const SizedBox(width: 4),
              pill(const Key('mb-br-scroll-dn'), '↓', false, () => _st.runAction({'action': 'scroll', 'dy': 360}, forceGlobal: widget.forceGlobal)),
              const SizedBox(width: 4),
              pill(const Key('mb-br-snap'), _st.snapOpen ? 'ARIA 접기' : 'ARIA', _st.snapOpen, () => _st.toggleSnapshot(forceGlobal: widget.forceGlobal)),
            ],
          ),
          if (_st.error.isNotEmpty)
            Padding(padding: const EdgeInsets.only(top: 4), child: Text(_st.error, style: TextStyle(color: p.red, fontSize: 10.5))),
          if (_st.snapOpen && _st.snapshot.isNotEmpty)
            Container(
              margin: const EdgeInsets.only(top: 6),
              padding: const EdgeInsets.all(8),
              constraints: const BoxConstraints(maxHeight: 110),
              decoration: BoxDecoration(color: p.surface, borderRadius: BorderRadius.circular(6), border: Border.all(color: p.hairline)),
              child: SingleChildScrollView(child: Text(_st.snapshot, style: TextStyle(color: p.muted, fontSize: 10, fontFamily: 'monospace'))),
            ),
        ],
      ),
    );
  }
}
