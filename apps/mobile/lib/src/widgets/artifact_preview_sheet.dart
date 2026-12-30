import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import '../app_controller.dart';
import '../media_e2ee_cache.dart';
import '../theme.dart';
import '../viewport_layout.dart';
import 'html_artifact_viewer.dart';
import 'image_markup_editor.dart';
import 'markdown_view.dart';
import 'media_studio_viewer.dart';
import 'right_inspector_drawer.dart';

final RegExp _kImgExtRe = RegExp(r'\.(png|jpe?g|gif|webp|bmp|svg)(?:\?.*)?$', caseSensitive: false);

bool _isImageArtifact(Map<String, dynamic> a) {
  if (a['kind'] == 'image') return true;
  final p = (a['path'] ?? a['name'] ?? '').toString();
  return _kImgExtRe.hasMatch(p);
}

String artifactIdentityKey(String path, String? machine, {String? fallbackMachine}) {
  final effMachine = (machine != null && machine.trim().isNotEmpty)
      ? machine.trim()
      : (fallbackMachine ?? '').trim();
  return '$effMachine|${path.trim()}';
}

List<Map<String, dynamic>> buildNavigableArtifacts(
  HerdrAppController controller, {
  required String currentPath,
  required String currentTitle,
  required String? currentMachine,
  required bool imagesOnly,
  bool currentMachinePinned = false,
}) {
  final fallbackMachine = (controller.activeSession?.machine ?? '').trim();
  final raw = sortArtifactsNewestFirst(controller.inspector?.artifacts ?? const []);
  final filtered = <Map<String, dynamic>>[];
  final seen = <String>{};
  for (final a in raw) {
    final p = (a['path'] ?? '').toString().trim();
    if (p.isEmpty) continue;
    final rawMach = (a['machine'] ?? '').toString().trim();
    final effMach = rawMach.isNotEmpty ? rawMach : fallbackMachine;
    final key = artifactIdentityKey(p, effMach);
    if (seen.contains(key)) continue;
    if (imagesOnly && !_isImageArtifact(a)) continue;
    seen.add(key);
    final norm = Map<String, dynamic>.from(a)
      ..['path'] = p
      ..['machine'] = effMach
      ..['machinePinned'] = true;
    filtered.add(norm);
  }
  final trimmedCurPath = currentPath.trim();
  final curEffMach = currentMachinePinned
      ? (currentMachine ?? '').trim()
      : ((currentMachine ?? '').trim().isNotEmpty ? currentMachine!.trim() : fallbackMachine);
  final curKey = artifactIdentityKey(trimmedCurPath, curEffMach);
  if (trimmedCurPath.isNotEmpty && !seen.contains(curKey)) {
    filtered.insert(0, {
      'path': trimmedCurPath,
      'name': currentTitle,
      'kind': imagesOnly || _kImgExtRe.hasMatch(trimmedCurPath)
          ? 'image'
          : (isHtmlArtifactPath(trimmedCurPath) ? 'html' : 'markdown'),
      'machine': curEffMach,
      'machinePinned': true,
    });
  }
  return filtered;
}

String _imageUrlFor(HerdrAppController controller, String path, String? machine, {bool machinePinned = false}) {
  final effMachine = machinePinned
      ? ((machine != null && machine.trim().isNotEmpty) ? machine.trim() : null)
      : ((machine != null && machine.trim().isNotEmpty) ? machine.trim() : controller.activeSession?.machine);
  final qp = Uri(queryParameters: {'path': path, if (effMachine != null && effMachine.isNotEmpty) 'machine': effMachine}).query;
  return '${controller.activeProfile.cleanBaseUrl}/api/image?$qp';
}

Map<String, String> _authHeadersFor(HerdrAppController controller) {
  final tok = controller.activeProfile.token.trim();
  return tok.isNotEmpty ? {'Authorization': 'Bearer $tok'} : const <String, String>{};
}

void showImagePreviewDialog(
  BuildContext context,
  HerdrAppController controller, {
  required String path,
  required String title,
  String? machine,
}) {
  final p = HerdrPalette.of(context);
  final vp = ViewportSpec.of(context);
  final origin = StudioOriginSnapshot.capture(controller);
  final items = buildNavigableArtifacts(
    controller,
    currentPath: path,
    currentTitle: title,
    currentMachine: machine,
    imagesOnly: true,
  );
  final fbMachine = (controller.activeSession?.machine ?? '').trim();
  final targetKey = artifactIdentityKey(path, machine, fallbackMachine: fbMachine);
  final startIdx = items.indexWhere((a) => artifactIdentityKey((a['path'] ?? '').toString(), a['machine']?.toString(), fallbackMachine: fbMachine) == targetKey);
  showDialog<void>(
    context: context,
    useSafeArea: vp.isPad,
    barrierDismissible: true,
    barrierColor: vp.isPad ? Colors.black54 : Colors.black,
    builder: (ctx) => _AdaptiveImageViewerDialog(
      controller: controller,
      origin: origin,
      items: items,
      initialIndex: startIdx >= 0 ? startIdx : 0,
      fallbackMachine: machine,
      palette: p,
      isDesktopModal: vp.isPad,
    ),
  );
}

class _AdaptiveImageViewerDialog extends StatefulWidget {
  const _AdaptiveImageViewerDialog({
    required this.controller,
    required this.origin,
    required this.items,
    required this.initialIndex,
    required this.fallbackMachine,
    required this.palette,
    required this.isDesktopModal,
  });

