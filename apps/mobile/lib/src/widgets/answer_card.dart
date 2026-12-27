import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import '../app_controller.dart';
import '../theme.dart';

class NeedsAnswerCard extends StatefulWidget {
  const NeedsAnswerCard({super.key, required this.controller});
  final HerdrAppController controller;

  @override
  State<NeedsAnswerCard> createState() => _NeedsAnswerCardState();
}

class _NeedsAnswerCardState extends State<NeedsAnswerCard> {
  final TextEditingController _writeIn = TextEditingController();
  bool _showWriteIn = false;

  @override
  void dispose() {
    _writeIn.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final prompt = widget.controller.pendingPrompt;
    if (prompt == null) return const SizedBox.shrink();
    final p = HerdrPalette.of(context);

    return Container(
      key: const Key('needs-answer-card'),
      margin: const EdgeInsets.fromLTRB(12, 4, 12, 6),
      padding: const EdgeInsets.all(12),
      decoration: BoxDecoration(
        color: p.raised,
        borderRadius: BorderRadius.circular(12),
        border: Border.all(color: p.yellow.withValues(alpha: 0.8), width: 1.2),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              Container(
                padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 2),
                decoration: BoxDecoration(color: p.yellow.withValues(alpha: 0.2), borderRadius: BorderRadius.circular(4)),
                child: Text('NEEDS ANSWER', style: TextStyle(color: p.yellow, fontSize: 10.5, fontWeight: FontWeight.w800)),
              ),
              const SizedBox(width: 8),
              Expanded(
                child: Text(
                  prompt.title,
                  maxLines: 2,
                  overflow: TextOverflow.ellipsis,
                  style: TextStyle(color: p.fg, fontSize: 13, fontWeight: FontWeight.w700),
                ),
              ),
              TextButton(
                onPressed: () => widget.controller.sendKeys(const ['esc']),
                child: Text('Esc', style: TextStyle(color: p.muted, fontSize: 12)),
              ),
            ],
          ),
          if (prompt.options.isNotEmpty) ...[
            const SizedBox(height: 8),
            Wrap(
              spacing: 8,
              runSpacing: 6,
              children: [
                for (final opt in prompt.options)
                  FilledButton.tonal(
                    style: FilledButton.styleFrom(
                      backgroundColor: opt.recommended ? p.accent.withValues(alpha: 0.22) : p.chrome,
                      foregroundColor: opt.recommended ? p.accent : p.fg,
                      padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 8),
                    ),
                    onPressed: () {
                      HapticFeedback.lightImpact();
                      if (opt.keys.isNotEmpty) {
                        widget.controller.sendKeys(opt.keys);
                      } else {
                        widget.controller.sendMessage('${opt.index}');
                      }
                    },
                    child: Text('${opt.index}. ${opt.label}', style: const TextStyle(fontSize: 12.5)),
                  ),
                OutlinedButton(
                  onPressed: () => setState(() => _showWriteIn = !_showWriteIn),
                  child: const Text('직접 입력', style: TextStyle(fontSize: 12)),
                ),
              ],
            ),
          ] else ...[
            const SizedBox(height: 8),
            Wrap(
              spacing: 8,
              children: [
                FilledButton.tonal(
                  onPressed: () => widget.controller.sendKeys(const ['y', 'enter']),
                  child: const Text('Yes (y)'),
                ),
                OutlinedButton(
                  onPressed: () => widget.controller.sendKeys(const ['n', 'enter']),
                  child: const Text('No (n)'),
                ),
                OutlinedButton(
                  onPressed: () => widget.controller.sendKeys(const ['enter']),
                  child: const Text('Enter'),
                ),
              ],
            ),
          ],
          if (_showWriteIn) ...[
            const SizedBox(height: 8),
            Row(
              children: [
                Expanded(
                  child: TextField(
                    controller: _writeIn,
                    style: TextStyle(color: p.fg, fontSize: 13),
                    decoration: InputDecoration(
                      hintText: '직접 답변 입력...',
                      hintStyle: TextStyle(color: p.dim),
                      isDense: true,
                      filled: true,
                      fillColor: p.chrome,
                      border: OutlineInputBorder(borderRadius: BorderRadius.circular(8)),
                    ),
                  ),
                ),
                const SizedBox(width: 8),
                FilledButton(
                  onPressed: () {
                    final v = _writeIn.text.trim();
                    if (v.isEmpty) return;
                    widget.controller.sendMessage(v);
                    _writeIn.clear();
                    setState(() => _showWriteIn = false);
                  },
                  child: const Text('전송'),
                ),
              ],
            ),
          ],
        ],
      ),
    );
  }
}
