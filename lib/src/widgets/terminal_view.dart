import 'dart:async';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:xterm/xterm.dart';
import '../api_client.dart';
import '../app_controller.dart';
import '../pty_socket.dart';
import '../terminal_viewport.dart';
import '../theme.dart';
import 'terminal_keybar.dart';

/// Ovis-parity mobile PTY terminal: two-finger pinch-to-zoom font scaling with live pill badge,
/// single-finger vertical scroll / alt-screen SGR wheel + horizontal pan, floating jump-to-bottom,
/// and compact sticky-modifier KeyBar.
class NativeTerminalView extends StatefulWidget {
  const NativeTerminalView({super.key, required this.controller});
  final HerdrAppController controller;

  @override
  State<NativeTerminalView> createState() => _NativeTerminalViewState();
}

class _NativeTerminalViewState extends State<NativeTerminalView> {
  late final Terminal _terminal;
  late final TerminalController _termCtrl;
  late final PtySocketClient _pty;
  final FocusNode _focusNode = FocusNode();
  final ScrollController _vScroll = ScrollController(), _hScroll = ScrollController();
  final TouchLineAccumulator _lineAcc = TouchLineAccumulator();
  final Map<int, Offset> _pointers = {};

  String _attachedAddr = '', _lastFallback = '';
  PtyLinkState _linkState = PtyLinkState.disconnected;
  int _cols = 100;
  bool _fitWidth = false, _ctrlArmed = false, _ctrlLocked = false, _altArmed = false;
  bool _scrolledUp = false, _pinching = false, _keyboardOpen = false, _receivedPty = false;
  double _zoomFontSize = 12.0, _pinchStartSize = 12.0, _pinchStartDist = 0, _lastViewportW = 390.0;
  Timer? _badgeTimer;

  @override
  void initState() {
    super.initState();
    _zoomFontSize = widget.controller.terminalFontSize;
    _termCtrl = TerminalController();
    _terminal = Terminal(maxLines: 5000)..onOutput = _onTerminalOutput;
    _focusNode.addListener(() { if (mounted && _keyboardOpen != _focusNode.hasFocus) setState(() => _keyboardOpen = _focusNode.hasFocus); });
    _vScroll.addListener(_onVScroll);
    _pty = PtySocketClient(
      onData: (chunk) {
        if (!mounted) return;
        if (!_receivedPty) {
          _receivedPty = true;
          _terminal.write('\x1b[2J\x1b[H');
        }
        _terminal.write(chunk);
      },
      onMeta: (cols, rows, dCols, dRows) { if (!mounted) return; setState(() { _cols = cols; }); _terminal.resize(cols, rows); },
      onState: (st, err) { if (mounted) setState(() => _linkState = st); },
    );
    _syncSession();
  }

  @override
  void didUpdateWidget(covariant NativeTerminalView oldWidget) { super.didUpdateWidget(oldWidget); _syncSession(); }

  @override
  void dispose() {
    _badgeTimer?.cancel(); _pty.dispose(); _termCtrl.dispose(); _focusNode.dispose(); _vScroll.dispose(); _hScroll.dispose();
    super.dispose();
  }

  void _onVScroll() {
    if (!mounted || !_vScroll.hasClients) return;
    final up = (_vScroll.position.maxScrollExtent - _vScroll.offset) > 40;
    if (up != _scrolledUp) setState(() => _scrolledUp = up);
  }

  void _syncSession() {
    final c = widget.controller, addr = c.activeAddress ?? '';
    final canLivePty = !c.demoMode && c.liveTransport is HttpHerdrTransport && addr.isNotEmpty && !addr.startsWith('dori://');
    if (!canLivePty) {
      final raw = c.rawScreen.trim().isEmpty ? '(터미널 화면 출력이 비어 있습니다)' : c.rawScreen;
      if (raw != _lastFallback) { _lastFallback = raw; _terminal.write('\x1b[2J\x1b[H${raw.replaceAll('\r\n', '\n').replaceAll('\n', '\r\n')}'); }
      return;
    }
    if (addr != _attachedAddr) {
      _attachedAddr = addr;
      _receivedPty = false;
      _terminal.write('\x1b[2J\x1b[H');
      final seed = c.rawScreen.trim();
      if (seed.isNotEmpty) _terminal.write(seed.replaceAll('\r\n', '\n').replaceAll('\n', '\r\n'));
      _pty.connect(c.activeProfile, addr);
    }
  }

