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

    final primaryStyle = FilledButton.styleFrom(
      backgroundColor: p.monoPrimaryBg,
      foregroundColor: p.monoPrimaryFg,
      padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
      minimumSize: const Size(0, 32),
      shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(8)),
      elevation: 0,
    );
    final secondaryStyle = FilledButton.styleFrom(
      backgroundColor: p.secondaryBtn,
      foregroundColor: p.fg,
      padding: const EdgeInsets.symmetric(horizontal: 11, vertical: 8),
      minimumSize: const Size(0, 32),
      shape: RoundedRectangleBorder(
        borderRadius: BorderRadius.circular(8),
        side: BorderSide(color: p.hairline),
      ),
      elevation: 0,
    );

    return Padding(
      key: const Key('needs-answer-card'),
      padding: const EdgeInsets.fromLTRB(12, 4, 12, 6),
      child: ClipRRect(
        borderRadius: BorderRadius.circular(10),
        child: Container(
          decoration: BoxDecoration(
            color: p.surface,
            borderRadius: BorderRadius.circular(10),
            border: Border.all(color: p.hairline),
          ),
          child: Stack(
            children: [
              Positioned(
                left: 0,
                top: 0,
                bottom: 0,
                width: 2,
                child: ColoredBox(color: p.yellow),
              ),
              Padding(
                padding: const EdgeInsets.fromLTRB(14, 10, 12, 10),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Row(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Padding(
                          padding: const EdgeInsets.only(top: 6),
                          child: Container(width: 6, height: 6, decoration: BoxDecoration(color: p.yellow, shape: BoxShape.circle)),
                        ),
                        const SizedBox(width: 7),
                        Expanded(
                          child: Text(
                            prompt.title,
                            softWrap: true,
                            style: TextStyle(color: p.fg, fontSize: 13, fontWeight: FontWeight.w600, height: 1.4),
                          ),
                        ),
                        TextButton(
                          style: TextButton.styleFrom(
                            padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 4),
                            minimumSize: const Size(0, 28),
                            tapTargetSize: MaterialTapTargetSize.shrinkWrap,
                          ),
                          onPressed: () => widget.controller.sendKeys(const ['esc']),
                          child: Text('Esc', style: TextStyle(color: p.dim, fontSize: 12, fontWeight: FontWeight.w500)),
                        ),
                      ],
                    ),
                    if (prompt.options.isNotEmpty) ...[
                      const SizedBox(height: 8),
                      ConstrainedBox(
                        constraints: const BoxConstraints(maxHeight: 280),
                        child: SingleChildScrollView(
                          child: Column(
                            crossAxisAlignment: CrossAxisAlignment.stretch,
                            children: [
                              for (var i = 0; i < prompt.options.length; i++) ...[
                                if (i > 0) const SizedBox(height: 6),
                                Builder(
                                  builder: (_) {
                                    final opt = prompt.options[i];
                                    final isPrimary = opt.recommended || (!prompt.options.any((o) => o.recommended) && i == 0);
                                    return InkWell(
                                      key: Key('answer-option-${opt.index}'),
                                      borderRadius: BorderRadius.circular(8),
                                      onTap: () {
                                        HapticFeedback.lightImpact();
                                        if (opt.keys.isNotEmpty) {
                                          widget.controller.sendKeys(opt.keys);
                                        } else {
                                          widget.controller.sendMessage('${opt.index}');
                                        }
                                      },
                                      child: Container(
                                        width: double.infinity,
                                        padding: const EdgeInsets.symmetric(horizontal: 11, vertical: 9),
                                        decoration: BoxDecoration(
                                          color: isPrimary ? p.monoPrimaryBg : p.secondaryBtn,
                                          borderRadius: BorderRadius.circular(8),
                                          border: Border.all(color: isPrimary ? p.monoPrimaryBg : p.hairline),
                                        ),
                                        child: Row(
                                          crossAxisAlignment: CrossAxisAlignment.start,
                                          children: [
                                            Text(
                                              '${opt.index}.',
                                              style: TextStyle(
                                                color: isPrimary ? p.monoPrimaryFg : p.muted,
                                                fontSize: 12.5,
                                                fontWeight: FontWeight.w700,
                                                height: 1.4,
                                              ),
                                            ),
                                            const SizedBox(width: 7),
                                            Expanded(
                                              child: Text(
                                                opt.label,
                                                softWrap: true,
                                                style: TextStyle(
                                                  color: isPrimary ? p.monoPrimaryFg : p.fg,
                                                  fontSize: 12.5,
                                                  fontWeight: isPrimary ? FontWeight.w600 : FontWeight.w500,
                                                  height: 1.4,
                                                ),
                                              ),
                                            ),
                                            if (opt.recommended) ...[
                                              const SizedBox(width: 6),
                                              Container(
                                                padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 2),
                                                decoration: BoxDecoration(
                                                  color: (isPrimary ? p.monoPrimaryFg : p.accent).withValues(alpha: 0.16),
                                                  borderRadius: BorderRadius.circular(5),
                                                ),
                                                child: Text(
                                                  '추천',
                                                  style: TextStyle(
                                                    color: isPrimary ? p.monoPrimaryFg : p.accent,
                                                    fontSize: 10,
                                                    fontWeight: FontWeight.w700,
                                                  ),
                                                ),
                                              ),
                                            ],
                                          ],
                                        ),
                                      ),
                                    );
                                  },
                                ),
                              ],
                              const SizedBox(height: 4),
                              Align(
                                alignment: Alignment.centerLeft,
                                child: TextButton(
                                  style: TextButton.styleFrom(
                                    foregroundColor: p.dim,
                                    padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 6),
                                    minimumSize: const Size(0, 30),
                                  ),
                                  onPressed: () => setState(() => _showWriteIn = !_showWriteIn),
                                  child: const Text('직접 입력', style: TextStyle(fontSize: 12, fontWeight: FontWeight.w500)),
                                ),
                              ),
                            ],
                          ),
                        ),
                      ),
                    ] else ...[
                      const SizedBox(height: 8),
                      Wrap(
                        spacing: 7,
                        runSpacing: 6,
                        children: [
                          FilledButton(
                            style: primaryStyle,
                            onPressed: () => widget.controller.sendKeys(const ['y', 'enter']),
                            child: const Text('Yes (y)', style: TextStyle(fontSize: 12, fontWeight: FontWeight.w700)),
                          ),
                          FilledButton(
                            style: secondaryStyle,
                            onPressed: () => widget.controller.sendKeys(const ['n', 'enter']),
                            child: const Text('No (n)', style: TextStyle(fontSize: 12, fontWeight: FontWeight.w500)),
                          ),
                          TextButton(
                            style: TextButton.styleFrom(
                              foregroundColor: p.dim,
                              padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 8),
                              minimumSize: const Size(0, 32),
                            ),
                            onPressed: () => widget.controller.sendKeys(const ['enter']),
                            child: const Text('Enter', style: TextStyle(fontSize: 12, fontWeight: FontWeight.w500)),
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
                                fillColor: p.bg,
                                enabledBorder: OutlineInputBorder(borderRadius: BorderRadius.circular(8), borderSide: BorderSide(color: p.hairline)),
                                focusedBorder: OutlineInputBorder(borderRadius: BorderRadius.circular(8), borderSide: BorderSide(color: p.dim)),
                                border: OutlineInputBorder(borderRadius: BorderRadius.circular(8), borderSide: BorderSide(color: p.hairline)),
                              ),
                            ),
                          ),
                          const SizedBox(width: 8),
                          FilledButton(
                            style: primaryStyle,
                            onPressed: () {
                              final v = _writeIn.text.trim();
                              if (v.isEmpty) return;
                              widget.controller.sendMessage(v);
                              _writeIn.clear();
                              setState(() => _showWriteIn = false);
                            },
                            child: const Text('전송', style: TextStyle(fontSize: 12, fontWeight: FontWeight.w700)),
                          ),
                        ],
                      ),
                    ],
                  ],
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }
}
