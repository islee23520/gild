import 'dart:convert';
import 'package:flutter/foundation.dart';
import 'app_controller.dart';

/// Unified browser session state owned by [HerdrAppController] so Right Sidebar,
/// iPad Center Main Panel, and Phone Fullscreen always render the exact same live
/// browser session without losing URL, frame, bookmarks, or ARIA state on move.
class MobileBrowserSessionState extends ChangeNotifier {
  MobileBrowserSessionState(this.app);

  final HerdrAppController app;

  String scopeMode = 'workspace';
  String url = '';
  String title = '';
  String cdpUrl = '';
  String sessionName = 'gild-global';
  String snapshot = '';
  String error = '';
  bool readOnly = false;
  bool busy = false;
  bool bmOpen = false;
  bool snapOpen = false;
  bool initialized = false;
  int imgW = 1280;
  int imgH = 800;
  Uint8List? frameBytes;
  List<Map<String, dynamic>> bookmarks = const [];
  bool _disposed = false;

  void _emit() {
    if (!_disposed) notifyListeners();
  }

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
    await loadState(forceGlobal: forceGlobal);
  }

  void setScopeMode(String nextMode, {bool forceGlobal = false}) {
    if (scopeMode == nextMode) return;
    scopeMode = nextMode;
    frameBytes = null;
    _emit();
    loadState(forceGlobal: forceGlobal);
  }

  void toggleBookmarks() {
    bmOpen = !bmOpen;
    _emit();
    if (bmOpen && bookmarks.isEmpty) loadBookmarks();
  }

  void toggleSnapshot({bool forceGlobal = false}) {
    snapOpen = !snapOpen;
    _emit();
    if (snapOpen) runAction({'action': 'snapshot'}, forceGlobal: forceGlobal);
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

  Future<void> loadBookmarks() async {
    try {
      final res = await app.fetchBrowserBookmarks();
      if (_disposed) return;
      bookmarks = (res['pinned'] as List? ?? const [])
          .whereType<Map>()
          .map((e) => Map<String, dynamic>.from(e))
          .toList();
      _emit();
    } catch (e) {
      if (!_disposed) {
        error = '$e';
        _emit();
      }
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
    if ('${res['url'] ?? ''}'.isNotEmpty) url = '${res['url']}';
    if ('${res['title'] ?? ''}'.isNotEmpty) title = '${res['title']}';
    if ('${res['cdpUrl'] ?? ''}'.isNotEmpty) cdpUrl = '${res['cdpUrl']}';
    if (res['readOnly'] is bool) readOnly = res['readOnly'] == true;
    if (res['snapshot'] is String) snapshot = '${res['snapshot']}';
    if (res['snapshotExcerpt'] is String && snapshot.isEmpty) snapshot = '${res['snapshotExcerpt']}';
    if (res['width'] is num) imgW = (res['width'] as num).toInt();
    if (res['height'] is num) imgH = (res['height'] as num).toInt();
    if (bytes != null) frameBytes = bytes;
    if (res['ok'] == false) error = '${res['error'] ?? '브라우저 동작 실패'}';
  }

  @override
  void dispose() {
    _disposed = true;
    super.dispose();
  }
}