  final HerdrAppController controller;
  final StudioOriginSnapshot origin;
  final List<Map<String, dynamic>> items;
  final int initialIndex;
  final String? fallbackMachine;
  final HerdrPalette palette;
  final bool isDesktopModal;

  @override
  State<_AdaptiveImageViewerDialog> createState() => _AdaptiveImageViewerDialogState();
}

class _AdaptiveImageViewerDialogState extends State<_AdaptiveImageViewerDialog> {
  final TransformationController _tx = TransformationController();
  late int _index;
  double _scale = 1.0;
  double _swipeDx = 0.0;

  bool _lastOriginValid = true;

  void _onControllerChanged() {
    final valid = _isOriginCurrent();
    if (valid != _lastOriginValid && mounted) {
      setState(() => _lastOriginValid = valid);
    }
  }

  @override
  void initState() {
    super.initState();
    _index = widget.initialIndex.clamp(0, (widget.items.length - 1).clamp(0, 9999));
    _lastOriginValid = _isOriginCurrent();
    widget.controller.addListener(_onControllerChanged);
  }

  @override
  void didUpdateWidget(covariant _AdaptiveImageViewerDialog oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.controller != widget.controller) {
      oldWidget.controller.removeListener(_onControllerChanged);
      widget.controller.addListener(_onControllerChanged);
      _lastOriginValid = _isOriginCurrent();
    }
  }

  @override
  void dispose() {
    widget.controller.removeListener(_onControllerChanged);
    _tx.dispose();
    super.dispose();
  }

  bool _isOriginCurrent() => widget.origin.matches(widget.controller);

  Map<String, dynamic> get _cur => widget.items[_index];
  String get _curPath => (_cur['path'] ?? '').toString();
  String get _curTitle => (_cur['name'] ?? _curPath.split(RegExp(r'[/\\]')).last).toString();
  String? get _curMachine {
    final m = (_cur['machine'] ?? '').toString().trim();
    return m.isNotEmpty ? m : null;
  }
  bool get _curMachinePinned => _cur['machinePinned'] == true;

  void _stepItem(int delta) {
    if (widget.items.length < 2) return;
    final next = (_index + delta + widget.items.length) % widget.items.length;
    HapticFeedback.selectionClick();
    _tx.value = Matrix4.identity();
    setState(() {
      _index = next;
      _scale = 1.0;
    });
  }

  void _toggleDoubleTapZoom(Offset tapPos, Size viewport) {
    if (_scale > 1.25) {
      _tx.value = Matrix4.identity();
      setState(() => _scale = 1.0);
      return;
    }
    const next = 2.5;
    final dx = (viewport.width / 2 - tapPos.dx) * (next - 1);
    final dy = (viewport.height / 2 - tapPos.dy) * (next - 1);
    _tx.value = Matrix4.identity()
      ..translateByDouble(dx, dy, 0, 1)
      ..scaleByDouble(next, next, 1, 1);
    setState(() => _scale = next);
  }

  void _resetZoom() {
    _tx.value = Matrix4.identity();
    setState(() => _scale = 1.0);
  }

  void _stepScale(double factor) {
    final next = (_scale * factor).clamp(0.8, 6.0);
    _tx.value = Matrix4.diagonal3Values(next, next, 1.0);
    setState(() => _scale = next);
  }

  Widget _buildImageCanvas(HerdrPalette p) => LayoutBuilder(
        builder: (context, constraints) {
          if (!_isOriginCurrent()) {
            return Center(
              key: const Key('image-viewer-stale-origin'),
              child: Text('활성 세션 또는 연결이 변경되어 이미지를 표시할 수 없습니다', style: TextStyle(color: p.muted, fontSize: 12.5)),
            );
          }
          final vp = Size(constraints.maxWidth, constraints.maxHeight);
          final url = _imageUrlFor(widget.controller, _curPath, _curMachine, machinePinned: _curMachinePinned);
          final headers = _authHeadersFor(widget.controller);
          final canSwipe = widget.items.length > 1 && _scale <= 1.05;
          final inner = InteractiveViewer(
            key: const Key('image-pinch-viewer'),
            transformationController: _tx,
            minScale: 0.8,
            maxScale: 6.0,
            panEnabled: true,
            scaleEnabled: true,
            boundaryMargin: const EdgeInsets.all(80),
            clipBehavior: Clip.none,
            onInteractionStart: (d) {
              _swipeDx = 0.0;
            },
            onInteractionUpdate: (d) {
              final s = _tx.value.getMaxScaleOnAxis();
              if ((s - _scale).abs() > 0.03) setState(() => _scale = s);
              if (canSwipe && d.pointerCount == 1 && s <= 1.05) {
                _swipeDx += d.focalPointDelta.dx;
              } else {
                _swipeDx = 0.0;
              }
            },
            onInteractionEnd: (d) {
              final s = _tx.value.getMaxScaleOnAxis();
              if ((s - _scale).abs() > 0.01) setState(() => _scale = s);
              if (canSwipe && s <= 1.05) {
                final vx = d.velocity.pixelsPerSecond.dx;
                if (_swipeDx.abs() >= 64 || vx.abs() >= 420) {
                  _stepItem((_swipeDx != 0 ? _swipeDx : vx) < 0 ? 1 : -1);
                }
              }
              _swipeDx = 0.0;
            },
            child: SizedBox(
              width: constraints.maxWidth,
              height: constraints.maxHeight,
              child: widget.controller.demoMode
                  ? Center(
                      child: Column(
                        mainAxisSize: MainAxisSize.min,
                        children: [
                          Icon(Icons.image_outlined, size: 72, color: p.muted),
                          const SizedBox(height: 10),
                          Text(_curTitle, style: TextStyle(color: p.muted, fontSize: 13)),
                        ],
                      ),
                    )
                  : (widget.controller.isE2eeMediaActive
                      ? E2eeMemoryImage(
                          key: ValueKey('img-e2ee-$_curPath'),
                          cache: widget.controller.mediaCache,
                          profile: widget.controller.activeProfile,
                          pathWithQuery: widget.controller.buildImageApiPath(_curPath, _curMachine, machinePinned: _curMachinePinned),
                          fetcher: widget.controller.effectiveMediaFetcher,
                          fit: BoxFit.contain,
                          width: constraints.maxWidth,
                          height: constraints.maxHeight,
                          loadingBuilder: (_) => Center(child: CircularProgressIndicator(color: p.accent, strokeWidth: 2.5)),
                          errorBuilder: (_, _) => Center(
                            key: const Key('e2ee-image-error-placeholder'),
                            child: Padding(
                              padding: const EdgeInsets.all(24),
                              child: Text('암호화 이미지를 불러올 수 없습니다 (무결성 검증 또는 권한 확인)', textAlign: TextAlign.center, style: TextStyle(color: p.red, fontSize: 13)),
                            ),
                          ),
                        )
                      : Image.network(
                          url,
                          key: ValueKey('img-net-$_curPath'),
                          headers: headers,
                          fit: BoxFit.contain,
                          width: constraints.maxWidth,
                          height: constraints.maxHeight,
                          loadingBuilder: (_, child, progress) {
                            if (progress == null) return child;
                            final frac = progress.expectedTotalBytes != null && progress.expectedTotalBytes! > 0
                                ? progress.cumulativeBytesLoaded / progress.expectedTotalBytes!
                                : null;
                            return Center(child: CircularProgressIndicator(value: frac, color: p.accent, strokeWidth: 2.5));
                          },
                          errorBuilder: (_, _, _) => Center(
                            child: Padding(
                              padding: const EdgeInsets.all(24),
                              child: Text('이미지를 불러올 수 없습니다 (오프라인 또는 권한 확인)', textAlign: TextAlign.center, style: TextStyle(color: p.red, fontSize: 13)),
                            ),
                          ),
                        )),
            ),
          );
          return GestureDetector(
            behavior: HitTestBehavior.translucent,
            onDoubleTapDown: (d) => _toggleDoubleTapZoom(d.localPosition, vp),
            child: inner,
          );
        },
      );

  Widget _navCluster(Color fgColor, Color mutedColor) {
    if (widget.items.length < 2) return const SizedBox.shrink();
    return Row(
      mainAxisSize: MainAxisSize.min,
      children: [
        IconButton(
          key: const Key('img-viewer-prev-btn'),
          tooltip: '이전 아티팩트',
          visualDensity: VisualDensity.compact,
          onPressed: () => _stepItem(-1),
          icon: Icon(Icons.chevron_left_rounded, color: fgColor, size: 22),
        ),
        Text(
          '${_index + 1}/${widget.items.length}',
          key: const Key('img-viewer-counter'),
          style: TextStyle(color: mutedColor, fontSize: 11.5, fontFamily: 'monospace', fontWeight: FontWeight.w700),
        ),
        IconButton(
          key: const Key('img-viewer-next-btn'),
          tooltip: '다음 아티팩트',
          visualDensity: VisualDensity.compact,
          onPressed: () => _stepItem(1),
          icon: Icon(Icons.chevron_right_rounded, color: fgColor, size: 22),
        ),
      ],
    );
  }

  @override
  Widget build(BuildContext context) {
    final p = widget.palette;
    if (widget.isDesktopModal) {
      final sz = MediaQuery.sizeOf(context);
      final modalW = (sz.width * 0.84).clamp(540.0, 1040.0);
      final modalH = (sz.height * 0.84).clamp(420.0, 760.0);
      return Dialog(
        key: const Key('desktop-image-modal-dialog'),
        backgroundColor: p.chrome,
        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(14), side: BorderSide(color: p.border)),
        clipBehavior: Clip.antiAlias,
        child: SizedBox(
          key: const Key('desktop-image-modal-box'),
          width: modalW,
          height: modalH,
          child: Column(
            children: [
              Container(
                height: 44,
                padding: const EdgeInsets.fromLTRB(14, 0, 8, 0),
                decoration: BoxDecoration(color: p.chrome, border: Border(bottom: BorderSide(color: p.border))),
                child: Row(
                  children: [
                    Icon(Icons.image_outlined, size: 16, color: p.accent),
                    const SizedBox(width: 8),
                    Expanded(child: Text(_curTitle, maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(color: p.fg, fontSize: 13, fontWeight: FontWeight.w600))),
                    _navCluster(p.fg, p.muted),
                    IconButton(tooltip: '축소', icon: Icon(Icons.remove_rounded, size: 17, color: p.muted), onPressed: () => _stepScale(1 / 1.25)),
                    Text('${(_scale * 100).round()}%', style: TextStyle(color: p.fg, fontSize: 11.5, fontFamily: 'monospace', fontWeight: FontWeight.w700)),
                    IconButton(tooltip: '확대', icon: Icon(Icons.add_rounded, size: 17, color: p.muted), onPressed: () => _stepScale(1.25)),
                    TextButton(onPressed: _resetZoom, child: const Text('Fit', style: TextStyle(fontSize: 11.5))),
                    IconButton(
                      tooltip: '마크업 · 피드백',
                      onPressed: () {
                        if (!widget.origin.matches(widget.controller)) {
                          ScaffoldMessenger.maybeOf(context)?.showSnackBar(
                            const SnackBar(content: Text('활성 세션이 변경되어 마크업을 열 수 없습니다'), duration: Duration(seconds: 3)),
                          );
                          return;
                        }
                        final path = _curPath;
                        final title = _curTitle;
                        final mach = _curMachine;
                        final pinned = _curMachinePinned;
                        Navigator.of(context).pop();
                        showArtifactPreviewSheet(context, widget.controller, p, title, path, mach, openImageMarkup: true, machinePinned: pinned, origin: widget.origin);
                      },
                      icon: Icon(Icons.edit_outlined, color: p.accent, size: 17),
                    ),
                    IconButton(
                      tooltip: '주소 복사',
                      onPressed: () {
                        Clipboard.setData(ClipboardData(text: _curPath));
                        ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text('주소 복사됨: $_curPath'), duration: const Duration(seconds: 2)));
                      },
                      icon: Icon(Icons.content_copy_rounded, color: p.muted, size: 17),
                    ),
                    IconButton(
                      key: const Key('desktop-image-close-btn'),
                      tooltip: '닫기',
                      onPressed: () => Navigator.of(context).pop(),
                      icon: Icon(Icons.close_rounded, color: p.fg, size: 19),
                    ),
                  ],
                ),
              ),
              Expanded(child: Container(color: p.bg, child: _buildImageCanvas(p))),
            ],
          ),
        ),
      );
    }
    return Dialog.fullscreen(
      key: const Key('fullscreen-image-viewer-dialog'),
      backgroundColor: Colors.black,
      child: Stack(
        children: [
          Positioned.fill(child: _buildImageCanvas(p)),
          Positioned(
            top: 0,
            left: 0,
            right: 0,
            child: Container(
              decoration: BoxDecoration(
                gradient: LinearGradient(
                  begin: Alignment.topCenter,
                  end: Alignment.bottomCenter,
                  colors: [Colors.black.withValues(alpha: 0.78), Colors.black.withValues(alpha: 0.0)],
                ),
              ),
              child: SafeArea(
                bottom: false,
                child: Padding(
                  padding: const EdgeInsets.fromLTRB(12, 4, 6, 10),
                  child: Row(
                    children: [
                      Expanded(
                        child: Text(_curTitle, maxLines: 1, overflow: TextOverflow.ellipsis, style: const TextStyle(color: Colors.white, fontSize: 13.5, fontWeight: FontWeight.w600)),
                      ),
                      _navCluster(Colors.white, Colors.white70),
                      if (_scale > 1.05)
                        TextButton(
                          onPressed: _resetZoom,
                          child: Text('${(_scale * 100).round()}%', style: const TextStyle(color: Colors.white, fontSize: 12, fontWeight: FontWeight.w700)),
                        ),
                      IconButton(
                        tooltip: '마크업 · 피드백',
                        onPressed: () {
                          if (!widget.origin.matches(widget.controller)) {
                            ScaffoldMessenger.maybeOf(context)?.showSnackBar(
                              const SnackBar(content: Text('활성 세션이 변경되어 마크업을 열 수 없습니다'), duration: Duration(seconds: 3)),
                            );
                            return;
                          }
                          final path = _curPath;
                          final title = _curTitle;
                          final mach = _curMachine;
                          final pinned = _curMachinePinned;
                          Navigator.of(context).pop();
                          showArtifactPreviewSheet(context, widget.controller, p, title, path, mach, openImageMarkup: true, machinePinned: pinned, origin: widget.origin);
                        },
                        icon: const Icon(Icons.edit_outlined, color: Colors.white, size: 19),
                      ),
                      IconButton(
                        tooltip: '주소 복사',
                        onPressed: () {
                          Clipboard.setData(ClipboardData(text: _curPath));
                          ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text('주소 복사됨: $_curPath'), duration: const Duration(seconds: 2)));
                        },
                        icon: const Icon(Icons.content_copy_rounded, color: Colors.white70, size: 19),
                      ),
                      IconButton(
                        key: const Key('fullscreen-image-close-btn'),
                        tooltip: '닫기',
                        onPressed: () => Navigator.of(context).pop(),
                        icon: const Icon(Icons.close_rounded, color: Colors.white, size: 22),
                      ),
                    ],
                  ),
                ),
              ),
            ),
          ),
        ],
      ),
    );
  }
}

