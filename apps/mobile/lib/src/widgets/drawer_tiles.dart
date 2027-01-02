import 'package:flutter/material.dart';
import '../app_controller.dart';
import '../models.dart';
import '../notifications.dart';
import '../theme.dart';
import '../ui_regions.dart';
import 'dori_avatar_badge.dart';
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
  final ws = cleanSpaceName(s.workspace);
  final doriSub = c.doriInfo != null && c.doriInfo!.hcCount > 0 ? 'Direct · HC ${c.doriInfo!.hcCount}' : 'Direct 채널';
  final isShell = !s.isDori && !s.isAgent;
  return InkWell(
    onTap: onTap,
    borderRadius: BorderRadius.circular(10),
    child: Container(
      margin: const EdgeInsets.symmetric(vertical: 1.5),
      padding: const EdgeInsets.symmetric(horizontal: 9, vertical: 7.5),
      decoration: BoxDecoration(
        color: selected ? p.activeSessionFill : Colors.transparent,
        borderRadius: BorderRadius.circular(10),
      ),
      child: Row(
        children: [
          if (isChild) Text('↳ ', style: TextStyle(color: p.dim, fontSize: 12)),
          if (s.isDori)
            DoriAvatarBadge(controller: c, size: 18, showStatusDot: true)
          else if (isShell)
            Text('>_', style: TextStyle(color: p.dim, fontSize: 10.5, fontFamily: 'monospace', fontWeight: FontWeight.w600))
          else
            Container(width: 6, height: 6, decoration: BoxDecoration(color: p.statusColor(s.status), shape: BoxShape.circle)),
          const SizedBox(width: 8),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(
                  s.isDori ? s.name : (isShell ? (ws.isEmpty ? s.effectiveName : ws) : '#${ws.isEmpty ? s.effectiveName : ws}'),
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: TextStyle(color: p.fg, fontSize: 12.5, fontWeight: selected ? FontWeight.w600 : FontWeight.w500),
                ),
                Text(s.isDori ? doriSub : formatSessionSubLabel(s), maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(color: p.dim, fontSize: 11)),
              ],
            ),
          ),
          if (showMachineChip && machLabel.isNotEmpty) ...[
            const SizedBox(width: 6),
            ConstrainedBox(
              constraints: const BoxConstraints(maxWidth: 84),
              child: Text(machLabel, maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(color: p.dim, fontSize: 10.5, fontWeight: FontWeight.w500)),
            ),
          ],
          if (s.children.isNotEmpty) ...[
            const SizedBox(width: 6),
            Text(
              isShell ? '보조 셸 ${s.children.length}' : '↳${s.children.length}',
              style: TextStyle(color: p.dim, fontSize: 10.5, fontWeight: FontWeight.w500),
            ),
          ],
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

Widget buildDrawerFooter(
  HerdrPalette p,
  HerdrAppController c, {
  VoidCallback? onTap,
  bool? tight,
  List<TerminalSession>? rootSessions,
}) {
  final roots = rootSessions ?? c.rootSessions;
  final agents = roots.where((s) => s.isAgent && !s.isDori).toList();
  final workingCount = agents.where((s) => s.status == 'working').length;
  final blockedCount = agents.where((s) => s.status == 'blocked').length;
  final machineCount = c.machines.isNotEmpty ? c.machines.length : 1;
  final aggStatus = blockedCount > 0 ? 'blocked' : (workingCount > 0 ? 'working' : 'done');

  Widget buildRow(bool isTight) => InkWell(
        key: const Key('drawer-machines-footer'),
        onTap: onTap,
        child: Container(
          width: double.infinity,
          height: 34,
          padding: const EdgeInsets.symmetric(horizontal: 10),
          decoration: BoxDecoration(
            color: p.chrome,
            border: Border(top: BorderSide(color: p.hairline)),
          ),
          child: Row(
            children: [
              Container(
                width: 6,
                height: 6,
                decoration: BoxDecoration(color: p.statusColor(aggStatus), shape: BoxShape.circle),
              ),
              const SizedBox(width: 6),
              Icon(Icons.public_rounded, size: 12.5, color: p.muted),
              const SizedBox(width: 5),
              Expanded(
                child: Text(
                  isTight ? '머신 $machineCount · ${agents.length}' : '머신 $machineCount · 에이전트 ${agents.length}',
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: TextStyle(color: p.muted, fontSize: 11, fontWeight: FontWeight.w500),
                ),
              ),
              if (workingCount > 0) ...[
                const SizedBox(width: 6),
                Text(
                  isTight ? '$workingCount 활성' : '$workingCount 응답 중',
                  style: TextStyle(color: p.yellow, fontSize: 10.5, fontWeight: FontWeight.w600),
                ),
              ],
              if (blockedCount > 0) ...[
                const SizedBox(width: 6),
                Text(
                  '$blockedCount 대기',
                  style: TextStyle(color: p.red, fontSize: 10.5, fontWeight: FontWeight.w600),
                ),
              ],
            ],
          ),
        ),
      );

  if (tight != null) return buildRow(tight);
  return LayoutBuilder(builder: (_, constraints) => buildRow(constraints.maxWidth < 215));
}
