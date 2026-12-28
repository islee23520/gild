import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import '../app_controller.dart';
import '../models.dart';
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
  bool _submitting = false;
  String _promptSig = '';
  int _step = 0;
  final Map<int, List<int>> _selections = <int, List<int>>{};

  @override
  void dispose() {
    _writeIn.dispose();
    super.dispose();
  }

  String _signatureOf(PendingPrompt prompt) {
    final qs = _questionsOf(prompt);
    return '${prompt.kind}|${prompt.title}|${qs.map((q) => '${q.question}:${q.options.map((o) => o.label).join('~')}').join('||')}';
  }

  List<PendingQuestion> _questionsOf(PendingPrompt prompt) {
    if (prompt.questions.isNotEmpty) return prompt.questions;
    if (prompt.options.isNotEmpty) {
      return [PendingQuestion(question: prompt.title, options: prompt.options, multi: prompt.multi)];
    }
    return const [];
  }

  void _syncPromptState(PendingPrompt prompt) {
    final sig = _signatureOf(prompt);
    if (sig != _promptSig) {
      _promptSig = sig;
      _step = 0;
      _selections.clear();
      _showWriteIn = false;
      _submitting = false;
    }
  }

  Future<void> _submitAllQuestions(List<PendingQuestion> questions) async {
    if (_submitting || questions.isEmpty) return;
    setState(() => _submitting = true);
    try {
      for (var qi = 0; qi < questions.length; qi++) {
        final q = questions[qi];
        final picked = _selections[qi] ?? const <int>[];
        if (picked.isEmpty) continue;
        if (q.multi) {
          for (final idx in picked) {
            await widget.controller.sendKeys([idx.toString()]);
            await Future<void>.delayed(const Duration(milliseconds: 140));
          }
          await widget.controller.sendKeys(const ['enter']);
        } else {
          final opt = q.options.where((o) => o.index == picked.first).firstOrNull;
          final keys = (opt != null && opt.keys.isNotEmpty) ? opt.keys : [picked.first.toString(), 'enter'];
          await widget.controller.sendKeys(keys);
        }
        if (qi + 1 < questions.length) {
          await Future<void>.delayed(const Duration(milliseconds: 280));
        }
      }
      if (questions.length > 1) {
        await Future<void>.delayed(const Duration(milliseconds: 300));
        await widget.controller.sendKeys(const ['enter']);
      }
    } finally {
      if (mounted) setState(() => _submitting = false);
    }
  }

  void _onTapOption(List<PendingQuestion> questions, int qIdx, PromptOption opt) {
    if (_submitting) return;
    HapticFeedback.lightImpact();
    final q = questions[qIdx];
    final isMultiQuestion = questions.length > 1;
    if (!isMultiQuestion && !q.multi) {
      if (opt.keys.isNotEmpty) {
        widget.controller.sendKeys(opt.keys);
      } else {
        widget.controller.sendMessage('${opt.index}');
      }
      return;
    }
    setState(() {
      final cur = List<int>.from(_selections[qIdx] ?? const <int>[]);
      if (q.multi) {
        if (cur.contains(opt.index)) {
          cur.remove(opt.index);
        } else {
          cur.add(opt.index);
          cur.sort();
        }
        _selections[qIdx] = cur;
      } else {
        _selections[qIdx] = [opt.index];
        if (qIdx + 1 < questions.length) {
          _step = qIdx + 1;
        }
      }
    });
  }

  @override
  Widget build(BuildContext context) {
    final prompt = widget.controller.pendingPrompt;
    if (prompt == null) return const SizedBox.shrink();
    _syncPromptState(prompt);
    final p = HerdrPalette.of(context);
    final questions = _questionsOf(prompt);
    final hasQuestions = questions.isNotEmpty;
    final clampedStep = hasQuestions ? _step.clamp(0, questions.length - 1) : 0;
    final curQ = hasQuestions ? questions[clampedStep] : null;
    final curOptions = curQ?.options ?? prompt.options;
    final isMultiQuestion = questions.length > 1;
    final isMultiSelect = curQ?.multi ?? prompt.multi;
    final curSelected = _selections[clampedStep] ?? const <int>[];
    final answeredCount = [
      for (var i = 0; i < questions.length; i++)
        if ((_selections[i] ?? const <int>[]).isNotEmpty) i,
    ].length;
    final allAnswered = questions.isNotEmpty && answeredCount == questions.length;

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
                        if (isMultiQuestion) ...[
                          Container(
                            key: const Key('answer-question-step-badge'),
                            margin: const EdgeInsets.only(top: 1, right: 6),
                            padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 2),
                            decoration: BoxDecoration(
                              color: p.accent.withValues(alpha: 0.16),
                              borderRadius: BorderRadius.circular(5),
                            ),
                            child: Text(
                              'Q ${clampedStep + 1}/${questions.length}',
                              style: TextStyle(color: p.accent, fontSize: 10.5, fontWeight: FontWeight.w700),
                            ),
                          ),
                        ],
                        Expanded(
                          child: Text(
                            curQ?.question ?? prompt.title,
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
                    if (isMultiQuestion) ...[
                      const SizedBox(height: 6),
                      Wrap(
                        spacing: 6,
                        runSpacing: 4,
                        children: [
                          for (var qi = 0; qi < questions.length; qi++)
                            InkWell(
                              key: Key('answer-q-tab-$qi'),
                              borderRadius: BorderRadius.circular(6),
                              onTap: () => setState(() => _step = qi),
                              child: Container(
                                padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 3),
                                decoration: BoxDecoration(
                                  color: qi == clampedStep
                                      ? p.accent.withValues(alpha: 0.18)
                                      : ((_selections[qi] ?? const <int>[]).isNotEmpty
                                          ? p.green.withValues(alpha: 0.14)
                                          : p.secondaryBtn),
                                  borderRadius: BorderRadius.circular(6),
                                  border: Border.all(
                                    color: qi == clampedStep ? p.accent : p.hairline,
                                  ),
                                ),
                                child: Text(
                                  '${qi + 1}${(_selections[qi] ?? const <int>[]).isNotEmpty ? ' ✓' : ''}',
                                  style: TextStyle(
                                    color: qi == clampedStep ? p.accent : p.fg,
                                    fontSize: 11,
                                    fontWeight: FontWeight.w600,
                                  ),
                                ),
                              ),
                            ),
                        ],
                      ),
                    ],
                    if (curOptions.isNotEmpty) ...[
                      const SizedBox(height: 8),
                      ConstrainedBox(
                        constraints: const BoxConstraints(maxHeight: 280),
                        child: SingleChildScrollView(
                          child: Column(
                            crossAxisAlignment: CrossAxisAlignment.stretch,
                            children: [
                              for (var i = 0; i < curOptions.length; i++) ...[
                                if (i > 0) const SizedBox(height: 6),
                                Builder(
                                  builder: (_) {
                                    final opt = curOptions[i];
                                    final isPicked = curSelected.contains(opt.index);
                                    final isPrimary = isPicked ||
                                        (!isMultiQuestion && !isMultiSelect && (opt.recommended || (!curOptions.any((o) => o.recommended) && i == 0)));
                                    return InkWell(
                                      key: Key('answer-option-${opt.index}'),
                                      borderRadius: BorderRadius.circular(8),
                                      onTap: () => _onTapOption(questions, clampedStep, opt),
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
                                              isMultiSelect ? (isPicked ? '☑' : '☐') : '${opt.index}.',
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
                              const SizedBox(height: 6),
                              Row(
                                children: [
                                  TextButton(
                                    style: TextButton.styleFrom(
                                      foregroundColor: p.dim,
                                      padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 6),
                                      minimumSize: const Size(0, 30),
                                    ),
                                    onPressed: () => setState(() => _showWriteIn = !_showWriteIn),
                                    child: const Text('직접 입력', style: TextStyle(fontSize: 12, fontWeight: FontWeight.w500)),
                                  ),
                                  const Spacer(),
                                  if (isMultiQuestion || isMultiSelect)
                                    FilledButton(
                                      key: const Key('answer-submit-all-btn'),
                                      style: primaryStyle,
                                      onPressed: (_submitting || !allAnswered) ? null : () => _submitAllQuestions(questions),
                                      child: Text(
                                        _submitting
                                            ? '제출 중…'
                                            : (isMultiQuestion ? '답변 제출 ($answeredCount/${questions.length})' : '선택 제출'),
                                        style: const TextStyle(fontSize: 12, fontWeight: FontWeight.w700),
                                      ),
                                    ),
                                ],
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
