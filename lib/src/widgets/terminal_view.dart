import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:xterm/xterm.dart';
import '../api_client.dart';
import '../app_controller.dart';
import '../pty_socket.dart';
import '../theme.dart';

/// Herdr-Mobile-style live PTY terminal renderer backed by `hc attach` over WebSocket.
/// Renders full ANSI/256-color output without 3s screen wipes or desktop-pane shrink.
class NativeTerminalView extends StatefulWidget {
  const NativeTerminalView({super.key, required this.controller});
  final HerdrAppController controller;

  @override
  State<NativeTerminalView> createState() => _NativeTerminalViewState();
}

class _NativeTerminalViewState extends State<NativeTerminalView> {
  static const _keys = <(String, String)>[
    ('Esc', '\x1b'),
    ('Tab', '\t'),
    ('⇧Tab', '\x1b[Z'),
    ('↑', '\x1b[A'),
    ('↓', '\x1b[B'),
    ('←', '\x1b[D'),
    ('→', '\x1b[C'),
    ('^C', '\x03'),
    ('⏎', '\r'),
  ];

  late final Terminal _terminal;
  late final TerminalController _termCtrl;
  late final PtySocketClient _pty;
  String _attachedAddr = '', _lastFallback = '';
  PtyLinkState _linkState = PtyLinkState.disconnected;
  int _cols = 100, _rows = 32;
  bool _fitWidth = true, _ctrlArmed = false;
  double _zoomFontSize = 11.5;

  @override
  void initState() {
    super.initState();
    _termCtrl = TerminalController();
    _terminal = Terminal(maxLines: 5000);
    _terminal.onOutput = _onTerminalOutput;
    _pty = PtySocketClient(
      onData: (chunk) {
        if (mounted) _terminal.write(chunk);
      },
      onMeta: (cols, rows, dCols, dRows) {
        if (!mounted) return;
        setState(() {
          _cols = cols;
          _rows = rows;
        });
        _terminal.resize(cols, rows);
      },
      onState: (st, err) {
        if (mounted) setState(() => _linkState = st);
      },
    );
    _syncSession();
  }

  @override
  void didUpdateWidget(covariant NativeTerminalView oldWidget) {
    super.didUpdateWidget(oldWidget);
    _syncSession();
  }

  @override
  void dispose() {
    _pty.dispose();
    _termCtrl.dispose();
    super.dispose();
  }

  void _syncSession() {
    final c = widget.controller;
    final addr = c.activeAddress ?? '';
    final canLivePty = !c.demoMode && c.liveTransport is HttpHerdrTransport && addr.isNotEmpty && !addr.startsWith('dori://');
    if (!canLivePty) {
      final raw = c.rawScreen.trim().isEmpty ? '(터미널 화면 출력이 비어 있습니다)' : c.rawScreen;
      if (raw != _lastFallback) {
        _lastFallback = raw;
        _terminal.write('\x1b[2J\x1b[H${raw.replaceAll('\r\n', '\n').replaceAll('\n', '\r\n')}');
      }
      return;
    }
    if (addr != _attachedAddr) {
      _attachedAddr = addr;
      _terminal.write('\x1b[2J\x1b[H');
      _pty.connect(c.activeProfile, addr);
    }
  }

  void _onTerminalOutput(String data) {
    if (data.isEmpty) return;
    String out = data;
    if (_ctrlArmed && data.length == 1) {
      final code = data.toUpperCase().codeUnitAt(0);
      if (code >= 64 && code <= 95) out = String.fromCharCode(code - 64);
      setState(() => _ctrlArmed = false);
    }
    if (!widget.controller.demoMode && _linkState == PtyLinkState.live) {
      _pty.sendInput(out);
      return;
    }
    if (out == '\r' || out == '\n') {
      widget.controller.sendKeys(const ['enter']);
    } else if (out == '\x03') {
      widget.controller.sendKeys(const ['ctrl-c']);
    } else if (out == '\x1b') {
      widget.controller.sendKeys(const ['esc']);
    } else if (out == '\t') {
      widget.controller.sendKeys(const ['tab']);
    } else {
      widget.controller.sendMessage(out);
    }
  }

  TerminalTheme _buildTheme(HerdrPalette p) => TerminalTheme(
        cursor: p.fg, selection: p.accent.withValues(alpha: 0.30), foreground: p.fg, background: p.bg,
        black: const Color(0xFF09090B), red: const Color(0xFFF87171), green: const Color(0xFF4ADE80), yellow: const Color(0xFFFACC15),
        blue: const Color(0xFF60A5FA), magenta: const Color(0xFFC084FC), cyan: const Color(0xFF38BDF8), white: const Color(0xFFE4E4E7),
        brightBlack: const Color(0xFF71717A), brightRed: const Color(0xFFFCA5A5), brightGreen: const Color(0xFF86EFAC), brightYellow: const Color(0xFFFDE047),
        brightBlue: const Color(0xFF93C5FD), brightMagenta: const Color(0xFFD8B4FE), brightCyan: const Color(0xFF7DD3FC), brightWhite: const Color(0xFFFFFFFF),
        searchHitBackground: p.yellow.withValues(alpha: 0.35), searchHitBackgroundCurrent: p.accent.withValues(alpha: 0.55), searchHitForeground: p.fg,
      );

