import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:xterm/xterm.dart';
import '../app_controller.dart';
import '../theme.dart';

class NativeTerminalView extends StatefulWidget {
  const NativeTerminalView({super.key, required this.controller});
  final HerdrAppController controller;

  @override
  State<NativeTerminalView> createState() => _NativeTerminalViewState();
}

class _NativeTerminalViewState extends State<NativeTerminalView> {
  static const _quickKeys = <(String, List<String>)>[
    ('Esc', ['esc']),
    ('Tab', ['tab']),
    ('Shift+Tab', ['shift-tab']),
    ('↑', ['up']),
    ('↓', ['down']),
    ('Ctrl+C', ['ctrl-c']),
    ('y', ['y', 'enter']),
    ('n', ['n', 'enter']),
    ('Enter', ['enter']),
  ];

  late final Terminal _terminal;
  late final TerminalController _termCtrl;
  String _lastRendered = '';

  @override
  void initState() {
    super.initState();
    _termCtrl = TerminalController();
    _terminal = Terminal(maxLines: 2000);
    _terminal.onOutput = _handleTerminalInput;
    _syncScreen(widget.controller.rawScreen);
  }

  @override
  void didUpdateWidget(covariant NativeTerminalView oldWidget) {
    super.didUpdateWidget(oldWidget);
    _syncScreen(widget.controller.rawScreen);
  }

  @override
  void dispose() {
    _termCtrl.dispose();
    super.dispose();
  }

  void _syncScreen(String raw) {
    final normalized = raw.trim().isEmpty ? '(터미널 화면 출력이 비어 있습니다)' : raw;
    if (normalized == _lastRendered) return;
    _lastRendered = normalized;
    final crlf = normalized.replaceAll('\r\n', '\n').replaceAll('\n', '\r\n');
    _terminal.write('\x1b[2J\x1b[H$crlf');
  }

  void _handleTerminalInput(String data) {
    if (data.isEmpty) return;
    if (data == '\r' || data == '\n') {
      widget.controller.sendKeys(const ['enter']);
    } else if (data == '\x03') {
      widget.controller.sendKeys(const ['ctrl-c']);
    } else if (data == '\x1b') {
      widget.controller.sendKeys(const ['esc']);
    } else if (data == '\t') {
      widget.controller.sendKeys(const ['tab']);
    } else if (data == '\x7f' || data == '\b') {
      widget.controller.sendKeys(const ['backspace']);
    } else if (data == '\x1b[A') {
      widget.controller.sendKeys(const ['up']);
    } else if (data == '\x1b[B') {
      widget.controller.sendKeys(const ['down']);
    } else {
      widget.controller.sendMessage(data);
    }
  }

  TerminalTheme _buildTheme(HerdrPalette p) => TerminalTheme(
        cursor: p.accent,
        selection: p.accent.withValues(alpha: 0.35),
        foreground: p.fg,
        background: p.chrome,
        black: p.chrome,
        red: p.red,
        green: p.green,
        yellow: p.yellow,
        blue: p.accent,
        magenta: p.purple,
        cyan: p.accent,
        white: p.fg,
        brightBlack: p.dim,
        brightRed: p.red,
        brightGreen: p.green,
        brightYellow: p.yellow,
        brightBlue: p.accent,
        brightMagenta: p.purple,
        brightCyan: p.accent,
        brightWhite: p.fg,
        searchHitBackground: p.yellow.withValues(alpha: 0.35),
        searchHitBackgroundCurrent: p.accent.withValues(alpha: 0.55),
        searchHitForeground: p.fg,
      );

  @override
  Widget build(BuildContext context) {
    final p = HerdrPalette.of(context);
    _syncScreen(widget.controller.rawScreen);

    return Column(
      children: [
        Expanded(
          child: Container(
            key: const Key('native-terminal-screen'),
            width: double.infinity,
            margin: const EdgeInsets.fromLTRB(10, 8, 10, 6),
            padding: const EdgeInsets.all(6),
            decoration: BoxDecoration(
              color: p.chrome,
              borderRadius: BorderRadius.circular(10),
              border: Border.all(color: p.border),
            ),
            child: ClipRRect(
              borderRadius: BorderRadius.circular(6),
              child: TerminalView(
                _terminal,
                controller: _termCtrl,
                theme: _buildTheme(p),
                textStyle: const TerminalStyle(fontSize: 12.5, height: 1.32),
                autofocus: false,
                hardwareKeyboardOnly: false,
              ),
            ),
          ),
        ),
        Container(
          width: double.infinity,
          padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 6),
          decoration: BoxDecoration(
            color: p.chrome,
            border: Border(top: BorderSide(color: p.border)),
          ),
          child: SingleChildScrollView(
            scrollDirection: Axis.horizontal,
            child: Row(
              children: [
                for (final (label, keys) in _quickKeys)
                  Padding(
                    padding: const EdgeInsets.only(right: 6),
                    child: OutlinedButton(
                      style: OutlinedButton.styleFrom(
                        visualDensity: VisualDensity.compact,
                        side: BorderSide(color: p.border),
                        backgroundColor: p.raised,
                      ),
                      onPressed: () {
                        HapticFeedback.selectionClick();
                        widget.controller.sendKeys(keys);
                      },
                      child: Text(label, style: TextStyle(color: p.fg, fontSize: 11.5, fontFamily: 'monospace')),
                    ),
                  ),
              ],
            ),
          ),
        ),
      ],
    );
  }
}
