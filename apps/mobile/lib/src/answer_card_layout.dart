import 'models.dart';

enum AnswerCardDisplayMode {
  expanded,
  peek,
  composer,
}

class AnswerCardCaps {
  const AnswerCardCaps({
    required this.cardMaxHeight,
    required this.optionsMaxHeight,
    required this.artifactListMaxHeight,
  });

  final double cardMaxHeight;
  final double optionsMaxHeight;
  final double artifactListMaxHeight;
}

AnswerCardCaps computeMobileAnswerCardCaps({
  required double viewportHeight,
  double bottomInset = 0,
  bool isCover = false,
  bool keyboardVisible = false,
  bool showingWriteIn = false,
}) {
  final avail = (viewportHeight - bottomInset).clamp(160.0, 2000.0);
  final double cardMax;
  if (isCover) {
    cardMax = (avail * 0.42).clamp(96.0, 148.0);
  } else if (keyboardVisible) {
    final ratio = showingWriteIn ? 0.54 : 0.42;
    cardMax = (avail * ratio).clamp(132.0, 250.0);
  } else {
    cardMax = (avail * 0.38).clamp(164.0, 320.0);
  }
  final optionsMax = (cardMax - 116.0).clamp(72.0, 208.0);
  final artListMax = (cardMax - 120.0).clamp(72.0, 184.0);
  return AnswerCardCaps(
    cardMaxHeight: cardMax,
    optionsMaxHeight: optionsMax,
    artifactListMaxHeight: artListMax,
  );
}

class AnswerCardScrollTransition {
  const AnswerCardScrollTransition({
    required this.mode,
    required this.autoCollapsed,
    required this.changed,
  });

  final AnswerCardDisplayMode mode;
  final bool autoCollapsed;
  final bool changed;
}

AnswerCardScrollTransition resolveAnswerCardScrollTransition({
  required AnswerCardDisplayMode currentMode,
  required bool autoCollapsed,
  required bool readingAboveBottom,
}) {
  if (readingAboveBottom) {
    if (currentMode == AnswerCardDisplayMode.expanded) {
      return const AnswerCardScrollTransition(
        mode: AnswerCardDisplayMode.peek,
        autoCollapsed: true,
        changed: true,
      );
    }
    return AnswerCardScrollTransition(mode: currentMode, autoCollapsed: autoCollapsed, changed: false);
  }
  if (currentMode == AnswerCardDisplayMode.peek && autoCollapsed) {
    return const AnswerCardScrollTransition(
      mode: AnswerCardDisplayMode.expanded,
      autoCollapsed: false,
      changed: true,
    );
  }
  return AnswerCardScrollTransition(mode: currentMode, autoCollapsed: autoCollapsed, changed: false);
}

String computePendingPromptLayoutSig({
  required String? address,
  required PendingPrompt? prompt,
}) {
  if (prompt == null) return '';
  final qs = prompt.questions.isNotEmpty
      ? prompt.questions
      : (prompt.options.isNotEmpty
          ? [PendingQuestion(question: prompt.title, options: prompt.options, multi: prompt.multi)]
          : const <PendingQuestion>[]);
  final artKey = prompt.kind == 'artifact-approval'
      ? '|${prompt.artifact?['path'] ?? ''}|${prompt.artifact?['name'] ?? ''}|${prompt.pendingCount}|${prompt.artifacts.length}'
      : '';
  return '${address ?? ''}|${prompt.kind}|${prompt.title}$artKey|${qs.map((q) => '${q.question}:${q.options.map((o) => o.label).join('~')}').join('||')}';
}

String formatMobileAnswerPeekSummary({
  required PendingPrompt prompt,
  required int step,
  required int questionCount,
  required int answeredCount,
}) {
  if (prompt.kind == 'artifact-approval') {
    final cnt = prompt.pendingCount > 0 ? prompt.pendingCount : (prompt.artifacts.isNotEmpty ? prompt.artifacts.length : 1);
    final name = '${prompt.artifact?['name'] ?? (prompt.artifacts.isNotEmpty ? prompt.artifacts.first['name'] : null) ?? prompt.title}';
    return cnt > 1 ? '$name 외 ${cnt - 1}건 승인 대기' : '$name 승인 대기';
  }
  final curTitle = (questionCount > 0 && step >= 0 && step < prompt.questions.length)
      ? prompt.questions[step].question
      : prompt.title;
  final prefix = questionCount > 1
      ? 'Q${step + 1}/$questionCount${answeredCount > 0 ? ' ($answeredCount/$questionCount 선택)' : ''} · '
      : '';
  return '$prefix$curTitle';
}
