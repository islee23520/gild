import 'package:flutter/material.dart';
import '../app_controller.dart';
import '../theme.dart';
import 'connection_sheet.dart';
import 'github_auth_sheet.dart';

/// Conversational inline GitHub Handoff card (Variant A + C hybrid).
/// Appears directly inside the Thread Inbox or Feed while disconnected/in demo
/// mode, allowing 1-tap GitHub Device Flow without opening a developer form.
class InlineGithubCard extends StatelessWidget {
  const InlineGithubCard({super.key, required this.controller, this.compact = false});
  final HerdrAppController controller;
  final bool compact;

  @override
  Widget build(BuildContext context) {
    final p = HerdrPalette.of(context);
    final c = controller;
    if (!c.demoMode && c.activeProfile.token.isNotEmpty && c.connectionError == null) {
      return const SizedBox.shrink();
    }
    final isDark = Theme.of(context).brightness == Brightness.dark;
    final cardBg = isDark ? p.raised : const Color(0xFF16181E);
    final fg = Colors.white;
    final sub = Colors.white.withValues(alpha: 0.72);
    final hasRealHost = !c.activeProfile.cleanBaseUrl.contains('127.0.0.1');

    return Container(
      key: const Key('inline-github-handoff-card'),
      width: double.infinity,
      margin: EdgeInsets.fromLTRB(compact ? 10 : 12, compact ? 8 : 10, compact ? 10 : 12, 6),
      padding: EdgeInsets.all(compact ? 14 : 16),
      decoration: BoxDecoration(
        color: cardBg,
        borderRadius: BorderRadius.circular(16),
        border: Border.all(color: isDark ? p.border : Colors.transparent),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        mainAxisSize: MainAxisSize.min,
        children: [
          Row(
            children: [
              Container(
                width: 26,
                height: 26,
                decoration: BoxDecoration(color: p.accent, borderRadius: BorderRadius.circular(7)),
                alignment: Alignment.center,
                child: const Text('G', style: TextStyle(color: Colors.white, fontSize: 13, fontWeight: FontWeight.w800)),
              ),
              const SizedBox(width: 10),
              Expanded(
                child: Text(
                  c.connectionError != null ? '릴레이 재연결 필요' : 'GitHub 메시 연결',
                  style: TextStyle(color: fg, fontSize: 14.5, fontWeight: FontWeight.w700),
                ),
              ),
              if (c.machines.isNotEmpty)
                Container(
                  padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 3),
                  decoration: BoxDecoration(
                    color: Colors.white.withValues(alpha: 0.1),
                    borderRadius: BorderRadius.circular(999),
                  ),
                  child: Text(
                    '${c.machines.length}대 대기',
                    style: TextStyle(color: sub, fontSize: 11, fontWeight: FontWeight.w600),
                  ),
                ),
            ],
          ),
          const SizedBox(height: 8),
          Text(
            c.connectionError != null && (c.connectionError!.contains('401') || c.connectionError!.contains('Unauthorized'))
                ? '세션 인증이 만료되었거나 연결 전입니다. GitHub 승인 한 번으로 연결된 머신 스레드를 바로 이어서 조작합니다.'
                : (c.connectionError ?? 'GitHub 계정으로 한 번 승인하면 연결된 머신의 스레드와 변경점을 바로 이어서 조작합니다.'),
            style: TextStyle(color: sub, fontSize: 12.5, height: 1.45),
          ),
          const SizedBox(height: 12),
          Row(
            children: [
              Expanded(
                child: SizedBox(
                  height: 48,
                  child: FilledButton.icon(
                    key: const Key('inline-github-connect-btn'),
                    style: FilledButton.styleFrom(
                      backgroundColor: p.accent,
                      foregroundColor: Colors.white,
                      shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(12)),
                    ),
                    onPressed: () {
                      if (hasRealHost) {
                        showGithubAuthSheet(context, c, profile: c.activeProfile);
                      } else {
                        showConnectionSheet(context, c);
                      }
                    },
                    icon: const Icon(Icons.verified_user_outlined, size: 18),
                    label: const Text('GitHub으로 연결', style: TextStyle(fontSize: 13.5, fontWeight: FontWeight.w700)),
                  ),
                ),
              ),
              const SizedBox(width: 8),
              SizedBox(
                height: 48,
                child: OutlinedButton(
                  key: const Key('inline-host-settings-btn'),
                  style: OutlinedButton.styleFrom(
                    foregroundColor: fg,
                    side: BorderSide(color: Colors.white.withValues(alpha: 0.2)),
                    shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(12)),
                    padding: const EdgeInsets.symmetric(horizontal: 12),
                  ),
                  onPressed: () => showConnectionSheet(context, c),
                  child: const Text('호스트', style: TextStyle(fontSize: 12.5, fontWeight: FontWeight.w600)),
                ),
              ),
            ],
          ),
        ],
      ),
    );
  }
}
