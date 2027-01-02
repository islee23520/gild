import 'dart:async';
import 'dart:io' show Platform;
import 'package:flutter/foundation.dart' show ValueListenable;
import 'package:flutter/material.dart';
import 'package:flutter/scheduler.dart';
import 'package:flutter/services.dart';
import 'package:xterm/xterm.dart';
import '../api_client.dart';
import '../app_controller.dart';
import '../desktop_platform.dart';
import '../input_keys.dart';
import '../pty_socket.dart';
import '../terminal_graphics.dart';
import '../terminal_viewport.dart';
import '../theme.dart';
import '../viewport_layout.dart';
import 'keybar_settings_sheet.dart';
import 'terminal_direct_input.dart';
import 'terminal_graphics_overlay.dart';
import 'terminal_keybar.dart';
import 'terminal_selection_overlay.dart';

/// Herdr/Ovis-parity mobile PTY terminal:
/// - Exact monospace cell metrics + `autoResize: false` to eliminate garbled ANSI TUI wrapping.
/// - Default `화면 맞춤 (Fit)` mode fits full desktop cols to phone width with smooth 2D pinch-zoom (1x..3.5x) & double-tap zoom.
/// - One-tap `폰 폭 (Reflow)` mode sends real PTY resize (`TIOCSWINSZ`) for native mobile-width reflow.
/// - Korean-IME-safe single-line input bar + sticky-modifier Ovis KeyBar.
class NativeTerminalView extends StatefulWidget {
  const NativeTerminalView({
    super.key,
    required this.controller,
    this.viewport,
    this.overrideAddress,
    this.embedded = false,
    this.paused = false,
    this.resizeDeferredCount,
  });
  final HerdrAppController controller;
  final ViewportSpec? viewport;
  final String? overrideAddress;
  final bool embedded;
  final bool paused;
  final ValueListenable<int>? resizeDeferredCount;

  @override
  State<NativeTerminalView> createState() => _NativeTerminalViewState();
}

class _NativeTerminalViewState extends State<NativeTerminalView> with WidgetsBindingObserver {
  static const double _fitBaseFont = 13.0;
  late final Terminal _terminal;
  late final TerminalController _termCtrl;
  late final PtySocketClient _pty;
  final GlobalKey<TerminalViewState> _termViewKey = GlobalKey<TerminalViewState>();
  final GlobalKey<TerminalDirectInputState> _directInputKey = GlobalKey<TerminalDirectInputState>();
  final FocusNode _focusNode = FocusNode(canRequestFocus: false, skipTraversal: true);
  final FocusNode _directFocus = FocusNode();
  final FocusNode _imeFocus = FocusNode();
  final ValueNotifier<String> _composingText = ValueNotifier<String>('');
  final TextEditingController _imeCtrl = TextEditingController();
  final ScrollController _vScroll = ScrollController();
  final TransformationController _zoomCtrl = TransformationController();
  final TouchLineAccumulator _lineAcc = TouchLineAccumulator();
  final Map<int, Offset> _pointers = {};
  final TerminalGraphicsParser _gfxParser = TerminalGraphicsParser();
  final List<TerminalInlineImage> _inlineImages = [];

  static const int _kMaxPendingPtyChunks = 64;
  static const int _kMaxPendingPtyChars = 1024;
  final List<String> _pendingPtyInput = <String>[];
  int _pendingPtyInputChars = 0;
  bool _pendingPtyOverflowed = false;
  int _ptyConnGen = 0;
  String _pendingPtyAddr = '';
  int _pendingPtyGen = 0;
  String _attachedProfileKey = '';
  bool _attachedLivePty = false;
  bool _connectingManual = false;

