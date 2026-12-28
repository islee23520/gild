import 'dart:convert';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:webview_flutter/webview_flutter.dart';
import '../app_controller.dart';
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
  final p2 = (int v) => v.toString().padLeft(2, '0');
  final p3 = (int v) => v.toString().padLeft(3, '0');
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
    if (note.isNotEmpty) lines.add(note);
  }
  for (final up in uploadedPaths) {
    lines.add('Attached: $up');
  }
  return lines.where((l) => l.trim().isNotEmpty).join('\n');
}

class MediaStudioViewer extends StatefulWidget {
  const MediaStudioViewer({
    super.key,
    required this.controller,
    required this.path,
    required this.title,
    required this.mode,
    this.machine,
    this.onCompleted,
  });

  final HerdrAppController controller;
  final String path;
  final String title;
  final String mode;
  final String? machine;
  final VoidCallback? onCompleted;

  @override
  State<MediaStudioViewer> createState() => _MediaStudioViewerState();
}

class _MediaStudioViewerState extends State<MediaStudioViewer> {
  WebViewController? _web;
  bool _loading = true;
  String? _error;

  bool get _hasNativeWebView => WebViewPlatform.instance != null;

  @override
  void initState() {
    super.initState();
    if (_hasNativeWebView && !widget.controller.demoMode) {
      _bootStudio();
    } else {
      _loading = false;
    }
  }

  Future<void> _bootStudio() async {
    final c = widget.controller;
    final profile = c.activeProfile;
    final ticket = await c.api.refreshMediaTicket(profile);
    final effMachine = (widget.machine ?? '').trim().isNotEmpty ? widget.machine!.trim() : (c.activeSession?.machine ?? '');
    final qp = <String, String>{
      'path': widget.path,
      'mode': widget.mode,
      if (effMachine.isNotEmpty) 'machine': effMachine,
      if (ticket != null && ticket.isNotEmpty) 'ticket': ticket,
    };
    final uri = Uri.parse('${profile.cleanBaseUrl}/api/studio').replace(queryParameters: qp);
    final tok = profile.token.trim();
    final headers = tok.isNotEmpty ? {'Authorization': 'Bearer $tok'} : const <String, String>{};
    if (!mounted) return;
    final ctrl = WebViewController()
      ..setJavaScriptMode(JavaScriptMode.unrestricted)
      ..setBackgroundColor(const Color(0xFF0F1218))
      ..addJavaScriptChannel('GildStudio', onMessageReceived: (msg) => _handleStudioMessage(msg.message))
      ..setNavigationDelegate(
        NavigationDelegate(
          onPageFinished: (_) { if (mounted) setState(() => _loading = false); },
          onWebResourceError: (err) {
            if (err.isForMainFrame == false || !mounted) return;
            setState(() { _loading = false; _error = err.description; });
          },
        ),
      );
    await ctrl.loadRequest(uri, headers: headers);
    if (mounted) setState(() => _web = ctrl);
  }

  Future<void> _handleStudioMessage(String raw) async {
    try {
      final decoded = jsonDecode(raw);
      if (decoded is! Map<String, dynamic>) return;
      if (decoded['type'] == 'close') {
        widget.onCompleted?.call();
        return;
      }
      final c = widget.controller;
      final uploaded = <String>[];
      final addr = c.activeAddress;
      if (addr != null && addr.isNotEmpty && !addr.startsWith('dori://')) {
        final stem = widget.title.replaceAll(RegExp(r'[^A-Za-z0-9._-]+'), '_');
        final stamp = DateTime.now().millisecondsSinceEpoch;
        for (final pair in [('png', '$stem-$stamp-review.png'), ('mask', '$stem-$stamp-review.mask.png')]) {
          final b64 = '${decoded[pair.$1] ?? ''}'.trim();
          if (b64.isEmpty) continue;
          try {
            final res = await c.api.postJson(c.activeProfile, '/api/upload', {'address': addr, 'name': pair.$2, 'dataBase64': b64});
            final up = '${res['path'] ?? ''}'.trim();
            if (up.isNotEmpty) uploaded.add(up);
          } catch (_) {}
        }
      }
      final nextDraft = formatMobileStudioDraft(c.currentDraft, decoded, uploadedPaths: uploaded);
      c.updateDraft(nextDraft);
      HapticFeedback.mediumImpact();
      if (mounted) {
        ScaffoldMessenger.maybeOf(context)?.showSnackBar(
          const SnackBar(content: Text('편집 피드백이 컴포저 드래프트에 추가되었습니다'), duration: Duration(seconds: 2)),
        );
      }
      widget.onCompleted?.call();
    } catch (_) {}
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
