import 'package:flutter/material.dart';
import '../app_controller.dart';
import '../models.dart';
import '../sidebar_state.dart';
import '../theme.dart';
import '../ui_regions.dart';
import 'connection_sheet.dart';
import 'drawer_tiles.dart';
import 'launch_sheet.dart';
import 'machines_status_page.dart';

class SessionsDrawer extends StatefulWidget {
  const SessionsDrawer({super.key, required this.controller, this.isPermanent = false});
  final HerdrAppController controller;
  final bool isPermanent;

  @override
  State<SessionsDrawer> createState() => _SessionsDrawerState();
}

class _SessionsDrawerState extends State<SessionsDrawer> {
  String _search = '';
  bool _archivedOpen = false;

  @override
  Widget build(BuildContext context) {
    final p = HerdrPalette.of(context);
    final c = widget.controller;
    final q = _search.trim().toLowerCase();
    final archivedKeys = c.sidebarState.archivedKeys;
    final roots = c.rootSessions.where((t) {
      if (q.isEmpty) return true;
      return t.effectiveName.toLowerCase().contains(q) ||
          t.name.toLowerCase().contains(q) ||
          t.workspace.toLowerCase().contains(q) ||
          t.address.toLowerCase().contains(q) ||
          (t.machine ?? '').toLowerCase().contains(q);
    }).toList();
    final visibleRoots = roots.where((t) => !isSessionArchived(t, archivedKeys)).toList();
    final pinnedRoots = visibleRoots.where((t) => t.isPinned).toList();
    final doneRoots = visibleRoots.where((t) => t.status == 'idle' || t.status == 'done' || t.status == null).toList();
    final localLabel = resolveLocalMachineLabel(c.machines);

    void pick(String addr) {
      c.selectSession(addr);
      if (!widget.isPermanent && Navigator.of(context).canPop()) Navigator.of(context).pop();
    }

    final content = SafeArea(
      child: Column(
        children: [
          Padding(
            padding: const EdgeInsets.fromLTRB(12, 10, 12, 6),
            child: Row(
              children: [
                Expanded(
                  child: InkWell(
                    onTap: () => showConnectionSheet(context, c),
                    borderRadius: BorderRadius.circular(8),
                    child: Container(
                      padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 7),
                      decoration: BoxDecoration(color: p.raised, borderRadius: BorderRadius.circular(8), border: Border.all(color: p.border)),
                      child: Row(
                        children: [
                          Container(width: 8, height: 8, decoration: BoxDecoration(color: c.demoMode ? p.yellow : p.green, shape: BoxShape.circle)),
                          const SizedBox(width: 7),
                          Expanded(child: Text(c.demoMode ? '데모 모드 · 게이트웨이 연결' : c.activeProfile.name, maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(color: p.fg, fontSize: 12, fontWeight: FontWeight.w600))),
                          Icon(Icons.tune_rounded, size: 15, color: p.muted),
                        ],
                      ),
                    ),
                  ),
                ),
                const SizedBox(width: 6),
                IconButton.outlined(tooltip: '머신 · 메시 연결 상태', onPressed: () => openMachinesStatusPage(context, c), icon: Icon(Icons.hub_outlined, size: 17, color: p.muted)),
                const SizedBox(width: 4),
                IconButton.filledTonal(tooltip: '새 에이전트 실행', onPressed: () => showLaunchSessionSheet(context, c), icon: const Icon(Icons.add_rounded, size: 18)),
              ],
            ),
          ),
          Padding(
            padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 4),
            child: TextField(
              onChanged: (v) => setState(() => _search = v),
              style: TextStyle(color: p.fg, fontSize: 12.5),
              decoration: InputDecoration(
                hintText: '워크스페이스 · 세션 검색...',
                hintStyle: TextStyle(color: p.dim, fontSize: 12),
                prefixIcon: Icon(Icons.search_rounded, size: 17, color: p.dim),
                isDense: true,
                filled: true,
                fillColor: p.bg,
                border: OutlineInputBorder(borderRadius: BorderRadius.circular(9), borderSide: BorderSide(color: p.border)),
              ),
            ),
          ),
          if (doneRoots.isNotEmpty)
            Padding(
              padding: const EdgeInsets.fromLTRB(12, 0, 12, 2),
              child: Row(
                children: [
                  Text('# 워크스페이스 (${visibleRoots.length})', style: TextStyle(color: p.dim, fontSize: 11, fontWeight: FontWeight.w700)),
                  const Spacer(),
                  TextButton(
                    style: TextButton.styleFrom(visualDensity: VisualDensity.compact, padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 4)),
                    onPressed: () => c.archiveCompletedSessions(doneRoots),
                    child: Text('완료 정리', style: TextStyle(color: p.muted, fontSize: 11)),
                  ),
                ],
              ),
            ),
          Expanded(
            child: ListView(
              padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 6),
              children: [
                if (c.doriInfo != null) ...[
                  _sectionHeader(p, 'DIRECT BOT'),
                  _sessionTile(p, c, c.doriInfo!.toSession(), () => pick(c.doriInfo!.address), showMachineChip: true, localLabel: localLabel),
                  const SizedBox(height: 8),
                ],
                if (pinnedRoots.isNotEmpty) ...[
                  _sectionHeader(p, 'PINNED (${pinnedRoots.length})'),
                  for (final pin in pinnedRoots) _sessionTile(p, c, pin, () => pick(pin.address), showMachineChip: true, localLabel: localLabel),
                  const SizedBox(height: 8),
                ],
                if (c.blockedAgents.isNotEmpty) ...[
                  _sectionHeader(p, 'NEEDS ANSWER (${c.blockedAgents.length})', color: p.yellow),
                  for (final b in c.blockedAgents) _sessionTile(p, c, b, () => pick(b.address), showMachineChip: true, localLabel: localLabel),
                  const SizedBox(height: 8),
                ],
                _sectionHeader(p, 'SPACES (${visibleRoots.length})'),
                if (visibleRoots.isEmpty)
                  Padding(padding: const EdgeInsets.only(left: 8, bottom: 8), child: Text('진행 중인 워크스페이스 없음', style: TextStyle(color: p.dim, fontSize: 11.5)))
                else
                  for (final s in visibleRoots) ...[
                    _sessionTile(p, c, s, () => pick(s.address), showMachineChip: true, localLabel: localLabel, onArchive: () => c.toggleArchiveSession(s), onClose: () => c.closeSession(s.address, mode: 'tab')),
                    for (final sub in s.children) Padding(padding: const EdgeInsets.only(left: 18), child: _sessionTile(p, c, sub, () => pick(sub.address), isChild: true, localLabel: localLabel, onClose: () => c.closeSession(sub.address, mode: 'kill'))),
                  ],
                if (c.sidebarState.archived.isNotEmpty) ...[
                  InkWell(
                    onTap: () => setState(() => _archivedOpen = !_archivedOpen),
                    borderRadius: BorderRadius.circular(6),
                    child: Padding(
                      padding: const EdgeInsets.fromLTRB(6, 10, 6, 4),
                      child: Row(children: [
                        Icon(_archivedOpen ? Icons.expand_more : Icons.chevron_right, size: 15, color: p.dim),
                        const SizedBox(width: 4),
                        Text('ARCHIVED (${c.sidebarState.archived.length})', style: TextStyle(color: p.dim, fontSize: 10.5, fontWeight: FontWeight.w800)),
                      ]),
                    ),
                  ),
                  if (_archivedOpen)
                    for (final e in c.sidebarState.archived.reversed)
                      ListTile(
                        dense: true,
                        visualDensity: VisualDensity.compact,
                        contentPadding: const EdgeInsets.symmetric(horizontal: 8),
                        leading: Icon(Icons.archive_outlined, size: 14, color: p.dim),
                        title: Text(e.branch.isNotEmpty ? e.branch : e.label, maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(color: p.dim, fontSize: 11.5)),
                        trailing: IconButton(tooltip: '복원', icon: Icon(Icons.restore_rounded, size: 15, color: p.muted), onPressed: () => c.unarchiveSidebarKey(e.key)),
                      ),
                ],
              ],
            ),
          ),
          buildDrawerFooter(p, c),
        ],
      ),
    );

    return widget.isPermanent
        ? Container(width: 280, decoration: BoxDecoration(color: p.chrome, border: Border(right: BorderSide(color: p.border))), child: content)
        : Drawer(width: 305, child: content);
  }

  Widget _sectionHeader(HerdrPalette p, String title, {Color? color}) => Padding(
        padding: const EdgeInsets.fromLTRB(6, 4, 6, 4),
        child: Text(title, style: TextStyle(color: color ?? p.dim, fontSize: 10.5, fontWeight: FontWeight.w800, letterSpacing: 0.5)),
      );

  Widget _sessionTile(HerdrPalette p, HerdrAppController c, TerminalSession s, VoidCallback onTap, {bool isChild = false, bool showMachineChip = false, String localLabel = kLocalMachineLabel, VoidCallback? onArchive, VoidCallback? onClose}) =>
      buildDrawerSessionTile(p: p, c: c, s: s, onTap: onTap, isChild: isChild, showMachineChip: showMachineChip, localLabel: localLabel, onArchive: onArchive, onClose: onClose);
}
