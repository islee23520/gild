import 'dart:ui';
import 'package:flutter/material.dart';
import '../theme.dart';
import '../voice_call_controller.dart';

export 'voice_call_full_sheet.dart';

class VoiceCallToggleChip extends StatelessWidget {
  const VoiceCallToggleChip({super.key, required this.voiceCall});
  final MobileVoiceCallController voiceCall;

  @override
  Widget build(BuildContext context) {
    final p = HerdrPalette.of(context);
    return ListenableBuilder(
      listenable: voiceCall,
      builder: (_, _) {
        final on = voiceCall.active;
        final locked = !on && !voiceCall.canStartVoiceCall;
        return Tooltip(
          message: locked ? 'Gemini API 키 필요 · 설정에서 등록 후 통화 가능' : (on ? '통화 화면 열기' : '실시간 음성 통화'),
          child: InkWell(
            key: const Key('composer-voice-call-btn'),
            onTap: () => on ? voiceCall.setExpanded(true) : voiceCall.startCall(),
            borderRadius: BorderRadius.circular(7),
            child: Container(
              padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 6),
              decoration: BoxDecoration(
                color: on ? p.green.withValues(alpha: 0.14) : Colors.transparent,
                borderRadius: BorderRadius.circular(999),
              ),
              child: Row(mainAxisSize: MainAxisSize.min, children: [
                Icon(
                  on ? Icons.graphic_eq_rounded : (locked ? Icons.mic_off_rounded : Icons.mic_none_rounded),
                  size: 19,
                  color: on ? p.green : (locked ? p.dim.withValues(alpha: 0.55) : p.dim),
                ),
                if (locked)
                  Icon(
                    Icons.lock_outline_rounded,
                    key: const Key('composer-voice-call-locked'),
                    size: 11,
                    color: p.yellow.withValues(alpha: 0.85),
                  ),
                if (on) ...[
                  const SizedBox(width: 4),
                  Text('통화 중', style: TextStyle(color: p.green, fontSize: 11.5, fontWeight: FontWeight.w600)),
                ],
              ]),
            ),
          ),
        );
      },
    );
  }
}

class VoiceCallBanner extends StatelessWidget {
  const VoiceCallBanner({super.key, required this.call});
  final MobileVoiceCallController call;

  VoiceCallMode _nextMode(VoiceCallMode cur) => switch (cur) {
        VoiceCallMode.geminiLive => VoiceCallMode.hostAgyLive,
        VoiceCallMode.hostAgyLive => VoiceCallMode.phoneLoop,
        VoiceCallMode.phoneLoop => VoiceCallMode.geminiLive,
      };

  String _modeBadgeLabel(VoiceCallMode mode) => switch (mode) {
        VoiceCallMode.geminiLive => 'Gemini',
        VoiceCallMode.hostAgyLive => 'AGY Live',
        VoiceCallMode.phoneLoop => '폴백',
      };

