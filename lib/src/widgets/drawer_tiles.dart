import 'package:flutter/material.dart';
import '../app_controller.dart';
import '../models.dart';
import '../notifications.dart';
import '../theme.dart';
import '../ui_regions.dart';
import 'main_agent_icon_badge.dart';
import 'session_actions_sheet.dart';

Widget buildDrawerSessionTile({
  required HerdrPalette p,
  required HerdrAppController c,
  required TerminalSession s,
  required VoidCallback onTap,
  bool isChild = false,
  bool showMachineChip = false,
  String localLabel = kLocalMachineLabel,
  VoidCallback? onArchive,
  VoidCallback? onClose,
}) {
  final selected = c.activeAddress == s.address;
  final machLabel = showMachineChip ? formatFlatListMachine(s, localLabel: localLabel) : '';
  final remote = showMachineChip && isRemoteSession(s);
  final ws = cleanSpaceName(s.workspace);
  final doriSub = c.doriInfo != null && c.doriInfo!.hcCount > 0 ? 'Direct · HC ${c.doriInfo!.hcCount} · Slack 허브' : 'Direct · Slack 스레드 허브';
  return InkWell(
    onTap: onTap,
    borderRadius: BorderRadius.circular(8),
    child: Container(
      margin: const EdgeInsets.symmetric(vertical: 2),
      padding: const EdgeInsets.symmetric(horizontal: 9, vertical: 7),
      decoration: BoxDecoration(
        color: selected ? p.raised : Colors.transparent,
        borderRadius: BorderRadius.circular(8),
        border: Border.all(color: selected ? p.border : Colors.transparent),
      ),
      child: Row(
        children: [
          if (isChild) Text('↳ ', style: TextStyle(color: p.dim, fontSize: 12)),
          if (s.isDori)
            MainAgentIconBadge(presetId: c.mainAgentIcon, size: 18)
          else
            Container(width: 8, height: 8, decoration: BoxDecoration(color: p.statusColor(s.status), shape: BoxShape.circle)),
          const SizedBox(width: 8),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(
                  s.isDori ? s.name : '#${ws.isEmpty ? s.effectiveName : ws}',
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: TextStyle(color: p.fg, fontSize: 12.5, fontWeight: selected ? FontWeight.w700 : FontWeight.w600),
                ),
                Text(s.isDori ? doriSub : formatSessionSubLabel(s), maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(color: p.muted, fontSize: 11)),
              ],
            ),
          ),
          if (showMachineChip && machLabel.isNotEmpty) ...[
            const SizedBox(width: 6),
            Container(
              constraints: const BoxConstraints(maxWidth: 84),
              padding: const EdgeInsets.symmetric(horizontal: 5, vertical: 2),
              decoration: BoxDecoration(color: remote ? p.chrome : p.raised, borderRadius: BorderRadius.circular(4), border: Border.all(color: p.border)),
              child: Text(machLabel, maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(color: p.muted, fontSize: 9.5, fontWeight: FontWeight.w600)),
            ),
          ],
          if (s.children.isNotEmpty)
            Container(
              margin: const EdgeInsets.only(left: 5),
              padding: const EdgeInsets.symmetric(horizontal: 5, vertical: 1),
              decoration: BoxDecoration(color: p.raised, borderRadius: BorderRadius.circular(4)),
              child: Text('↳${s.children.length}', style: TextStyle(color: p.muted, fontSize: 10.5)),
            ),
          if (onArchive != null && !s.isDori && s.status != 'blocked')
            IconButton(
              padding: EdgeInsets.zero,
              constraints: const BoxConstraints(minWidth: 26, minHeight: 26),
              tooltip: '아카이브',
              onPressed: onArchive,
              icon: Icon(Icons.visibility_off_outlined, size: 14, color: p.dim),
            ),
          if (onClose != null && !s.isDori)
            ConfirmCloseButton(onConfirm: onClose, tooltip: isChild ? '서브에이전트 종료' : '탭 닫기', confirmLabel: isChild ? '종료?' : '닫기?'),
        ],
      ),
    ),
  );
}