void showArtifactPreviewSheet(
  BuildContext context,
  HerdrAppController controller,
  HerdrPalette p,
  String title,
  String path,
  String? machine, {
  bool requestFeedback = false,
  bool openImageMarkup = false,
  bool machinePinned = false,
  StudioOriginSnapshot? origin,
}) {
  final effOrigin = origin ?? StudioOriginSnapshot.capture(controller);
  final effOpenMarkup = openImageMarkup && effOrigin.matches(controller);
  final items = buildNavigableArtifacts(
    controller,
    currentPath: path,
    currentTitle: title,
    currentMachine: machine,
    imagesOnly: false,
    currentMachinePinned: machinePinned,
  );
  final fbMachine = (controller.activeSession?.machine ?? '').trim();
  final targetKey = artifactIdentityKey(path, machine, fallbackMachine: machinePinned ? '' : fbMachine);
  final startIdx = items.indexWhere((a) => artifactIdentityKey((a['path'] ?? '').toString(), a['machine']?.toString(), fallbackMachine: a['machinePinned'] == true ? '' : fbMachine) == targetKey);
  showModalBottomSheet<void>(
    context: context,
    isScrollControlled: true,
    enableDrag: false,
    backgroundColor: p.chrome,
    shape: const RoundedRectangleBorder(borderRadius: BorderRadius.vertical(top: Radius.circular(14))),
    builder: (ctx) => _ArtifactPreviewSheetBody(
      controller: controller,
      origin: effOrigin,
      palette: p,
      items: items,
      initialIndex: startIdx >= 0 ? startIdx : 0,
      fallbackMachine: machine,
      requestFeedback: requestFeedback,
      initialImageMarkup: effOpenMarkup,
    ),
  );
}