  @override
  Widget build(BuildContext context) {
    final p = HerdrPalette.of(context);
    final isDark = Theme.of(context).brightness == Brightness.dark;
    return ListenableBuilder(
      listenable: call,
      builder: (context, _) {
        if (!call.active) return const SizedBox.shrink();
        final phaseLabel = switch (call.phase) {
          VoiceCallPhase.connecting => '연결 중…',
          VoiceCallPhase.listening => call.muted ? '음소거됨' : '듣는 중…',
          VoiceCallPhase.thinking => '응답 대기 중…',
          VoiceCallPhase.speaking => '말하는 중…',
          VoiceCallPhase.idle => '',
        };
        final accent = call.muted
            ? p.red
            : switch (call.phase) {
                VoiceCallPhase.listening => p.green,
                VoiceCallPhase.speaking => p.accent,
                VoiceCallPhase.connecting => p.purple,
                VoiceCallPhase.thinking => p.yellow,
                VoiceCallPhase.idle => p.muted,
              };
        final glassFill = (isDark ? const Color(0xFF151922) : const Color(0xFFFDFEFE)).withValues(alpha: isDark ? 0.86 : 0.92);

        return Padding(
          padding: const EdgeInsets.fromLTRB(10, 6, 10, 4),
          child: ClipRRect(
            key: const Key('mobile-voice-call-banner'),
            borderRadius: BorderRadius.circular(16),
            child: BackdropFilter(
              filter: ImageFilter.blur(sigmaX: 16, sigmaY: 16),
              child: InkWell(
                onTap: () => call.setExpanded(true),
                child: Container(
                  padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
                  decoration: BoxDecoration(
                    color: glassFill,
                    borderRadius: BorderRadius.circular(16),
                    border: Border.all(color: accent.withValues(alpha: 0.55)),
                  ),
                  child: Row(
                    children: [
                      InkWell(
                        key: const Key('voice-call-mic-btn'),
                        onTap: call.bargeInListen,
                        borderRadius: BorderRadius.circular(999),
                        child: Container(
                          width: 30,
                          height: 30,
                          decoration: BoxDecoration(color: accent.withValues(alpha: 0.18), shape: BoxShape.circle),
                          child: Icon(
                            call.muted
                                ? Icons.mic_off_rounded
                                : (call.phase == VoiceCallPhase.connecting
                                    ? Icons.sync_rounded
                                    : (call.phase == VoiceCallPhase.speaking ? Icons.volume_up_rounded : Icons.mic_rounded)),
                            size: 16,
                            color: call.muted ? p.red : accent,
                          ),
                        ),
                      ),
                      const SizedBox(width: 9),
                      Expanded(
                        child: Column(
                          crossAxisAlignment: CrossAxisAlignment.start,
                          children: [
                            Text('${call.targetName} · $phaseLabel · ${call.formattedDuration}', maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(color: p.fg, fontSize: 12, fontWeight: FontWeight.w700)),
                            if (call.showTranscript && call.partialText.isNotEmpty)
                              Text(call.partialText, maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(color: p.accent, fontSize: 11.5))
                            else if (call.showTranscript && call.transcript.isNotEmpty)
                              Text(call.transcript.last.text, maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(color: p.muted, fontSize: 11.5))
                            else if (call.activeToolSummary.isNotEmpty)
                              Text(call.activeToolSummary, maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(color: p.yellow, fontSize: 11, fontWeight: FontWeight.w600))
                            else if (call.errorText.isNotEmpty)
                              Text(call.errorText, maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(color: p.yellow, fontSize: 11)),
                          ],
                        ),
                      ),
                      InkWell(
                        key: const Key('voice-call-subtitle-toggle'),
                        onTap: call.toggleShowTranscript,
                        borderRadius: BorderRadius.circular(8),
                        child: Container(
                          padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 4),
                          decoration: BoxDecoration(
                            color: call.showTranscript ? p.accent.withValues(alpha: 0.14) : p.raised,
                            borderRadius: BorderRadius.circular(8),
                            border: Border.all(color: call.showTranscript ? p.accent.withValues(alpha: 0.45) : p.border),
                          ),
                          child: Icon(
                            call.showTranscript ? Icons.subtitles_rounded : Icons.subtitles_off_outlined,
                            size: 14,
                            color: call.showTranscript ? p.accent : p.dim,
                          ),
                        ),
                      ),
                      const SizedBox(width: 5),
                      InkWell(
                        key: const Key('voice-call-mode-toggle'),
                        onTap: () => call.switchMode(_nextMode(call.mode)),
                        borderRadius: BorderRadius.circular(8),
                        child: Container(
                          padding: const EdgeInsets.symmetric(horizontal: 7, vertical: 4),
                          decoration: BoxDecoration(
                            color: call.isLiveMode ? p.accent.withValues(alpha: 0.14) : p.raised,
                            borderRadius: BorderRadius.circular(8),
                            border: Border.all(color: call.isLiveMode ? p.accent.withValues(alpha: 0.45) : p.border),
                          ),
                          child: Text(
                            _modeBadgeLabel(call.mode),
                            style: TextStyle(color: call.isLiveMode ? p.accent : p.muted, fontSize: 10.5, fontWeight: FontWeight.w700),
                          ),
                        ),
                      ),
                      const SizedBox(width: 6),
                      Material(
                        color: p.red.withValues(alpha: 0.18),
                        borderRadius: BorderRadius.circular(999),
                        child: InkWell(
                          key: const Key('voice-call-hangup-btn'),
                          borderRadius: BorderRadius.circular(999),
                          onTap: call.endCall,
                          child: Padding(
                            padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 6),
                            child: Row(mainAxisSize: MainAxisSize.min, children: [
                              Icon(Icons.call_end_rounded, size: 14, color: p.red),
                              const SizedBox(width: 4),
                              Text('종료', style: TextStyle(color: p.red, fontSize: 11, fontWeight: FontWeight.w700)),
                            ]),
                          ),
                        ),
                      ),
                    ],
                  ),
                ),
              ),
            ),
          ),
        );
      },
    );
  }
}