Widget buildForegroundAlertBanner({
  required BuildContext context,
  required AgentAlertEvent alert,
  required VoidCallback onOpen,
  required VoidCallback onDismiss,
}) =>
    Material(
      color: Theme.of(context).colorScheme.surface,
      child: InkWell(
        onTap: onOpen,
        child: Padding(
          padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 7),
          child: Row(
            children: [
              Icon(alert.isBlocked ? Icons.notifications_active_rounded : Icons.check_circle_outline_rounded, size: 16),
              const SizedBox(width: 8),
              Expanded(child: Text('${alert.title} · ${alert.body}', maxLines: 1, overflow: TextOverflow.ellipsis, style: const TextStyle(fontSize: 12, fontWeight: FontWeight.w600))),
              IconButton(padding: EdgeInsets.zero, constraints: const BoxConstraints(minWidth: 28, minHeight: 28), icon: const Icon(Icons.close_rounded, size: 15), onPressed: onDismiss),
            ],
          ),
        ),
      ),
    );

Widget buildDrawerFooter(HerdrPalette p, HerdrAppController c) => Container(
      width: double.infinity,
      padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 6),
      decoration: BoxDecoration(border: Border(top: BorderSide(color: p.border))),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          if (c.syncSources.isNotEmpty)
            Padding(
              padding: const EdgeInsets.only(bottom: 6),
              child: Row(
                children: [
                  Icon(Icons.sync_rounded, size: 12, color: p.dim),
                  const SizedBox(width: 5),
                  Expanded(
                    child: Text('데스크탑 동기화 · ${c.syncSources.join(', ')}', maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(color: p.dim, fontSize: 10.5)),
                  ),
                  InkWell(
                    onTap: c.syncDesktopSettingsNow,
                    borderRadius: BorderRadius.circular(4),
                    child: Padding(
                      padding: const EdgeInsets.symmetric(horizontal: 4, vertical: 2),
                      child: Text('동기화', style: TextStyle(color: p.muted, fontSize: 10.5, fontWeight: FontWeight.w600)),
                    ),
                  ),
                ],
              ),
            ),
          Wrap(
            spacing: 6,
            runSpacing: 6,
            alignment: WrapAlignment.spaceBetween,
            crossAxisAlignment: WrapCrossAlignment.center,
            children: [
              SegmentedButton<ThemeMode>(
                showSelectedIcon: false,
                style: const ButtonStyle(
                  visualDensity: VisualDensity.compact,
                  tapTargetSize: MaterialTapTargetSize.shrinkWrap,
                  padding: WidgetStatePropertyAll(EdgeInsets.symmetric(horizontal: 8, vertical: 4)),
                ),
                segments: const [
                  ButtonSegment(value: ThemeMode.system, label: Text('Auto', style: TextStyle(fontSize: 11))),
                  ButtonSegment(value: ThemeMode.dark, label: Text('Dark', style: TextStyle(fontSize: 11))),
                  ButtonSegment(value: ThemeMode.light, label: Text('Light', style: TextStyle(fontSize: 11))),
                ],
                selected: {c.themeMode},
                onSelectionChanged: (s) => c.setThemeMode(s.first),
              ),
              FilterChip(
                visualDensity: VisualDensity.compact,
                materialTapTargetSize: MaterialTapTargetSize.shrinkWrap,
                label: const Text('Verbose', style: TextStyle(fontSize: 11)),
                selected: c.verbose,
                onSelected: (_) => c.toggleVerbose(),
              ),
              FilterChip(
                visualDensity: VisualDensity.compact,
                materialTapTargetSize: MaterialTapTargetSize.shrinkWrap,
                label: const Text('알림', style: TextStyle(fontSize: 11)),
                selected: c.alertsEnabled,
                onSelected: (_) => c.toggleAlerts(),
              ),
            ],
          ),
        ],
      ),
    );
