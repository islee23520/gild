import 'package:flutter/material.dart';
import '../app_controller.dart';
import '../inbox_model.dart';
import '../models.dart';
import '../theme.dart';
import '../ui_regions.dart';
import 'dori_avatar_badge.dart';
import 'inline_github_card.dart';
import 'machines_status_page.dart';
import 'session_actions_sheet.dart';

/// Amp-inspired priority Thread Inbox (Needs You -> Working -> Direct & Recent).
/// Used as the full-screen Inbox tab on Phone and the 280px split pane on Pad.
class ThreadInboxView extends StatelessWidget {
  const ThreadInboxView({
    super.key,
    required this.controller,
    required this.isPad,
    this.machineFilter,
    this.onMachineFilterChanged,
    this.onSelectThread,
  });

  final HerdrAppController controller;
  final bool isPad;
  final String? machineFilter;
  final ValueChanged<String?>? onMachineFilterChanged;
  final ValueChanged<TerminalSession>? onSelectThread;

  @override
  Widget build(BuildContext context) {
    final p = HerdrPalette.of(context);
    final c = controller;
    final localLabel = resolveLocalMachineLabel(c.machines);
    final groups = groupPriorityThreads(
      rootSessions: c.rootSessions,
      doriInfo: c.doriInfo,
      machineFilter: machineFilter,
      archivedKeys: c.sidebarState.archivedKeys,
      includeDirect: isPad,
    );

    return Container(
      key: Key(isPad ? 'pad-thread-inbox' : 'mobile-thread-inbox'),
      width: isPad ? 284 : double.infinity,
      decoration: BoxDecoration(
        color: p.chrome,
        border: isPad ? Border(right: BorderSide(color: p.border)) : null,
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Padding(
            padding: const EdgeInsets.fromLTRB(14, 12, 12, 8),
            child: Row(
              children: [
                Text('스레드', style: TextStyle(color: p.fg, fontSize: 16, fontWeight: FontWeight.w800)),
                const SizedBox(width: 8),
                Container(
                  padding: const EdgeInsets.symmetric(horizontal: 7, vertical: 2),
                  decoration: BoxDecoration(color: p.raised, borderRadius: BorderRadius.circular(999)),
                  child: Text('${groups.total}', style: TextStyle(color: p.muted, fontSize: 11, fontWeight: FontWeight.w700)),
                ),
                const Spacer(),
                InkWell(
                  key: const Key('inbox-machines-status-btn'),
                  onTap: () => openMachinesStatusPage(context, c),
                  borderRadius: BorderRadius.circular(9),
                  child: Container(
                    height: 36,
                    padding: EdgeInsets.symmetric(horizontal: isPad ? 8 : 10),
                    decoration: BoxDecoration(color: p.raised, borderRadius: BorderRadius.circular(9), border: Border.all(color: p.border)),
                    child: Row(
                      mainAxisSize: MainAxisSize.min,
                      children: [
                        Icon(Icons.hub_outlined, size: 15, color: p.accent),
                        const SizedBox(width: 4),
                        Text(isPad ? '${c.machines.length}' : '머신 ${c.machines.length}', style: TextStyle(color: p.fg, fontSize: 12, fontWeight: FontWeight.w600)),
                      ],
                    ),
                  ),
                ),
                const SizedBox(width: 6),
                SizedBox(
                  height: 36,
                  child: OutlinedButton.icon(
                    style: OutlinedButton.styleFrom(
                      foregroundColor: p.fg,
                      side: BorderSide(color: p.border),
                      padding: const EdgeInsets.symmetric(horizontal: 10),
                      shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(9)),
                    ),
                    onPressed: () => c.launchSession(machine: machineFilter == '__local__' ? null : machineFilter),
                    icon: const Icon(Icons.add_rounded, size: 16),
                    label: const Text('새 작업', style: TextStyle(fontSize: 12, fontWeight: FontWeight.w600)),
                  ),
                ),
              ],
            ),
          ),
          if (!isPad && c.machines.length > 1 && onMachineFilterChanged != null)
            SizedBox(
              height: 40,
              child: ListView(
                scrollDirection: Axis.horizontal,
                padding: const EdgeInsets.symmetric(horizontal: 12),
                children: [
                  _filterChip(p, '전체', machineFilter == null, () => onMachineFilterChanged!(null)),
                  for (final m in c.machines)
                    _filterChip(
                      p,
                      m.name ?? m.hostName ?? localLabel,
                      machineFilter == (m.name ?? '__local__'),
                      () => onMachineFilterChanged!(m.name ?? '__local__'),
                    ),
                ],
              ),
            ),
          Expanded(
            child: ListView(
              keyboardDismissBehavior: ScrollViewKeyboardDismissBehavior.onDrag,
              padding: const EdgeInsets.only(bottom: 16),
              children: [
                InlineGithubCard(controller: c, compact: isPad),
                if (groups.needsYou.isNotEmpty) ...[
                  _sectionHeader(p, '응답 필요 (${groups.needsYou.length})', p.yellow),
                  for (final s in groups.needsYou) _threadRow(context, p, s, localLabel, p.yellow),
                ],
                if (groups.pinned.isNotEmpty) ...[
                  _sectionHeader(p, '고정됨 (${groups.pinned.length})', p.fg),
                  for (final s in groups.pinned) _threadRow(context, p, s, localLabel, p.statusColor(s.status)),
                ],
                if (groups.working.isNotEmpty) ...[
                  _sectionHeader(p, '실행 중 (${groups.working.length})', p.accent),
                  for (final s in groups.working) _threadRow(context, p, s, localLabel, p.accent),
                ],
                if (groups.recent.isNotEmpty) ...[
                  _sectionHeader(p, isPad ? '다이렉트 · 최근 (${groups.recent.length})' : '최근 (${groups.recent.length})', p.dim),
                  for (final s in groups.recent) _threadRow(context, p, s, localLabel, s.isDori ? p.fg : p.dim),
                ],
                if (groups.total == 0)
                  Padding(
                    padding: const EdgeInsets.all(24),
                    child: Center(child: Text('표시할 스레드가 없습니다', style: TextStyle(color: p.dim, fontSize: 13))),
                  ),
              ],
            ),
          ),
        ],
      ),
    );
  }

  Widget _filterChip(HerdrPalette p, String label, bool selected, VoidCallback onTap) => Padding(
        padding: const EdgeInsets.only(right: 6, bottom: 4),
        child: ChoiceChip(
          label: Text(label, style: TextStyle(fontSize: 12, fontWeight: FontWeight.w600, color: selected ? p.bg : p.muted)),
          selected: selected,
          selectedColor: p.fg,
          backgroundColor: p.raised,
          side: BorderSide(color: selected ? p.fg : p.border),
          onSelected: (_) => onTap(),
          visualDensity: VisualDensity.compact,
        ),
      );

  Widget _sectionHeader(HerdrPalette p, String title, Color tone) => Padding(
        padding: const EdgeInsets.fromLTRB(16, 12, 16, 4),
        child: Text(title, style: TextStyle(color: tone, fontSize: 11.5, fontWeight: FontWeight.w700)),
      );

  Widget _threadRow(BuildContext context, HerdrPalette p, TerminalSession s, String localLabel, Color dotColor) {
    final active = controller.activeAddress == s.address;
    final machineLabel = formatFlatListMachine(s, localLabel: localLabel);
    final space = cleanSpaceName(s.workspace);
    final headline = s.isDori ? s.name : (space.isNotEmpty ? '#$space' : s.effectiveName);
    final titleBit = !s.isDori && s.effectiveTitle.isNotEmpty ? '${s.effectiveTitle} · ' : '';
    final subtitle = s.isDori
        ? (controller.doriInfo != null && controller.doriInfo!.hcCount > 0 ? '직접 메시지 · HC ${controller.doriInfo!.hcCount} · $machineLabel' : '직접 메시지 · $machineLabel')
        : '$titleBit${s.effectiveName} · $machineLabel';

    return Padding(
      padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 2),
      child: Material(
        color: active ? p.raised : Colors.transparent,
        borderRadius: BorderRadius.circular(12),
        child: InkWell(
          key: ValueKey('inbox-thread-${s.address}'),
          borderRadius: BorderRadius.circular(12),
          onTap: () {
            controller.selectSession(s.address);
            onSelectThread?.call(s);
          },
          onLongPress: s.isDori ? null : () => showSessionActionsSheet(context, controller, s),
          child: Container(
            constraints: const BoxConstraints(minHeight: 58),
            padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 10),
            decoration: BoxDecoration(
              borderRadius: BorderRadius.circular(12),
              border: Border.all(color: active ? p.border : Colors.transparent),
            ),
            child: Row(
              children: [
                if (s.isDori)
                  DoriAvatarBadge(controller: controller, size: 22)
                else
                  Container(width: 9, height: 9, decoration: BoxDecoration(color: dotColor, shape: BoxShape.circle)),
                const SizedBox(width: 10),
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(headline, maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(color: p.fg, fontSize: 13.5, fontWeight: FontWeight.w700)),
                      const SizedBox(height: 3),
                      Text(subtitle, maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(color: p.muted, fontSize: 12)),
                    ],
                  ),
                ),
                if (s.status == 'blocked')
                  Container(
                    padding: const EdgeInsets.symmetric(horizontal: 7, vertical: 3),
                    decoration: BoxDecoration(color: p.accent.withValues(alpha: 0.16), borderRadius: BorderRadius.circular(6)),
                    child: Text('승인', style: TextStyle(color: p.accent, fontSize: 11, fontWeight: FontWeight.w700)),
                  )
                else
                  Text(bareAddress(s.address), style: TextStyle(color: p.dim, fontSize: 11, fontFamily: 'monospace')),
                if (!s.isDori) ...[
                  const SizedBox(width: 4),
                  ConfirmCloseButton(
                    key: ValueKey('inbox-close-${s.address}'),
                    onConfirm: () => controller.closeSession(s.address, mode: 'tab'),
                    tooltip: '탭 닫기 (2회 탭 확인)',
                  ),
                ],
              ],
            ),
          ),
        ),
      ),
    );
  }
}
