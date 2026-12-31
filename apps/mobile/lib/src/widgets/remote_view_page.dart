import 'dart:async';
import 'dart:convert';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import '../app_controller.dart';
import '../theme.dart';
import 'remote_view_stream_pane.dart';

Map<String, dynamic>? parseRemoteViewErrorPayload(Object err) {
  final raw = '$err';
  final idx = raw.indexOf('{');
  if (idx < 0) return null;
  try {
    final decoded = jsonDecode(raw.substring(idx));
    return decoded is Map ? Map<String, dynamic>.from(decoded) : null;
  } catch (_) {
    return null;
  }
}

Rect computeRemoteContainRect(Size boxSize, int imgW, int imgH) {
  final bw = boxSize.width <= 0 ? 1.0 : boxSize.width;
  final bh = boxSize.height <= 0 ? 1.0 : boxSize.height;
  if (imgW <= 0 || imgH <= 0) return Rect.fromLTWH(0, 0, bw, bh);
  final sx = bw / imgW;
  final sy = bh / imgH;
  final scale = sx < sy ? sx : sy;
  final w = imgW * scale;
  final h = imgH * scale;
  return Rect.fromLTWH((bw - w) / 2, (bh - h) / 2, w, h);
}

Offset? mapOffsetToRemoteNorm(Offset local, Rect rect) {
  if (rect.width <= 0 || rect.height <= 0) return null;
  final rx = (local.dx - rect.left) / rect.width;
  final ry = (local.dy - rect.top) / rect.height;
  if (!rx.isFinite || !ry.isFinite || rx < 0 || rx > 1 || ry < 0 || ry > 1) return null;
  return Offset(rx.clamp(0.0, 1.0), ry.clamp(0.0, 1.0));
}

Future<void> openRemoteViewPage(
  BuildContext context,
  HerdrAppController controller, {
  String? machine,
  required String label,
}) {
  return Navigator.of(context).push(
    MaterialPageRoute<void>(
      builder: (_) => RemoteViewPage(controller: controller, machine: machine, label: label),
    ),
  );
}

class RemoteViewPage extends StatefulWidget {
  const RemoteViewPage({
    super.key,
    required this.controller,
    this.machine,
    required this.label,
    this.embedded = false,
    this.onCloseEmbedded,
  });
  final HerdrAppController controller;
  final String? machine;
  final String label;
  final bool embedded;
  final VoidCallback? onCloseEmbedded;

  @override
  State<RemoteViewPage> createState() => _RemoteViewPageState();
}

class _RemoteViewPageState extends State<RemoteViewPage> {
  final TransformationController _txCtrl = TransformationController();
  final TextEditingController _textCtrl = TextEditingController();
  Timer? _timer;
  Uint8List? _frameBytes;
  String _frameHash = '';
  String _displayId = '';
  List<Map<String, dynamic>> _displays = const [];
  int _imgW = 0;
  int _imgH = 0;
  int _latencyMs = 0;
  String _platform = '';
  String _capBackend = '';
  String _inpBackend = '';
  bool _busy = false;
  bool _live = true;
  bool _streamMode = true;
  bool _controlOn = false;
  bool _manualCtrlOff = false;
  bool _rightClick = false;
  bool _hd = true;
  String? _error;
  String? _errorCode;
  String? _setupHint;
  String? _setupCmd;
  String? _setupMsg;
  bool _setupBusy = false;
  bool _hostShareAllowed = false;
  bool _hostControlAllowed = true;
  bool? _permScreenRec;
  bool? _permAccessibility;
  String? _inputNotice;
  Offset? _tapMarkNorm;
  DateTime? _lastDoneAt;

  int get _maxWidth => _hd ? 1600 : 960;
  int get _quality => _hd ? 82 : 64;
  int get _intervalMs => _hd ? 1200 : 900;

  @override
  void initState() {
    super.initState();
    if (widget.controller.demoMode || widget.controller.activeProfile.cleanBaseUrl.isEmpty) {
      _streamMode = false;
    }
    if (!_streamMode) _startSnapshotLoop();
  }

  void _startSnapshotLoop() {
    _capture(force: true);
    _timer?.cancel();
    _timer = Timer.periodic(const Duration(milliseconds: 450), (_) {
      if (!mounted || _streamMode || !_live || _busy) return;
      final last = _lastDoneAt;
      if (last == null || DateTime.now().difference(last).inMilliseconds >= _intervalMs) {
        _capture(force: false);
      }
    });
  }

