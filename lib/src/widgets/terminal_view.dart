import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import '../app_controller.dart';
import '../theme.dart';

class NativeTerminalView extends StatelessWidget {
  const NativeTerminalView({super.key, required this.controller});
  final HerdrAppController controller;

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

  @override
  Widget build(BuildContext context) {
    final p = HerdrPalette.of(context);
    final screen = controller.rawScreen.trim().isEmpty
        ? '(터미널 화면 출력이 비어 있습니다)'
        : controller.rawScreen;

    return Column(
      children: [
        Expanded(
          child: Container(
            key: const Key('native-terminal-screen'),
            width: double.infinity,
            margin: const EdgeInsets.fromLTRB(10, 8, 10, 6),
            padding: const EdgeInsets.all(12),
            decoration: BoxDecoration(
              color: p.chrome,
              borderRadius: BorderRadius.circular(10),
              border: Border.all(color: p.border),
            ),
            child: SingleChildScrollView(
              child: SingleChildScrollView(
                scrollDirection: Axis.horizontal,
                child: SelectableText(
                  screen,
                  style: TextStyle(
                    color: p.fg,
                    fontSize: 12.5,
                    height: 1.38,
                    fontFamily: 'monospace',
                  ),
                ),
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
                        controller.sendKeys(keys);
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
