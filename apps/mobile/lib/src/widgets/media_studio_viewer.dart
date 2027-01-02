import 'dart:convert';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:webview_flutter/webview_flutter.dart';
import '../api_client.dart';
import '../app_controller.dart';
import '../desktop_platform.dart';
import '../models.dart';
import '../theme.dart';

final RegExp _kAudioExtRe = RegExp(r'\.(mp3|wav|m4a|aac|ogg|opus|flac|weba)(?:[?#].*)?$', caseSensitive: false);
final RegExp _kVideoExtRe = RegExp(r'\.(mp4|webm|mov|m4v|mkv)(?:[?#].*)?$', caseSensitive: false);
final RegExp _kModel3dExtRe = RegExp(r'\.(glb|gltf|fbx|obj|vrm)(?:[?#].*)?$', caseSensitive: false);

bool isAudioArtifactPath(String path) => _kAudioExtRe.hasMatch(path.trim());
bool isVideoArtifactPath(String path) => _kVideoExtRe.hasMatch(path.trim());
bool isModel3dArtifactPath(String path) => _kModel3dExtRe.hasMatch(path.trim());

String mediaArtifactKind(Map<String, dynamic> a) {
  final kind = '${a['kind'] ?? ''}'.trim().toLowerCase();
  final p = '${a['path'] ?? a['name'] ?? ''}'.trim();
  if (kind == 'audio' || isAudioArtifactPath(p)) return 'audio';
  if (kind == 'video' || isVideoArtifactPath(p)) return 'video';
  if (kind == 'model3d' || kind == '3d' || isModel3dArtifactPath(p)) return 'model3d';
  return '';
}

bool isRichMediaArtifact(Map<String, dynamic> a) => mediaArtifactKind(a).isNotEmpty;

String mediaArtifactBadge(String kind) => switch (kind) {
      'audio' => 'AUDIO',
      'video' => 'VIDEO',
      'model3d' => '3D',
      _ => '',
    };

IconData mediaArtifactIcon(String kind) => switch (kind) {
      'audio' => Icons.audiotrack_rounded,
      'video' => Icons.movie_outlined,
      'model3d' => Icons.view_in_ar_rounded,
      _ => Icons.insert_drive_file_outlined,
    };

String formatStudioTime(num sec) {
  final n = sec.toDouble();
  if (!n.isFinite || n < 0) return '00:00.000';
  final totalMs = (n * 1000).round();
  final ms = totalMs % 1000;
  final totalS = totalMs ~/ 1000;
  final s = totalS % 60;
  final m = (totalS ~/ 60) % 60;
  final h = totalS ~/ 3600;
  String p2(int v) => v.toString().padLeft(2, '0');
  String p3(int v) => v.toString().padLeft(3, '0');
  return h > 0 ? '${p2(h)}:${p2(m)}:${p2(s)}.${p3(ms)}' : '${p2(m)}:${p2(s)}.${p3(ms)}';
}

