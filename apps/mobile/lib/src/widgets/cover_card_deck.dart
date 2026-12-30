import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import '../app_controller.dart';
import '../inbox_model.dart';
import '../models.dart';
import '../theme.dart';
import '../ui_regions.dart';
import '../voice_call_controller.dart';

/// Galaxy Z Flip Cover Screen (FlexWindow, ~360x374dp) Card Deck + Voice Orb Hybrid.
///
/// - Idle: Priority-ordered horizontal `PageView` card deck (Needs You -> Direct Bot
///   -> Pinned -> Working -> Recent) with 1-tap approval/option buttons on blocked
///   sessions and a bottom-left cutout-safe "바로 통화" button (respecting the
///   bottom-right dual camera notch).
/// - Active Voice Call: Automatically morphs into a focused Voice Orb stage with
///   live caption, mute, session-step, and 1-tap end-call controls.
class CoverCardDeck extends StatefulWidget {
  const CoverCardDeck({
    super.key,
    required this.controller,
    required this.voiceCall,
    required this.onOpenFullUi,
    required this.onOpenSessionChat,
  });

  final HerdrAppController controller;
  final MobileVoiceCallController voiceCall;
  final VoidCallback onOpenFullUi;
  final ValueChanged<TerminalSession> onOpenSessionChat;

  @override
  State<CoverCardDeck> createState() => _CoverCardDeckState();
}

class _CoverCardDeckState extends State<CoverCardDeck> {
  final PageController _pageCtrl = PageController(viewportFraction: 1.0);
  int _pageIndex = 0;
  bool _submittingPrompt = false;

  @override
  void dispose() {
    _pageCtrl.dispose();
    super.dispose();
  }

  List<TerminalSession> _orderedSessions(HerdrAppController c) {
    final groups = groupPriorityThreads(
      rootSessions: c.rootSessions,
      doriInfo: c.doriInfo,
      archivedKeys: c.sidebarState.archivedKeys,
      includeDirect: false,
    );
    final dori = c.doriInfo?.toSession();
    final out = <TerminalSession>[
      ...groups.needsYou,
      ?dori,
      ...groups.pinned,
      ...groups.working,
      ...groups.recent,
      ...groups.terminals,
    ];
    final seen = <String>{};
    return [for (final s in out) if (seen.add(s.address)) s];
  }

  void _stepCard(List<TerminalSession> sessions, int delta) {
    if (sessions.length < 2) return;
    final next = (_pageIndex + delta + sessions.length) % sessions.length;
    HapticFeedback.selectionClick();
    if (_pageCtrl.hasClients) {
      _pageCtrl.animateToPage(next, duration: const Duration(milliseconds: 220), curve: Curves.easeOutCubic);
    } else {
      setState(() => _pageIndex = next);
      widget.controller.selectSession(sessions[next].address);
    }
  }

  Future<void> _submitQuickOption(PendingPrompt prompt, PendingQuestion q, PromptOption opt) async {
    if (_submittingPrompt) return;
    setState(() => _submittingPrompt = true);
    HapticFeedback.mediumImpact();
    try {
      final Map<String, dynamic> step;
      if (prompt.kind == 'confirm' && opt.keys.isNotEmpty) {
        step = {'type': 'keys', 'keys': opt.keys, 'retarget': false};
      } else {
        final downs = List<String>.filled((opt.index - 1).clamp(0, 16), 'down');
        step = {'type': 'keys', 'keys': [...downs, 'enter']};
      }
      await widget.controller.submitAnswerSteps([step]);
    } finally {
      if (mounted) setState(() => _submittingPrompt = false);
    }
  }

  String _cardSnippet(HerdrAppController c, TerminalSession s, bool isActive) {
    if (isActive && c.pendingPrompt != null) {
      final p = c.pendingPrompt!;
      if (p.questions.isNotEmpty && p.questions.first.question.trim().isNotEmpty) {
        return p.questions.first.question.trim();
      }
      if (p.title.trim().isNotEmpty) return p.title.trim();
    }
    if (isActive && c.turns.isNotEmpty) {
      for (var i = c.turns.length - 1; i >= 0; i--) {
        final t = c.turns[i].text.trim();
        if (t.isNotEmpty) return t.replaceAll(RegExp(r'\s+'), ' ');
      }
    }
    if (s.sessionTitle.trim().isNotEmpty) return s.sessionTitle.trim();
    if (s.title.trim().isNotEmpty) return s.title.trim();
    if (s.isDori) return '바로 통화를 눌러 음성으로 세션을 전환하거나 새 작업을 지시하세요.';
    return s.status == 'working' ? '에이전트가 작업을 처리하고 있습니다…' : '카드를 스와이프해 다른 세션을 확인하거나 바로 통화를 시작하세요.';
  }