  String _attachedAddr = '', _lastFallback = '';
  PtyLinkState _linkState = PtyLinkState.disconnected;
  int _cols = 80, _rows = 28, _desktopCols = 100, _desktopRows = 34;
  int _lastSentCols = 0, _lastSentRows = 0;
  bool _fitWidth = false, _ctrlArmed = false, _ctrlLocked = false, _altArmed = false;
  bool _scrolledUp = false, _pinching = false, _directInput = false, _imeOpen = false, _receivedPty = false;
  bool _selectionMode = false, _draggingSelectionHandle = false;
  double _zoomFontSize = 12.5, _pinchStartSize = 12.5, _pinchStartDist = 0, _fitZoomScale = 1.0;
  double _lastViewportW = 390.0, _lastViewportH = 560.0;
  double _lastKeyboardInset = 0.0;
  double _cachedCellFont = -1;
  ({double w, double h}) _cachedCell = (w: 7.5, h: 16.0);
  int _cachedThemeSig = 0;
  TerminalTheme? _cachedTermTheme;
  double _cachedStyleFont = -1;
  TerminalStyle? _cachedTermStyle;
  bool _hadSelection = false;
  final StringBuffer _pendingPtyBuf = StringBuffer();
  bool _ptyFlushScheduled = false;
  int _lastInputMs = 0;
  int _lastPtyFlushMs = 0;
  Timer? _badgeTimer;
  Timer? _resizeDebounce;
  bool _deferredResizeMajor = false;
  bool _pendingForceRepaint = false;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    _directInput = isDesktopHost;
    _imeOpen = false;
    _zoomFontSize = widget.controller.terminalFontSize;
    _fitWidth = isDesktopHost ? false : widget.controller.terminalFitWidth;
    _fitZoomScale = widget.controller.terminalFitZoom;
    if (_fitWidth && _fitZoomScale > 1.01) {
      _zoomCtrl.value = Matrix4.diagonal3Values(_fitZoomScale, _fitZoomScale, 1.0);
    }
    _termCtrl = TerminalController()..addListener(_onSelectionChanged);
    _terminal = Terminal(maxLines: 5000)..onOutput = _dispatchTerminalInput;
    _vScroll.addListener(_onVScroll);
    widget.controller.channels.chrome.addListener(_syncSession);
    widget.controller.channels.feed.addListener(_syncDisplayPrefs);
    widget.resizeDeferredCount?.addListener(_onResizeDeferredChanged);
    _pty = PtySocketClient(
      sessionProvider: (profile) async {
        final live = widget.controller.liveTransport;
        if (live is HttpHerdrTransport &&
            (live.isE2eeActive(profile) || live.isE2eeRequired(profile))) {
          return live.ensureE2eeSession(profile);
        }
        return null;
      },
      onData: (chunk) {
        if (!mounted) return;
        if (!_receivedPty) {
          _receivedPty = true;
          _gfxParser.reset();
          _inlineImages.clear();
          _pendingPtyBuf.clear();
          _terminal.write('\x1b[2J\x1b[H');
        }
        _enqueuePtyChunk(chunk);
      },
      onMeta: (cols, rows, dCols, dRows) {
        if (!mounted) return;
        setState(() {
          _desktopCols = dCols;
          _desktopRows = dRows;
          if (_fitWidth) {
            _cols = cols;
            _rows = rows;
          }
        });
        if (_fitWidth) {
          _terminal.resize(cols, rows);
        } else {
          _lastSentCols = 0;
          _lastSentRows = 0;
          _applyMobileReflow();
        }
      },
      onState: (st, err) {
        if (!mounted) return;
        setState(() => _linkState = st);
        if (st == PtyLinkState.connecting) {
          if (_connectingManual) {
            _connectingManual = false;
          } else if (_attachedLivePty) {
            // Automatic retry backoff started a new attempt -> invalidate stale paste/input controls,
            // while preserving _pendingPtyOverflowed until genuine PtyLinkState.live.
            _ptyConnGen += 1;
            _resetInputControls(resetOverflow: false);
          }
        } else if (st == PtyLinkState.live) {
          _connectingManual = false;
          _flushPendingPtyInput();
          if (!_fitWidth) {
            _lastSentCols = 0;
            _lastSentRows = 0;
            _applyMobileReflow();
          }
        } else if (st == PtyLinkState.disconnected || st == PtyLinkState.error) {
          _connectingManual = false;
          _clearPendingPtyInput(resetOverflow: false);
        }
      },
    );
    _syncSession();
  }

  @override
  void didUpdateWidget(covariant NativeTerminalView oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.controller != widget.controller) {
      oldWidget.controller.channels.chrome.removeListener(_syncSession);
      oldWidget.controller.channels.feed.removeListener(_syncDisplayPrefs);
      widget.controller.channels.chrome.addListener(_syncSession);
      widget.controller.channels.feed.addListener(_syncDisplayPrefs);
    }
    if (oldWidget.resizeDeferredCount != widget.resizeDeferredCount) {
      oldWidget.resizeDeferredCount?.removeListener(_onResizeDeferredChanged);
      widget.resizeDeferredCount?.addListener(_onResizeDeferredChanged);
    }
    if (widget.paused && !oldWidget.paused && _imeFocus.hasFocus) {
      _imeFocus.unfocus();
    }
    final wasKbVisible = oldWidget.viewport?.keyboardVisible ?? false;
    final isKbVisible = widget.viewport?.keyboardVisible ?? false;
    if (wasKbVisible && !isKbVisible) {
      _onSoftKeyboardDismissed(fromDidUpdateWidget: true);
    }
    _syncDisplayPrefs();
    _syncSession();
  }

  @override
  void didChangeMetrics() {
    if (!mounted) return;
    final inset = View.maybeOf(context)?.viewInsets.bottom ?? 0.0;
    final dismissed = _lastKeyboardInset > 0 && inset <= 0;
    _lastKeyboardInset = inset;
    if (dismissed) {
      _onSoftKeyboardDismissed();
    }
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    widget.controller.channels.chrome.removeListener(_syncSession);
    widget.controller.channels.feed.removeListener(_syncDisplayPrefs);
    widget.resizeDeferredCount?.removeListener(_onResizeDeferredChanged);
    _termCtrl.removeListener(_onSelectionChanged);
    _badgeTimer?.cancel(); _resizeDebounce?.cancel(); _pty.dispose(); _termCtrl.dispose();
    _focusNode.dispose(); _directFocus.dispose(); _imeFocus.dispose(); _composingText.dispose(); _imeCtrl.dispose();
    _vScroll.dispose(); _zoomCtrl.dispose();
    super.dispose();
  }

  void _syncDisplayPrefs() {
    if (!mounted || _pinching) return;
    final c = widget.controller;
    final fontChanged = (c.terminalFontSize - _zoomFontSize).abs() >= 0.05;
    final fitChanged = c.terminalFitWidth != _fitWidth;
    final zoomChanged = (c.terminalFitZoom - _fitZoomScale).abs() >= 0.02;
    if (!fontChanged && !fitChanged && !zoomChanged) return;
    setState(() {
      _zoomFontSize = c.terminalFontSize;
      _fitWidth = c.terminalFitWidth;
      _fitZoomScale = c.terminalFitZoom;
      if (_fitWidth) {
        _zoomCtrl.value = _fitZoomScale > 1.01 ? Matrix4.diagonal3Values(_fitZoomScale, _fitZoomScale, 1.0) : Matrix4.identity();
      } else {
        _zoomCtrl.value = Matrix4.identity();
      }
    });
    if (!_fitWidth && (fontChanged || fitChanged)) {
      _lastSentCols = 0;
      _lastSentRows = 0;
      _applyMobileReflow();
    } else if (_fitWidth && fitChanged) {
      _lastSentCols = _desktopCols;
      _lastSentRows = _desktopRows;
      setState(() { _cols = _desktopCols; _rows = _desktopRows; });
      _terminal.resize(_desktopCols, _desktopRows);
      if (_linkState == PtyLinkState.live && _isAttachmentCurrent()) _pty.sendResize(_desktopCols, _desktopRows);
    }
  }

  ({double w, double h}) _measureCell(double fontSize) {
    if ((fontSize - _cachedCellFont).abs() < 0.01) return _cachedCell;
    final tp = TextPainter(
      text: TextSpan(text: 'MMMMMMMMMM', style: TextStyle(fontSize: fontSize, height: 1.25, fontFamily: 'monospace')),
      textDirection: TextDirection.ltr,
      textScaler: TextScaler.noScaling,
    )..layout();
    _cachedCellFont = fontSize;
    _cachedCell = (w: (tp.width / 10.0).clamp(4.0, 24.0), h: tp.height.clamp(8.0, 42.0));
    return _cachedCell;
  }

  void _onVScroll() {
    if (!mounted || !_vScroll.hasClients) return;
    final up = (_vScroll.position.maxScrollExtent - _vScroll.offset) > 40;
    if (up != _scrolledUp) setState(() => _scrolledUp = up);
  }

  void _clearPendingPtyInput({bool resetOverflow = true}) {
    _pendingPtyInput.clear();
    _pendingPtyInputChars = 0;
    if (resetOverflow) _pendingPtyOverflowed = false;
    _pendingPtyAddr = '';
    _pendingPtyGen = 0;
  }

  void _enqueuePendingPtyInput(String data) {
    if (data.isEmpty || _attachedAddr.isEmpty) return;
    if (_pendingPtyAddr != _attachedAddr || _pendingPtyGen != _ptyConnGen) {
      _clearPendingPtyInput(resetOverflow: false);
      _pendingPtyAddr = _attachedAddr;
      _pendingPtyGen = _ptyConnGen;
    }
    if (_pendingPtyOverflowed) return;
    if (_pendingPtyInput.length >= _kMaxPendingPtyChunks ||
        _pendingPtyInputChars + data.length > _kMaxPendingPtyChars) {
      // Abort the pending buffer rather than executing a silently truncated command on connect.
      _pendingPtyInput.clear();
      _pendingPtyInputChars = 0;
      _pendingPtyOverflowed = true;
      if (mounted) {
        ScaffoldMessenger.maybeOf(context)
          ?..hideCurrentSnackBar()
          ..showSnackBar(const SnackBar(
            content: Text('터미널 연결 대기 입력 버퍼를 초과했습니다. 연결 완료 후 다시 입력하세요.'),
            duration: Duration(seconds: 2),
          ));
      }
      return;
    }
    _pendingPtyInput.add(data);
    _pendingPtyInputChars += data.length;
  }

  bool _isAttachmentCurrent() {
    final c = widget.controller;
    return _attachedAddr.isNotEmpty &&
        _attachedAddr == _targetAddress &&
        _attachedProfileKey.isNotEmpty &&
        _profileIdentityOf(c, _attachedAddr) == _attachedProfileKey;
  }

  void _flushPendingPtyInput() {
    if (_pendingPtyOverflowed || _pendingPtyInput.isEmpty) {
      _clearPendingPtyInput();
      return;
    }
    if (_pendingPtyAddr != _attachedAddr ||
        _pendingPtyGen != _ptyConnGen ||
        !_isAttachmentCurrent()) {
      _clearPendingPtyInput();
      return;
    }
    final queued = List<String>.from(_pendingPtyInput);
    _clearPendingPtyInput();
    for (final chunk in queued) {
      _pty.sendInput(chunk);
    }
  }

  String _profileIdentityOf(HerdrAppController c, [String? addr]) {
    final http = c.liveTransport is HttpHerdrTransport ? c.liveTransport as HttpHerdrTransport : null;
    final hostId = http?.currentHostId(c.activeProfile) ?? '';
    final effAddr = (addr ?? _targetAddress).trim();
    var machine = '';
    if (effAddr.isNotEmpty) {
      for (final t in c.terminals) {
        if (t.address == effAddr) {
          machine = (t.machine ?? '').trim();
          break;
        }
      }
      if (machine.isEmpty && effAddr == (c.activeAddress ?? '').trim()) {
        machine = (c.activeSession?.machine ?? '').trim();
      }
    }
    return '${c.activeProfile.cleanBaseUrl}|${c.activeProfile.token}|$hostId|$machine';
  }

  bool _canLivePtyFor(HerdrAppController c, String addr) =>
      !c.demoMode && c.liveTransport is HttpHerdrTransport && addr.isNotEmpty && !addr.startsWith('dori://');

  void _connectPtyForAddress(String addr, {required bool resetOverflow}) {
    final c = widget.controller;
    if (!_canLivePtyFor(c, addr)) return;
    _ptyConnGen += 1;
    _connectingManual = true;
    _attachedLivePty = true;
    _resetInputControls(resetOverflow: resetOverflow);
    _attachedProfileKey = _profileIdentityOf(c, addr);
    final http = c.liveTransport as HttpHerdrTransport;
    _pty.connect(
      c.activeProfile,
      addr,
      requireE2ee: http.isE2eeRequired(c.activeProfile),
      hostId: http.currentHostId(c.activeProfile),
    );
  }

  void _resetInputControls({bool resetOverflow = true}) { _clearPendingPtyInput(resetOverflow: resetOverflow); _imeCtrl.clear(); _directInputKey.currentState?.resetBuffer(); _ctrlArmed = false; _ctrlLocked = false; _altArmed = false; _selectionMode = false; }

  void _onSelectionChanged() {
    final hasSel = _termCtrl.selection != null;
    if (!hasSel && !_hadSelection) return;
    _hadSelection = hasSel;
    if (mounted) setState(() {});
  }

  TerminalTheme _resolveTermTheme(HerdrPalette p) {
    final sig = Object.hash(p.bg, p.fg, p.accent, p.yellow);
    if (_cachedTermTheme != null && _cachedThemeSig == sig) return _cachedTermTheme!;
    _cachedThemeSig = sig;
    return _cachedTermTheme = buildOvisTerminalTheme(p);
  }

  TerminalStyle _resolveTermStyle(double fontSize) {
    if (_cachedTermStyle != null && (_cachedStyleFont - fontSize).abs() < 0.005) return _cachedTermStyle!;
    _cachedStyleFont = fontSize;
    return _cachedTermStyle = TerminalStyle(fontSize: fontSize, height: 1.25, fontFamily: 'monospace');
  }

  void _enqueuePtyChunk(String chunk) {
    if (chunk.isEmpty) return;
    _pendingPtyBuf.write(chunk);
    // Leading-edge immediate flush for interactive keystroke echoes (up to 600ms WAN/mesh RTT)
    // and first-arrival small chunks; coalesce sustained bursty TUI redraws into 1 VSync frame.
    final nowMs = DateTime.now().millisecondsSinceEpoch;
    final interactiveEcho = (nowMs - _lastInputMs) < 600;
    final leadingEdgeSmall = _pendingPtyBuf.length <= 2048 && (nowMs - _lastPtyFlushMs) >= 16;
    if (_pendingPtyBuf.length >= 32768 || interactiveEcho || leadingEdgeSmall) {
      _flushPendingPty();
      return;
    }
    if (_ptyFlushScheduled) return;
    _ptyFlushScheduled = true;
    SchedulerBinding.instance.scheduleFrameCallback((_) {
      _ptyFlushScheduled = false;
      if (mounted) _flushPendingPty();
    });
  }

  void _flushPendingPty() {
    if (_pendingPtyBuf.isEmpty) return;
    final merged = _pendingPtyBuf.toString();
    _pendingPtyBuf.clear();
    _lastPtyFlushMs = DateTime.now().millisecondsSinceEpoch;
    _writeParsedChunk(merged);
  }

  void _writeParsedChunk(String rawChunk, {bool notifyUi = true, bool allowQueryReplies = true}) {
    final res = _gfxParser.feed(rawChunk);
    if (allowQueryReplies && _linkState == PtyLinkState.live && _isAttachmentCurrent()) {
      for (final reply in res.queryReplies) {
        _pty.sendInput(reply);
      }
    }
    var gfxChanged = false;
    if (res.clearedScreen && _inlineImages.isNotEmpty) {
      _inlineImages.clear();
      gfxChanged = true;
    }
    for (final del in res.deletes) {
      if (del.all) {
        if (_inlineImages.isNotEmpty) {
          _inlineImages.clear();
          gfxChanged = true;
        }
      } else if (del.imageId != null) {
        final before = _inlineImages.length;
        _inlineImages.removeWhere((img) => img.imageId == del.imageId);
        if (_inlineImages.length != before) gfxChanged = true;
      }
    }
    if (res.cleanText.isNotEmpty) {
      _terminal.write(res.cleanText);
    }
    if (res.images.isNotEmpty) {
      final anchorCol = _terminal.buffer.cursorX.clamp(0, (_cols - 1).clamp(0, 512));
      final anchorRow = _terminal.buffer.absoluteCursorY.clamp(0, 100000);
      for (final img in res.images) {
        _inlineImages.add(img.withAnchor(col: anchorCol, row: anchorRow));
      }
      while (_inlineImages.length > 24) {
        _inlineImages.removeAt(0);
      }
      gfxChanged = true;
    }
    if (gfxChanged && notifyUi && mounted) setState(() {});
  }

  String _selectedText() {
    final sel = _termCtrl.selection;
    if (sel == null) return '';
    try {
      return _terminal.buffer.getText(sel).trimRight();
    } catch (_) {
      return '';
    }
  }

  Future<void> _copySelection() async {
    final text = _selectedText();
    if (text.isEmpty) return;
    await Clipboard.setData(ClipboardData(text: text));
    HapticFeedback.lightImpact();
    _termCtrl.clearSelection();
    if (mounted) {
      setState(() => _selectionMode = false);
      ScaffoldMessenger.of(context)
        ..hideCurrentSnackBar()
        ..showSnackBar(SnackBar(content: Text('터미널 텍스트 복사됨 (${text.length}자)'), duration: const Duration(milliseconds: 1400)));
    }
  }

  void _quoteSelectionToChat() {
    final text = _selectedText();
    if (text.isEmpty) return;
    final c = widget.controller;
    final sender = c.activeSession?.name.isNotEmpty == true ? c.activeSession!.name : 'Terminal';
    c.setQuoteReply(sender: sender, role: 'Terminal', text: text);
    _termCtrl.clearSelection();
    if (mounted) setState(() => _selectionMode = false);
    c.setViewMode(ChatViewMode.chat);
  }

  void _openImageGallery([int initialIndex = 0]) {
    if (_inlineImages.isEmpty) return;
    showTerminalImageGallery(context, images: List<TerminalInlineImage>.from(_inlineImages), controller: widget.controller, initialIndex: initialIndex);
  }

  String get _targetAddress {
    final ov = (widget.overrideAddress ?? '').trim();
    return ov.isNotEmpty ? ov : (widget.controller.activeAddress ?? '');
  }

  void _syncSession() {
    final c = widget.controller, addr = _targetAddress;
    final profileKey = _profileIdentityOf(c, addr);
    final targetChanged = addr != _attachedAddr || profileKey != _attachedProfileKey;
    final canLivePty = _canLivePtyFor(c, addr);
    final sameRaw = c.turnsAddress == addr ? c.rawScreen : '';
    if (!canLivePty) {
      if (_attachedLivePty || _linkState != PtyLinkState.disconnected) {
        _attachedLivePty = false;
        _ptyConnGen += 1;
        _pendingPtyBuf.clear();
        _ptyFlushScheduled = false;
        _pty.disconnect();
        _resetInputControls(resetOverflow: targetChanged);
      }
      final raw = sameRaw.trim().isEmpty ? '(터미널 화면 출력이 비어 있습니다)' : sameRaw;
      if (targetChanged || raw != _lastFallback) {
        if (targetChanged) _resetInputControls(resetOverflow: true);
        _attachedAddr = addr; _attachedProfileKey = profileKey; _lastFallback = raw;
        _gfxParser.reset();
        _inlineImages.clear();
        _terminal.write('\x1b[2J\x1b[H');
        _writeParsedChunk(raw.replaceAll('\r\n', '\n').replaceAll('\n', '\r\n'), notifyUi: false, allowQueryReplies: false);
      }
      return;
    }
    if (!_attachedLivePty || targetChanged) {
      if (_attachedLivePty || _linkState != PtyLinkState.disconnected) {
        _attachedLivePty = false;
        _ptyConnGen += 1;
        _pty.disconnect();
      }
      _termCtrl.clearSelection();
      _gfxParser.reset();
      _inlineImages.clear();
      _attachedAddr = addr; _attachedProfileKey = profileKey; _lastFallback = ''; _receivedPty = false;
      _pendingPtyBuf.clear(); _ptyFlushScheduled = false;
      _lastSentCols = 0; _lastSentRows = 0;
      _fitZoomScale = widget.controller.terminalFitZoom;
      _zoomCtrl.value = (_fitWidth && _fitZoomScale > 1.01) ? Matrix4.diagonal3Values(_fitZoomScale, _fitZoomScale, 1.0) : Matrix4.identity();
      _terminal.write('\x1b[2J\x1b[H');
      final seed = sameRaw.trim();
      if (seed.isNotEmpty) _writeParsedChunk(seed.replaceAll('\r\n', '\n').replaceAll('\n', '\r\n'), notifyUi: false, allowQueryReplies: false);
      _connectPtyForAddress(addr, resetOverflow: targetChanged);
    }
  }

  bool get _isResizeDeferred => (widget.resizeDeferredCount?.value ?? 0) > 0;

  void _onResizeDeferredChanged() {
    if (!mounted) return;
    if (_isResizeDeferred) {
      _resizeDebounce?.cancel();
      return;
    }
    // Always reconcile final viewport on release so cumulative <=2pt drags never leave stale PTY grid.
    final major = _deferredResizeMajor;
    _deferredResizeMajor = false;
    _scheduleViewportResize(majorChange: major, widthChanged: true);
  }

  void _scheduleViewportResize({
    required bool majorChange,
    required bool widthChanged,
    bool keyboardDismissed = false,
  }) {
    if (_isResizeDeferred) {
      _resizeDebounce?.cancel();
      _deferredResizeMajor = _deferredResizeMajor || majorChange;
      return;
    }
    if (_fitWidth) {
      var needRepaint = keyboardDismissed || (!widthChanged && majorChange);
      if (majorChange && widthChanged && _fitZoomScale != 1.0) {
        _zoomCtrl.value = Matrix4.identity();
        _fitZoomScale = 1.0;
        needRepaint = true;
      } else if (needRepaint && _fitZoomScale <= 1.01) {
        _zoomCtrl.value = Matrix4.identity();
      }
      if (needRepaint && mounted) {
        setState(() {});
        _forceTerminalCanvasRepaint();
      }
      return;
    }
    _resizeDebounce?.cancel();
    _pendingForceRepaint = _pendingForceRepaint || keyboardDismissed;
    final delayMs = _pendingForceRepaint ? 90 : ((_directInput || _imeOpen) ? 320 : 120);
    _resizeDebounce = Timer(Duration(milliseconds: delayMs), () {
      if (mounted && !_fitWidth) {
        final force = _pendingForceRepaint;
        _pendingForceRepaint = false;
        _applyMobileReflow(forceRepaint: force);
      }
    });
  }

  void _forceTerminalCanvasRepaint() {
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (!mounted) return;
      final state = _termViewKey.currentState;
      if (state != null) {
        try {
          state.renderTerminal.markNeedsPaint();
          return;
        } catch (_) {}
      }
      _termViewKey.currentContext?.findRenderObject()?.markNeedsPaint();
    });
    _snapScrollBottomIfFollowing();
  }

  void _snapScrollBottomIfFollowing() {
    if (_scrolledUp) return;
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (!mounted || _scrolledUp || !_vScroll.hasClients) return;
      final maxExt = _vScroll.position.maxScrollExtent;
      if ((_vScroll.offset - maxExt).abs() > 1.0) {
        _vScroll.jumpTo(maxExt);
      }
    });
  }

  void _applyMobileReflow({bool forceRepaint = false}) {
    final cell = _measureCell(_zoomFontSize);
    final grid = computeMobileGridSize(_lastViewportW, _lastViewportH, cell.w, cell.h);
    final gridChanged = grid.cols != _lastSentCols || grid.rows != _lastSentRows;
    final viewGridChanged = _cols != grid.cols || _rows != grid.rows;
    if (!gridChanged && !viewGridChanged) {
      if (forceRepaint && mounted) {
        setState(() {});
        _forceTerminalCanvasRepaint();
      }
      return;
    }
    _lastSentCols = grid.cols;
    _lastSentRows = grid.rows;
    if (viewGridChanged) {
      _terminal.resize(grid.cols, grid.rows);
      _cols = grid.cols;
      _rows = grid.rows;
    }
    if (forceRepaint && mounted) {
      setState(() {});
    }
    if (gridChanged && _linkState == PtyLinkState.live && _isAttachmentCurrent()) {
      _pty.sendResize(grid.cols, grid.rows);
    }
    if (forceRepaint) {
      _forceTerminalCanvasRepaint();
    } else {
      _snapScrollBottomIfFollowing();
    }
  }

  void _onSoftKeyboardDismissed({bool fromDidUpdateWidget = false}) {
    if (!mounted) return;
    if (_directInput) {
      if (fromDidUpdateWidget) {
        _directInput = false;
      } else {
        _directInputKey.currentState?.closeKeyboard();
        setState(() => _directInput = false);
      }
    }
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (mounted) {
        _scheduleViewportResize(majorChange: true, widthChanged: false, keyboardDismissed: true);
      }
    });
  }

  void _disarmOneShotStickyModifiers() {
    if ((_ctrlArmed && !_ctrlLocked) || _altArmed) {
      setState(() {
        _ctrlArmed = false;
        _altArmed = false;
      });
    }
  }

  String _consumeStickyModifiers(String data) {
    final out = applyStickyModifiers(data, ctrl: _ctrlArmed || _ctrlLocked, alt: _altArmed);
    _disarmOneShotStickyModifiers();
    return out;
  }

  void _emitRawTerminalOutput(String out) {
    if (out.isEmpty) return;
    _lastInputMs = DateTime.now().millisecondsSinceEpoch;
    final c = widget.controller;
    if (!c.demoMode) {
      if (!_isAttachmentCurrent()) {
        return;
      }
      if (_linkState == PtyLinkState.live) {
        _pty.sendInput(out);
        return;
      }
      if (_pendingPtyOverflowed) {
        return;
      }
      if (_linkState == PtyLinkState.connecting && _attachedAddr.isNotEmpty) {
        _enqueuePendingPtyInput(out);
        return;
      }
    }
    final hcKey = resolveHcKeyForTerminalSeq(out);
    if (hcKey != null) {
      if (!_isAttachmentCurrent() || _attachedAddr.startsWith('dori://')) return;
      final targetAddr = _attachedAddr;
      c.sendKeysTo(targetAddr, [hcKey], profile: c.activeProfile).then((ok) {
        if (ok && targetAddr == c.activeAddress) c.refreshActiveChat();
      }).catchError((_) {});
      return;
    }
    if (isControlOrEscapeSeq(out)) return;
  }

  void _dispatchTerminalInput(String data, {bool applySticky = true}) {
    if (data.isEmpty) return;
    final out = applySticky ? _consumeStickyModifiers(data) : data;
    if (out.isEmpty) return;
    final direct = _directInput ? _directInputKey.currentState : null;
    if (direct != null) {
      direct.dispatchSequence(out);
      return;
    }
    _emitRawTerminalOutput(out);
  }

  void _submitImeText(String text) {
    if (!_isAttachmentCurrent()) return;
    if (!widget.controller.demoMode && _pendingPtyOverflowed) return;
    if (text.isEmpty) { _dispatchTerminalInput('\r'); return; }
    if (!widget.controller.demoMode && (_linkState == PtyLinkState.live || _linkState == PtyLinkState.connecting)) {
      _dispatchTerminalInput('$text\r');
      return;
    }
    _disarmOneShotStickyModifiers();
    widget.controller.sendMessage(text, _attachedAddr);
  }

  Future<void> _pasteClipboard() async {
    if (!_isAttachmentCurrent()) return;
    final originAddr = _attachedAddr;
    final originProfile = _profileIdentityOf(widget.controller, originAddr);
    final originGen = _ptyConnGen;
    final txt = (await Clipboard.getData('text/plain'))?.text ?? '';
    if (!mounted || txt.isEmpty) return;
    if (!_isAttachmentCurrent() ||
        _profileIdentityOf(widget.controller, originAddr) != originProfile ||
        _attachedAddr != originAddr ||
        _ptyConnGen != originGen) {
      return;
    }
    _disarmOneShotStickyModifiers();
    _dispatchTerminalInput(txt, applySticky: false);
  }

  void _toggleDirectInput() {
    final next = !_directInput;
    setState(() {
      _directInput = next;
      if (next) _imeOpen = false;
    });
    if (next) {
      _imeFocus.unfocus();
      WidgetsBinding.instance.addPostFrameCallback((_) {
        if (!mounted || !_directInput) return;
        _directInputKey.currentState?.requestKeyboard();
      });
    } else {
      _directInputKey.currentState?.closeKeyboard();
      SystemChannels.textInput.invokeMethod('TextInput.hide');
      _onSoftKeyboardDismissed();
    }
  }

  void _toggleIme() {
    final next = !_imeOpen;
    setState(() {
      _imeOpen = next;
      if (next) _directInput = false;
    });
    if (!next) {
      _imeFocus.unfocus();
      SystemChannels.textInput.invokeMethod('TextInput.hide');
      _onSoftKeyboardDismissed();
      WidgetsBinding.instance.addPostFrameCallback((_) {
        if (mounted && !_imeOpen && !_directInput && !widget.paused && !_directFocus.hasPrimaryFocus) {
          _directFocus.requestFocus();
        }
      });
    } else {
      _directInputKey.currentState?.closeKeyboard(unfocus: true);
      _focusNode.unfocus();
      WidgetsBinding.instance.addPostFrameCallback((_) { if (mounted && _imeOpen) _imeFocus.requestFocus(); });
    }
  }

  void _jumpBottom() {
    if (_vScroll.hasClients) _vScroll.animateTo(_vScroll.position.maxScrollExtent, duration: const Duration(milliseconds: 160), curve: Curves.easeOut);
    setState(() => _scrolledUp = false);
  }

  void _showZoomBadge() {
    _badgeTimer?.cancel();
    setState(() => _pinching = true);
    _badgeTimer = Timer(const Duration(milliseconds: 850), () { if (mounted) setState(() => _pinching = false); });
  }

  void _toggleDoubleTapZoom() {
    if (!_fitWidth) return;
    final next = _fitZoomScale > 1.25 ? 1.0 : 2.0;
    _fitZoomScale = next;
    _zoomCtrl.value = Matrix4.diagonal3Values(next, next, 1.0);
    widget.controller.setTerminalFitZoom(next);
    _showZoomBadge();
  }

  void _onPtrDown(PointerDownEvent e) {
    _pointers[e.pointer] = e.position; _lineAcc.reset();
    if (!_fitWidth && _pointers.length == 2) {
      final pts = _pointers.values.toList(), dist = (pts[0] - pts[1]).distance;
      if (dist > 8) { _badgeTimer?.cancel(); _pinchStartDist = dist; _pinchStartSize = _zoomFontSize; setState(() => _pinching = true); }
    }
  }

  void _onPtrMove(PointerMoveEvent e) {
    final prev = _pointers[e.pointer]; if (prev == null) return;
    _pointers[e.pointer] = e.position;
    if (!_fitWidth && _pointers.length == 2 && _pinchStartDist > 8) {
      final pts = _pointers.values.toList(), next = computePinchFontSize(_pinchStartSize, (pts[0] - pts[1]).distance / _pinchStartDist);
      if ((next - _zoomFontSize).abs() >= 0.25 || !_pinching) { setState(() { _pinching = true; _zoomFontSize = next; }); }
      return;
    }
    if (_pointers.length != 1) return;
    final dy = e.position.dy - prev.dy;
    if (!_draggingSelectionHandle && !_selectionMode && dy.abs() > 0.5 && _terminal.isUsingAltBuffer && _linkState == PtyLinkState.live && _isAttachmentCurrent()) {
      final steps = _lineAcc.consume(dy, (_fitWidth ? _fitBaseFont : _zoomFontSize) * 1.24);
      if (steps != 0) {
        final seq = encodeSgrWheel(steps > 0 ? -1 : 1, col: 1, row: 1);
        for (var i = 0; i < steps.abs().clamp(1, 6); i++) { _pty.sendInput(seq); }
      }
    }
  }

  void _onPtrEnd(int pointer) {
    _pointers.remove(pointer);
    if (!_fitWidth && _pointers.length < 2 && _pinching) {
      _pinchStartDist = 0; widget.controller.setTerminalFontSize(_zoomFontSize);
      _applyMobileReflow();
      _showZoomBadge();
    }
  }

  Future<void> _pasteClipboardToPty() async {
    final data = await Clipboard.getData(Clipboard.kTextPlain);
    final text = data?.text ?? '';
    if (text.isNotEmpty) {
      _emitRawTerminalOutput(text);
    }
  }

  KeyEventResult _handleDesktopTerminalKey(FocusNode node, KeyEvent event) {
    if (!isDesktopHost || event is! KeyDownEvent) return KeyEventResult.ignored;
    final hw = HardwareKeyboard.instance;
    final isMac = Platform.isMacOS;
    final primaryMod = isMac ? hw.isMetaPressed : (hw.isControlPressed && hw.isShiftPressed);
    if (!primaryMod) return KeyEventResult.ignored;
    if (event.logicalKey == LogicalKeyboardKey.keyC && _termCtrl.selection != null) {
      unawaited(_copySelection());
      return KeyEventResult.handled;
    }
    if (event.logicalKey == LogicalKeyboardKey.keyV) {
      unawaited(_pasteClipboardToPty());
      return KeyEventResult.handled;
    }
    return KeyEventResult.ignored;
  }

  @override
  Widget build(BuildContext context) {
    final p = HerdrPalette.of(context);
    final isLive = _linkState == PtyLinkState.live;

    return Focus(
      canRequestFocus: false,
      onKeyEvent: _handleDesktopTerminalKey,
      child: TerminalDirectInput(
      key: _directInputKey,
      enabled: _directInput,
      hardwareKeyboard: !_imeOpen,
      paused: widget.paused,
      autofocus: !widget.embedded,
      focusNode: _directFocus,
      keyboardAppearance: Theme.of(context).brightness,
      composingNotifier: _composingText,
      consumeStickyModifiers: _consumeStickyModifiers,
      onKeyboardClosed: _onSoftKeyboardDismissed,
      onOutput: _emitRawTerminalOutput,
      child: Column(children: [
      Expanded(
        child: Container(
          key: const Key('native-terminal-screen'),
          width: double.infinity,
          color: p.bg,
          child: LayoutBuilder(builder: (context, constraints) {
            final dw = (_lastViewportW - constraints.maxWidth).abs();
            final dh = (_lastViewportH - constraints.maxHeight).abs();
            final sizeChanged = dw > 2 || dh > 2;
            final majorChange = dw > 16 || dh > 16;
            _lastViewportW = constraints.maxWidth;
            _lastViewportH = constraints.maxHeight;
            if (sizeChanged) {
              WidgetsBinding.instance.addPostFrameCallback((_) {
                if (mounted) _scheduleViewportResize(majorChange: majorChange, widthChanged: dw > 2);
              });
            }

            final activeFont = _fitWidth ? _fitBaseFont : _zoomFontSize;
            final cell = _measureCell(activeFont);
            final exactW = (_cols * cell.w + 18.0).clamp(constraints.maxWidth, 3600.0);
            final fitScale = (constraints.maxWidth / exactW).clamp(0.25, 1.0);
            final exactH = _fitWidth ? (constraints.maxHeight / fitScale).clamp(constraints.maxHeight, 3600.0) : constraints.maxHeight;

            final canvasW = _fitWidth ? exactW : constraints.maxWidth;
            final canvasH = exactH;
            final tv = MediaQuery(
              data: MediaQuery.of(context).copyWith(textScaler: TextScaler.noScaling),
              child: SizedBox(
                width: canvasW,
                height: canvasH,
                child: Stack(clipBehavior: Clip.none, children: [
                  Positioned.fill(
                    child: RepaintBoundary(
                      child: TerminalView(
                        _terminal,
                        key: _termViewKey,
                        controller: _termCtrl,
                        focusNode: _focusNode,
                        scrollController: _vScroll,
                        theme: _resolveTermTheme(p),
                        textStyle: _resolveTermStyle(activeFont),
                        padding: const EdgeInsets.fromLTRB(8, 6, 8, 6),
                        keyboardType: TextInputType.text,
                        autofocus: false,
                        autoResize: false,
                        hardwareKeyboardOnly: true,
                        deleteDetection: false,
                        onTapUp: (_, _) {
                          if (_termCtrl.selection != null) {
                            _termCtrl.clearSelection();
                            return;
                          }
                          if (!_directInput && !_imeOpen && !widget.paused && !_directFocus.hasFocus) {
                            _directFocus.requestFocus();
                          }
                        },
                      ),
                    ),
                  ),
                  if (_inlineImages.isNotEmpty)
                    Positioned.fill(
                      child: TerminalGraphicsOverlay(
                        images: _inlineImages,
                        controller: widget.controller,
                        termViewKey: _termViewKey,
                        scrollController: _vScroll,
                        cellWidth: cell.w,
                        cellHeight: cell.h,
                        canvasWidth: canvasW,
                        canvasHeight: canvasH,
                        onTapImage: _openImageGallery,
                      ),
                    ),
                  Positioned.fill(
                    child: TerminalSelectionHandlesLayer(
                      terminal: _terminal,
                      termCtrl: _termCtrl,
                      termViewKey: _termViewKey,
                      scrollController: _vScroll,
                      cellWidth: cell.w,
                      cellHeight: cell.h,
                      canvasWidth: canvasW,
                      canvasHeight: canvasH,
                      selectionMode: _selectionMode,
                      onHandleDragChanged: (dragging) {
                        if (_draggingSelectionHandle != dragging && mounted) {
                          setState(() => _draggingSelectionHandle = dragging);
                        }
                      },
                    ),
                  ),
                ]),
              ),
            );

            return Stack(children: [
              Listener(
                key: const Key('terminal-pinch-surface'), behavior: HitTestBehavior.translucent,
                onPointerDown: _onPtrDown, onPointerMove: _onPtrMove, onPointerUp: (e) => _onPtrEnd(e.pointer), onPointerCancel: (e) => _onPtrEnd(e.pointer),
                child: _fitWidth
                    ? GestureDetector(
                        onDoubleTap: _toggleDoubleTapZoom,
                        child: InteractiveViewer(
                          key: const Key('terminal-interactive-viewer'),
                          transformationController: _zoomCtrl,
                          minScale: 1.0,
                          maxScale: 3.5,
                          panEnabled: !_draggingSelectionHandle && !_selectionMode,
                          scaleEnabled: !_draggingSelectionHandle,
                          onInteractionUpdate: (_) {
                            final s = _zoomCtrl.value.getMaxScaleOnAxis();
                            if ((s - _fitZoomScale).abs() > 0.04) { _fitZoomScale = s; _showZoomBadge(); }
                          },
                          onInteractionEnd: (_) {
                            final s = _zoomCtrl.value.getMaxScaleOnAxis().clamp(1.0, 3.5);
                            _fitZoomScale = s;
                            widget.controller.setTerminalFitZoom(s);
                          },
                          child: SizedBox(
                            width: constraints.maxWidth,
                            height: constraints.maxHeight,
                            child: FittedBox(fit: BoxFit.fitWidth, alignment: Alignment.topLeft, child: tv),
                          ),
                        ),
                      )
                    : tv,
              ),
              if (!widget.controller.demoMode && !isLive)
                Positioned(
                  right: 12,
                  bottom: _scrolledUp ? 58 : 12,
                  child: Material(
                    color: p.chrome.withValues(alpha: 0.92),
                    shape: const CircleBorder(),
                    child: InkWell(
                      key: const Key('terminal-reconnect-btn'),
                      customBorder: const CircleBorder(),
                      onTap: () {
                        final a = _targetAddress;
                        final c = widget.controller;
                        if (_canLivePtyFor(c, a)) {
                          final profileKey = _profileIdentityOf(c, a);
                          final targetChanged = a != _attachedAddr || profileKey != _attachedProfileKey;
                          _attachedAddr = a;
                          _attachedProfileKey = profileKey;
                          _connectPtyForAddress(a, resetOverflow: targetChanged);
                        }
                      },
                      child: Container(
                        width: 34,
                        height: 34,
                        decoration: BoxDecoration(shape: BoxShape.circle, border: Border.all(color: p.border)),
                        child: Icon(Icons.refresh_rounded, size: 16, color: p.accent),
                      ),
                    ),
                  ),
                ),
              if (_inlineImages.isNotEmpty)
                Positioned(
                  left: 12,
                  bottom: 12,
                  child: InkWell(
                    key: const Key('terminal-images-badge'),
                    onTap: () => _openImageGallery(_inlineImages.length - 1),
                    borderRadius: BorderRadius.circular(999),
                    child: Container(
                      padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 4),
                      decoration: BoxDecoration(
                        color: p.chrome.withValues(alpha: 0.92),
                        borderRadius: BorderRadius.circular(999),
                        border: Border.all(color: p.accent.withValues(alpha: 0.55)),
                      ),
                      child: Row(mainAxisSize: MainAxisSize.min, children: [
                        Icon(Icons.image_rounded, size: 12, color: p.accent),
                        const SizedBox(width: 4),
                        Text('${_inlineImages.length}', style: TextStyle(color: p.accent, fontSize: 11, fontFamily: 'monospace', fontWeight: FontWeight.w700)),
                      ]),
                    ),
                  ),
                ),
              if (_termCtrl.selection != null)
                Positioned(
                  top: 44, left: 10, right: 10,
                  child: Center(
                    child: TerminalSelectionActionBar(
                      charCount: _selectedText().length,
                      onCopy: _copySelection,
                      onQuote: _quoteSelectionToChat,
                      onSelectAll: () => selectAllTerminalText(_terminal, _termCtrl),
                      onClear: () {
                        _termCtrl.clearSelection();
                        setState(() => _selectionMode = false);
                      },
                    ),
                  ),
                ),
              if (_pinching)
                Positioned(
                  top: 46, left: 0, right: 0,
                  child: Center(child: Container(
                    key: const Key('terminal-pinch-badge'), padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 5),
                    decoration: BoxDecoration(color: p.fg.withValues(alpha: 0.92), borderRadius: BorderRadius.circular(999)),
                    child: Text(
                      _fitWidth ? '${(_fitZoomScale * 100).round()}%' : '${_zoomFontSize.toStringAsFixed(1)} px',
                      style: TextStyle(color: p.bg, fontSize: 12, fontFamily: 'monospace', fontWeight: FontWeight.w800),
                    ),
                  )),
                ),
              if (_scrolledUp)
                Positioned(
                  right: 12, bottom: 12,
                  child: Material(
                    color: p.chrome.withValues(alpha: 0.94), shape: const CircleBorder(), elevation: 3,
                    child: InkWell(
                      key: const Key('terminal-jump-bottom'), customBorder: const CircleBorder(), onTap: _jumpBottom,
                      child: Container(width: 38, height: 38, decoration: BoxDecoration(shape: BoxShape.circle, border: Border.all(color: p.border)), child: Icon(Icons.arrow_downward_rounded, size: 18, color: p.fg)),
                    ),
                  ),
                ),
            ]);
          }),
        ),
      ),
      ValueListenableBuilder<String>(
        valueListenable: _composingText,
        builder: (_, comp, _) {
          if (comp.isEmpty) return const SizedBox.shrink();
          return Container(
            key: const Key('terminal-direct-composing-pill'),
            width: double.infinity,
            padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 4),
            decoration: BoxDecoration(
              color: p.raised,
              border: Border(top: BorderSide(color: p.accent.withValues(alpha: 0.45))),
            ),
            child: Row(
              children: [
                Icon(Icons.keyboard_rounded, size: 13, color: p.accent),
                const SizedBox(width: 6),
                Expanded(
                  child: Text(
                    comp,
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: TextStyle(color: p.fg, fontSize: 13, fontFamily: 'monospace', fontWeight: FontWeight.w600),
                  ),
                ),
              ],
            ),
          );
        },
      ),
      if (_imeOpen)
        TerminalImeInputBar(
          controller: _imeCtrl,
          focusNode: _imeFocus,
          autofocus: true,
          onSubmit: _submitImeText,
          onClose: _toggleIme,
        ),
      OvisTerminalKeyBar(
        ctrlArmed: _ctrlArmed, ctrlLocked: _ctrlLocked, altArmed: _altArmed,
        directInputOpen: _directInput, keyboardOpen: _imeOpen,
        compact: widget.embedded || (widget.viewport ?? ViewportSpec.of(context)).compactKeyBar,
        auxKeyIds: widget.controller.terminalAuxKeyIds,
        selectionMode: _selectionMode,
        onToggleSelectionMode: () => setState(() {
          _selectionMode = !_selectionMode;
          if (!_selectionMode) _termCtrl.clearSelection();
        }),
        onOpenKeySettings: () => showKeybarSettingsSheet(context, widget.controller),
        onToggleCtrl: () => setState(() { if (_ctrlLocked) { _ctrlLocked = false; _ctrlArmed = false; } else { _ctrlArmed = !_ctrlArmed; } }),
        onLockCtrl: () => setState(() { _ctrlLocked = !_ctrlLocked; _ctrlArmed = _ctrlLocked; }),
        onToggleAlt: () => setState(() => _altArmed = !_altArmed),
        onKey: (seq) => _dispatchTerminalInput(seq),
        onPaste: _pasteClipboard,
        onToggleDirectInput: _toggleDirectInput, onToggleKeyboard: _toggleIme,
      ),
    ]),
      ),
    );
  }
}