String formatMobileStudioDraft(String existingDraft, Map<String, dynamic> data, {List<String> uploadedPaths = const []}) {
  final mode = '${data['mode'] ?? ''}'.trim().toLowerCase();
  final src = '${data['source'] ?? ''}'.trim();
  final note = '${data['note'] ?? ''}'.trim();
  final tag = '${data['actionTag'] ?? ''}'.trim();
  final rs = data['rangeStart'] is num ? (data['rangeStart'] as num).toDouble() : null;
  final re = data['rangeEnd'] is num ? (data['rangeEnd'] as num).toDouble() : null;
  final hasRange = rs != null && re != null && re > rs;
  final rangeStr = hasRange ? '[${formatStudioTime(rs)} – ${formatStudioTime(re)}] (${(re - rs).toStringAsFixed(2)}s)' : '';
  final timeStr = '${data['time'] ?? ''}'.trim();
  final lines = <String>[if (existingDraft.trim().isNotEmpty) existingDraft.trim()];

  if (mode == 'audio') {
    final hdr = [src, if (rangeStr.isNotEmpty) rangeStr else if (timeStr.isNotEmpty) '@ $timeStr'].where((x) => x.isNotEmpty).join(' ');
    lines.add('[Audio Edit Proposal] $hdr'.trim());
    if (tag.isNotEmpty) lines.add('Edit type: $tag');
    if (note.isNotEmpty) lines.add(note);
  } else if (mode == 'model3d') {
    final clip = '${data['clip'] ?? ''}'.trim();
    final clipInfo = clip.isNotEmpty ? 'Clip: $clip${rangeStr.isNotEmpty ? ' $rangeStr' : (timeStr.isNotEmpty ? ' @ $timeStr' : '')}' : '';
    lines.add('[3D Rig/Mesh Review] ${[src, if (clipInfo.isNotEmpty) clipInfo].join(' · ')}'.trim());
    final bone = data['bone'];
    if (bone is Map && '${bone['name'] ?? ''}'.isNotEmpty) {
      final bPath = '${bone['path'] ?? bone['name']}';
      final bits = [
        if ('${bone['pos'] ?? ''}'.isNotEmpty) 'pos(${bone['pos']})',
        if ('${bone['rot'] ?? ''}'.isNotEmpty) 'rot(${bone['rot']})',
        if ((bone['verts'] as num? ?? 0) > 0) '${bone['verts']} verts',
      ];
      lines.add('Bone: $bPath${bits.isNotEmpty ? ' [${bits.join(', ')}]' : ''}');
    }
    final viewBits = [
      if ('${data['surfaceMode'] ?? ''}'.isNotEmpty) '${data['surfaceMode']}',
      if (data['skeleton'] == true) 'skeleton:on',
      if (tag.isNotEmpty) tag,
    ];
    if (viewBits.isNotEmpty) lines.add('Inspect: ${viewBits.join(' · ')}');
    if (note.isNotEmpty) lines.add(note);
  } else if (mode == 'video') {
    final kf = '${data['keyframe'] ?? ''}'.trim();
    final ctx = '${[src, if (rangeStr.isNotEmpty) rangeStr else if (timeStr.isNotEmpty) '@ $timeStr'].join(' ')}${kf.isNotEmpty ? ' (KF $kf)' : ''}';
    lines.add('[Video/Animation Review] $ctx'.trim());
    if (tag.isNotEmpty) lines.add('Edit type: $tag');
    if (note.isNotEmpty) lines.add(note);
  } else {
    lines.add(timeStr.isNotEmpty ? '$src @ $timeStr' : src);
    if (tag.isNotEmpty) lines.add('Edit type: $tag');
    final pins = data['pins'];
    if (pins is List) {
      for (final raw in pins) {
        if (raw is! Map) continue;
        final id = raw['id'] ?? '?';
        final tool = '${raw['tool'] ?? 'box'}';
        final bbList = raw['bbox'] is List
            ? (raw['bbox'] as List).map((v) => (v is num ? v.toDouble() : 0.0).toStringAsFixed(3)).join(',')
            : '';
        final pNote = '${raw['note'] ?? ''}'.trim();
        final head = '- #$id [$tool${bbList.isNotEmpty ? ' bbox=$bbList' : ''}]';
        lines.add(pNote.isNotEmpty ? '$head $pNote' : head);
      }
    }
    if (note.isNotEmpty) lines.add(note);
  }
  for (final up in uploadedPaths) {
    lines.add('Attached: $up');
  }
  return lines.where((l) => l.trim().isNotEmpty).join('\n');
}

/// Immutable origin context captured once when an artifact preview or studio session opens,
/// ensuring later editor mounts cannot silently bind an old artifact to a newly switched session.
class StudioOriginSnapshot {
  const StudioOriginSnapshot({
    required this.profile,
    required this.profileKey,
    required this.address,
    required this.destMachine,
    required this.hostId,
    required this.demoMode,
  });

  final GatewayProfile profile;
  final String profileKey;
  final String address;
  final String destMachine;
  final String hostId;
  final bool demoMode;

  static String hostIdOf(HerdrAppController c) =>
      c.liveTransport is HttpHerdrTransport ? ((c.liveTransport as HttpHerdrTransport).currentHostId(c.activeProfile) ?? '') : '';

  factory StudioOriginSnapshot.capture(HerdrAppController c) {
    final p = c.activeProfile;
    return StudioOriginSnapshot(
      profile: p,
      profileKey: '${p.cleanBaseUrl}|${p.token}',
      address: (c.activeAddress ?? '').trim(),
      destMachine: (c.activeSession?.machine ?? '').trim(),
      hostId: hostIdOf(c),
      demoMode: c.demoMode,
    );
  }

  bool matches(HerdrAppController c) =>
      c.demoMode == demoMode &&
      '${c.activeProfile.cleanBaseUrl}|${c.activeProfile.token}' == profileKey &&
      (c.activeAddress ?? '').trim() == address &&
      (c.activeSession?.machine ?? '').trim() == destMachine &&
      hostIdOf(c) == hostId;
}

class MediaStudioViewer extends StatefulWidget {
  const MediaStudioViewer({
    super.key,
    required this.controller,
    required this.path,
    required this.title,
    required this.mode,
    required this.origin,
    this.machine,
    this.machinePinned = false,
    this.onCompleted,
  });

  final HerdrAppController controller;
  final String path;
  final String title;
  final String mode;
  final StudioOriginSnapshot origin;
  final String? machine;
  final bool machinePinned;
  final VoidCallback? onCompleted;

  @override
  State<MediaStudioViewer> createState() => _MediaStudioViewerState();
}

