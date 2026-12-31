import 'dart:io' show Platform;
import 'package:flutter/foundation.dart' show kIsWeb;
import 'package:flutter/material.dart';
import '../theme.dart';
import '../voice_call_controller.dart';

class VoiceCallFullOverlay extends StatelessWidget {
  const VoiceCallFullOverlay({super.key, required this.call});
  final MobileVoiceCallController call;

  @override
  Widget build(BuildContext context) {
    final p = HerdrPalette.of(context);
    final isDark = Theme.of(context).brightness == Brightness.dark;
    return ListenableBuilder(
      listenable: call,
      builder: (context, _) {
        if (!call.active || !call.expanded || !call.showCallOverlay) return const SizedBox.shrink();
        final accent = call.muted
            ? p.red
            : switch (call.phase) {
                VoiceCallPhase.listening => p.green,
                VoiceCallPhase.speaking => p.accent,
                VoiceCallPhase.connecting => p.purple,
                VoiceCallPhase.thinking => p.yellow,
                VoiceCallPhase.idle => p.muted,
              };
        final phaseLabel = switch (call.phase) {
          VoiceCallPhase.connecting => '연결 중…',
          VoiceCallPhase.listening => call.muted ? '음소거됨' : '듣는 중…',
          VoiceCallPhase.thinking => '응답 대기 중…',
          VoiceCallPhase.speaking => '말하는 중…',
          VoiceCallPhase.idle => '',
        };
        final bg = (isDark ? const Color(0xFF0C1018) : const Color(0xFFF4F7FB)).withValues(alpha: 0.96);
        final recent = call.transcript.length > 4 ? call.transcript.sublist(call.transcript.length - 4) : call.transcript;
        final level = (call.isLiveMode && !call.muted) ? call.micLevel.clamp(0.0, 1.0) : 0.0;
        final baseSize = (call.phase == VoiceCallPhase.listening || call.phase == VoiceCallPhase.speaking) ? 152.0 : 138.0;
        final orbSize = baseSize + (level * 26.0);

        return Positioned.fill(
          child: Material(
            key: const Key('voice-call-full-overlay'),
            color: bg,
            child: SafeArea(
              child: Padding(
                padding: const EdgeInsets.fromLTRB(20, 14, 20, 24),
                child: Column(
                  children: [
                    Row(
                      children: [
                        IconButton(
                          key: const Key('voice-call-minimize-btn'),
                          tooltip: '통화 창 축소',
                          onPressed: () => call.setExpanded(false),
                          icon: Icon(Icons.keyboard_arrow_down_rounded, size: 28, color: p.muted),
                        ),
                        Expanded(
                          child: Column(children: [
                            Text(call.targetName, maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(color: p.fg, fontSize: 16, fontWeight: FontWeight.w700)),
                            const SizedBox(height: 2),
                            Text('$phaseLabel · ${call.formattedDuration}', style: TextStyle(color: accent, fontSize: 12, fontWeight: FontWeight.w600)),
                            if (call.isLiveMode && call.sessionContextSynced) ...[
                              const SizedBox(height: 3),
                              Text(
                                '세션 컨텍스트 실시간 연동 중',
                                key: const Key('voice-call-context-synced-badge'),
                                style: TextStyle(color: p.green, fontSize: 10.5, fontWeight: FontWeight.w600),
                              ),
                            ],
                            if (call.mode == VoiceCallMode.geminiLive) ...[
                              const SizedBox(height: 3),
                              Text(
                                'Gemini 예상 비용: ${formatUsdCost(call.currentCallCostUsd)} (${formatCompactTokens(call.currentCallTokens)} tok) · 오늘 ${formatUsdCost(call.usageTracker.todayCostUsd)}',
                                key: const Key('voice-call-cost-chip'),
                                maxLines: 1,
                                overflow: TextOverflow.ellipsis,
                                style: TextStyle(color: p.muted, fontSize: 10.5, fontWeight: FontWeight.w600),
                              ),
                            ],
                          ]),
                        ),
                        IconButton(
                          key: const Key('voice-call-full-subtitle-toggle'),
                          tooltip: call.showTranscript ? '자막 숨기기' : '문장 자막 보기',
                          onPressed: call.toggleShowTranscript,
                          icon: Icon(
                            call.showTranscript ? Icons.subtitles_rounded : Icons.subtitles_off_outlined,
                            size: 22,
                            color: call.showTranscript ? p.accent : p.muted,
                          ),
                        ),
                      ],
                    ),
                    const SizedBox(height: 12),
                    _modeSelector(p),
                    const SizedBox(height: 8),
                    _voiceFocusStrip(p),
                    const Spacer(),
                    InkWell(
                      key: const Key('voice-call-orb-btn'),
                      onTap: call.bargeInListen,
                      borderRadius: BorderRadius.circular(999),
                      child: AnimatedContainer(
                        duration: const Duration(milliseconds: 90),
                        width: orbSize,
                        height: orbSize,
                        decoration: BoxDecoration(
                          shape: BoxShape.circle,
                          color: accent.withValues(alpha: 0.14 + (level * 0.12)),
                          border: Border.all(color: accent.withValues(alpha: 0.65), width: 2.5),
                          boxShadow: [
                            BoxShadow(
                              color: accent.withValues(alpha: 0.26 + (level * 0.18)),
                              blurRadius: 32 + (level * 22),
                              spreadRadius: 4 + (level * 10),
                            ),
                          ],
                        ),
                        child: Icon(
                          call.muted
                              ? Icons.mic_off_rounded
                              : (call.phase == VoiceCallPhase.connecting
                                  ? Icons.sync_rounded
                                  : (call.phase == VoiceCallPhase.speaking ? Icons.graphic_eq_rounded : Icons.mic_rounded)),
                          size: 56,
                          color: call.muted ? p.red : accent,
                        ),
                      ),
                    ),
                    if (call.activeToolSummary.isNotEmpty) ...[
                      const SizedBox(height: 16),
                      Container(
                        key: const Key('voice-call-tool-chip'),
                        padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 6),
                        decoration: BoxDecoration(
                          color: p.yellow.withValues(alpha: 0.16),
                          borderRadius: BorderRadius.circular(999),
                          border: Border.all(color: p.yellow.withValues(alpha: 0.5)),
                        ),
                        child: Row(
                          mainAxisSize: MainAxisSize.min,
                          children: [
                            Icon(Icons.bolt_rounded, size: 15, color: p.yellow),
                            const SizedBox(width: 6),
                            Flexible(
                              child: Text(
                                call.activeToolSummary,
                                maxLines: 1,
                                overflow: TextOverflow.ellipsis,
                                style: TextStyle(color: p.yellow, fontSize: 12, fontWeight: FontWeight.w700),
                              ),
                            ),
                          ],
                        ),
                      ),
                    ],
                    const SizedBox(height: 18),
                    if (call.showTranscript && call.partialText.isNotEmpty)
                      Container(
                        width: double.infinity,
                        padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 10),
                        decoration: BoxDecoration(color: p.raised, borderRadius: BorderRadius.circular(14), border: Border.all(color: p.accent.withValues(alpha: 0.4))),
                        child: Text(call.partialText, textAlign: TextAlign.center, style: TextStyle(color: p.fg, fontSize: 14, height: 1.4)),
                      )
                    else if (call.errorText.isNotEmpty)
                      Text(call.errorText, textAlign: TextAlign.center, style: TextStyle(color: p.yellow, fontSize: 12.5))
                    else
                      Text(
                        call.isLiveMode
                            ? '언제든 말하면 자동으로 끼어들기(바지인)됩니다'
                            : (call.phase == VoiceCallPhase.speaking
                                ? '원할 때 중앙 버튼을 탭하면 즉시 말끊기(끼어들기) 됩니다'
                                : '말씀하시면 자동으로 전송되고 답변을 음성으로 들려드립니다'),
                        textAlign: TextAlign.center,
                        style: TextStyle(color: p.muted, fontSize: 12.5),
                      ),
                    const SizedBox(height: 16),
                    if (call.showTranscript && recent.isNotEmpty)
                      Container(
                        width: double.infinity,
                        padding: const EdgeInsets.all(12),
                        decoration: BoxDecoration(color: p.raised.withValues(alpha: 0.72), borderRadius: BorderRadius.circular(14), border: Border.all(color: p.border)),
                        child: Column(
                          crossAxisAlignment: CrossAxisAlignment.start,
                          children: recent.map((ln) => Padding(
                            padding: const EdgeInsets.symmetric(vertical: 3),
                            child: Text(
                              '${ln.role == 'user' ? '나' : call.targetName}: ${ln.text}',
                              maxLines: 2,
                              overflow: TextOverflow.ellipsis,
                              style: TextStyle(color: ln.role == 'user' ? p.muted : p.fg, fontSize: 12, height: 1.35),
                            ),
                          )).toList(),
                        ),
                      ),
                    const Spacer(),
                    Row(
                      mainAxisAlignment: MainAxisAlignment.spaceEvenly,
                      children: [
                        _roundControl(
                          key: const Key('voice-call-mute-btn'),
                          icon: call.muted ? Icons.mic_off_rounded : Icons.mic_none_rounded,
                          label: call.muted ? '음소거 해제' : '음소거',
                          bg: call.muted ? p.red.withValues(alpha: 0.2) : p.raised,
                          fg: call.muted ? p.red : p.fg,
                          onTap: call.toggleMute,
                        ),
                        _roundControl(
                          key: const Key('voice-call-speaker-btn'),
                          icon: call.speakerOn ? Icons.volume_up_rounded : Icons.phone_in_talk_rounded,
                          label: call.speakerOn ? '스피커' : '수화기',
                          bg: call.speakerOn ? p.accent.withValues(alpha: 0.2) : p.raised,
                          fg: call.speakerOn ? p.accent : p.fg,
                          onTap: call.toggleSpeaker,
                        ),
                        _roundControl(
                          key: const Key('voice-call-full-hangup-btn'),
                          icon: Icons.call_end_rounded,
                          label: '통화 종료',
                          bg: p.red,
                          fg: Colors.white,
                          onTap: call.endCall,
                        ),
                      ],
                    ),
                  ],
                ),
              ),
            ),
          ),
        );
      },
    );
  }

  Widget _voiceFocusStrip(HerdrPalette p) {
    final isIos = !kIsWeb && Platform.isIOS;
    Widget chip({required Key key, required IconData icon, required String label, required bool on, required VoidCallback onTap, Color? tone}) {
      final c = tone ?? p.green;
      return InkWell(
        key: key,
        onTap: onTap,
        borderRadius: BorderRadius.circular(999),
        child: Container(
          padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 5),
          decoration: BoxDecoration(
            color: on ? c.withValues(alpha: 0.16) : p.raised,
            borderRadius: BorderRadius.circular(999),
            border: Border.all(color: on ? c.withValues(alpha: 0.65) : p.border),
          ),
          child: Row(
            mainAxisSize: MainAxisSize.min,
            children: [
              Icon(icon, size: 13, color: on ? c : p.muted),
              const SizedBox(width: 4),
              Text(label, style: TextStyle(color: on ? c : p.muted, fontSize: 11, fontWeight: FontWeight.w600)),
            ],
          ),
        ),
      );
    }

    return Column(
      mainAxisSize: MainAxisSize.min,
      children: [
        Wrap(
          spacing: 6,
          runSpacing: 6,
          alignment: WrapAlignment.center,
          children: [
            chip(
              key: const Key('voice-focus-toggle'),
              icon: call.voiceFocusEnabled ? Icons.noise_aware_rounded : Icons.hearing_disabled_rounded,
              label: call.voiceFocusEnabled ? '음성 집중 ON' : '음성 집중 OFF',
              on: call.voiceFocusEnabled,
              onTap: call.toggleVoiceFocus,
            ),
            chip(
              key: const Key('voice-voiceprint-btn'),
              icon: call.hasOwnerVoiceprint ? Icons.verified_user_rounded : Icons.record_voice_over_rounded,
              label: call.enrollingVoiceprint
                  ? '등록 중 ${(call.enrollmentProgress * 100).round()}%'
                  : (call.hasOwnerVoiceprint ? '화자 고정 ON (초기화)' : '내 목소리 등록 (3초)'),
              on: call.hasOwnerVoiceprint || call.enrollingVoiceprint,
              tone: p.accent,
              onTap: call.enrollingVoiceprint
                  ? () {}
                  : (call.hasOwnerVoiceprint ? call.clearVoiceprint : call.startVoiceprintEnrollment),
            ),
            if (isIos)
              chip(
                key: const Key('voice-ios-isolation-btn'),
                icon: Icons.spatial_audio_rounded,
                label: 'iOS 음성 분리',
                on: false,
                tone: p.purple,
                onTap: call.openIosMicModePicker,
              ),
          ],
        ),
        if (call.enrollingVoiceprint)
          Padding(
            padding: const EdgeInsets.only(top: 6),
            child: Text(
              '"길드야, 지금 진행 중인 작업 상태를 알려 줘"라고 3초간 말씀해 주세요',
              textAlign: TextAlign.center,
              style: TextStyle(color: p.accent, fontSize: 11.5, fontWeight: FontWeight.w600),
            ),
          ),
      ],
    );
  }

  Widget _modeSelector(HerdrPalette p) {
    return Container(
      key: const Key('voice-call-mode-selector'),
      padding: const EdgeInsets.all(3),
      decoration: BoxDecoration(
        color: p.raised,
        borderRadius: BorderRadius.circular(999),
        border: Border.all(color: p.border),
      ),
      child: Row(
        mainAxisSize: MainAxisSize.min,
        children: [
          _modePill(p, key: const Key('voice-mode-gemini'), label: 'Gemini Live', target: VoiceCallMode.geminiLive),
          _modePill(p, key: const Key('voice-mode-host-agy'), label: 'AGY Live', target: VoiceCallMode.hostAgyLive),
          _modePill(p, key: const Key('voice-mode-phone-loop'), label: '폴백', target: VoiceCallMode.phoneLoop),
        ],
      ),
    );
  }

  Widget _modePill(HerdrPalette p, {required Key key, required String label, required VoiceCallMode target}) {
    final selected = call.mode == target;
    return InkWell(
      key: key,
      borderRadius: BorderRadius.circular(999),
      onTap: () => call.switchMode(target),
      child: AnimatedContainer(
        duration: const Duration(milliseconds: 160),
        padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 6),
        decoration: BoxDecoration(
          color: selected ? p.accent.withValues(alpha: 0.2) : Colors.transparent,
          borderRadius: BorderRadius.circular(999),
          border: Border.all(color: selected ? p.accent.withValues(alpha: 0.6) : Colors.transparent),
        ),
        child: Text(
          label,
          style: TextStyle(
            color: selected ? p.accent : p.muted,
            fontSize: 11.5,
            fontWeight: selected ? FontWeight.w700 : FontWeight.w500,
          ),
        ),
      ),
    );
  }

  Widget _roundControl({required Key key, required IconData icon, required String label, required Color bg, required Color fg, required VoidCallback onTap}) {
    return Column(mainAxisSize: MainAxisSize.min, children: [
      Material(
        color: bg,
        shape: const CircleBorder(),
        child: InkWell(
          key: key,
          customBorder: const CircleBorder(),
          onTap: onTap,
          child: SizedBox(width: 60, height: 60, child: Icon(icon, size: 26, color: fg)),
        ),
      ),
      const SizedBox(height: 6),
      Text(label, style: TextStyle(color: fg == Colors.white ? Colors.redAccent : fg, fontSize: 11.5, fontWeight: FontWeight.w600)),
    ]);
  }
}