  @override
  void dispose() {
    _timer?.cancel();
    _txCtrl.dispose();
    _textCtrl.dispose();
    super.dispose();
  }

  void _applyRemoteMeta(Map<String, dynamic> res) {
    final rawDisplays = res['displays'];
    if (rawDisplays is List && rawDisplays.isNotEmpty) {
      _displays = rawDisplays.whereType<Map>().map((e) => Map<String, dynamic>.from(e)).toList();
    }
    final did = '${res['displayId'] ?? ''}'.trim();
    if (did.isNotEmpty) _displayId = did;
    _platform = '${res['platform'] ?? _platform}';
    _capBackend = '${res['captureBackend'] ?? _capBackend}';
    _inpBackend = '${res['inputBackend'] ?? _inpBackend}';
    if (res['setupHint'] is String && (res['setupHint'] as String).isNotEmpty) _setupHint = res['setupHint'] as String;
    if (res['setupCmd'] is String && (res['setupCmd'] as String).isNotEmpty) _setupCmd = res['setupCmd'] as String;
    if (res['consent'] is Map) {
      final c = Map<String, dynamic>.from(res['consent'] as Map);
      if (c['screenShareEnabled'] is bool) _hostShareAllowed = c['screenShareEnabled'] as bool;
      if (c['remoteControlEnabled'] is bool) _hostControlAllowed = c['remoteControlEnabled'] as bool;
    }
    if (res['permissions'] is Map) {
      final pm = Map<String, dynamic>.from(res['permissions'] as Map);
      if (pm['screenRecording'] is bool) _permScreenRec = pm['screenRecording'] as bool;
      if (pm['accessibility'] is bool) _permAccessibility = pm['accessibility'] as bool;
    }
  }