class _MediaStudioViewerState extends State<MediaStudioViewer> {
  WebViewController? _web;
  bool _loading = true;
  bool _busy = false;
  bool _closed = false;
  String? _error;
  late final StudioOriginSnapshot _origin;
  late final String _sourceMachine;

  bool get _hasNativeWebView => WebViewPlatform.instance != null;

  bool _isOriginCurrent() => _origin.matches(widget.controller);

  @override
  void initState() {
    super.initState();
    _origin = widget.origin;
    _sourceMachine = widget.machinePinned
        ? (widget.machine ?? '').trim()
        : ((widget.machine ?? '').trim().isNotEmpty ? widget.machine!.trim() : _origin.destMachine);
    if (_hasNativeWebView && !_origin.demoMode) {
      _bootStudio();
    } else {
      _loading = false;
    }
  }

  Future<void> _ackStudio(String? requestId, {required bool ok, String? error}) async {
    if (requestId == null || requestId.isEmpty || _web == null || !mounted) return;
    final js = 'window.__gildStudioAck && window.__gildStudioAck(${jsonEncode(requestId)}, ${ok ? 'true' : 'false'}, ${jsonEncode(error ?? '')});';
    try {
      await _web!.runJavaScript(js).timeout(const Duration(seconds: 3));
    } catch (_) {}
  }

  Future<void> _bootStudio() async {
    if (!_isOriginCurrent()) {
      if (mounted) setState(() { _loading = false; _error = '활성 세션 또는 연결이 변경되었습니다'; });
      return;
    }
    final c = widget.controller;
    final profile = _origin.profile;
    final ticket = await c.refreshMediaTicket();
    if (!mounted || !_isOriginCurrent()) {
      if (mounted) setState(() { _loading = false; _error = '스튜디오 준비 중 활성 세션 또는 연결이 변경되었습니다'; });
      return;
    }
    final effMachine = _sourceMachine;
    final qp = <String, String>{
      'path': widget.path,
      'mode': widget.mode,
      if (effMachine.isNotEmpty) 'machine': effMachine,
      if (ticket != null && ticket.isNotEmpty) 'ticket': ticket,
    };
    final uri = Uri.parse('${profile.cleanBaseUrl}/api/studio').replace(queryParameters: qp);
    if (!isEmbeddedWebViewSupported) {
      if (mounted) {
        setState(() {
          _loading = false;
          _error = '현재 OS에서는 내장 미디어 웹뷰 대신 외부 브라우저에서 열기를 지원합니다.';
        });
      }
      return;
    }
    final tok = profile.token.trim();
    final headers = tok.isNotEmpty ? {'Authorization': 'Bearer $tok'} : const <String, String>{};
    final allowedOrigin = '${uri.scheme}://${uri.authority}';
    final ctrl = WebViewController()
      ..setJavaScriptMode(JavaScriptMode.unrestricted)
      ..setBackgroundColor(const Color(0xFF0F1218))
      ..addJavaScriptChannel('GildStudio', onMessageReceived: (msg) => _handleStudioMessage(msg.message))
      ..setNavigationDelegate(
        NavigationDelegate(
          onNavigationRequest: (req) {
            final target = Uri.tryParse(req.url);
            if (target == null) return NavigationDecision.prevent;
            final sameOrigin = '${target.scheme}://${target.authority}' == allowedOrigin;
            final allowedPath = target.path.contains('/api/studio') || target.path.contains('/api/media');
            return (sameOrigin && allowedPath) ? NavigationDecision.navigate : NavigationDecision.prevent;
          },
          onPageFinished: (_) { if (mounted && _isOriginCurrent()) setState(() => _loading = false); },
          onWebResourceError: (err) {
            if (err.isForMainFrame == false || !mounted || !_isOriginCurrent()) return;
            setState(() { _loading = false; _error = err.description; });
          },
        ),
      );
    await ctrl.loadRequest(uri, headers: headers);
    if (!mounted || !_isOriginCurrent()) {
      if (mounted) setState(() { _loading = false; _error = '스튜디오 로드 중 활성 세션 또는 연결이 변경되었습니다'; });
      return;
    }
    setState(() => _web = ctrl);
  }