  void _onTerminalOutput(String data) {
    if (data.isEmpty) return;
    final out = applyStickyModifiers(data, ctrl: _ctrlArmed || _ctrlLocked, alt: _altArmed);
    if ((_ctrlArmed && !_ctrlLocked) || _altArmed) setState(() { _ctrlArmed = false; _altArmed = false; });
    if (!widget.controller.demoMode && _linkState == PtyLinkState.live) { _pty.sendInput(out); return; }
    if (out == '\r' || out == '\n') { widget.controller.sendKeys(const ['enter']); }
    else if (out == '\x03') { widget.controller.sendKeys(const ['ctrl-c']); }
    else if (out == '\x1b') { widget.controller.sendKeys(const ['esc']); }
    else if (out == '\t') { widget.controller.sendKeys(const ['tab']); }
    else { widget.controller.sendMessage(out); }
  }

  Future<void> _pasteClipboard() async { final txt = (await Clipboard.getData('text/plain'))?.text ?? ''; if (txt.isNotEmpty) _onTerminalOutput(txt); }
  void _toggleKeyboard() {
    if (_focusNode.hasFocus) { _focusNode.unfocus(); SystemChannels.textInput.invokeMethod('TextInput.hide'); }
    else { _focusNode.requestFocus(); SystemChannels.textInput.invokeMethod('TextInput.show'); }
  }
  void _jumpBottom() {
    if (_vScroll.hasClients) _vScroll.animateTo(_vScroll.position.maxScrollExtent, duration: const Duration(milliseconds: 160), curve: Curves.easeOut);
    setState(() => _scrolledUp = false);
  }
  double _activeFontSize(double width) => _fitWidth ? computeFitFontSize(width, _cols) : _zoomFontSize;

  void _onPtrDown(PointerDownEvent e) {
    _pointers[e.pointer] = e.position; _lineAcc.reset();
    if (_pointers.length == 2) {
      final pts = _pointers.values.toList(), dist = (pts[0] - pts[1]).distance;
      if (dist > 8) { _badgeTimer?.cancel(); _pinchStartDist = dist; _pinchStartSize = _activeFontSize(_lastViewportW); setState(() { _pinching = true; _fitWidth = false; _zoomFontSize = _pinchStartSize; }); }
    }
  }

  void _onPtrMove(PointerMoveEvent e) {
    final prev = _pointers[e.pointer]; if (prev == null) return;
    _pointers[e.pointer] = e.position;
    if (_pointers.length == 2 && _pinchStartDist > 8) {
      final pts = _pointers.values.toList(), next = computePinchFontSize(_pinchStartSize, (pts[0] - pts[1]).distance / _pinchStartDist);
      if ((next - _zoomFontSize).abs() >= 0.25 || !_pinching) setState(() { _pinching = true; _fitWidth = false; _zoomFontSize = next; });
      return;
    }
    if (_pointers.length != 1) return;
    final dy = e.position.dy - prev.dy;
    if (dy.abs() > 0.5 && _terminal.isUsingAltBuffer && _linkState == PtyLinkState.live) {
      final steps = _lineAcc.consume(dy, _activeFontSize(_lastViewportW) * 1.24);
      if (steps != 0) {
        final seq = encodeSgrWheel(steps > 0 ? -1 : 1, col: 1, row: 1);
        for (var i = 0; i < steps.abs().clamp(1, 6); i++) { _pty.sendInput(seq); }
      }
    }
  }

  void _onPtrEnd(int pointer) {
    _pointers.remove(pointer);
    if (_pointers.length < 2 && _pinching) {
      _pinchStartDist = 0; widget.controller.setTerminalFontSize(_zoomFontSize);
      _badgeTimer?.cancel(); _badgeTimer = Timer(const Duration(milliseconds: 800), () { if (mounted) setState(() => _pinching = false); });
    }
  }