class _ArtifactPreviewSheetBody extends StatefulWidget {
  const _ArtifactPreviewSheetBody({
    required this.controller,
    required this.origin,
    required this.palette,
    required this.items,
    required this.initialIndex,
    required this.fallbackMachine,
    required this.requestFeedback,
    this.initialImageMarkup = false,
  });

  final HerdrAppController controller;
  final StudioOriginSnapshot origin;
  final HerdrPalette palette;
  final List<Map<String, dynamic>> items;
  final int initialIndex;
  final String? fallbackMachine;
  final bool requestFeedback;
  final bool initialImageMarkup;

  @override
  State<_ArtifactPreviewSheetBody> createState() => _ArtifactPreviewSheetBodyState();
}

class _ArtifactPreviewSheetBodyState extends State<_ArtifactPreviewSheetBody> {
  final TextEditingController _commentCtrl = TextEditingController();
  final Map<String, String> _commentDraftsByKey = <String, String>{};
  final Map<String, int> _draftRevByKey = <String, int>{};
  bool _syncingComment = false;
  final TransformationController _imgTx = TransformationController();
  double _imgScale = 1.0;
  late int _index;
  late bool _imageMarkupMode;
  Future<String>? _docFuture;
  double _headerSwipeDx = 0.0;
  late final StudioOriginSnapshot _origin;
  bool _lastOriginValid = true;

