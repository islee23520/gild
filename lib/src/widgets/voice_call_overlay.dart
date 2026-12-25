import 'dart:ui';
import 'package:flutter/material.dart';
import '../theme.dart';
import '../voice_call_controller.dart';

/// Compact phone call toggle chip placed in ComposerBar next to `/ 명령`.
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
        return InkWell(
          key: const Key('composer-voice-call-btn'),
          onTap: () => on ? voiceCall.endCall() : voiceCall.startCall(),
          borderRadius: BorderRadius.circular(8),
          child: Container(
            padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 4),
            decoration: BoxDecoration(color: on ? p.green.withValues(alpha: 0.16) : Colors.transparent, borderRadius: BorderRadius.circular(8)),
            child: Row(mainAxisSize: MainAxisSize.min, children: [
              Icon(on ? Icons.call_end_rounded : Icons.call_rounded, size: 14, color: on ? p.green : p.muted),
              const SizedBox(width: 4),
              Text(on ? '통화 중' : '통화', style: TextStyle(color: on ? p.green : p.muted, fontSize: 12, fontWeight: FontWeight.w600)),
            ]),
          ),
        );
      },
    );
  }
}

/// Liquid Glass floating call status bar for Mobile Voice Call Mode (폰 통화 + AGY F6 Live).
class VoiceCallBanner extends StatelessWidget {
  const VoiceCallBanner({super.key, required this.call});
  final MobileVoiceCallController call;

  @override
  Widget build(BuildContext context) {
    final p = HerdrPalette.of(context);
    final isDark = Theme.of(context).brightness == Brightness.dark;
    return ListenableBuilder(
      listenable: call,
      builder: (context, _) {
        if (!call.active) return const SizedBox.shrink();
        final phaseLabel = switch (call.phase) {
          VoiceCallPhase.listening => '듣는 중…',
          VoiceCallPhase.thinking => '응답 대기 중…',
          VoiceCallPhase.speaking => '말하는 중… (탭해 말하기)',
          VoiceCallPhase.agyLive => 'AGY Live 통화 (F6)',
          VoiceCallPhase.idle => '',
        };
        final accent = call.phase == VoiceCallPhase.listening
            ? p.green
            : (call.phase == VoiceCallPhase.speaking ? p.accent : p.yellow);
        final glassFill = (isDark ? const Color(0xFF151922) : const Color(0xFFFDFEFE)).withValues(alpha: isDark ? 0.84 : 0.90);

        return Padding(
          padding: const EdgeInsets.fromLTRB(10, 6, 10, 4),
          child: ClipRRect(
            key: const Key('mobile-voice-call-banner'),
            borderRadius: BorderRadius.circular(16),
            child: BackdropFilter(
              filter: ImageFilter.blur(sigmaX: 16, sigmaY: 16),
              child: Container(
                padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
                decoration: BoxDecoration(
                  color: glassFill,
                  borderRadius: BorderRadius.circular(16),
                  border: Border.all(color: accent.withValues(alpha: 0.55)),
                ),
                child: Column(
                  mainAxisSize: MainAxisSize.min,
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Row(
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
                              call.phase == VoiceCallPhase.speaking ? Icons.volume_up_rounded : Icons.mic_rounded,
                              size: 16,
                              color: accent,
                            ),
                          ),
                        ),
                        const SizedBox(width: 9),
                        Expanded(
                          child: Column(
                            crossAxisAlignment: CrossAxisAlignment.start,
                            children: [
                              Text('${call.targetName} · $phaseLabel', maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(color: p.fg, fontSize: 12.5, fontWeight: FontWeight.w700)),
                              if (call.partialText.isNotEmpty)
                                Text(call.partialText, maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(color: p.accent, fontSize: 11.5)),
                              if (call.errorText.isNotEmpty && call.partialText.isEmpty)
                                Text(call.errorText, maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(color: p.yellow, fontSize: 11)),
                            ],
                          ),
                        ),
                        if (call.isAgyTarget) ...[
                          InkWell(
                            key: const Key('voice-call-mode-toggle'),
                            onTap: () => call.switchMode(call.mode == VoiceCallMode.agyF6 ? VoiceCallMode.phoneLoop : VoiceCallMode.agyF6),
                            borderRadius: BorderRadius.circular(8),
                            child: Container(
                              padding: const EdgeInsets.symmetric(horizontal: 7, vertical: 4),
                              decoration: BoxDecoration(color: p.raised, borderRadius: BorderRadius.circular(8), border: Border.all(color: p.border)),
                              child: Text(call.mode == VoiceCallMode.agyF6 ? 'AGY F6' : '폰 통화', style: TextStyle(color: p.accent, fontSize: 10.5, fontWeight: FontWeight.w700)),
                            ),
                          ),
                          const SizedBox(width: 6),
                        ],
                        Material(
                          color: p.red.withValues(alpha: 0.18),
                          borderRadius: BorderRadius.circular(999),
                          child: InkWell(
                            key: const Key('voice-call-hangup-btn'),
                            borderRadius: BorderRadius.circular(999),
                            onTap: call.endCall,
                            child: Padding(
                              padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 6),
                              child: Row(
                                mainAxisSize: MainAxisSize.min,
                                children: [
                                  Icon(Icons.call_end_rounded, size: 14, color: p.red),
                                  const SizedBox(width: 4),
                                  Text('종료', style: TextStyle(color: p.red, fontSize: 11, fontWeight: FontWeight.w700)),
                                ],
                              ),
                            ),
                          ),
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
}
