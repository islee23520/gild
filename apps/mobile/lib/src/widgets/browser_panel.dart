import 'dart:convert';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import '../app_controller.dart';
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
  const BrowserInspectorPanel({super.key, required this.controller, this.forceGlobal = false});
  final HerdrAppController controller;
  final bool forceGlobal;

  @override
  State<BrowserInspectorPanel> createState() => _BrowserInspectorPanelState();
}

class _BrowserInspectorPanelState extends State<BrowserInspectorPanel> {
  final TextEditingController _urlCtrl = TextEditingController();
  final TextEditingController _typeCtrl = TextEditingController();
  String _scopeMode = 'workspace';
  String _url = '';
  String _title = '';
  String _cdpUrl = '';
  String _sessionName = 'gild-global';
  String _snapshot = '';
  String _error = '';
  bool _readOnly = false;
  bool _busy = false;
  bool _bmOpen = false;
  bool _snapOpen = false;
  int _imgW = 1280;
  int _imgH = 800;
  Uint8List? _frameBytes;
  List<Map<String, dynamic>> _bookmarks = const [];

  @override
  void initState() {
    super.initState();
    if (widget.forceGlobal || widget.controller.activeSession?.isDori == true) {
      _scopeMode = 'global';
    }
    _loadState();
  }

  @override
  void dispose() {
    _urlCtrl.dispose();
    _typeCtrl.dispose();
    super.dispose();
  }

  String get _scope => resolveMobileBrowserScope(widget.controller, _scopeMode);