  Future<void> _handleStudioMessage(String raw) async {
    String? requestId;
    try {
      final decoded = jsonDecode(raw);
      if (decoded is! Map<String, dynamic>) return;
      requestId = decoded['requestId'] is String ? decoded['requestId'] as String : null;
      if (_busy || _closed) {
        await _ackStudio(requestId, ok: false, error: '이미 처리 중입니다');
        return;
      }
      if (decoded['type'] == 'close') {
        if (!_isOriginCurrent()) {
          await _ackStudio(requestId, ok: false, error: '활성 세션 또는 연결이 변경되었습니다');
          return;
        }
        _busy = true;
        try {
          _closed = true;
          await _ackStudio(requestId, ok: true);
          if (mounted && _isOriginCurrent()) widget.onCompleted?.call();
        } finally {
          _busy = false;
        }
        return;
      }
      final c = widget.controller;
      if (!_isOriginCurrent()) {
        if (mounted) {
          ScaffoldMessenger.maybeOf(context)?.showSnackBar(
            const SnackBar(content: Text('스튜디오를 연 세션과 현재 활성 세션이 달라 저장하지 않았습니다'), duration: Duration(seconds: 3)),
          );
        }
        await _ackStudio(requestId, ok: false, error: '활성 세션 또는 연결이 변경되었습니다');
        return;
      }
      _busy = true;
      try {
        final uploaded = <String>[];
        final hasUploads = '${decoded['png'] ?? ''}'.trim().isNotEmpty || '${decoded['mask'] ?? ''}'.trim().isNotEmpty;
        if (hasUploads && !_origin.demoMode) {
          if (_origin.address.isEmpty || _origin.address.startsWith('dori://')) {
            throw StateError('활성 에이전트 세션이 없어 스튜디오 이미지를 업로드할 수 없습니다');
          }
          final stem = widget.title.replaceAll(RegExp(r'[^A-Za-z0-9._-]+'), '_');
          final stamp = DateTime.now().millisecondsSinceEpoch;
          for (final pair in [('png', '$stem-$stamp-review.png'), ('mask', '$stem-$stamp-review.mask.png')]) {
            final b64 = '${decoded[pair.$1] ?? ''}'.trim();
            if (b64.isEmpty) continue;
            if (!mounted || !_isOriginCurrent()) {
              throw StateError('업로드 중 활성 세션 또는 연결이 변경되었습니다');
            }
            final up = await c.uploadMediaBase64(_origin.address, pair.$2, b64);
            if (up == null || up.trim().isEmpty) {
              throw StateError('스튜디오 이미지 업로드 실패 (${pair.$2})');
            }
            uploaded.add(up.trim());
          }
        }
        if (!mounted || !_isOriginCurrent()) {
          throw StateError('세션이 변경되어 드래프트를 업데이트하지 않았습니다');
        }
        final nextDraft = formatMobileStudioDraft(c.currentDraft, decoded, uploadedPaths: uploaded);
        c.updateDraft(nextDraft);
        HapticFeedback.mediumImpact();
        ScaffoldMessenger.maybeOf(context)?.showSnackBar(
          const SnackBar(content: Text('편집 피드백이 컴포저 드래프트에 추가되었습니다'), duration: Duration(seconds: 2)),
        );
        _closed = true;
        await _ackStudio(requestId, ok: true);
        if (mounted && _isOriginCurrent()) widget.onCompleted?.call();
      } finally {
        _busy = false;
      }
    } catch (err) {
      await _ackStudio(requestId, ok: false, error: '$err');
      if (mounted) {
        ScaffoldMessenger.maybeOf(context)?.showSnackBar(
          SnackBar(content: Text('스튜디오 저장 실패: $err'), duration: const Duration(seconds: 3)),
        );
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    final p = HerdrPalette.of(context);
    if (_web != null) {
      return Stack(
        key: const Key('media-studio-webview-pane'),
        children: [
          Positioned.fill(child: WebViewWidget(controller: _web!)),
          if (_loading) Positioned(top: 0, left: 0, right: 0, child: LinearProgressIndicator(minHeight: 2, color: p.accent, backgroundColor: p.hairline)),
          if (_error != null)
            Positioned(
              left: 12,
              right: 12,
              bottom: 12,
              child: Container(
                padding: const EdgeInsets.all(10),
                decoration: BoxDecoration(color: p.surface, borderRadius: BorderRadius.circular(8), border: Border.all(color: p.red)),
                child: Text('스튜디오 로드 오류: $_error', style: TextStyle(color: p.fg, fontSize: 12)),
              ),
            ),
        ],
      );
    }
    final label = switch (widget.mode) {
      'audio' => '오디오 파형 · 구간 편집 스튜디오',
      'video' => '영상 키프레임 · 마크업 스튜디오',
      'model3d' => '3D 메쉬 · 리깅 · 본 인스펙터',
      _ => '이미지 마크업 스튜디오',
    };
    return Center(
      key: const Key('media-studio-headless-fallback'),
      child: Padding(
        padding: const EdgeInsets.all(20),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            Icon(mediaArtifactIcon(widget.mode), size: 42, color: p.accent),
            const SizedBox(height: 10),
            Text(label, style: TextStyle(color: p.fg, fontSize: 14, fontWeight: FontWeight.w700)),
            const SizedBox(height: 6),
            Text(widget.title, maxLines: 2, overflow: TextOverflow.ellipsis, textAlign: TextAlign.center, style: TextStyle(color: p.muted, fontSize: 12)),
          ],
        ),
      ),
    );
  }
}