  (String, Color) _statusBadge(HerdrPalette p, TerminalSession s, bool hasPrompt) {
    if (hasPrompt || s.status == 'blocked' || s.status == 'waiting') return ('응답 필요', p.yellow);
    if (s.status == 'working') return ('진행 중', p.accent);
    if (s.isDori) return ('음성 준비', p.green);
    return ('대기', p.green);
  }

  @override
  Widget build(BuildContext context) {
    final p = HerdrPalette.of(context);
    final c = widget.controller;
    final vc = widget.voiceCall;

    return AnimatedBuilder(
      animation: Listenable.merge([c.channels.chrome, c.channels.feed, vc]),
      builder: (context, _) {
        final sessions = _orderedSessions(c);
        final localLabel = resolveLocalMachineLabel(c.machines);
        if (sessions.isNotEmpty) {
          final activeIdx = sessions.indexWhere((s) => s.address == c.activeAddress);
          if (activeIdx >= 0 && activeIdx != _pageIndex && !_pageCtrl.hasClients) {
            _pageIndex = activeIdx;
          } else if (_pageIndex >= sessions.length) {
            _pageIndex = 0;
          }
        }
        final safeIdx = sessions.isEmpty ? 0 : _pageIndex.clamp(0, sessions.length - 1);
        final current = sessions.isEmpty ? null : sessions[safeIdx];
        final isActivePrompt = current != null && current.address == c.activeAddress && c.pendingPrompt != null;
        final (statusText, statusColor) = current != null
            ? _statusBadge(p, current, isActivePrompt)
            : ('연결 대기', p.dim);

        return Container(
          key: const Key('cover-card-deck'),
          color: p.bg,
          padding: const EdgeInsets.fromLTRB(10, 6, 10, 8),
          child: Column(
            children: [
              // 1. Minimal 32dp Top Status Bar
              SizedBox(
                height: 32,
                child: Row(
                  children: [
                    Container(
                      width: 7,
                      height: 7,
                      decoration: BoxDecoration(
                        color: vc.active ? p.green : statusColor,
                        shape: BoxShape.circle,
                        boxShadow: [BoxShadow(color: (vc.active ? p.green : statusColor).withValues(alpha: 0.65), blurRadius: 6)],
                      ),
                    ),
                    const SizedBox(width: 6),
                    Expanded(
                      child: Text(
                        vc.active
                            ? '${vc.voiceFocusEnabled ? "Voice Isolation" : "통화 중"} · ${vc.formattedDuration}'
                            : (sessions.isEmpty ? '세션 없음' : '$statusText · ${safeIdx + 1}/${sessions.length}'),
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                        style: TextStyle(color: p.muted, fontSize: 11.5, fontWeight: FontWeight.w700),
                      ),
                    ),
                    InkWell(
                      key: const Key('cover-open-full-ui-btn'),
                      onTap: widget.onOpenFullUi,
                      borderRadius: BorderRadius.circular(999),
                      child: Container(
                        padding: const EdgeInsets.symmetric(horizontal: 9, vertical: 4),
                        decoration: BoxDecoration(
                          color: p.surface,
                          borderRadius: BorderRadius.circular(999),
                          border: Border.all(color: p.border),
                        ),
                        child: Text('전체 UI ↗', style: TextStyle(color: p.fg, fontSize: 10.5, fontWeight: FontWeight.w700)),
                      ),
                    ),
                  ],
                ),
              ),
              const SizedBox(height: 6),

              // 2. Main Stage: Active Voice Orb (Plan B) OR Swipeable Session Card Deck (Plan A)
              Expanded(
                child: vc.active
                    ? _buildVoiceOrbStage(p, vc, sessions)
                    : _buildCardDeckStage(p, c, sessions, localLabel),
              ),
              const SizedBox(height: 8),

              // 3. Bottom Cutout-Safe Action Bar (right: 108dp keeps clear of Flip5/6 dual camera notch)
              Padding(
                padding: const EdgeInsets.only(right: 104),
                child: SizedBox(
                  height: 44,
                  child: vc.active
                      ? Row(
                          children: [
                            Expanded(
                              child: _cutoutPill(
                                key: const Key('cover-end-call-btn'),
                                bg: p.red,
                                fg: Colors.white,
                                icon: Icons.call_end_rounded,
                                label: '통화 종료',
                                onTap: () => vc.endCall(),
                              ),
                            ),
                            const SizedBox(width: 6),
                            _cutoutIconBtn(
                              key: const Key('cover-mute-btn'),
                              p: p,
                              icon: vc.muted ? Icons.mic_off_rounded : Icons.mic_rounded,
                              active: vc.muted,
                              onTap: () => vc.toggleMute(),
                            ),
                            if (sessions.length > 1) ...[
                              const SizedBox(width: 6),
                              _cutoutIconBtn(
                                key: const Key('cover-voice-next-session'),
                                p: p,
                                icon: Icons.swap_vert_rounded,
                                onTap: () => _stepCard(sessions, 1),
                              ),
                            ],
                          ],
                        )
                      : Row(
                          children: [
                            Expanded(
                              child: _cutoutPill(
                                key: const Key('cover-quick-call-btn'),
                                bg: p.green,
                                fg: const Color(0xFF041710),
                                icon: Icons.call_rounded,
                                label: '바로 통화',
                                onTap: () {
                                  HapticFeedback.mediumImpact();
                                  vc.startCall(openFullSheet: false);
                                },
                              ),
                            ),
                            if (sessions.length > 1) ...[
                              const SizedBox(width: 6),
                              _cutoutIconBtn(
                                key: const Key('cover-card-prev'),
                                p: p,
                                icon: Icons.chevron_left_rounded,
                                onTap: () => _stepCard(sessions, -1),
                              ),
                              const SizedBox(width: 4),
                              _cutoutIconBtn(
                                key: const Key('cover-card-next'),
                                p: p,
                                icon: Icons.chevron_right_rounded,
                                onTap: () => _stepCard(sessions, 1),
                              ),
                            ],
                          ],
                        ),
                ),
              ),
            ],
          ),
        );
      },
    );
  }