  Future<void> _triggerSetup({
    required String action,
    String scope = 'all',
    bool triggerOs = false,
    bool retryAfter = true,
  }) async {
    if (_setupBusy || !mounted) return;
    setState(() {
      _setupBusy = true;
      _setupMsg = null;
    });
    try {
      final res = await widget.controller.setupRemoteView({
        if (widget.machine != null && widget.machine!.trim().isNotEmpty) 'machine': widget.machine!.trim(),
        'action': action,
        'scope': scope,
        'triggerOs': triggerOs,
        'enableControl': action == 'enable-control',
      });
      if (!mounted) return;
      _applyRemoteMeta(res);
      final msg = '${res['message'] ?? (res['ok'] == true ? '설정이 적용되었습니다.' : (res['error'] ?? '권한 설정 실패'))}';
      setState(() {
        _setupMsg = msg;
        if (res['ok'] == true && action == 'enable-control') {
          _hostControlAllowed = true;
          _controlOn = true;
          _inputNotice = null;
        }
      });
      ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(msg), duration: const Duration(seconds: 3)));
      if (retryAfter && res['ok'] == true) {
        await _capture(force: true);
      }
    } catch (err) {
      if (mounted) setState(() => _setupMsg = '$err');
    } finally {
      if (mounted) setState(() => _setupBusy = false);
    }
  }

  Future<void> _capture({required bool force}) async {
    if (_busy || !mounted) return;
    setState(() {
      _busy = true;
      if (force) {
        _error = null;
        _errorCode = null;
      }
    });
    try {
      final res = await widget.controller.fetchRemoteViewFrame(
        machine: widget.machine,
        displayId: _displayId,
        maxWidth: _maxWidth,
        quality: _quality,
        sinceHash: force ? '' : _frameHash,
      );
      if (!mounted) return;
      _applyRemoteMeta(res);
      if (res['ok'] != true) {
        final code = '${res['code'] ?? ''}'.trim();
        setState(() {
          _errorCode = code.isEmpty ? null : code;
          _error = '${res['error'] ?? '화면을 불러오지 못했습니다.'}';
          if (code == 'consent_required') _frameBytes = null;
        });
      } else {
        final b64 = '${res['dataBase64'] ?? ''}';
        final changed = res['changed'] != false;
        Uint8List? nextBytes;
        if (changed && b64.isNotEmpty) {
          nextBytes = base64Decode(b64);
        }
        setState(() {
          _error = null;
          _errorCode = null;
          if (!widget.controller.demoMode && !_controlOn && !_manualCtrlOff && _hostControlAllowed) _controlOn = true;
          _latencyMs = (res['latencyMs'] as num?)?.toInt() ?? _latencyMs;
          _imgW = (res['width'] as num?)?.toInt() ?? _imgW;
          _imgH = (res['height'] as num?)?.toInt() ?? _imgH;
          final h = '${res['hash'] ?? ''}';
          if (h.isNotEmpty) _frameHash = h;
          if (nextBytes != null && nextBytes.isNotEmpty) _frameBytes = nextBytes;
        });
      }
    } catch (err) {
      if (!mounted) return;
      final parsed = parseRemoteViewErrorPayload(err);
      if (parsed != null) _applyRemoteMeta(parsed);
      final code = '${parsed?['code'] ?? ''}'.trim();
      setState(() {
        _errorCode = code.isEmpty ? null : code;
        _error = '${parsed?['error'] ?? err}';
        if (code == 'consent_required') _frameBytes = null;
      });
    } finally {
      _lastDoneAt = DateTime.now();
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _sendInput(Map<String, dynamic> payload) async {
    if (!_controlOn || !mounted) return;
    try {
      final res = await widget.controller.sendRemoteViewInput({
        if (widget.machine != null && widget.machine!.isNotEmpty) 'machine': widget.machine,
        if (_displayId.isNotEmpty) 'displayId': _displayId,
        ...payload,
      });
      if (!mounted) return;
      final code = '${res['code'] ?? ''}'.trim();
      setState(() {
        if (code == 'user_intervened' || code == 'control_disabled') _controlOn = false;
        _inputNotice = res['ok'] == true ? null : '${res['error'] ?? '원격 입력 실패'}';
      });
      Future<void>.delayed(const Duration(milliseconds: 240), () {
        if (mounted) _capture(force: false);
      });
    } catch (err) {
      if (!mounted) return;
      final parsed = parseRemoteViewErrorPayload(err);
      final code = '${parsed?['code'] ?? ''}'.trim();
      setState(() {
        if (code == 'user_intervened' || code == 'control_disabled') _controlOn = false;
        _inputNotice = '${parsed?['error'] ?? err}';
      });
    }
  }

  void _handleCanvasTap(Offset localPos, Size boxSize, {String? buttonOverride, int count = 1}) {
    if (!_controlOn || _frameBytes == null) return;
    final scenePt = _txCtrl.toScene(localPos);
    final rect = computeRemoteContainRect(boxSize, _imgW, _imgH);
    final norm = mapOffsetToRemoteNorm(scenePt, rect);
    if (norm == null) return;
    setState(() => _tapMarkNorm = norm);
    Future<void>.delayed(const Duration(milliseconds: 650), () {
      if (mounted && _tapMarkNorm == norm) setState(() => _tapMarkNorm = null);
    });
    _sendInput({
      'kind': 'click',
      'button': buttonOverride ?? (_rightClick ? 'right' : 'left'),
      'count': count,
      'x': norm.dx,
      'y': norm.dy,
    });
  }

  void _submitText() {
    final txt = _textCtrl.text;
    if (txt.isEmpty) return;
    _textCtrl.clear();
    _sendInput({'kind': 'text', 'text': txt});
  }

  @override
  Widget build(BuildContext context) {
    final p = HerdrPalette.of(context);
    final sub = _imgW > 0
        ? '$_imgW×$_imgH${_latencyMs > 0 ? ' · ${_latencyMs}ms' : ''}${_platform.isNotEmpty ? ' · $_platform' : ''}'
        : (_platform.isNotEmpty ? _platform : '화면 연결 중…');

    final headerActions = <Widget>[
          TextButton.icon(
            key: const Key('remote-view-stream-toggle'),
            style: TextButton.styleFrom(
              visualDensity: VisualDensity.compact,
              backgroundColor: _streamMode ? p.accent.withValues(alpha: 0.16) : p.raised,
              padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 4),
              shape: RoundedRectangleBorder(
                borderRadius: BorderRadius.circular(8),
                side: BorderSide(color: _streamMode ? p.accent : p.border),
              ),
            ),
            onPressed: () {
              setState(() => _streamMode = !_streamMode);
              if (!_streamMode) {
                _startSnapshotLoop();
              } else {
                _timer?.cancel();
              }
            },
            icon: Icon(_streamMode ? Icons.bolt_rounded : Icons.photo_outlined, size: 14, color: _streamMode ? p.accent : p.muted),
            label: Text(_streamMode ? '60fps' : '스냅샷', style: TextStyle(color: _streamMode ? p.accent : p.muted, fontSize: 11, fontWeight: FontWeight.w700)),
          ),
          if (!_streamMode) ...[
          TextButton.icon(
            key: const Key('remote-view-control-toggle'),
            style: TextButton.styleFrom(
              visualDensity: VisualDensity.compact,
              backgroundColor: _controlOn ? p.red.withValues(alpha: 0.16) : p.raised,
              padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 4),
              shape: RoundedRectangleBorder(
                borderRadius: BorderRadius.circular(8),
                side: BorderSide(color: _controlOn ? p.red : p.border),
              ),
            ),
            onPressed: () {
              if (!_controlOn && !_hostControlAllowed) {
                _triggerSetup(action: 'enable-control', retryAfter: false);
                return;
              }
              setState(() {
                _controlOn = !_controlOn;
                _manualCtrlOff = !_controlOn;
                _inputNotice = null;
              });
            },
            icon: Icon(_controlOn ? Icons.touch_app_rounded : Icons.lock_outline_rounded, size: 14, color: _controlOn ? p.red : p.muted),
            label: Text(_controlOn ? '제어 활성' : (_hostControlAllowed ? '보기 전용' : '제어 허용'), style: TextStyle(color: _controlOn ? p.red : p.muted, fontSize: 11, fontWeight: FontWeight.w700)),
          ),
          IconButton(
            key: const Key('remote-view-live-toggle'),
            tooltip: _live ? '일시정지' : '라이브 재개',
            onPressed: () {
              setState(() => _live = !_live);
              if (_live) _capture(force: false);
            },
            icon: Icon(_live ? Icons.pause_circle_outline_rounded : Icons.play_circle_outline_rounded, color: _live ? p.green : p.muted, size: 20),
          ),
          IconButton(
            key: const Key('remote-view-quality-toggle'),
            tooltip: _hd ? 'SD 모드로 전환' : 'HD 모드로 전환',
            onPressed: () {
              setState(() {
                _hd = !_hd;
                _frameHash = '';
              });
              _capture(force: true);
            },
            icon: Text(_hd ? 'FHD' : 'SD', style: TextStyle(color: _hd ? p.accent : p.muted, fontSize: 11, fontWeight: FontWeight.w800)),
          ),
          IconButton(
            tooltip: '지금 새로고침',
            onPressed: _busy ? null : () => _capture(force: true),
            icon: _busy
                ? SizedBox(width: 15, height: 15, child: CircularProgressIndicator(strokeWidth: 2, color: p.accent))
                : Icon(Icons.refresh_rounded, color: p.muted, size: 19),
          ),
          ],
          if (widget.embedded)
            IconButton(
              tooltip: '전체 화면으로 분리',
              onPressed: () => openRemoteViewPage(context, widget.controller, machine: widget.machine, label: widget.label),
              icon: Icon(Icons.open_in_full_rounded, color: p.muted, size: 17),
            ),
    ];

    final mainBody = Column(
        children: [
          if (widget.embedded)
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
                    key: const Key('remote-view-back-chat'),
                    onTap: widget.onCloseEmbedded,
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
                  Container(
                    width: 7,
                    height: 7,
                    decoration: BoxDecoration(
                      color: _error != null ? p.red : (_live ? p.green : p.dim),
                      shape: BoxShape.circle,
                    ),
                  ),
                  const SizedBox(width: 6),
                  Expanded(
                    child: Column(
                      mainAxisAlignment: MainAxisAlignment.center,
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Text('Remote View · ${widget.label}', maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(color: p.fg, fontSize: 12.5, fontWeight: FontWeight.w700)),
                        Text(sub, maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(color: p.dim, fontSize: 10)),
                      ],
                    ),
                  ),
                  ...headerActions,
                ],
              ),
            ),
          if (_streamMode)
            Expanded(
              child: RemoteViewStreamPane(
                controller: widget.controller,
                machine: widget.machine,
                label: widget.label,
                onFallbackSnapshot: () {
                  setState(() => _streamMode = false);
                  _startSnapshotLoop();
                },
              ),
            )
          else ...[
          if (_displays.length > 1)
            Container(
              height: 38,
              color: p.chrome,
              padding: const EdgeInsets.symmetric(horizontal: 10),
              child: ListView(
                scrollDirection: Axis.horizontal,
                children: [
                  for (final d in _displays)
                    Padding(
                      padding: const EdgeInsets.only(right: 6, top: 5, bottom: 5),
                      child: ChoiceChip(
                        label: Text('${d['name'] ?? d['id']}', style: const TextStyle(fontSize: 11)),
                        selected: '${d['id']}' == _displayId,
                        onSelected: (_) {
                          setState(() {
                            _displayId = '${d['id']}';
                            _frameHash = '';
                          });
                          _capture(force: true);
                        },
                      ),
                    ),
                ],
              ),
            ),
          if (_error != null || _inputNotice != null)
            Container(
              width: double.infinity,
              padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 7),
              color: p.red.withValues(alpha: 0.14),
              child: Text(_error ?? _inputNotice ?? '', style: TextStyle(color: p.red, fontSize: 11.5)),
            ),
          Expanded(
            child: LayoutBuilder(
              builder: (context, constraints) {
                final boxSize = Size(constraints.maxWidth, constraints.maxHeight);
                final rect = computeRemoteContainRect(boxSize, _imgW, _imgH);
                return GestureDetector(
                  behavior: HitTestBehavior.opaque,
                  onTapUp: _controlOn ? (d) => _handleCanvasTap(d.localPosition, boxSize, count: 1) : null,
                  onDoubleTapDown: _controlOn ? (d) => _handleCanvasTap(d.localPosition, boxSize, buttonOverride: 'left', count: 2) : null,
                  onLongPressStart: _controlOn ? (d) => _handleCanvasTap(d.localPosition, boxSize, buttonOverride: 'right', count: 1) : null,
                  child: InteractiveViewer(
                    transformationController: _txCtrl,
                    minScale: 1.0,
                    maxScale: 4.0,
                    child: SizedBox(
                      width: boxSize.width,
                      height: boxSize.height,
                      child: Stack(
                        children: [
                          Positioned.fill(
                            child: _frameBytes != null
                                ? Image.memory(_frameBytes!, fit: BoxFit.contain, gaplessPlayback: true)
                                : Center(
                                    child: (_errorCode == 'consent_required' || _errorCode == 'permission_missing' || _errorCode == 'user_intervened')
                                        ? _buildConsentGateCard(p)
                                        : Column(
                                            mainAxisSize: MainAxisSize.min,
                                            children: [
                                              if (_error == null) CircularProgressIndicator(strokeWidth: 2.2, color: p.accent),
                                              const SizedBox(height: 10),
                                              Text(_error != null ? '화면을 표시할 수 없습니다.' : '${widget.label} 화면 불러오는 중…', style: TextStyle(color: p.muted, fontSize: 12.5)),
                                            ],
                                          ),
                                  ),
                          ),
                          if (_tapMarkNorm != null)
                            Positioned(
                              left: rect.left + _tapMarkNorm!.dx * rect.width - 12,
                              top: rect.top + _tapMarkNorm!.dy * rect.height - 12,
                              child: IgnorePointer(
                                child: Container(
                                  width: 24,
                                  height: 24,
                                  decoration: BoxDecoration(
                                    shape: BoxShape.circle,
                                    color: p.accent.withValues(alpha: 0.24),
                                    border: Border.all(color: p.accent, width: 2),
                                  ),
                                ),
                              ),
                            ),
                        ],
                      ),
                    ),
                  ),
                );
              },
            ),
          ),
          if (_controlOn) _buildControlDock(p) else _buildViewOnlyFooter(p),
          ],
        ],
      );

    if (widget.embedded) {
      return Container(
        key: const Key('remote-view-main-panel'),
        color: p.bg,
        child: mainBody,
      );
    }

    return Scaffold(
      key: const Key('remote-view-page'),
      backgroundColor: p.bg,
      appBar: AppBar(
        backgroundColor: p.chrome,
        foregroundColor: p.fg,
        elevation: 0,
        titleSpacing: 0,
        title: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Row(
              children: [
                Container(
                  width: 7,
                  height: 7,
                  decoration: BoxDecoration(
                    color: _error != null ? p.red : (_live ? p.green : p.dim),
                    shape: BoxShape.circle,
                  ),
                ),
                const SizedBox(width: 6),
                Expanded(
                  child: Text(
                    widget.label,
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: const TextStyle(fontSize: 14.5, fontWeight: FontWeight.w700),
                  ),
                ),
              ],
            ),
            Text(sub, style: TextStyle(color: p.dim, fontSize: 10.5)),
          ],
        ),
        actions: headerActions,
      ),
      body: mainBody,
    );
  }

  Widget _permChip(HerdrPalette p, String label, bool ok) {
    final tone = ok ? p.green : p.yellow;
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 7, vertical: 3),
      decoration: BoxDecoration(
        color: tone.withValues(alpha: 0.14),
        borderRadius: BorderRadius.circular(999),
        border: Border.all(color: tone.withValues(alpha: 0.45)),
      ),
      child: Text('$label: ${ok ? '허용됨' : '필요'}', style: TextStyle(color: tone, fontSize: 10, fontWeight: FontWeight.w700)),
    );
  }

  Widget _buildConsentGateCard(HerdrPalette p) {
    final isTakeover = _errorCode == 'user_intervened';
    final isPerm = _errorCode == 'permission_missing';
    final isMac = _platform == 'darwin';
    final isWin = _platform == 'win32';
    final title = isTakeover
        ? '호스트 사용자 직접 조작 중 (Human Takeover)'
        : (isPerm ? '대상 머신 OS 화면 기록 권한 필요' : '호스트 머신 화면 공유 허락 필요');
    final cmd = _setupCmd ?? 'gildd remote-view enable';
    return Container(
      key: const Key('remote-view-consent-card'),
      margin: const EdgeInsets.all(20),
      padding: const EdgeInsets.all(16),
      constraints: const BoxConstraints(maxWidth: 460),
      decoration: BoxDecoration(
        color: p.raised,
        borderRadius: BorderRadius.circular(14),
        border: Border.all(color: (isTakeover ? p.yellow : p.accent).withValues(alpha: 0.5)),
      ),
      child: Column(
        mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              Icon(isTakeover ? Icons.pan_tool_rounded : Icons.verified_user_outlined, size: 18, color: isTakeover ? p.yellow : p.accent),
              const SizedBox(width: 8),
              Expanded(child: Text(title, style: TextStyle(color: p.fg, fontSize: 14, fontWeight: FontWeight.w700))),
            ],
          ),
          const SizedBox(height: 8),
          Wrap(
            spacing: 6,
            runSpacing: 6,
            children: [
              _permChip(p, '화면 공유 동의', _hostShareAllowed),
              _permChip(p, '원격 제어 동의', _hostControlAllowed),
              if (isMac && _permScreenRec != null) _permChip(p, 'macOS 화면 기록', _permScreenRec!),
              if (isMac && _permAccessibility != null) _permChip(p, 'macOS 손쉬운 사용', _permAccessibility!),
            ],
          ),
          const SizedBox(height: 8),
          Text(_setupMsg ?? _setupHint ?? _error ?? '아래 버튼으로 대상 머신의 화면 공유 허용 및 OS 권한 창을 바로 열 수 있습니다.', style: TextStyle(color: p.muted, fontSize: 12)),
          if (!isTakeover) ...[
            const SizedBox(height: 10),
            Wrap(
              spacing: 6,
              runSpacing: 6,
              children: [
                if (!_hostShareAllowed) ...[
                  FilledButton.icon(
                    key: const Key('remote-view-enable-share'),
                    style: FilledButton.styleFrom(backgroundColor: p.green, visualDensity: VisualDensity.compact),
                    onPressed: _setupBusy ? null : () => _triggerSetup(action: 'enable-share', triggerOs: isMac),
                    icon: const Icon(Icons.check_circle_outline_rounded, size: 14),
                    label: const Text('화면 공유 바로 허용', style: TextStyle(fontSize: 11.5, fontWeight: FontWeight.w700)),
                  ),
                  OutlinedButton.icon(
                    key: const Key('remote-view-enable-control'),
                    style: OutlinedButton.styleFrom(visualDensity: VisualDensity.compact, side: BorderSide(color: p.accent)),
                    onPressed: _setupBusy ? null : () => _triggerSetup(action: 'enable-control', triggerOs: isMac),
                    icon: Icon(Icons.touch_app_rounded, size: 14, color: p.accent),
                    label: Text('공유 + 제어 허용', style: TextStyle(color: p.accent, fontSize: 11.5, fontWeight: FontWeight.w700)),
                  ),
                ],
                if (isMac) ...[
                  OutlinedButton.icon(
                    key: const Key('remote-view-os-screen-perm'),
                    style: OutlinedButton.styleFrom(visualDensity: VisualDensity.compact, side: BorderSide(color: p.accent)),
                    onPressed: _setupBusy ? null : () => _triggerSetup(action: 'trigger-os-permissions', scope: 'screen', retryAfter: false),
                    icon: Icon(Icons.settings_rounded, size: 14, color: p.accent),
                    label: Text('화면 기록 권한 열기', style: TextStyle(color: p.accent, fontSize: 11.5, fontWeight: FontWeight.w700)),
                  ),
                  OutlinedButton.icon(
                    key: const Key('remote-view-os-ax-perm'),
                    style: OutlinedButton.styleFrom(visualDensity: VisualDensity.compact, side: BorderSide(color: p.border)),
                    onPressed: _setupBusy ? null : () => _triggerSetup(action: 'trigger-os-permissions', scope: 'accessibility', retryAfter: false),
                    icon: Icon(Icons.accessibility_new_rounded, size: 14, color: p.muted),
                    label: Text('손쉬운 사용 열기', style: TextStyle(color: p.fg, fontSize: 11.5, fontWeight: FontWeight.w600)),
                  ),
                ] else if (isWin) ...[
                  OutlinedButton.icon(
                    style: OutlinedButton.styleFrom(visualDensity: VisualDensity.compact, side: BorderSide(color: p.accent)),
                    onPressed: _setupBusy ? null : () => _triggerSetup(action: 'open-screen-sharing', scope: 'rdp', retryAfter: false),
                    icon: Icon(Icons.settings_rounded, size: 14, color: p.accent),
                    label: Text('Windows RDP 설정 열기', style: TextStyle(color: p.accent, fontSize: 11.5, fontWeight: FontWeight.w700)),
                  ),
                ] else ...[
                  OutlinedButton.icon(
                    style: OutlinedButton.styleFrom(visualDensity: VisualDensity.compact, side: BorderSide(color: p.accent)),
                    onPressed: _setupBusy ? null : () => _triggerSetup(action: 'trigger-os-permissions', scope: 'all'),
                    icon: Icon(Icons.play_arrow_rounded, size: 14, color: p.accent),
                    label: Text('원격 입력 서비스 시작', style: TextStyle(color: p.accent, fontSize: 11.5, fontWeight: FontWeight.w700)),
                  ),
                ],
              ],
            ),
            const SizedBox(height: 8),
            Container(
              width: double.infinity,
              padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 6),
              decoration: BoxDecoration(color: p.bg, borderRadius: BorderRadius.circular(8), border: Border.all(color: p.border)),
              child: Row(
                children: [
                  Expanded(child: Text(cmd, style: TextStyle(color: p.dim, fontSize: 11, fontFamily: 'monospace'))),
                  IconButton(
                    visualDensity: VisualDensity.compact,
                    tooltip: '명령어 복사',
                    onPressed: () => Clipboard.setData(ClipboardData(text: cmd)),
                    icon: Icon(Icons.copy_rounded, size: 14, color: p.muted),
                  ),
                ],
              ),
            ),
          ],
          const SizedBox(height: 12),
          Row(
            mainAxisAlignment: MainAxisAlignment.end,
            children: [
              if (_setupBusy)
                Padding(padding: const EdgeInsets.only(right: 10), child: SizedBox(width: 14, height: 14, child: CircularProgressIndicator(strokeWidth: 2, color: p.accent))),
              if (isTakeover) ...[
                FilledButton.icon(
                  style: FilledButton.styleFrom(backgroundColor: p.green, visualDensity: VisualDensity.compact),
                  onPressed: _setupBusy ? null : () => _triggerSetup(action: 'resume-takeover'),
                  icon: const Icon(Icons.play_arrow_rounded, size: 15),
                  label: const Text('지금 바로 재개', style: TextStyle(fontSize: 12, fontWeight: FontWeight.w700)),
                ),
                const SizedBox(width: 8),
              ],
              FilledButton.icon(
                key: const Key('remote-view-consent-retry'),
                style: FilledButton.styleFrom(backgroundColor: p.accent, visualDensity: VisualDensity.compact),
                onPressed: _setupBusy ? null : () => _capture(force: true),
                icon: const Icon(Icons.refresh_rounded, size: 15),
                label: const Text('다시 확인', style: TextStyle(fontSize: 12, fontWeight: FontWeight.w700)),
              ),
            ],
          ),
        ],
      ),
    );
  }

  Widget _buildViewOnlyFooter(HerdrPalette p) => SafeArea(
        top: false,
        child: Container(
          width: double.infinity,
          padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
          decoration: BoxDecoration(color: p.chrome, border: Border(top: BorderSide(color: p.border))),
          child: Row(
            children: [
              Icon(Icons.visibility_rounded, size: 14, color: p.dim),
              const SizedBox(width: 6),
              Expanded(
                child: Text(
                  '보기 전용 · 핀치 줌 가능 · 상단 "보기 전용"을 눌러 원격 제어 켜기',
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: TextStyle(color: p.muted, fontSize: 11),
                ),
              ),
              if (_capBackend.isNotEmpty)
                Text(_capBackend, style: TextStyle(color: p.dim, fontSize: 10)),
            ],
          ),
        ),
      );

  Widget _buildControlDock(HerdrPalette p) => SafeArea(
        top: false,
        child: Container(
          key: const Key('remote-view-control-dock'),
          padding: const EdgeInsets.fromLTRB(10, 8, 10, 8),
          decoration: BoxDecoration(color: p.chrome, border: Border(top: BorderSide(color: p.border))),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              SizedBox(
                height: 30,
                child: ListView(
                  scrollDirection: Axis.horizontal,
                  children: [
                    _keyChip(p, _rightClick ? '우클릭 모드' : '좌클릭 모드', active: _rightClick, onTap: () => setState(() => _rightClick = !_rightClick)),
                    _keyChip(p, '스크롤 ↑', onTap: () => _sendInput({'kind': 'scroll', 'x': 0.5, 'y': 0.5, 'dy': -4, 'dx': 0})),
                    _keyChip(p, '스크롤 ↓', onTap: () => _sendInput({'kind': 'scroll', 'x': 0.5, 'y': 0.5, 'dy': 4, 'dx': 0})),
                    for (final item in const [
                      ('Esc', 'escape'), ('Tab', 'tab'), ('Enter', 'enter'), ('⌫', 'backspace'),
                      ('↑', 'up'), ('↓', 'down'), ('←', 'left'), ('→', 'right'),
                    ])
                      _keyChip(p, item.$1, onTap: () => _sendInput({'kind': 'key', 'key': item.$2})),
                  ],
                ),
              ),
              const SizedBox(height: 6),
              Row(
                children: [
                  Expanded(
                    child: TextField(
                      key: const Key('remote-view-text-input'),
                      controller: _textCtrl,
                      textInputAction: TextInputAction.send,
                      onSubmitted: (_) => _submitText(),
                      style: TextStyle(color: p.fg, fontSize: 13),
                      decoration: InputDecoration(
                        isDense: true,
                        hintText: '원격 머신에 보낼 텍스트 입력…',
                        hintStyle: TextStyle(color: p.dim, fontSize: 12),
                        filled: true,
                        fillColor: p.bg,
                        contentPadding: const EdgeInsets.symmetric(horizontal: 10, vertical: 8),
                        border: OutlineInputBorder(borderRadius: BorderRadius.circular(8), borderSide: BorderSide(color: p.border)),
                        enabledBorder: OutlineInputBorder(borderRadius: BorderRadius.circular(8), borderSide: BorderSide(color: p.border)),
                      ),
                    ),
                  ),
                  const SizedBox(width: 6),
                  FilledButton(
                    key: const Key('remote-view-send-text'),
                    style: FilledButton.styleFrom(
                      backgroundColor: p.accent,
                      padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 9),
                      minimumSize: const Size(0, 34),
                    ),
                    onPressed: _submitText,
                    child: const Text('전송', style: TextStyle(fontSize: 12, fontWeight: FontWeight.w700)),
                  ),
                ],
              ),
            ],
          ),
        ),
      );

  Widget _keyChip(HerdrPalette p, String label, {bool active = false, required VoidCallback onTap}) => Padding(
        padding: const EdgeInsets.only(right: 5),
        child: InkWell(
          onTap: onTap,
          borderRadius: BorderRadius.circular(6),
          child: Container(
            padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 4),
            alignment: Alignment.center,
            decoration: BoxDecoration(
              color: active ? p.accent.withValues(alpha: 0.2) : p.raised,
              borderRadius: BorderRadius.circular(6),
              border: Border.all(color: active ? p.accent : p.border),
            ),
            child: Text(label, style: TextStyle(color: active ? p.accent : p.fg, fontSize: 11, fontWeight: FontWeight.w600)),
          ),
        ),
      );
}
