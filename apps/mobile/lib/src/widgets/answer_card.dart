import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import '../answer_card_layout.dart';
import '../app_controller.dart';
import '../models.dart';
import '../pty_answer_sender.dart';
import '../theme.dart';
import '../viewport_layout.dart';
import 'artifact_preview_sheet.dart';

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
  String _dismissedSig = '';
  int _step = 0;
  int _dispatchGen = 0;
  final Map<int, List<int>> _selections = <int, List<int>>{};
  final Map<int, String> _writeInAnswers = <int, String>{};
  final Map<String, String> _stagedArtDecisions = <String, String>{};

  @override
  void dispose() {
    _writeIn.dispose();
    super.dispose();
  }

  String _signatureOf(PendingPrompt prompt) {
    final qs = _questionsOf(prompt);
    final addr = widget.controller.activeAddress ?? '';
    final prof = widget.controller.activeProfile.baseUrl;
    final artKey = prompt.kind == 'artifact-approval'
        ? '|${prompt.artifact?['path'] ?? ''}|${prompt.artifact?['name'] ?? ''}|${prompt.tuiMode ?? ''}|${prompt.pendingCount}|${prompt.artifacts.length}'
        : '';
    return '$prof|$addr|${prompt.kind}|${prompt.title}$artKey|${qs.map((q) => '${q.question}:${q.options.map((o) => o.label).join('~')}').join('||')}';
  }

  void _resetCardState() {
    _dispatchGen += 1;
    _promptSig = '';
    _dismissedSig = '';
    _step = 0;
    _selections.clear();
    _writeInAnswers.clear();
    _stagedArtDecisions.clear();
    _writeIn.clear();
    _showWriteIn = false;
    _submitting = false;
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
      _dispatchGen += 1;
      _promptSig = sig;
      if (_dismissedSig != sig) _dismissedSig = '';
      _step = 0;
      _selections.clear();
      _writeInAnswers.clear();
      _stagedArtDecisions.clear();
      _writeIn.clear();
      _showWriteIn = false;
      _submitting = false;
    }
  }

  static List<String> _navDown(int count) => List<String>.filled(count < 0 ? 0 : count, 'down');

  static bool _isWriteInLabel(String label) =>
      RegExp(r'^(?:write[- ]?in|other|custom|type\b|직접\s*입력|기타)', caseSensitive: false).hasMatch(label.trim());

  Map<String, dynamic> _buildQuestionStep(PendingPrompt prompt, PendingQuestion q, List<int> picked) {
    final sorted = List<int>.from(picked)..sort();
    if (prompt.kind == 'confirm' && sorted.isNotEmpty) {
      final opt = q.options.where((o) => o.index == sorted.first).firstOrNull;
      if (opt != null && opt.keys.isNotEmpty) return {'type': 'keys', 'keys': opt.keys, 'retarget': false};
    }
    if (!q.multi) {
      final idx = sorted.first;
      return {'type': 'keys', 'keys': [..._navDown(idx - 1), 'enter']};
    }
    final keys = <String>[];
    var cur = 0;
    for (final idx in sorted) {
      final ti = (idx - 1).clamp(0, 32);
      keys.addAll(_navDown(ti - cur));
      keys.add('space');
      cur = ti;
    }
    keys.add('enter');
    return {'type': 'keys', 'keys': keys};
  }

  Future<void> _dispatchSteps(List<Map<String, dynamic>> steps) async {
    if (_submitting || steps.isEmpty) return;
    final gen = ++_dispatchGen;
    final sig = _promptSig;
    setState(() {
      _submitting = true;
      _dismissedSig = sig;
    });
    try {
      final ok = await widget.controller.submitAnswerSteps(steps);
      if (!ok && mounted && gen == _dispatchGen && _promptSig == sig) {
        setState(() => _dismissedSig = '');
        ScaffoldMessenger.maybeOf(context)?.showSnackBar(
          const SnackBar(content: Text('답변 전송에 실패했습니다. 다시 시도해 주세요.'), duration: Duration(seconds: 2)),
        );
      }
    } catch (err) {
      if (mounted && gen == _dispatchGen && _promptSig == sig) {
        setState(() => _dismissedSig = '');
        ScaffoldMessenger.maybeOf(context)?.showSnackBar(
          SnackBar(
            content: Text(formatAnswerDispatchError(err)),
            duration: const Duration(seconds: 4),
            action: SnackBarAction(
              label: '터미널 보기',
              onPressed: () => widget.controller.setViewMode(ChatViewMode.terminal),
            ),
          ),
        );
      }
    } finally {
      if (mounted && gen == _dispatchGen) setState(() => _submitting = false);
    }
  }

  Future<void> _submitAllQuestions(PendingPrompt prompt, List<PendingQuestion> questions) async {
    if (_submitting || questions.isEmpty) return;
    final steps = <Map<String, dynamic>>[];
    for (var qi = 0; qi < questions.length; qi++) {
      final q = questions[qi];
      final writeIn = (_writeInAnswers[qi] ?? '').trim();
      if (writeIn.isNotEmpty) {
        final wiOpt = q.options.where((o) => _isWriteInLabel(o.label)).firstOrNull;
        final wiIdx = wiOpt?.index ?? (q.options.length + 1);
        steps.add({'type': 'write-in', 'navKeys': [..._navDown(wiIdx - 1), 'enter'], 'text': writeIn});
        continue;
      }
      final picked = _selections[qi] ?? const <int>[];
      if (picked.isEmpty) continue;
      steps.add(_buildQuestionStep(prompt, q, picked));
    }
    await _dispatchSteps(steps);
  }

  Future<void> _submitWriteIn(PendingPrompt prompt, List<PendingQuestion> questions, int qIdx, PendingQuestion? curQ, String text) async {
    final v = text.trim();
    if (v.isEmpty || _submitting) return;
    if (questions.length > 1) {
      bool autoSubmitAll = false;
      setState(() {
        _writeInAnswers[qIdx] = v;
        _selections.remove(qIdx);
        var nextUnanswered = -1;
        for (var i = 0; i < questions.length; i++) {
          final hasAns = (_selections[i] ?? const <int>[]).isNotEmpty || (_writeInAnswers[i] ?? '').trim().isNotEmpty;
          if (!hasAns) {
            nextUnanswered = i;
            break;
          }
        }
        if (nextUnanswered >= 0) {
          _step = nextUnanswered;
          _writeIn.text = _writeInAnswers[nextUnanswered] ?? '';
          _showWriteIn = false;
        } else {
          autoSubmitAll = true;
        }
      });
      if (autoSubmitAll) {
        await _submitAllQuestions(prompt, questions);
      }
      return;
    }
    final opts = curQ?.options ?? prompt.options;
    if (opts.isNotEmpty && (prompt.kind == 'questions' || prompt.kind == 'choice')) {
      final wiOpt = opts.where((o) => _isWriteInLabel(o.label)).firstOrNull;
      final wiIdx = wiOpt?.index ?? (opts.length + 1);
      await _dispatchSteps([
        {'type': 'write-in', 'navKeys': [..._navDown(wiIdx - 1), 'enter'], 'text': v},
      ]);
      return;
    }
    await _dispatchSteps([
      {'type': 'text', 'text': v},
    ]);
  }

  void _onTapOption(PendingPrompt prompt, List<PendingQuestion> questions, int qIdx, PromptOption opt) {
    if (_submitting) return;
    HapticFeedback.lightImpact();
    final q = questions[qIdx];
    final isMultiQuestion = questions.length > 1;
    if (!isMultiQuestion && !q.multi) {
      if (_isWriteInLabel(opt.label)) {
        setState(() {
          _writeIn.text = _writeInAnswers[qIdx] ?? '';
          _showWriteIn = true;
        });
        return;
      }
      _dispatchSteps([_buildQuestionStep(prompt, q, [opt.index])]);
      return;
    }
    bool autoSubmitAll = false;
    setState(() {
      final cur = List<int>.from(_selections[qIdx] ?? const <int>[]);
      if (q.multi) {
        _writeInAnswers.remove(qIdx);
        if (cur.contains(opt.index)) {
          cur.remove(opt.index);
        } else {
          cur.add(opt.index);
          cur.sort();
        }
        _selections[qIdx] = cur;
      } else {
        if (_isWriteInLabel(opt.label)) {
          _selections.remove(qIdx);
          _writeIn.text = _writeInAnswers[qIdx] ?? '';
          _showWriteIn = true;
          return;
        }
        _writeInAnswers.remove(qIdx);
        _selections[qIdx] = [opt.index];
        var nextUnanswered = -1;
        for (var i = 0; i < questions.length; i++) {
          final hasAns = (_selections[i] ?? const <int>[]).isNotEmpty || (_writeInAnswers[i] ?? '').trim().isNotEmpty;
          if (!hasAns) {
            nextUnanswered = i;
            break;
          }
        }
        if (nextUnanswered >= 0) {
          _step = nextUnanswered;
          _writeIn.text = _writeInAnswers[nextUnanswered] ?? '';
          _showWriteIn = false;
        } else {
          autoSubmitAll = true;
        }
      }
    });
    if (autoSubmitAll) {
      _submitAllQuestions(prompt, questions);
    }
  }

  @override
  Widget build(BuildContext context) {
    final prompt = widget.controller.pendingPrompt;
    if (prompt == null) {
      if (_promptSig.isNotEmpty || _dismissedSig.isNotEmpty || _selections.isNotEmpty || _writeInAnswers.isNotEmpty || _showWriteIn) {
        _resetCardState();
      }
      return const SizedBox.shrink();
    }
    _syncPromptState(prompt);
    if (_dismissedSig.isNotEmpty && _dismissedSig == _promptSig) return const SizedBox.shrink();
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
        if ((_selections[i] ?? const <int>[]).isNotEmpty || (_writeInAnswers[i] ?? '').trim().isNotEmpty) i,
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

    final mq = MediaQuery.of(context);
    final vp = ViewportSpec.of(context);
    final displayMode = widget.controller.answerCardDisplayMode;
    final caps = computeMobileAnswerCardCaps(
      viewportHeight: vp.height,
      bottomInset: mq.viewInsets.bottom,
      isCover: vp.isCover,
      keyboardVisible: vp.keyboardVisible,
      showingWriteIn: _showWriteIn,
    );

    if (displayMode != AnswerCardDisplayMode.expanded) {
      final isComposerMode = displayMode == AnswerCardDisplayMode.composer;
      final isArt = prompt.kind == 'artifact-approval';
      final summary = formatMobileAnswerPeekSummary(
        prompt: prompt,
        step: clampedStep,
        questionCount: questions.length,
        answeredCount: answeredCount,
      );
      return Padding(
        key: const Key('needs-answer-card'),
        padding: EdgeInsets.fromLTRB(12, 4, 12, isComposerMode ? 4 : 8),
        child: Material(
          key: const Key('needs-answer-peek-bar'),
          color: p.surface,
          borderRadius: BorderRadius.circular(10),
          clipBehavior: Clip.antiAlias,
          child: InkWell(
            onTap: () {
              HapticFeedback.selectionClick();
              widget.controller.expandAnswerCard();
            },
            child: Container(
              height: 40,
              decoration: BoxDecoration(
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
                    padding: const EdgeInsets.fromLTRB(12, 0, 8, 0),
                    child: Row(
                      children: [
                        Container(width: 6, height: 6, decoration: BoxDecoration(color: p.yellow, shape: BoxShape.circle)),
                        const SizedBox(width: 6),
                        Container(
                          padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 2),
                          decoration: BoxDecoration(
                            color: (isArt ? p.accent : p.yellow).withValues(alpha: 0.16),
                            borderRadius: BorderRadius.circular(5),
                          ),
                          child: Text(
                            isArt ? '승인 대기' : '응답 대기',
                            style: TextStyle(color: isArt ? p.accent : p.yellow, fontSize: 10, fontWeight: FontWeight.w700),
                          ),
                        ),
                        const SizedBox(width: 7),
                        Expanded(
                          child: Text(
                            summary,
                            maxLines: 1,
                            overflow: TextOverflow.ellipsis,
                            style: TextStyle(color: p.fg, fontSize: 12, fontWeight: FontWeight.w600),
                          ),
                        ),
                        if (!isComposerMode) ...[
                          const SizedBox(width: 4),
                          InkWell(
                            key: const Key('answer-peek-composer-btn'),
                            borderRadius: BorderRadius.circular(6),
                            onTap: () {
                              HapticFeedback.selectionClick();
                              widget.controller.switchAnswerCardToComposer();
                            },
                            child: Container(
                              padding: const EdgeInsets.symmetric(horizontal: 7, vertical: 4),
                              decoration: BoxDecoration(
                                color: p.secondaryBtn,
                                borderRadius: BorderRadius.circular(6),
                                border: Border.all(color: p.hairline),
                              ),
                              child: Text('채팅', style: TextStyle(color: p.fg, fontSize: 11, fontWeight: FontWeight.w600)),
                            ),
                          ),
                        ],
                        const SizedBox(width: 5),
                        InkWell(
                          key: const Key('answer-peek-expand-btn'),
                          borderRadius: BorderRadius.circular(6),
                          onTap: () {
                            HapticFeedback.selectionClick();
                            widget.controller.expandAnswerCard();
                          },
                          child: Container(
                            padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 4),
                            decoration: BoxDecoration(
                              color: p.monoPrimaryBg,
                              borderRadius: BorderRadius.circular(6),
                            ),
                            child: Row(
                              mainAxisSize: MainAxisSize.min,
                              children: [
                                Icon(Icons.keyboard_arrow_up_rounded, size: 13, color: p.monoPrimaryFg),
                                const SizedBox(width: 2),
                                Text(
                                  isComposerMode ? '답변 카드' : '펼치기',
                                  style: TextStyle(color: p.monoPrimaryFg, fontSize: 11, fontWeight: FontWeight.w700),
                                ),
                              ],
                            ),
                          ),
                        ),
                      ],
                    ),
                  ),
                ],
              ),
            ),
          ),
        ),
      );
    }

    return Padding(
      key: const Key('needs-answer-card'),
      padding: const EdgeInsets.fromLTRB(12, 4, 12, 8),
      child: ConstrainedBox(
        constraints: BoxConstraints(maxHeight: caps.cardMaxHeight),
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
                  padding: const EdgeInsets.fromLTRB(14, 8, 10, 9),
                  child: Column(
                    mainAxisSize: MainAxisSize.min,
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
                        Tooltip(
                          message: '일반 채팅 입력으로 전환',
                          child: InkWell(
                            key: const Key('answer-switch-composer-btn'),
                            borderRadius: BorderRadius.circular(6),
                            onTap: () {
                              HapticFeedback.selectionClick();
                              widget.controller.switchAnswerCardToComposer();
                            },
                            child: Padding(
                              padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 4),
                              child: Icon(Icons.chat_bubble_outline_rounded, size: 15, color: p.muted),
                            ),
                          ),
                        ),
                        Tooltip(
                          message: '대화 맥락 보기 (접기)',
                          child: InkWell(
                            key: const Key('answer-collapse-btn'),
                            borderRadius: BorderRadius.circular(6),
                            onTap: () {
                              HapticFeedback.selectionClick();
                              widget.controller.collapseAnswerCard(auto: false);
                            },
                            child: Padding(
                              padding: const EdgeInsets.symmetric(horizontal: 5, vertical: 4),
                              child: Icon(Icons.keyboard_arrow_down_rounded, size: 18, color: p.muted),
                            ),
                          ),
                        ),
                        TextButton(
                          style: TextButton.styleFrom(
                            padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 4),
                            minimumSize: const Size(0, 28),
                            tapTargetSize: MaterialTapTargetSize.shrinkWrap,
                          ),
                          onPressed: _submitting ? null : () => _dispatchSteps(const [
                            {'type': 'keys', 'keys': ['esc'], 'retarget': false},
                          ]),
                          child: Text('Esc', style: TextStyle(color: p.dim, fontSize: 11.5, fontWeight: FontWeight.w500)),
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
                              onTap: () => setState(() {
                                _step = qi;
                                _writeIn.text = _writeInAnswers[qi] ?? '';
                                _showWriteIn = false;
                              }),
                              child: Container(
                                padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 3),
                                decoration: BoxDecoration(
                                  color: qi == clampedStep
                                      ? p.accent.withValues(alpha: 0.18)
                                      : (((_selections[qi] ?? const <int>[]).isNotEmpty || (_writeInAnswers[qi] ?? '').trim().isNotEmpty)
                                          ? p.green.withValues(alpha: 0.14)
                                          : p.secondaryBtn),
                                  borderRadius: BorderRadius.circular(6),
                                  border: Border.all(
                                    color: qi == clampedStep ? p.accent : p.hairline,
                                  ),
                                ),
                                child: Text(
                                  '${qi + 1}${((_selections[qi] ?? const <int>[]).isNotEmpty || (_writeInAnswers[qi] ?? '').trim().isNotEmpty) ? ' ✓' : ''}',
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
                      const SizedBox(height: 6),
                      Flexible(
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
                                      onTap: () => _onTapOption(prompt, questions, clampedStep, opt),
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
                                    onPressed: () => setState(() {
                                      _showWriteIn = !_showWriteIn;
                                      if (_showWriteIn) _writeIn.text = _writeInAnswers[clampedStep] ?? '';
                                    }),
                                    child: const Text('직접 입력', style: TextStyle(fontSize: 12, fontWeight: FontWeight.w500)),
                                  ),
                                  const Spacer(),
                                  if (isMultiQuestion || isMultiSelect)
                                    FilledButton(
                                      key: const Key('answer-submit-all-btn'),
                                      style: primaryStyle,
                                      onPressed: (_submitting || !allAnswered) ? null : () => _submitAllQuestions(prompt, questions),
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
                      Flexible(
                        child: SingleChildScrollView(
                          child: Wrap(
                        spacing: 7,
                        runSpacing: 6,
                        children: [
                          if (prompt.kind == 'artifact-approval') ...[
                            Builder(
                              builder: (ctx) {
                                final ctrl = widget.controller;
                                final art = prompt.artifact ?? (prompt.artifacts.isNotEmpty ? prompt.artifacts.first : const <String, dynamic>{});
                                final artPath = '${art['path'] ?? ''}';
                                final artName = '${art['name'] ?? (artPath.isNotEmpty ? artPath.split('/').last : '')}';
                                final queuedCount = ctrl.currentReviewComments.length;
                                final pendingCnt = prompt.pendingCount > 0 ? prompt.pendingCount : (prompt.artifacts.isNotEmpty ? prompt.artifacts.length : 1);
                                final isMultiArt = prompt.artifacts.length > 1;
                                final stagedCount = isMultiArt
                                    ? prompt.artifacts.where((it) {
                                        final k = '${it['path'] ?? it['name'] ?? ''}';
                                        return _stagedArtDecisions.containsKey(k);
                                      }).length
                                    : 0;
                                final allStaged = isMultiArt && stagedCount == prompt.artifacts.length;
                                final appStaged = isMultiArt
                                    ? prompt.artifacts.where((it) => _stagedArtDecisions['${it['path'] ?? it['name'] ?? ''}'] == 'approved').length
                                    : 0;
                                final rejStaged = isMultiArt
                                    ? prompt.artifacts.where((it) => _stagedArtDecisions['${it['path'] ?? it['name'] ?? ''}'] == 'rejected').length
                                    : 0;
                                Future<void> runArtAction(String action, {bool approveAll = false, String? targetName, String? targetPath, List<Map<String, dynamic>> decisions = const []}) async {
                                  if (_submitting) return;
                                  final messenger = ScaffoldMessenger.maybeOf(ctx);
                                  final startGen = _dispatchGen;
                                  final startSig = _promptSig;
                                  setState(() => _submitting = true);
                                  try {
                                    final ok = await ctrl.submitArtifactReview(
                                      action: action,
                                      artifactName: targetName ?? artName,
                                      artifactPath: targetPath ?? artPath,
                                      decisions: decisions,
                                      approveAll: approveAll,
                                    );
                                    if (!mounted || _dispatchGen != startGen || _promptSig != startSig) return;
                                    if (ok) {
                                      setState(() {
                                        _stagedArtDecisions.clear();
                                        if (decisions.isEmpty || decisions.length >= prompt.artifacts.length) _dismissedSig = startSig;
                                      });
                                    }
                                    messenger?.showSnackBar(
                                      SnackBar(content: Text(ok ? '아티팩트 리뷰 전송됨' : '아티팩트 리뷰 전송 실패')),
                                    );
                                  } finally {
                                    if (mounted && _dispatchGen == startGen) setState(() => _submitting = false);
                                  }
                                }
                                return Column(
                                  crossAxisAlignment: CrossAxisAlignment.start,
                                  children: [
                                    if (isMultiArt) ...[
                                      Padding(
                                        padding: const EdgeInsets.only(bottom: 6),
                                        child: Text(
                                          '각 항목의 승인/거절을 선택한 뒤 한 번에 제출하세요 ($stagedCount/${prompt.artifacts.length} 결정됨)',
                                          style: TextStyle(color: p.muted, fontSize: 11),
                                        ),
                                      ),
                                      ConstrainedBox(
                                        constraints: BoxConstraints(maxHeight: caps.artifactListMaxHeight),
                                        child: SingleChildScrollView(
                                          child: Column(
                                            mainAxisSize: MainAxisSize.min,
                                            children: [
                                              ...prompt.artifacts.take(6).map((item) {
                                        final iName = '${item['name'] ?? 'artifact'}';
                                        final iPath = '${item['path'] ?? ''}';
                                        final iKey = iPath.isNotEmpty ? iPath : iName;
                                        final staged = _stagedArtDecisions[iKey];
                                        return Padding(
                                          padding: const EdgeInsets.only(bottom: 4),
                                          child: Row(
                                            children: [
                                              Icon(
                                                staged == 'approved'
                                                    ? Icons.check_circle_outline
                                                    : (staged == 'rejected' ? Icons.cancel_outlined : Icons.description_outlined),
                                                size: 14,
                                                color: staged == 'approved' ? p.green : (staged == 'rejected' ? p.red : p.muted),
                                              ),
                                              const SizedBox(width: 5),
                                              Expanded(
                                                child: InkWell(
                                                  onTap: iPath.isNotEmpty
                                                      ? () => showArtifactPreviewSheet(ctx, ctrl, p, iName, iPath, ctrl.activeSession?.machine, requestFeedback: true)
                                                      : null,
                                                  child: Text(iName, maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(color: p.fg, fontSize: 11.5, fontWeight: FontWeight.w600)),
                                                ),
                                              ),
                                              TextButton(
                                                style: TextButton.styleFrom(
                                                  padding: const EdgeInsets.symmetric(horizontal: 6),
                                                  minimumSize: const Size(0, 26),
                                                  foregroundColor: staged == 'approved' ? p.green : p.fg,
                                                ),
                                                onPressed: _submitting ? null : () => setState(() {
                                                  if (staged == 'approved') { _stagedArtDecisions.remove(iKey); } else { _stagedArtDecisions[iKey] = 'approved'; }
                                                }),
                                                child: Text(staged == 'approved' ? '승인됨' : '승인', style: const TextStyle(fontSize: 11)),
                                              ),
                                              TextButton(
                                                style: TextButton.styleFrom(
                                                  padding: const EdgeInsets.symmetric(horizontal: 6),
                                                  minimumSize: const Size(0, 26),
                                                  foregroundColor: staged == 'rejected' ? p.red : p.muted,
                                                ),
                                                onPressed: _submitting ? null : () => setState(() {
                                                  if (staged == 'rejected') { _stagedArtDecisions.remove(iKey); } else { _stagedArtDecisions[iKey] = 'rejected'; }
                                                }),
                                                child: Text(staged == 'rejected' ? '거절됨' : '거절', style: const TextStyle(fontSize: 11)),
                                              ),
                                            ],
                                          ),
                                        );
                                              }),
                                            ],
                                          ),
                                        ),
                                      ),
                                      const SizedBox(height: 4),
                                    ],
                                    Wrap(
                                      spacing: 7,
                                      runSpacing: 6,
                                      children: [
                                        if (artPath.isNotEmpty)
                                          FilledButton.tonal(
                                            key: const Key('answer-art-open'),
                                            style: secondaryStyle,
                                            onPressed: () => showArtifactPreviewSheet(ctx, ctrl, p, artName, artPath, ctrl.activeSession?.machine, requestFeedback: true),
                                            child: Text(isMultiArt ? '문서 열기' : '검토 열기', style: const TextStyle(fontSize: 12, fontWeight: FontWeight.w600)),
                                          ),
                                        if (isMultiArt && stagedCount > 0)
                                          FilledButton(
                                            key: const Key('answer-art-approve'),
                                            style: allStaged ? primaryStyle : secondaryStyle,
                                            onPressed: _submitting ? null : () {
                                              final batch = [
                                                for (final it in prompt.artifacts)
                                                  if (_stagedArtDecisions.containsKey('${it['path'] ?? it['name'] ?? ''}'))
                                                    {
                                                      'name': '${it['name'] ?? ''}',
                                                      'path': '${it['path'] ?? ''}',
                                                      'decision': _stagedArtDecisions['${it['path'] ?? it['name'] ?? ''}']!,
                                                    },
                                              ];
                                              runArtAction('batch', decisions: batch);
                                            },
                                            child: Text(
                                              allStaged
                                                  ? '리뷰 제출 (${[if (appStaged > 0) '$appStaged 승인', if (rejStaged > 0) '$rejStaged 거절'].join(' · ')})'
                                                  : '선택 제출 ($stagedCount/${prompt.artifacts.length})',
                                              style: const TextStyle(fontSize: 12, fontWeight: FontWeight.w600),
                                            ),
                                          )
                                        else
                                          OutlinedButton(
                                            key: const Key('answer-art-approve'),
                                            onPressed: _submitting ? null : () => runArtAction(pendingCnt > 1 ? 'approve-all' : 'approve', approveAll: pendingCnt > 1),
                                            child: Text(
                                              queuedCount > 0
                                                  ? 'Proceed (+$queuedCount 코멘트)'
                                                  : (pendingCnt > 1 ? '모두 승인 ($pendingCnt)' : '승인'),
                                              style: const TextStyle(fontSize: 12, fontWeight: FontWeight.w600),
                                            ),
                                          ),
                                        if (!isMultiArt)
                                          FilledButton(
                                            key: const Key('answer-art-reject'),
                                            style: secondaryStyle,
                                            onPressed: _submitting ? null : () => runArtAction('reject'),
                                            child: const Text('거절', style: TextStyle(fontSize: 12, fontWeight: FontWeight.w500)),
                                          ),
                                      ],
                                    ),
                                  ],
                                );
                              },
                            ),
                          ] else ...[
                            FilledButton(
                              style: primaryStyle,
                              onPressed: _submitting ? null : () => _dispatchSteps(const [
                                {'type': 'keys', 'keys': ['y', 'enter'], 'retarget': false},
                              ]),
                              child: const Text('Yes (y)', style: TextStyle(fontSize: 12, fontWeight: FontWeight.w700)),
                            ),
                            FilledButton(
                              style: secondaryStyle,
                              onPressed: _submitting ? null : () => _dispatchSteps(const [
                                {'type': 'keys', 'keys': ['n', 'enter'], 'retarget': false},
                              ]),
                              child: const Text('No (n)', style: TextStyle(fontSize: 12, fontWeight: FontWeight.w500)),
                            ),
                            TextButton(
                              style: TextButton.styleFrom(
                                foregroundColor: p.dim,
                                padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 8),
                                minimumSize: const Size(0, 32),
                              ),
                              onPressed: _submitting ? null : () => _dispatchSteps(const [
                                {'type': 'keys', 'keys': ['enter'], 'retarget': false},
                              ]),
                              child: const Text('Enter', style: TextStyle(fontSize: 12, fontWeight: FontWeight.w500)),
                            ),
                          ],
                          TextButton(
                            style: TextButton.styleFrom(
                              foregroundColor: p.dim,
                              padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 8),
                              minimumSize: const Size(0, 32),
                            ),
                            onPressed: () => setState(() => _showWriteIn = !_showWriteIn),
                            child: const Text('직접 입력', style: TextStyle(fontSize: 12, fontWeight: FontWeight.w500)),
                          ),
                        ],
                      ),
                        ),
                      ),
                    ],
                    if (_showWriteIn) ...[
                      const SizedBox(height: 8),
                      Row(
                        children: [
                          Expanded(
                            child: TextField(
                              controller: _writeIn,
                              textInputAction: TextInputAction.send,
                              onSubmitted: (_) {
                                if (_submitting) return;
                                final v = _writeIn.text.trim();
                                if (v.isEmpty) return;
                                _writeIn.clear();
                                setState(() => _showWriteIn = false);
                                _submitWriteIn(prompt, questions, clampedStep, curQ, v);
                              },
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
                            onPressed: _submitting ? null : () {
                              final v = _writeIn.text.trim();
                              if (v.isEmpty) return;
                              _writeIn.clear();
                              setState(() => _showWriteIn = false);
                              _submitWriteIn(prompt, questions, clampedStep, curQ, v);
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
      ),
    );
  }
}
