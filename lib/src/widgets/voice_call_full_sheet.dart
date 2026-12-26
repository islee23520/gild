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
        if (!call.active || !call.expanded) return const SizedBox.shrink();
        final accent = call.muted
            ? p.red
            : (call.phase == VoiceCallPhase.listening ? p.green : (call.phase == VoiceCallPhase.speaking ? p.accent : p.yellow));
        final phaseLabel = switch (call.phase) {
          VoiceCallPhase.listening => call.muted ? '음소거됨' : '듣는 중…',
          VoiceCallPhase.thinking => '응답 대기 중…',
          VoiceCallPhase.speaking => '말하는 중…',
          VoiceCallPhase.agyLive => 'AGY Live 통화 (F6)',
          VoiceCallPhase.idle => '',
        };
        final bg = (isDark ? const Color(0xFF0C1018) : const Color(0xFFF4F7FB)).withValues(alpha: 0.96);
        final recent = call.transcript.length > 4 ? call.transcript.sublist(call.transcript.length - 4) : call.transcript;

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
                          ]),
                        ),
                        if (call.isAgyTarget)
                          TextButton(
                            onPressed: () => call.switchMode(call.mode == VoiceCallMode.agyF6 ? VoiceCallMode.phoneLoop : VoiceCallMode.agyF6),
                            child: Text(call.mode == VoiceCallMode.agyF6 ? 'AGY F6' : '폰 통화', style: TextStyle(color: p.accent, fontSize: 12, fontWeight: FontWeight.w700)),
                          )
                        else
                          const SizedBox(width: 48),
                      ],
                    ),
                    const Spacer(),
                    InkWell(
                      onTap: call.bargeInListen,
                      borderRadius: BorderRadius.circular(999),
                      child: AnimatedContainer(
                        duration: const Duration(milliseconds: 260),
                        width: call.phase == VoiceCallPhase.listening || call.phase == VoiceCallPhase.speaking ? 156 : 138,
                        height: call.phase == VoiceCallPhase.listening || call.phase == VoiceCallPhase.speaking ? 156 : 138,
                        decoration: BoxDecoration(
                          shape: BoxShape.circle,
                          color: accent.withValues(alpha: 0.14),
                          border: Border.all(color: accent.withValues(alpha: 0.65), width: 2.5),
                          boxShadow: [BoxShadow(color: accent.withValues(alpha: 0.28), blurRadius: 36, spreadRadius: 6)],
                        ),
                        child: Icon(
                          call.muted ? Icons.mic_off_rounded : (call.phase == VoiceCallPhase.speaking ? Icons.graphic_eq_rounded : Icons.mic_rounded),
                          size: 56,
                          color: call.muted ? p.red : accent,
                        ),
                      ),
                    ),
                    const SizedBox(height: 22),
                    if (call.partialText.isNotEmpty)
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
                        call.phase == VoiceCallPhase.speaking ? '원할 때 중앙 버튼을 탭하면 즉시 말끊기(끼어들기) 됩니다' : '말씀하시면 자동으로 전송되고 답변을 음성으로 들려드립니다',
                        textAlign: TextAlign.center,
                        style: TextStyle(color: p.muted, fontSize: 12.5),
                      ),
                    const SizedBox(height: 16),
                    if (recent.isNotEmpty)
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
                          icon: call.speakerOn ? Icons.volume_up_rounded : Icons.hearing_rounded,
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