  Widget _buildVoiceOrbStage(HerdrPalette p, MobileVoiceCallController vc, List<TerminalSession> sessions) {
    final isListening = vc.phase == VoiceCallPhase.listening;
    final isSpeaking = vc.phase == VoiceCallPhase.speaking;
    final orbColor = vc.muted
        ? p.dim
        : (isSpeaking ? p.accent : (isListening ? p.green : p.yellow));
    final phaseLabel = switch (vc.phase) {
      VoiceCallPhase.connecting => '연결 중…',
      VoiceCallPhase.listening => vc.muted ? '음소거됨' : '듣는 중…',
      VoiceCallPhase.thinking => '생각 중…',
      VoiceCallPhase.speaking => '답변 중…',
      VoiceCallPhase.idle => '대기',
    };
    final caption = vc.errorText.isNotEmpty
        ? vc.errorText
        : (vc.activeToolSummary.isNotEmpty
            ? vc.activeToolSummary
            : (vc.showTranscript && vc.partialText.isNotEmpty
                ? vc.partialText
                : (vc.showTranscript && vc.transcript.isNotEmpty
                    ? vc.transcript.last.text
                    : '${vc.targetName.isNotEmpty ? vc.targetName : "Direct Bot"}에 연결됨')));

    return Container(
      key: const Key('cover-voice-orb-stage'),
      width: double.infinity,
      padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 10),
      decoration: BoxDecoration(
        color: p.surface,
        borderRadius: BorderRadius.circular(20),
        border: Border.all(color: orbColor.withValues(alpha: 0.5), width: 1.2),
      ),
      child: Column(
        mainAxisAlignment: MainAxisAlignment.center,
        children: [
          GestureDetector(
            key: const Key('cover-voice-orb'),
            onTap: () => vc.toggleMute(),
            child: AnimatedContainer(
              duration: const Duration(milliseconds: 180),
              width: 88,
              height: 88,
              decoration: BoxDecoration(
                shape: BoxShape.circle,
                color: orbColor.withValues(alpha: 0.22),
                border: Border.all(color: orbColor, width: 2.2),
                boxShadow: [BoxShadow(color: orbColor.withValues(alpha: 0.28), blurRadius: 18, spreadRadius: 2)],
              ),
              child: Column(
                mainAxisAlignment: MainAxisAlignment.center,
                children: [
                  Icon(
                    vc.muted ? Icons.mic_off_rounded : (isSpeaking ? Icons.graphic_eq_rounded : Icons.mic_rounded),
                    size: 28,
                    color: p.fg,
                  ),
                  const SizedBox(height: 2),
                  Text(phaseLabel, style: TextStyle(color: p.fg, fontSize: 10.5, fontWeight: FontWeight.w800)),
                ],
              ),
            ),
          ),
          const SizedBox(height: 10),
          Text(
            caption,
            maxLines: 2,
            overflow: TextOverflow.ellipsis,
            textAlign: TextAlign.center,
            style: TextStyle(color: p.fg, fontSize: 12.5, height: 1.35, fontWeight: FontWeight.w500),
          ),
        ],
      ),
    );
  }

  Widget _buildCardDeckStage(
    HerdrPalette p,
    HerdrAppController c,
    List<TerminalSession> sessions,
    String localLabel,
  ) {
    if (sessions.isEmpty) {
      return Container(
        width: double.infinity,
        padding: const EdgeInsets.all(16),
        decoration: BoxDecoration(
          color: p.surface,
          borderRadius: BorderRadius.circular(20),
          border: Border.all(color: p.border),
        ),
        child: Center(
          child: Text('표시할 활성 세션이 없습니다.\n아래 바로 통화 버튼으로 시작하세요.', textAlign: TextAlign.center, style: TextStyle(color: p.muted, fontSize: 12.5)),
        ),
      );
    }

    return PageView.builder(
      key: const Key('cover-card-pageview'),
      controller: _pageCtrl,
      itemCount: sessions.length,
      onPageChanged: (idx) {
        HapticFeedback.selectionClick();
        setState(() => _pageIndex = idx);
        final target = sessions[idx];
        if (target.address != c.activeAddress) {
          c.selectSession(target.address);
        }
      },
      itemBuilder: (context, idx) {
        final s = sessions[idx];
        final isActive = s.address == c.activeAddress;
        final prompt = isActive ? c.pendingPrompt : null;
        final hasPrompt = prompt != null || s.status == 'blocked' || s.status == 'waiting';
        final mach = formatFlatListMachine(s, localLabel: localLabel);
        final space = cleanSpaceName(s.workspace);
        final meta = s.isDori ? '$mach · Direct Bot' : (space.isNotEmpty ? '$mach · #$space' : mach);
        final snippet = _cardSnippet(c, s, isActive);

        final firstQ = prompt != null
            ? (prompt.questions.isNotEmpty
                ? prompt.questions.first
                : PendingQuestion(question: prompt.title, options: prompt.options, multi: prompt.multi))
            : null;
        final quickOpts = (firstQ != null && !firstQ.multi)
            ? firstQ.options.where((o) => !RegExp(r'^(?:write[- ]?in|other|직접)', caseSensitive: false).hasMatch(o.label.trim())).take(2).toList()
            : const <PromptOption>[];

        return Container(
          key: ValueKey('cover-session-card-${s.address}'),
          padding: const EdgeInsets.fromLTRB(14, 12, 14, 12),
          decoration: BoxDecoration(
            color: p.surface,
            borderRadius: BorderRadius.circular(20),
            border: Border.all(
              color: hasPrompt ? p.yellow.withValues(alpha: 0.65) : p.border,
              width: hasPrompt ? 1.4 : 1.0,
            ),
          ),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Row(
                children: [
                  Expanded(
                    child: Text(
                      meta,
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: TextStyle(color: p.dim, fontSize: 11, fontWeight: FontWeight.w600),
                    ),
                  ),
                  if (s.isPinned) Icon(Icons.push_pin_rounded, size: 12, color: p.yellow),
                ],
              ),
              const SizedBox(height: 3),
              Text(
                s.effectiveName,
                maxLines: 1,
                overflow: TextOverflow.ellipsis,
                style: TextStyle(color: p.fg, fontSize: 17, fontWeight: FontWeight.w800, letterSpacing: -0.3),
              ),
              const SizedBox(height: 5),
              Expanded(
                child: Text(
                  snippet,
                  maxLines: 3,
                  overflow: TextOverflow.ellipsis,
                  style: TextStyle(color: p.muted, fontSize: 12.5, height: 1.38),
                ),
              ),
              const SizedBox(height: 8),
              if (prompt != null && firstQ != null && quickOpts.isNotEmpty)
                Row(
                  children: [
                    for (var i = 0; i < quickOpts.length; i++) ...[
                      if (i > 0) const SizedBox(width: 6),
                      Expanded(
                        child: _cardActionBtn(
                          key: Key('cover-prompt-opt-${quickOpts[i].index}'),
                          bg: i == 0 ? p.yellow : p.raised,
                          fg: i == 0 ? const Color(0xFF1A1102) : p.fg,
                          label: quickOpts[i].label,
                          onTap: _submittingPrompt ? null : () => _submitQuickOption(prompt, firstQ, quickOpts[i]),
                        ),
                      ),
                    ],
                  ],
                )
              else
                Row(
                  children: [
                    Expanded(
                      child: _cardActionBtn(
                        key: const Key('cover-card-open-chat'),
                        bg: p.accent,
                        fg: Colors.white,
                        label: '채팅 열기',
                        onTap: () => widget.onOpenSessionChat(s),
                      ),
                    ),
                    if (sessions.length > 1) ...[
                      const SizedBox(width: 6),
                      Expanded(
                        child: _cardActionBtn(
                          key: const Key('cover-card-next-inline'),
                          bg: p.raised,
                          fg: p.fg,
                          label: '다음 카드 →',
                          onTap: () => _stepCard(sessions, 1),
                        ),
                      ),
                    ],
                  ],
                ),
            ],
          ),
        );
      },
    );
  }

  Widget _cardActionBtn({required Key key, required Color bg, required Color fg, required String label, VoidCallback? onTap}) {
    return Material(
      color: bg,
      borderRadius: BorderRadius.circular(12),
      child: InkWell(
        key: key,
        onTap: onTap,
        borderRadius: BorderRadius.circular(12),
        child: Container(
          height: 40,
          padding: const EdgeInsets.symmetric(horizontal: 10),
          alignment: Alignment.center,
          child: Text(
            label,
            maxLines: 1,
            overflow: TextOverflow.ellipsis,
            style: TextStyle(color: fg, fontSize: 12.5, fontWeight: FontWeight.w700),
          ),
        ),
      ),
    );
  }

  Widget _cutoutPill({required Key key, required Color bg, required Color fg, required IconData icon, required String label, required VoidCallback onTap}) {
    return Material(
      color: bg,
      borderRadius: BorderRadius.circular(999),
      child: InkWell(
        key: key,
        onTap: onTap,
        borderRadius: BorderRadius.circular(999),
        child: Container(
          height: 44,
          padding: const EdgeInsets.symmetric(horizontal: 12),
          child: Row(
            mainAxisAlignment: MainAxisAlignment.center,
            children: [
              Icon(icon, size: 17, color: fg),
              const SizedBox(width: 6),
              Flexible(
                child: Text(label, maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(color: fg, fontSize: 12.5, fontWeight: FontWeight.w800)),
              ),
            ],
          ),
        ),
      ),
    );
  }

  Widget _cutoutIconBtn({required Key key, required HerdrPalette p, required IconData icon, bool active = false, required VoidCallback onTap}) {
    return Material(
      color: active ? p.red.withValues(alpha: 0.24) : p.surface,
      borderRadius: BorderRadius.circular(999),
      child: InkWell(
        key: key,
        onTap: onTap,
        borderRadius: BorderRadius.circular(999),
        child: Container(
          width: 42,
          height: 42,
          decoration: BoxDecoration(
            borderRadius: BorderRadius.circular(999),
            border: Border.all(color: active ? p.red : p.border),
          ),
          child: Icon(icon, size: 19, color: active ? p.red : p.fg),
        ),
      ),
    );
  }
}
