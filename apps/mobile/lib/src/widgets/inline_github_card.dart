import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import '../app_controller.dart';
import '../theme.dart';
import 'connection_sheet.dart';
import 'github_auth_sheet.dart';

/// T3-Code-inspired restrained inline GitHub handoff card.
/// Calm zinc surface, crisp 1px hairline border, monochrome high-contrast CTA.
class InlineGithubCard extends StatelessWidget {
  const InlineGithubCard({super.key, required this.controller, this.compact = false});
  final HerdrAppController controller;
  final bool compact;

  @override
  Widget build(BuildContext context) {
    final p = HerdrPalette.of(context);
    final c = controller;
    if (!c.demoMode && c.activeProfile.isLoopback && c.connectionError == null && !c.hasAuthError) {
      return const SizedBox.shrink();
    }
    if (!c.demoMode && c.activeProfile.token.isNotEmpty && c.connectionError == null && !c.hostConnected) {
      final cmd = 'curl -fsSL ${c.activeProfile.cleanBaseUrl}/install.sh | bash';
      return Container(
        key: const Key('inline-host-onboarding-card'),
        width: double.infinity,
        margin: EdgeInsets.fromLTRB(compact ? 10 : 14, compact ? 8 : 12, compact ? 10 : 14, 8),
        padding: EdgeInsets.all(compact ? 14 : 18),
        decoration: BoxDecoration(color: p.chrome, borderRadius: BorderRadius.circular(14), border: Border.all(color: p.border)),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          mainAxisSize: MainAxisSize.min,
          children: [
            Row(children: [
              Container(width: 8, height: 8, decoration: BoxDecoration(color: p.yellow, shape: BoxShape.circle)),
              const SizedBox(width: 8),
              Expanded(child: Text('@${c.accountLogin} · 내 PC/맥 호스트 연결', style: TextStyle(color: p.fg, fontSize: 14, fontWeight: FontWeight.w600))),
            ]),
            const SizedBox(height: 8),
            Text('계정 인증은 완료되었습니다. 내 PC/맥에서 아래 원샷 명령으로 gild-host를 연결하면 내 hc 메시만 안전하게 표시됩니다.', style: TextStyle(color: p.muted, fontSize: 12.5, height: 1.45)),
            const SizedBox(height: 10),
            Container(
              width: double.infinity,
              padding: const EdgeInsets.all(10),
              decoration: BoxDecoration(color: p.bg, borderRadius: BorderRadius.circular(8), border: Border.all(color: p.border)),
              child: SelectableText(cmd, style: TextStyle(color: p.fg, fontSize: 11, fontFamily: 'monospace')),
            ),
            const SizedBox(height: 12),
            Row(children: [
              Expanded(
                child: SizedBox(
                  height: 42,
                  child: FilledButton(
                    style: FilledButton.styleFrom(backgroundColor: p.fg, foregroundColor: p.bg, elevation: 0, shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(10))),
                    onPressed: () {
                      Clipboard.setData(ClipboardData(text: cmd));
                      ScaffoldMessenger.of(context).showSnackBar(const SnackBar(content: Text('호스트 연결 명령을 복사했습니다.')));
                    },
                    child: const Text('연결 명령 복사', style: TextStyle(fontSize: 13, fontWeight: FontWeight.w600)),
                  ),
                ),
              ),
              const SizedBox(width: 8),
              SizedBox(
                height: 42,
                child: OutlinedButton(
                  style: OutlinedButton.styleFrom(foregroundColor: p.muted, side: BorderSide(color: p.border), shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(10))),
                  onPressed: c.refreshAll,
                  child: const Text('다시 확인', style: TextStyle(fontSize: 12.5)),
                ),
              ),
            ]),
          ],
        ),
      );
    }
    if (!c.demoMode && c.activeProfile.token.isNotEmpty && c.connectionError == null) {
      return const SizedBox.shrink();
    }
    final isTransientNetworkErr = !c.demoMode && c.activeProfile.token.isNotEmpty && c.connectionError != null && !c.hasAuthError;
    if (isTransientNetworkErr) {
      return Container(
        key: const Key('inline-reconnecting-card'),
        width: double.infinity,
        margin: EdgeInsets.fromLTRB(compact ? 10 : 14, compact ? 8 : 12, compact ? 10 : 14, 8),
        padding: EdgeInsets.all(compact ? 12 : 16),
        decoration: BoxDecoration(color: p.chrome, borderRadius: BorderRadius.circular(14), border: Border.all(color: p.border)),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          mainAxisSize: MainAxisSize.min,
          children: [
            Row(children: [
              Container(width: 8, height: 8, decoration: BoxDecoration(color: p.yellow, shape: BoxShape.circle)),
              const SizedBox(width: 8),
              Expanded(child: Text('일시적 네트워크 지연 (인증 유지됨)', style: TextStyle(color: p.fg, fontSize: 14, fontWeight: FontWeight.w600))),
            ]),
            const SizedBox(height: 6),
            Text('GitHub 인증은 그대로 유지되어 있습니다. 게이트웨이 응답이 복구되면 자동 연결됩니다.', style: TextStyle(color: p.muted, fontSize: 12.5, height: 1.45)),
            const SizedBox(height: 10),
            Row(children: [
              Expanded(
                child: SizedBox(
                  height: 40,
                  child: FilledButton(
                    style: FilledButton.styleFrom(backgroundColor: p.fg, foregroundColor: p.bg, elevation: 0, shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(10))),
                    onPressed: c.refreshAll,
                    child: const Text('다시 연결', style: TextStyle(fontSize: 13, fontWeight: FontWeight.w600)),
                  ),
                ),
              ),
              const SizedBox(width: 8),
              SizedBox(
                height: 40,
                child: OutlinedButton(
                  style: OutlinedButton.styleFrom(foregroundColor: p.muted, side: BorderSide(color: p.border), shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(10))),
                  onPressed: () => showConnectionSheet(context, c),
                  child: const Text('호스트', style: TextStyle(fontSize: 12.5)),
                ),
              ),
            ]),
          ],
        ),
      );
    }
    final hasRealHost = !c.activeProfile.cleanBaseUrl.contains('127.0.0.1');
    final bodyText = c.hasAuthError
        ? '세션 인증이 필요합니다. GitHub 승인 한 번으로 연결된 머신 스레드를 이어서 조작합니다.'
        : (c.connectionError ?? 'GitHub 계정으로 승인하면 연결된 머신의 스레드와 변경점을 바로 열 수 있습니다.');

    return Container(
      key: const Key('inline-github-handoff-card'),
      width: double.infinity,
      margin: EdgeInsets.fromLTRB(compact ? 10 : 14, compact ? 8 : 12, compact ? 10 : 14, 8),
      padding: EdgeInsets.all(compact ? 14 : 18),
      decoration: BoxDecoration(
        color: p.chrome,
        borderRadius: BorderRadius.circular(14),
        border: Border.all(color: p.border),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        mainAxisSize: MainAxisSize.min,
        children: [
          Row(
            children: [
              Container(width: 8, height: 8, decoration: BoxDecoration(color: c.connectionError != null ? p.yellow : p.accent, shape: BoxShape.circle)),
              const SizedBox(width: 8),
              Expanded(
                child: Text(
                  c.connectionError != null ? '릴레이 인증 필요' : 'GitHub 메시 연결',
                  style: TextStyle(color: p.fg, fontSize: 14.5, fontWeight: FontWeight.w600, letterSpacing: -0.2),
                ),
              ),
              if (c.machines.isNotEmpty)
                Text('${c.machines.length} machines', style: TextStyle(color: p.dim, fontSize: 11.5, fontFamily: 'monospace')),
            ],
          ),
          const SizedBox(height: 8),
          Text(bodyText, style: TextStyle(color: p.muted, fontSize: 13, height: 1.5)),
          const SizedBox(height: 14),
          Row(
            children: [
              Expanded(
                child: SizedBox(
                  height: 44,
                  child: FilledButton(
                    key: const Key('inline-github-connect-btn'),
                    style: FilledButton.styleFrom(
                      backgroundColor: p.fg,
                      foregroundColor: p.bg,
                      elevation: 0,
                      shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(10)),
                    ),
                    onPressed: () {
                      if (hasRealHost) {
                        showGithubAuthSheet(context, c, profile: c.activeProfile);
                      } else {
                        showConnectionSheet(context, c);
                      }
                    },
                    child: const Text('GitHub으로 계속', style: TextStyle(fontSize: 13.5, fontWeight: FontWeight.w600)),
                  ),
                ),
              ),
              const SizedBox(width: 8),
              SizedBox(
                height: 44,
                child: OutlinedButton(
                  key: const Key('inline-host-settings-btn'),
                  style: OutlinedButton.styleFrom(
                    foregroundColor: p.muted,
                    side: BorderSide(color: p.border),
                    shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(10)),
                    padding: const EdgeInsets.symmetric(horizontal: 14),
                  ),
                  onPressed: () => showConnectionSheet(context, c),
                  child: const Text('호스트', style: TextStyle(fontSize: 13, fontWeight: FontWeight.w500)),
                ),
              ),
            ],
          ),
        ],
      ),
    );
  }
}