  bool _isOriginCurrent() => _origin.matches(widget.controller);

  void _onControllerChanged() {
    final valid = _isOriginCurrent();
    if (valid != _lastOriginValid && mounted) {
      setState(() {
        _lastOriginValid = valid;
        if (!valid) _imageMarkupMode = false;
      });
    }
  }

  @override
  void initState() {
    super.initState();
    _origin = widget.origin;
    _index = widget.initialIndex.clamp(0, (widget.items.length - 1).clamp(0, 9999));
    _lastOriginValid = _isOriginCurrent();
    _imageMarkupMode = widget.initialImageMarkup && _lastOriginValid;
    _commentCtrl.addListener(_onCommentChanged);
    widget.controller.addListener(_onControllerChanged);
    _loadCurrent();
  }

  @override
  void didUpdateWidget(covariant _ArtifactPreviewSheetBody oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.controller != widget.controller) {
      oldWidget.controller.removeListener(_onControllerChanged);
      widget.controller.addListener(_onControllerChanged);
      _lastOriginValid = _isOriginCurrent();
    }
  }

  void _onCommentChanged() {
    if (_syncingComment) return;
    final k = _curDraftKey;
    _commentDraftsByKey[k] = _commentCtrl.text;
    _draftRevByKey[k] = (_draftRevByKey[k] ?? 0) + 1;
  }

  @override
  void dispose() {
    widget.controller.removeListener(_onControllerChanged);
    _commentCtrl.removeListener(_onCommentChanged);
    _commentCtrl.dispose();
    _imgTx.dispose();
    super.dispose();
  }

  void _resetSheetZoom() {
    _imgTx.value = Matrix4.identity();
    if (_imgScale != 1.0) setState(() => _imgScale = 1.0);
  }

  void _toggleSheetDoubleTap(Offset tap, Size vp) {
    if (_imgScale > 1.08) {
      _resetSheetZoom();
      return;
    }
    const target = 2.5;
    final dx = (vp.width / 2 - tap.dx * target).clamp(-(vp.width * (target - 1)), 0.0);
    final dy = (vp.height / 2 - tap.dy * target).clamp(-(vp.height * (target - 1)), 0.0);
    _imgTx.value = Matrix4.identity()..translateByDouble(dx, dy, 0.0, 1.0)..scaleByDouble(target, target, 1.0, 1.0);
    setState(() => _imgScale = target);
  }

  bool _dismissed = false;
  bool _submittingReview = false;

  void _closeOwnSheet() {
    if (_dismissed || !mounted) return;
    final route = ModalRoute.of(context);
    if (route == null || !route.isCurrent) return;
    _dismissed = true;
    Navigator.of(context).pop();
  }

  Future<void> _submitReview(String action, {required String comment}) async {
    if (_submittingReview || _dismissed) return;
    if (!_isOriginCurrent()) {
      ScaffoldMessenger.maybeOf(context)?.showSnackBar(
        const SnackBar(content: Text('열린 세션 또는 연결이 변경되어 리뷰를 전송하지 않았습니다'), duration: Duration(seconds: 3)),
      );
      return;
    }
    final title = _curTitle;
    final path = _curPath;
    final submittedKey = _curDraftKey;
    final submittedRaw = _commentCtrl.text;
    final submittedRev = _draftRevByKey[submittedKey] ?? 0;
    _commentDraftsByKey[submittedKey] = submittedRaw;
    setState(() => _submittingReview = true);
    try {
      final ok = await widget.controller
          .submitArtifactReview(action: action, artifactName: title, artifactPath: path, comment: comment)
          .catchError((_) => false);
      if (!mounted || !_isOriginCurrent()) return;
      final messenger = ScaffoldMessenger.maybeOf(context);
      final stillOnKey = _curDraftKey == submittedKey;
      final unchanged = (_draftRevByKey[submittedKey] ?? 0) == submittedRev &&
          (stillOnKey ? _commentCtrl.text == submittedRaw : (_commentDraftsByKey[submittedKey] ?? '') == submittedRaw);
      if (ok && unchanged) {
        _commentDraftsByKey.remove(submittedKey);
        if (stillOnKey) {
          _syncingComment = true;
          try {
            _commentCtrl.clear();
          } finally {
            _syncingComment = false;
          }
          _closeOwnSheet();
        }
      }
      final msg = action == 'approve'
          ? (ok ? '승인 전송됨: $title' : '승인 전송 실패')
          : (ok ? (comment.isEmpty ? '수정 요청 전송됨' : '리뷰 의견 전송됨') : '전송 실패');
      messenger?.showSnackBar(SnackBar(content: Text(msg)));
    } finally {
      if (mounted) setState(() => _submittingReview = false);
    }
  }

  Map<String, dynamic> get _cur => widget.items[_index];
  String get _curPath => (_cur['path'] ?? '').toString();
  String get _curTitle => (_cur['name'] ?? _curPath.split(RegExp(r'[/\\]')).last).toString();
  String? get _curMachine {
    final m = (_cur['machine'] ?? '').toString().trim();
    return m.isNotEmpty ? m : null;
  }
  bool get _curMachinePinned => _cur['machinePinned'] == true;
  String get _mediaKind => mediaArtifactKind(_cur);
  bool get _isRichMedia => _mediaKind.isNotEmpty;
  bool get _isImg => !_isRichMedia && _isImageArtifact(_cur);
  bool get _isHtml => !_isImg && !_isRichMedia && (isHtmlArtifactMap(_cur) || isHtmlArtifactPath(_curPath));

  void _loadCurrent() {
    if (_isImg || _isRichMedia) {
      _docFuture = null;
    } else if (!_isOriginCurrent()) {
      _docFuture = Future<String>.value('활성 세션이 변경되어 미리보기를 불러오지 않았습니다.');
    } else {
      _docFuture = widget.controller.readArtifactPreview(_curPath, machine: _curMachine, machinePinned: _curMachinePinned);
    }
  }

  String get _curDraftKey => artifactIdentityKey(_curPath, _curMachine);

  void _stepItem(int delta) {
    if (widget.items.length < 2) return;
    HapticFeedback.selectionClick();
    _commentDraftsByKey[_curDraftKey] = _commentCtrl.text;
    _imgTx.value = Matrix4.identity();
    setState(() {
      _imgScale = 1.0;
      _imageMarkupMode = false;
      _index = (_index + delta + widget.items.length) % widget.items.length;
      final restored = _commentDraftsByKey[_curDraftKey] ?? '';
      _syncingComment = true;
      try {
        _commentCtrl.value = TextEditingValue(text: restored, selection: TextSelection.collapsed(offset: restored.length));
      } finally {
        _syncingComment = false;
      }
      _loadCurrent();
    });
  }

  @override
  Widget build(BuildContext context) {
    final p = widget.palette;
    final c = widget.controller;
    final canReview = !_isImg && !_isRichMedia && _isOriginCurrent() && c.activeSession != null && !c.activeSession!.isDori;
    final multi = widget.items.length > 1;
    final mediaBadge = mediaArtifactBadge(_mediaKind);

    return Padding(
      padding: EdgeInsets.only(bottom: MediaQuery.of(context).viewInsets.bottom),
      child: FractionallySizedBox(
        heightFactor: 0.84,
        child: Column(
          children: [
            GestureDetector(
              key: const Key('artifact-sheet-header'),
              behavior: HitTestBehavior.translucent,
              onHorizontalDragStart: multi ? (_) => _headerSwipeDx = 0.0 : null,
              onHorizontalDragUpdate: multi ? (d) => _headerSwipeDx += d.delta.dx : null,
              onHorizontalDragEnd: multi
                  ? (d) {
                      final vx = d.primaryVelocity ?? 0.0;
                      if (_headerSwipeDx.abs() < 44 && vx.abs() < 260) return;
                      _stepItem((_headerSwipeDx != 0 ? _headerSwipeDx : vx) < 0 ? 1 : -1);
                    }
                  : null,
              child: Padding(
                padding: const EdgeInsets.fromLTRB(14, 10, 8, 8),
                child: Row(children: [
                  Icon(
                    _isRichMedia
                        ? mediaArtifactIcon(_mediaKind)
                        : (_isImg ? Icons.image_outlined : (_isHtml ? Icons.language_rounded : Icons.description_outlined)),
                    size: 16,
                    color: (widget.requestFeedback || _isImg || _isHtml || _isRichMedia) ? p.accent : p.muted,
                  ),
                  const SizedBox(width: 6),
                  Expanded(
                    child: Text(
                      _curTitle,
                      key: const Key('artifact-sheet-title'),
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: TextStyle(color: p.fg, fontSize: 13.5, fontWeight: FontWeight.w700),
                    ),
                  ),
                  if (_isImg) ...[
                    const SizedBox(width: 4),
                    TextButton.icon(
                      key: const Key('artifact-sheet-markup-toggle'),
                      onPressed: () {
                      if (!_imageMarkupMode && !_isOriginCurrent()) {
                        ScaffoldMessenger.maybeOf(context)?.showSnackBar(
                          const SnackBar(content: Text('활성 세션이 변경되어 마크업을 열 수 없습니다'), duration: Duration(seconds: 3)),
                        );
                        return;
                      }
                      setState(() => _imageMarkupMode = !_imageMarkupMode);
                    },
                      icon: Icon(_imageMarkupMode ? Icons.image_outlined : Icons.edit_outlined, size: 14, color: p.accent),
                      label: Text(_imageMarkupMode ? '원본' : '마크업', style: TextStyle(color: p.accent, fontSize: 11.5, fontWeight: FontWeight.w700)),
                    ),
                  ],
                  if (_isHtml || mediaBadge.isNotEmpty) ...[
                    const SizedBox(width: 6),
                    Container(
                      key: Key(_isHtml ? 'artifact-sheet-html-badge' : 'artifact-sheet-media-badge'),
                      padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 2),
                      decoration: BoxDecoration(
                        color: p.tonalWash,
                        borderRadius: BorderRadius.circular(5),
                        border: Border.all(color: p.hairline),
                      ),
                      child: Text(
                        _isHtml ? 'HTML' : mediaBadge,
                        style: TextStyle(
                          color: p.fg,
                          fontSize: 10,
                          fontFamily: 'monospace',
                          fontWeight: FontWeight.w700,
                          letterSpacing: 0.4,
                        ),
                      ),
                    ),
                  ],
                  if (multi) ...[
                    IconButton(
                      key: const Key('artifact-sheet-prev-btn'),
                      tooltip: '이전 아티팩트',
                      visualDensity: VisualDensity.compact,
                      onPressed: () => _stepItem(-1),
                      icon: Icon(Icons.chevron_left_rounded, color: p.fg, size: 20),
                    ),
                    Text(
                      '${_index + 1}/${widget.items.length}',
                      key: const Key('artifact-sheet-counter'),
                      style: TextStyle(color: p.muted, fontSize: 11, fontFamily: 'monospace', fontWeight: FontWeight.w700),
                    ),
                    IconButton(
                      key: const Key('artifact-sheet-next-btn'),
                      tooltip: '다음 아티팩트',
                      visualDensity: VisualDensity.compact,
                      onPressed: () => _stepItem(1),
                      icon: Icon(Icons.chevron_right_rounded, color: p.fg, size: 20),
                    ),
                  ],
                  IconButton(onPressed: _closeOwnSheet, icon: Icon(Icons.close_rounded, color: p.muted, size: 18)),
                ]),
              ),
            ),
            Divider(height: 1, color: p.border),
            Expanded(
              child: (_isImg && _imageMarkupMode)
                  ? NativeImageMarkupEditor(
                      key: ValueKey('sheet-native-markup-$_curMachinePinned-$_curMachine-$_curPath'),
                      controller: c,
                      path: _curPath,
                      title: _curTitle,
                      machine: _curMachine,
                      machinePinned: _curMachinePinned,
                      origin: _origin,
                      onCompleted: _closeOwnSheet,
                    )
                  : _isRichMedia
                  ? MediaStudioViewer(
                      key: ValueKey('sheet-studio-$_curMachinePinned-$_curMachine-$_curPath-$_mediaKind-$_imageMarkupMode'),
                      controller: c,
                      path: _curPath,
                      title: _curTitle,
                      mode: _mediaKind,
                      machine: _curMachine,
                      machinePinned: _curMachinePinned,
                      origin: _origin,
                      onCompleted: _closeOwnSheet,
                    )
                  : (_isImg
                  ? LayoutBuilder(
                      builder: (_, box) {
                        final vp = Size(box.maxWidth, box.maxHeight);
                        return Stack(children: [
                          Positioned.fill(
                            child: GestureDetector(
                              behavior: HitTestBehavior.translucent,
                              onDoubleTapDown: (d) => _toggleSheetDoubleTap(d.localPosition, vp),
                              child: InteractiveViewer(
                                key: const Key('sheet-image-pinch-viewer'),
                                transformationController: _imgTx,
                                minScale: 0.8,
                                maxScale: 6.0,
                                panEnabled: true,
                                scaleEnabled: true,
                                boundaryMargin: const EdgeInsets.all(64),
                                onInteractionUpdate: (_) {
                                  final s = _imgTx.value.getMaxScaleOnAxis();
                                  if ((s - _imgScale).abs() > 0.03) setState(() => _imgScale = s);
                                },
                                onInteractionEnd: (_) {
                                  final s = _imgTx.value.getMaxScaleOnAxis();
                                  if ((s - _imgScale).abs() > 0.01) setState(() => _imgScale = s);
                                },
                                child: SizedBox(
                                  width: box.maxWidth,
                                  height: box.maxHeight,
                                  child: !_isOriginCurrent()
                                      ? Center(
                                          key: const Key('sheet-image-stale-origin'),
                                          child: Text('활성 세션 또는 연결이 변경되어 미리보기를 표시할 수 없습니다', style: TextStyle(color: p.muted, fontSize: 12.5)),
                                        )
                                      : (c.demoMode
                                      ? Center(
                                          child: Column(
                                            mainAxisSize: MainAxisSize.min,
                                            children: [
                                              Icon(Icons.image_outlined, size: 64, color: p.muted),
                                              const SizedBox(height: 8),
                                              Text(_curTitle, style: TextStyle(color: p.muted, fontSize: 12.5)),
                                            ],
                                          ),
                                        )
                                      : (c.isE2eeMediaActive
                                          ? E2eeMemoryImage(
                                              key: ValueKey('sheet-e2ee-img-$_curPath'),
                                              cache: c.mediaCache,
                                              profile: c.activeProfile,
                                              pathWithQuery: c.buildImageApiPath(_curPath, _curMachine, machinePinned: _curMachinePinned),
                                              fetcher: c.effectiveMediaFetcher,
                                              fit: BoxFit.contain,
                                              width: box.maxWidth,
                                              height: box.maxHeight,
                                              errorBuilder: (_, _) => Center(
                                                key: const Key('e2ee-image-error-placeholder'),
                                                child: Text('암호화 이미지를 불러올 수 없습니다', style: TextStyle(color: p.red, fontSize: 12.5)),
                                              ),
                                            )
                                          : Image.network(
                                              _imageUrlFor(c, _curPath, _curMachine, machinePinned: _curMachinePinned),
                                              key: ValueKey('sheet-img-$_curPath'),
                                              headers: _authHeadersFor(c),
                                              fit: BoxFit.contain,
                                              width: box.maxWidth,
                                              height: box.maxHeight,
                                              errorBuilder: (_, _, _) => Center(child: Text('이미지를 불러올 수 없습니다', style: TextStyle(color: p.red, fontSize: 12.5))),
                                            ))),
                                ),
                              ),
                            ),
                          ),
                          if (_imgScale > 1.05)
                            Positioned(
                              right: 10,
                              bottom: 10,
                              child: InkWell(
                                key: const Key('sheet-image-zoom-reset'),
                                onTap: _resetSheetZoom,
                                borderRadius: BorderRadius.circular(999),
                                child: Container(
                                  padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 4),
                                  decoration: BoxDecoration(
                                    color: p.bg.withValues(alpha: 0.88),
                                    borderRadius: BorderRadius.circular(999),
                                    border: Border.all(color: p.border),
                                  ),
                                  child: Text('${(_imgScale * 100).round()}% · 리셋', style: TextStyle(color: p.fg, fontSize: 11, fontFamily: 'monospace', fontWeight: FontWeight.w700)),
                                ),
                              ),
                            ),
                        ]);
                      },
                    )
                  : FutureBuilder<String>(
                      key: ValueKey('sheet-doc-$_curPath'),
                      future: _docFuture,
                      builder: (_, snap) => !_isOriginCurrent()
                          ? Center(
                              key: const Key('sheet-doc-stale-origin'),
                              child: Padding(
                                padding: const EdgeInsets.all(16),
                                child: Text('활성 세션 또는 연결이 변경되어 미리보기를 표시할 수 없습니다', style: TextStyle(color: p.muted, fontSize: 12.5)),
                              ),
                            )
                          : snap.connectionState == ConnectionState.waiting
                          ? const Center(child: CircularProgressIndicator(strokeWidth: 2))
                          : snap.hasError
                              ? Padding(padding: const EdgeInsets.all(16), child: Text('아티팩트를 불러오지 못했습니다 (오프라인 또는 권한 확인 필요): ${snap.error}', style: TextStyle(color: p.red, fontSize: 12.5)))
                              : _isHtml
                                  ? HtmlArtifactViewer(
                                      key: ValueKey('sheet-html-$_curPath'),
                                      htmlContent: snap.data ?? '',
                                      title: _curTitle,
                                      path: _curPath,
                                      controller: c,
                                      machine: _curMachine,
                                    )
                                  : SingleChildScrollView(padding: const EdgeInsets.all(14), child: MarkdownBlockView(text: snap.data ?? '')),
                    )),
            ),
            if (canReview) ...[
              Divider(height: 1, color: p.border),
              Padding(
                padding: const EdgeInsets.fromLTRB(12, 8, 12, 12),
                child: Row(children: [
                  Expanded(
                    child: TextField(
                      controller: _commentCtrl,
                      style: TextStyle(color: p.fg, fontSize: 12),
                      decoration: InputDecoration(
                        hintText: '리뷰 코멘트 입력 (선택)…',
                        hintStyle: TextStyle(color: p.dim, fontSize: 11.5),
                        isDense: true,
                        filled: true,
                        fillColor: p.bg,
                        border: OutlineInputBorder(borderRadius: BorderRadius.circular(8), borderSide: BorderSide(color: p.border)),
                      ),
                    ),
                  ),
                  const SizedBox(width: 6),
                  FilledButton(
                    onPressed: _submittingReview ? null : () => _submitReview('approve', comment: _commentCtrl.text),
                    child: const Text('승인', style: TextStyle(fontSize: 12)),
                  ),
                  const SizedBox(width: 4),
                  OutlinedButton(
                    onPressed: _submittingReview
                        ? null
                        : () {
                            final cmt = _commentCtrl.text.trim();
                            _submitReview(cmt.isEmpty ? 'reject' : 'comment', comment: cmt);
                          },
                    child: const Text('리뷰', style: TextStyle(fontSize: 12)),
                  ),
                ]),
              ),
            ],
          ],
        ),
      ),
    );
  }
}