  void _stepZoom(double delta) {
    final next = (_activeFontSize(_lastViewportW) + delta).clamp(kTerminalFontMin, kTerminalFontMax);
    setState(() { _fitWidth = false; _zoomFontSize = next; _pinching = true; });
    widget.controller.setTerminalFontSize(next);
    _badgeTimer?.cancel(); _badgeTimer = Timer(const Duration(milliseconds: 900), () { if (mounted) setState(() => _pinching = false); });
  }

  @override
  Widget build(BuildContext context) {
    final p = HerdrPalette.of(context);
    _syncSession();
    final isLive = _linkState == PtyLinkState.live;
    final dotColor = widget.controller.demoMode ? p.muted : (isLive ? p.green : (_linkState == PtyLinkState.connecting ? p.yellow : p.red));

    return Column(children: [
      Expanded(
        child: Container(
          key: const Key('native-terminal-screen'),
          width: double.infinity,
          color: p.bg,
          child: LayoutBuilder(builder: (context, constraints) {
            _lastViewportW = constraints.maxWidth;
            final fontSize = _activeFontSize(constraints.maxWidth);
            final canvasW = computeTerminalCanvasWidth(constraints.maxWidth, _cols, fontSize, fitWidth: _fitWidth);
            final tv = SizedBox(
              width: canvasW, height: constraints.maxHeight,
              child: TerminalView(
                _terminal, controller: _termCtrl, focusNode: _focusNode, scrollController: _vScroll,
                theme: buildOvisTerminalTheme(p),
                textStyle: TerminalStyle(fontSize: fontSize, height: 1.28, fontFamily: 'monospace'),
                padding: const EdgeInsets.fromLTRB(8, 6, 8, 6),
                autofocus: false, hardwareKeyboardOnly: false, deleteDetection: true,
              ),
            );
            return Stack(children: [
              Listener(
                key: const Key('terminal-pinch-surface'), behavior: HitTestBehavior.translucent,
                onPointerDown: _onPtrDown, onPointerMove: _onPtrMove, onPointerUp: (e) => _onPtrEnd(e.pointer), onPointerCancel: (e) => _onPtrEnd(e.pointer),
                child: _fitWidth
                    ? tv
                    : SingleChildScrollView(
                        controller: _hScroll,
                        scrollDirection: Axis.horizontal,
                        physics: _pointers.length > 1 ? const NeverScrollableScrollPhysics() : const ClampingScrollPhysics(),
                        child: tv,
                      ),
              ),
              Positioned(
                top: 8, right: 10,
                child: TerminalStatusPill(
                  dotColor: dotColor, fitWidth: _fitWidth, fontSize: fontSize, showReconnect: !widget.controller.demoMode && !isLive,
                  onToggleFit: () => setState(() => _fitWidth = !_fitWidth), onStepZoom: _stepZoom,
                  onReconnect: () { final a = widget.controller.activeAddress; if (a != null && a.isNotEmpty) _pty.connect(widget.controller.activeProfile, a); },
                ),
              ),
              if (_pinching)
                Positioned(
                  top: 46, left: 0, right: 0,
                  child: Center(child: Container(
                    key: const Key('terminal-pinch-badge'), padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 5),
                    decoration: BoxDecoration(color: p.fg.withValues(alpha: 0.92), borderRadius: BorderRadius.circular(999)),
                    child: Text('${fontSize.toStringAsFixed(1)} px', style: TextStyle(color: p.bg, fontSize: 12, fontFamily: 'monospace', fontWeight: FontWeight.w800)),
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
      OvisTerminalKeyBar(
        ctrlArmed: _ctrlArmed, ctrlLocked: _ctrlLocked, altArmed: _altArmed, keyboardOpen: _keyboardOpen,
        onToggleCtrl: () => setState(() { if (_ctrlLocked) { _ctrlLocked = false; _ctrlArmed = false; } else { _ctrlArmed = !_ctrlArmed; } }),
        onLockCtrl: () => setState(() { _ctrlLocked = !_ctrlLocked; _ctrlArmed = _ctrlLocked; }),
        onToggleAlt: () => setState(() => _altArmed = !_altArmed),
        onKey: _onTerminalOutput, onPaste: _pasteClipboard, onToggleKeyboard: _toggleKeyboard,
      ),
    ]);
  }
}
