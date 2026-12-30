import 'package:flutter/material.dart';
import '../theme.dart';

/// Korean-IME-safe single-line command input bar for mobile terminals (prevents Android Hangul jamo splitting in xterm).
class TerminalImeInputBar extends StatelessWidget {
  const TerminalImeInputBar({
    super.key,
    required this.controller,
    required this.focusNode,
    required this.onSubmit,
    required this.onClose,
    this.autofocus = false,
  });

  final TextEditingController controller;
  final FocusNode focusNode;
  final ValueChanged<String> onSubmit;
  final VoidCallback onClose;
  final bool autofocus;

  @override
  Widget build(BuildContext context) {
    final p = HerdrPalette.of(context);
    return Container(
      key: const Key('terminal-ime-input-bar'),
      padding: const EdgeInsets.fromLTRB(10, 6, 8, 6),
      decoration: BoxDecoration(color: p.raised, border: Border(top: BorderSide(color: p.border))),
      child: Row(
        children: [
          Expanded(
            child: TextField(
              key: const Key('terminal-ime-input'),
              controller: controller,
              focusNode: focusNode,
              autofocus: autofocus,
              autocorrect: false,
              enableSuggestions: false,
              enableIMEPersonalizedLearning: false,
              spellCheckConfiguration: const SpellCheckConfiguration.disabled(),
              textInputAction: TextInputAction.send,
              style: TextStyle(color: p.fg, fontSize: 13, fontFamily: 'monospace'),
              decoration: InputDecoration(
                hintText: '터미널 명령 · 한글 입력 후 전송…',
                hintStyle: TextStyle(color: p.dim, fontSize: 12),
                isDense: true,
                contentPadding: const EdgeInsets.symmetric(horizontal: 10, vertical: 8),
                filled: true,
                fillColor: p.chrome,
                border: OutlineInputBorder(borderRadius: BorderRadius.circular(8), borderSide: BorderSide(color: p.border)),
                enabledBorder: OutlineInputBorder(borderRadius: BorderRadius.circular(8), borderSide: BorderSide(color: p.border)),
              ),
              onSubmitted: (val) {
                controller.clear();
                onSubmit(val);
                focusNode.requestFocus();
              },
            ),
          ),
          const SizedBox(width: 6),
          InkWell(
            key: const Key('terminal-ime-send'),
            onTap: () {
              final text = controller.text;
              controller.clear();
              onSubmit(text);
              focusNode.requestFocus();
            },
            borderRadius: BorderRadius.circular(8),
            child: Container(
              height: 34,
              padding: const EdgeInsets.symmetric(horizontal: 10),
              alignment: Alignment.center,
              decoration: BoxDecoration(color: p.accent, borderRadius: BorderRadius.circular(8)),
              child: const Icon(Icons.send_rounded, size: 15, color: Colors.white),
            ),
          ),
          const SizedBox(width: 4),
          InkWell(
            onTap: onClose,
            borderRadius: BorderRadius.circular(8),
            child: SizedBox(width: 30, height: 34, child: Icon(Icons.keyboard_hide_rounded, size: 17, color: p.muted)),
          ),
        ],
      ),
    );
  }
}