  @override
  Widget build(BuildContext context) {
    final p = HerdrPalette.of(context);
    _syncSession();
    final isLive = _linkState == PtyLinkState.live;
    final dotColor = widget.controller.demoMode
        ? p.muted
        : (isLive ? p.green : (_linkState == PtyLinkState.connecting ? p.yellow : p.red));
    final statusLabel = widget.controller.demoMode
        ? 'DEMO'
        : (isLive ? 'LIVE · $_cols×$_rows' : (_linkState == PtyLinkState.connecting ? '연결 중…' : '재연결 중…'));

    return Column(
      children: [
        Container(
          height: 34,
          padding: const EdgeInsets.symmetric(horizontal: 10),
          decoration: BoxDecoration(color: p.chrome, border: Border(bottom: BorderSide(color: p.border))),
          child: Row(
            children: [
              Container(width: 7, height: 7, decoration: BoxDecoration(color: dotColor, shape: BoxShape.circle)),
              const SizedBox(width: 6),
              Text(statusLabel, style: TextStyle(color: p.muted, fontSize: 11, fontFamily: 'monospace', fontWeight: FontWeight.w600)),
              const Spacer(),
              _miniAction(p, _fitWidth ? '폭 맞춤' : '1:1 스크롤', active: _fitWidth, onTap: () => setState(() => _fitWidth = !_fitWidth)),
              if (!_fitWidth) ...[
                const SizedBox(width: 4),
                _miniAction(p, 'A-', onTap: () => setState(() => _zoomFontSize = (_zoomFontSize - 1.0).clamp(8.0, 18.0))),
                const SizedBox(width: 4),
                _miniAction(p, 'A+', onTap: () => setState(() => _zoomFontSize = (_zoomFontSize + 1.0).clamp(8.0, 18.0))),
              ],
              if (!widget.controller.demoMode) ...[
                const SizedBox(width: 4),
                _miniAction(p, '재연결', onTap: () {
                  final addr = widget.controller.activeAddress;
                  if (addr != null && addr.isNotEmpty) _pty.connect(widget.controller.activeProfile, addr);
                }),
              ],
            ],
          ),
        ),
        Expanded(
          child: Container(
            key: const Key('native-terminal-screen'),
            width: double.infinity,
            color: p.bg,
            child: LayoutBuilder(
              builder: (context, constraints) {
                final fontSize = _fitWidth ? (constraints.maxWidth / (_cols * 0.615)).clamp(6.8, 13.5) : _zoomFontSize;
                final canvasW = _fitWidth ? constraints.maxWidth : (_cols * fontSize * 0.62).clamp(constraints.maxWidth, 2400.0);
                final tv = SizedBox(
                  width: canvasW,
                  height: constraints.maxHeight,
                  child: TerminalView(
                    _terminal,
                    controller: _termCtrl,
                    theme: _buildTheme(p),
                    textStyle: TerminalStyle(fontSize: fontSize, height: 1.24),
                    autofocus: false,
                    hardwareKeyboardOnly: false,
                    deleteDetection: true,
                  ),
                );
                return _fitWidth
                    ? tv
                    : SingleChildScrollView(scrollDirection: Axis.horizontal, child: tv);
              },
            ),
          ),
        ),
        Container(
          width: double.infinity,
          padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 5),
          decoration: BoxDecoration(color: p.chrome, border: Border(top: BorderSide(color: p.border))),
          child: SingleChildScrollView(
            scrollDirection: Axis.horizontal,
            child: Row(
              children: [
                Padding(
                  padding: const EdgeInsets.only(right: 5),
                  child: _keyChip(p, 'Ctrl', active: _ctrlArmed, onTap: () => setState(() => _ctrlArmed = !_ctrlArmed)),
                ),
                for (final (label, seq) in _keys)
                  Padding(
                    padding: const EdgeInsets.only(right: 5),
                    child: _keyChip(p, label, onTap: () => _onTerminalOutput(seq)),
                  ),
              ],
            ),
          ),
        ),
      ],
    );
  }

  Widget _miniAction(HerdrPalette p, String label, {bool active = false, required VoidCallback onTap}) => InkWell(
        onTap: onTap,
        borderRadius: BorderRadius.circular(5),
        child: Container(
          padding: const EdgeInsets.symmetric(horizontal: 7, vertical: 3),
          decoration: BoxDecoration(
            color: active ? p.raised : Colors.transparent,
            borderRadius: BorderRadius.circular(5),
            border: Border.all(color: active ? p.border : Colors.transparent),
          ),
          child: Text(label, style: TextStyle(color: active ? p.fg : p.muted, fontSize: 10.5, fontWeight: FontWeight.w600)),
        ),
      );

  Widget _keyChip(HerdrPalette p, String label, {bool active = false, required VoidCallback onTap}) => InkWell(
        onTap: () {
          HapticFeedback.selectionClick();
          onTap();
        },
        borderRadius: BorderRadius.circular(6),
        child: Container(
          constraints: const BoxConstraints(minWidth: 38, minHeight: 30),
          alignment: Alignment.center,
          padding: const EdgeInsets.symmetric(horizontal: 9, vertical: 4),
          decoration: BoxDecoration(
            color: active ? p.fg : p.raised,
            borderRadius: BorderRadius.circular(6),
            border: Border.all(color: active ? p.fg : p.border),
          ),
          child: Text(label, style: TextStyle(color: active ? p.bg : p.fg, fontSize: 11.5, fontFamily: 'monospace', fontWeight: FontWeight.w600)),
        ),
      );
}
