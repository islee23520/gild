import 'package:flutter/material.dart';
import '../app_controller.dart';
import '../theme.dart';

class AppUpdateBanner extends StatelessWidget {
  const AppUpdateBanner({super.key, required this.controller});
  final HerdrAppController controller;

  @override
  Widget build(BuildContext context) {
    final c = controller;
    if (!c.showUpdateBanner) return const SizedBox.shrink();
    final p = HerdrPalette.of(context);
    final busy = c.updateDownloading;
    final pct = (c.updateProgress * 100).round().clamp(0, 100);
    final title = busy
        ? (c.updatePhase == 'verifying' ? '업데이트 무결성 확인 중…' : 'Gild ${c.latestUpdateLabel} 다운로드 중 ($pct%)')
        : (c.updateNeedsInstallPerm
            ? '설정에서 출처 허용 후 자동 설치됩니다'
            : (c.updateError.isNotEmpty
                ? '업데이트 오류: ${c.updateError}'
                : '새 버전 ${c.latestUpdateLabel} 사용 가능 (현재 v$kAppVersion)'));

    return Material(
      key: const Key('app-update-banner'),
      color: p.accent.withValues(alpha: 0.13),
      child: Column(
        mainAxisSize: MainAxisSize.min,
        children: [
          Padding(
            padding: const EdgeInsets.fromLTRB(12, 7, 6, 7),
            child: Row(
              children: [
                Icon(
                  busy ? Icons.downloading_rounded : Icons.system_update_rounded,
                  size: 17,
                  color: c.updateError.isNotEmpty ? p.yellow : p.accent,
                ),
                const SizedBox(width: 8),
                Expanded(
                  child: Text(
                    title,
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: TextStyle(color: p.fg, fontSize: 12, fontWeight: FontWeight.w600),
                  ),
                ),
                if (!busy) ...[
                  const SizedBox(width: 6),
                  FilledButton.tonal(
                    key: const Key('app-update-install-btn'),
                    style: FilledButton.styleFrom(
                      padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 0),
                      minimumSize: const Size(0, 28),
                      visualDensity: VisualDensity.compact,
                    ),
                    onPressed: c.startAppUpdate,
                    child: Text(c.updateNeedsInstallPerm ? '다시 설치' : '업데이트', style: const TextStyle(fontSize: 11.5, fontWeight: FontWeight.w700)),
                  ),
                  IconButton(
                    key: const Key('app-update-dismiss-btn'),
                    tooltip: '닫기',
                    visualDensity: VisualDensity.compact,
                    padding: EdgeInsets.zero,
                    constraints: const BoxConstraints(minWidth: 28, minHeight: 28),
                    icon: Icon(Icons.close_rounded, size: 16, color: p.muted),
                    onPressed: c.dismissUpdateBanner,
                  ),
                ],
              ],
            ),
          ),
          if (busy)
            LinearProgressIndicator(
              value: c.updateProgress > 0 ? c.updateProgress : null,
              minHeight: 2.5,
              backgroundColor: p.border.withValues(alpha: 0.4),
              color: p.accent,
            ),
        ],
      ),
    );
  }
}
