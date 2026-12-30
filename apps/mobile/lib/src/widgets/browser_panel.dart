import 'package:flutter/material.dart';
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
  final sess = '${state['sessionName'] ?? 'gild-global'}';
  final ro = state['readOnly'] == true;
  final lines = <String>[
    '[Gild Browser Context · ${scope == 'global' ? '글로벌 격리 브라우저' : '워크스페이스 공용 ($scope)'}]',
    '- Session: $sess (`agent-browser --session $sess snapshot -i`)',
    '- Mode: ${ro ? '보기 전용 (Read-Only)' : '제어 허용 (Read/Write)'}',
    if ('${state['url'] ?? ''}'.isNotEmpty) '- URL: ${state['url']}',
    if ('${state['title'] ?? ''}'.isNotEmpty) '- Title: ${state['title']}',
    if ('${state['cdpUrl'] ?? ''}'.isNotEmpty) '- CDP: ${state['cdpUrl']}',
    if ('${state['snapshot'] ?? ''}'.trim().isNotEmpty)
      '- Interactive ARIA Snapshot:\n```\n${'${state['snapshot']}'.trim()}\n```',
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
    if (!mounted) return;
    if (_st.url.isNotEmpty && _urlCtrl.text != _st.url) {
      _urlCtrl.text = _st.url;
    }
  }

  @override
  void dispose() {
    _st.removeListener(_syncUrlField);
    _urlCtrl.dispose();
    _typeCtrl.dispose();
    super.dispose();
  }

  Future<void> _runAction(Map<String, dynamic> payload) =>
      _st.runAction(payload, forceGlobal: widget.forceGlobal);

  Future<void> _sendContext() async {
    await _runAction({'action': 'snapshot'});
    if (!mounted) return;
    final ctxText = formatMobileBrowserContext({
      'scope': _scope,
      'sessionName': _st.sessionName,
      'readOnly': _st.readOnly,
      'url': _st.url,
      'title': _st.title,
      'cdpUrl': _st.cdpUrl,
      'snapshot': _st.snapshot,
    });
    await widget.controller.sendMessage(ctxText);
    if (!mounted) return;
    ScaffoldMessenger.of(context).showSnackBar(const SnackBar(content: Text('브라우저 맥락을 대화로 전송했습니다.'), duration: Duration(seconds: 2)));
  }

  @override
  Widget build(BuildContext context) {
    return ListenableBuilder(
      listenable: _st,
      builder: (context, _) => _buildBody(context),
    );
  }

  Widget _buildBody(BuildContext context) {
    final p = HerdrPalette.of(context);
    final isDori = widget.forceGlobal || widget.controller.activeSession?.isDori == true;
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
                _st.title.isNotEmpty ? _st.title : (_st.url.isNotEmpty ? _st.url : _st.sessionName),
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
            decoration: BoxDecoration(
              color: p.chrome,
              border: Border(bottom: BorderSide(color: p.hairline)),
            ),
            child: Row(
              children: [
                InkWell(
                  key: const Key('mb-br-back-chat'),
                  onTap: widget.onCloseMain,
                  borderRadius: BorderRadius.circular(6),
                  child: Container(
                    padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 4),
                    decoration: BoxDecoration(
                      color: p.raised,
                      borderRadius: BorderRadius.circular(6),
                      border: Border.all(color: p.hairline),
                    ),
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
                    _st.title.isNotEmpty ? '격리 브라우저 · ${_st.title}' : '격리 브라우저 (${_st.sessionName})',
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: TextStyle(color: p.fg, fontSize: 12.5, fontWeight: FontWeight.w600),
                  ),
                ),
                IconButton(
                  tooltip: '닫기',
                  visualDensity: VisualDensity.compact,
                  iconSize: 17,
                  onPressed: widget.onCloseMain,
                  icon: Icon(Icons.close_rounded, color: p.muted),
                ),
              ],
            ),
          ),
        Padding(
          padding: const EdgeInsets.fromLTRB(10, 8, 10, 6),
          child: SingleChildScrollView(
            scrollDirection: Axis.horizontal,
            child: Row(
              children: [
                if (!widget.isMainPanel) ...[
                  pill(
                    const Key('mb-br-open-main'),
                    widget.onOpenInMain != null ? '메인 패널' : '전체 화면',
                    false,
                    openInMainOrFullscreen,
                    icon: Icons.open_in_full_rounded,
                    tone: p.accent,
                  ),
                  const SizedBox(width: 5),
                ],
                pill(const Key('mb-br-global'), '글로벌', _st.scopeMode == 'global', () {
                  _st.setScopeMode('global', forceGlobal: widget.forceGlobal);
                }, icon: Icons.public_rounded),
                if (!isDori) ...[
                  const SizedBox(width: 5),
                  pill(const Key('mb-br-ws'), '공용', _st.scopeMode != 'global', () {
                    _st.setScopeMode('workspace', forceGlobal: widget.forceGlobal);
                  }, icon: Icons.folder_outlined),
                ],
                const SizedBox(width: 6),
                pill(const Key('mb-br-ro'), _st.readOnly ? '보기 전용' : '제어 허용', _st.readOnly, () {
                  _runAction({'action': 'set-readonly', 'readOnly': !_st.readOnly});
                }, icon: _st.readOnly ? Icons.lock_outline : Icons.smart_toy_outlined, tone: _st.readOnly ? p.yellow : p.green),
                const SizedBox(width: 5),
                pill(const Key('mb-br-bm'), '북마크', _st.bmOpen, () => _st.toggleBookmarks(), icon: Icons.star_outline_rounded),
                const SizedBox(width: 5),
                pill(const Key('mb-br-ctx'), '맥락 전송', false, _sendContext, icon: Icons.send_rounded),
              ],
            ),
          ),
        ),
        Padding(
          padding: const EdgeInsets.fromLTRB(10, 0, 10, 6),
          child: Row(
            children: [
              IconButton(visualDensity: VisualDensity.compact, iconSize: 16, onPressed: () => _runAction({'action': 'back'}), icon: Icon(Icons.arrow_back_rounded, color: p.muted)),
              IconButton(visualDensity: VisualDensity.compact, iconSize: 16, onPressed: () => _runAction({'action': 'reload'}), icon: Icon(Icons.refresh_rounded, color: p.muted)),
              Expanded(
                child: TextField(
                  key: const Key('mb-br-url'),
                  controller: _urlCtrl,
                  style: TextStyle(color: p.fg, fontSize: 12),
                  onSubmitted: (v) => _runAction({'action': 'open', 'url': v}),
                  decoration: InputDecoration(
                    hintText: 'https://...',
                    hintStyle: TextStyle(color: p.dim, fontSize: 11.5),
                    isDense: true,
                    contentPadding: const EdgeInsets.symmetric(horizontal: 8, vertical: 7),
                    filled: true,
                    fillColor: p.surface,
                    border: OutlineInputBorder(borderRadius: BorderRadius.circular(6), borderSide: BorderSide(color: p.hairline)),
                  ),
                ),
              ),
              IconButton(key: const Key('mb-br-go'), visualDensity: VisualDensity.compact, iconSize: 16, onPressed: () => _runAction({'action': 'open', 'url': _urlCtrl.text}), icon: Icon(Icons.arrow_forward_rounded, color: p.green)),
            ],
          ),
        ),
        if (_st.bmOpen)
          Container(
            constraints: const BoxConstraints(maxHeight: 150),
            margin: const EdgeInsets.fromLTRB(10, 0, 10, 6),
            decoration: BoxDecoration(color: p.surface, borderRadius: BorderRadius.circular(8), border: Border.all(color: p.hairline)),
            child: ListView(
              shrinkWrap: true,
              children: [
                if (_st.bookmarks.isEmpty)
                  Padding(padding: const EdgeInsets.all(10), child: Text('저장된 북마크 없음 (외부 동기화 없음 · 완전 격리)', style: TextStyle(color: p.dim, fontSize: 11)))
                else
                  for (final b in _st.bookmarks.take(30))
                    ListTile(
                      dense: true,
                      visualDensity: VisualDensity.compact,
                      title: Text('${b['title'] ?? b['url']}', maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(color: p.fg, fontSize: 11.5)),
                      subtitle: Text('${b['url'] ?? ''}', maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(color: p.dim, fontSize: 10)),
                      onTap: () { _st.bmOpen = false; _runAction({'action': 'open', 'url': '${b['url'] ?? ''}'}); },
                    ),
              ],
            ),
          ),
        Expanded(
          child: Container(
            width: double.infinity,
            margin: const EdgeInsets.symmetric(horizontal: 10),
            decoration: BoxDecoration(color: const Color(0xFF090A0D), borderRadius: BorderRadius.circular(8), border: Border.all(color: p.hairline)),
            child: LayoutBuilder(
              builder: (context, constraints) {
                return GestureDetector(
                  onTapUp: (d) {
                    if (_st.frameBytes == null) return;
                    final rect = computeRemoteContainRect(constraints.biggest, _st.imgW, _st.imgH);
                    final norm = mapOffsetToRemoteNorm(d.localPosition, rect);
                    if (norm != null) _runAction({'action': 'click', 'x': norm.dx, 'y': norm.dy});
                  },
                  child: _st.frameBytes != null
                      ? Image.memory(_st.frameBytes!, fit: BoxFit.contain, gaplessPlayback: true)
                      : Center(
                          child: Padding(
                            padding: const EdgeInsets.all(16),
                            child: Column(
                              mainAxisSize: MainAxisSize.min,
                              children: [
                                Icon(Icons.public_rounded, size: 28, color: p.dim),
                                const SizedBox(height: 6),
                                Text('격리 브라우저 (${_st.sessionName})', style: TextStyle(color: p.muted, fontSize: 12, fontWeight: FontWeight.w600)),
                                const SizedBox(height: 4),
                                Text('URL을 입력하거나 저장한 북마크를 선택하세요.\n외부 브라우저와 아무것도 동기화하지 않는 완전 격리 프로필입니다.', textAlign: TextAlign.center, style: TextStyle(color: p.dim, fontSize: 10.5)),
                              ],
                            ),
                          ),
                        ),
                );
              },
            ),
          ),
        ),
        Padding(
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
                      onSubmitted: (v) { if (v.isNotEmpty) { _typeCtrl.clear(); _runAction({'action': 'type', 'text': v}); } },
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
                  pill(const Key('mb-br-scroll-dn'), '↓', false, () => _runAction({'action': 'scroll', 'dy': 360})),
                  const SizedBox(width: 4),
                  pill(const Key('mb-br-snap'), _st.snapOpen ? 'ARIA 접기' : 'ARIA', _st.snapOpen, () {
                    _st.toggleSnapshot(forceGlobal: widget.forceGlobal);
                  }),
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
        ),
      ],
    );
  }
}