  Future<void> _loadState() async {
    if (_busy) return;
    setState(() { _busy = true; _error = ''; });
    try {
      final res = await widget.controller.fetchBrowserState(_scope);
      if (!mounted) return;
      _applyResponse(res);
    } catch (e) {
      if (mounted) setState(() => _error = '$e');
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _runAction(Map<String, dynamic> payload) async {
    if (_busy) return;
    setState(() { _busy = true; _error = ''; });
    try {
      final res = await widget.controller.sendBrowserAction({'scope': _scope, 'actor': 'human', ...payload});
      if (!mounted) return;
      _applyResponse(res);
    } catch (e) {
      if (mounted) setState(() => _error = '$e');
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _loadBookmarks() async {
    try {
      final res = await widget.controller.fetchBrowserBookmarks();
      if (!mounted) return;
      final pinned = (res['pinned'] as List? ?? const []).whereType<Map>().map((e) => Map<String, dynamic>.from(e)).toList();
      final synced = (res['synced'] as List? ?? const []).whereType<Map>().map((e) => Map<String, dynamic>.from(e)).toList();
      setState(() => _bookmarks = [...pinned, ...synced]);
    } catch (e) {
      if (mounted) setState(() => _error = '$e');
    }
  }

  void _applyResponse(Map<String, dynamic> res) {
    final b64 = '${res['frameBase64'] ?? ''}';
    Uint8List? bytes;
    if (b64.isNotEmpty) {
      try { bytes = base64Decode(b64); } catch (_) {}
    }
    setState(() {
      if ('${res['sessionName'] ?? ''}'.isNotEmpty) _sessionName = '${res['sessionName']}';
      if ('${res['url'] ?? ''}'.isNotEmpty) {
        _url = '${res['url']}';
        if (_urlCtrl.text != _url) _urlCtrl.text = _url;
      }
      if ('${res['title'] ?? ''}'.isNotEmpty) _title = '${res['title']}';
      if ('${res['cdpUrl'] ?? ''}'.isNotEmpty) _cdpUrl = '${res['cdpUrl']}';
      if (res['readOnly'] is bool) _readOnly = res['readOnly'] == true;
      if (res['snapshot'] is String) _snapshot = '${res['snapshot']}';
      if (res['snapshotExcerpt'] is String && _snapshot.isEmpty) _snapshot = '${res['snapshotExcerpt']}';
      if (res['width'] is num) _imgW = (res['width'] as num).toInt();
      if (res['height'] is num) _imgH = (res['height'] as num).toInt();
      if (bytes != null) _frameBytes = bytes;
      if (res['ok'] == false) _error = '${res['error'] ?? '브라우저 동작 실패'}';
    });
  }

  Future<void> _sendContext() async {
    await _runAction({'action': 'snapshot'});
    if (!mounted) return;
    final ctxText = formatMobileBrowserContext({
      'scope': _scope,
      'sessionName': _sessionName,
      'readOnly': _readOnly,
      'url': _url,
      'title': _title,
      'cdpUrl': _cdpUrl,
      'snapshot': _snapshot,
    });
    await widget.controller.sendMessage(ctxText);
    if (!mounted) return;
    ScaffoldMessenger.of(context).showSnackBar(const SnackBar(content: Text('브라우저 맥락을 대화로 전송했습니다.'), duration: Duration(seconds: 2)));
  }

  @override
  Widget build(BuildContext context) {
    final p = HerdrPalette.of(context);
    final isDori = widget.forceGlobal || widget.controller.activeSession?.isDori == true;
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

    return Column(
      key: const Key('mobile-browser-panel'),
      children: [
        Padding(
          padding: const EdgeInsets.fromLTRB(10, 8, 10, 6),
          child: SingleChildScrollView(
            scrollDirection: Axis.horizontal,
            child: Row(
              children: [
                pill(const Key('mb-br-global'), '글로벌', _scopeMode == 'global', () {
                  setState(() { _scopeMode = 'global'; _frameBytes = null; });
                  _loadState();
                }, icon: Icons.public_rounded),
                if (!isDori) ...[
                  const SizedBox(width: 5),
                  pill(const Key('mb-br-ws'), '공용', _scopeMode != 'global', () {
                    setState(() { _scopeMode = 'workspace'; _frameBytes = null; });
                    _loadState();
                  }, icon: Icons.folder_outlined),
                ],
                const SizedBox(width: 6),
                pill(const Key('mb-br-ro'), _readOnly ? '보기 전용' : '제어 허용', _readOnly, () {
                  _runAction({'action': 'set-readonly', 'readOnly': !_readOnly});
                }, icon: _readOnly ? Icons.lock_outline : Icons.smart_toy_outlined, tone: _readOnly ? p.yellow : p.green),
                const SizedBox(width: 5),
                pill(const Key('mb-br-bm'), '북마크', _bmOpen, () {
                  setState(() => _bmOpen = !_bmOpen);
                  if (_bmOpen && _bookmarks.isEmpty) _loadBookmarks();
                }, icon: Icons.star_outline_rounded),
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
        if (_bmOpen)
          Container(
            constraints: const BoxConstraints(maxHeight: 150),
            margin: const EdgeInsets.fromLTRB(10, 0, 10, 6),
            decoration: BoxDecoration(color: p.surface, borderRadius: BorderRadius.circular(8), border: Border.all(color: p.hairline)),
            child: ListView(
              shrinkWrap: true,
              children: [
                if (_bookmarks.isEmpty)
                  Padding(padding: const EdgeInsets.all(10), child: Text('동기화된 북마크 없음 (쿠키·비밀번호 완전 격리)', style: TextStyle(color: p.dim, fontSize: 11)))
                else
                  for (final b in _bookmarks.take(30))
                    ListTile(
                      dense: true,
                      visualDensity: VisualDensity.compact,
                      title: Text('${b['title'] ?? b['url']}', maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(color: p.fg, fontSize: 11.5)),
                      subtitle: Text('${b['browser'] ?? 'Web'} · ${b['url'] ?? ''}', maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(color: p.dim, fontSize: 10)),
                      onTap: () { setState(() => _bmOpen = false); _runAction({'action': 'open', 'url': '${b['url'] ?? ''}'}); },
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
                    if (_frameBytes == null) return;
                    final rect = computeRemoteContainRect(constraints.biggest, _imgW, _imgH);
                    final norm = mapOffsetToRemoteNorm(d.localPosition, rect);
                    if (norm != null) _runAction({'action': 'click', 'x': norm.dx, 'y': norm.dy});
                  },
                  child: _frameBytes != null
                      ? Image.memory(_frameBytes!, fit: BoxFit.contain, gaplessPlayback: true)
                      : Center(
                          child: Padding(
                            padding: const EdgeInsets.all(16),
                            child: Column(
                              mainAxisSize: MainAxisSize.min,
                              children: [
                                Icon(Icons.public_rounded, size: 28, color: p.dim),
                                const SizedBox(height: 6),
                                Text('격리 브라우저 ($_sessionName)', style: TextStyle(color: p.muted, fontSize: 12, fontWeight: FontWeight.w600)),
                                const SizedBox(height: 4),
                                Text('URL을 열거나 북마크를 선택하세요.\n개인 쿠키·비밀번호는 완전 격리됩니다.', textAlign: TextAlign.center, style: TextStyle(color: p.dim, fontSize: 10.5)),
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
                  pill(const Key('mb-br-snap'), _snapOpen ? 'ARIA 접기' : 'ARIA', _snapOpen, () {
                    setState(() => _snapOpen = !_snapOpen);
                    if (_snapOpen) _runAction({'action': 'snapshot'});
                  }),
                ],
              ),
              if (_error.isNotEmpty)
                Padding(padding: const EdgeInsets.only(top: 4), child: Text(_error, style: TextStyle(color: p.red, fontSize: 10.5))),
              if (_snapOpen && _snapshot.isNotEmpty)
                Container(
                  margin: const EdgeInsets.only(top: 6),
                  padding: const EdgeInsets.all(8),
                  constraints: const BoxConstraints(maxHeight: 110),
                  decoration: BoxDecoration(color: p.surface, borderRadius: BorderRadius.circular(6), border: Border.all(color: p.hairline)),
                  child: SingleChildScrollView(child: Text(_snapshot, style: TextStyle(color: p.muted, fontSize: 10, fontFamily: 'monospace'))),
                ),
            ],
          ),
        ),
      ],
    );
  }
}
