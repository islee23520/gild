import 'package:flutter/material.dart';
import '../app_controller.dart';
import '../models.dart';
import '../theme.dart';
import '../ui_regions.dart';
import 'connection_sheet.dart';
import 'launch_sheet.dart';

class SessionsDrawer extends StatefulWidget {
  const SessionsDrawer({super.key, required this.controller, this.isPermanent = false});
  final HerdrAppController controller;
  final bool isPermanent;

  @override
  State<SessionsDrawer> createState() => _SessionsDrawerState();
}

class _SessionsDrawerState extends State<SessionsDrawer> {
  String _search = '';

  @override
  Widget build(BuildContext context) {
    final p = HerdrPalette.of(context);
    final c = widget.controller;
    final q = _search.trim().toLowerCase();
    final roots = c.rootSessions.where((t) {
      if (q.isEmpty) return true;
      return t.name.toLowerCase().contains(q) ||
          t.workspace.toLowerCase().contains(q) ||
          t.address.toLowerCase().contains(q) ||
          (t.machine ?? '').toLowerCase().contains(q);
    }).toList();

    final localLabel = resolveLocalMachineLabel(c.machines);
    final byMachine = <String, List<TerminalSession>>{for (final m in c.machines) (m.name ?? '__local__'): []};
    for (final t in roots) {
      byMachine.putIfAbsent(t.machine ?? '__local__', () => []).add(t);
    }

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
                          Expanded(
                            child: Text(
                              c.demoMode ? '데모 모드 · 게이트웨이 연결' : c.activeProfile.name,
                              maxLines: 1,
                              overflow: TextOverflow.ellipsis,
                              style: TextStyle(color: p.fg, fontSize: 12, fontWeight: FontWeight.w600),
                            ),
                          ),
                          Icon(Icons.tune_rounded, size: 15, color: p.muted),
                        ],
                      ),
                    ),
                  ),
                ),
                const SizedBox(width: 6),
                IconButton.filledTonal(
                  tooltip: '새 에이전트 실행',
                  onPressed: () => showLaunchSessionSheet(context, c),
                  icon: const Icon(Icons.add_rounded, size: 18),
                ),
              ],
            ),
          ),
          Padding(
            padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 4),
            child: TextField(
              onChanged: (v) => setState(() => _search = v),
              style: TextStyle(color: p.fg, fontSize: 12.5),
              decoration: InputDecoration(
                hintText: '머신 · 워크스페이스 · 에이전트 검색...',
                hintStyle: TextStyle(color: p.dim, fontSize: 12),
                prefixIcon: Icon(Icons.search_rounded, size: 17, color: p.dim),
                isDense: true,
                filled: true,
                fillColor: p.bg,
                border: OutlineInputBorder(borderRadius: BorderRadius.circular(9), borderSide: BorderSide(color: p.border)),
              ),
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
                if (c.blockedAgents.isNotEmpty) ...[
                  _sectionHeader(p, 'NEEDS ANSWER (${c.blockedAgents.length})', color: p.red),
                  for (final b in c.blockedAgents)
                    _sessionTile(p, c, b, () => pick(b.address), showMachineChip: true, localLabel: localLabel),
                  const SizedBox(height: 8),
                ],
                for (final entry in byMachine.entries) ...[
                  _sectionHeader(
                    p,
                    entry.key == '__local__'
                        ? (localLabel == kLocalMachineLabel
                            ? 'THIS MACHINE (${entry.value.length})'
                            : 'THIS MACHINE · ${localLabel.toUpperCase()} (${entry.value.length})')
                        : '${entry.key.toUpperCase()} (${entry.value.length})',
                  ),
                  if (entry.value.isEmpty)
                    Padding(padding: const EdgeInsets.only(left: 8, bottom: 8), child: Text('활성 세션 없음', style: TextStyle(color: p.dim, fontSize: 11.5)))
                  else
                    for (final s in entry.value) ...[
                      _sessionTile(p, c, s, () => pick(s.address), localLabel: localLabel),
                      for (final sub in s.children)
                        Padding(padding: const EdgeInsets.only(left: 18), child: _sessionTile(p, c, sub, () => pick(sub.address), isChild: true, localLabel: localLabel)),
                    ],
                  const SizedBox(height: 6),
                ],
              ],
            ),
          ),
          Container(
            width: double.infinity,
            padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 6),
            decoration: BoxDecoration(border: Border(top: BorderSide(color: p.border))),
            child: Wrap(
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
              ],
            ),
          ),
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

  Widget _sessionTile(
    HerdrPalette p,
    HerdrAppController c,
    TerminalSession s,
    VoidCallback onTap, {
    bool isChild = false,
    bool showMachineChip = false,
    String localLabel = kLocalMachineLabel,
  }) {
    final selected = c.activeAddress == s.address;
    final machLabel = showMachineChip ? formatFlatListMachine(s, localLabel: localLabel) : '';
    final remote = showMachineChip && isRemoteSession(s);
    final ws = cleanSpaceName(s.workspace);
    return InkWell(
      onTap: onTap,
      borderRadius: BorderRadius.circular(8),
      child: Container(
        margin: const EdgeInsets.symmetric(vertical: 2),
        padding: const EdgeInsets.symmetric(horizontal: 9, vertical: 7),
        decoration: BoxDecoration(
          color: selected ? p.accent.withValues(alpha: 0.18) : Colors.transparent,
          borderRadius: BorderRadius.circular(8),
          border: Border.all(color: selected ? p.accent.withValues(alpha: 0.55) : Colors.transparent),
        ),
        child: Row(
          children: [
            if (isChild) Text('↳ ', style: TextStyle(color: p.dim, fontSize: 12)),
            Container(width: 8, height: 8, decoration: BoxDecoration(color: s.isDori ? p.purple : p.statusColor(s.status), shape: BoxShape.circle)),
            const SizedBox(width: 8),
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(s.isDori ? s.name : '#${ws.isEmpty ? s.name : ws}', maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(color: p.fg, fontSize: 12.5, fontWeight: selected ? FontWeight.w700 : FontWeight.w600)),
                  Text(s.isDori ? 'Direct · Slack 스레드 허브' : formatSessionSubLabel(s), maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(color: p.muted, fontSize: 11)),
                ],
              ),
            ),
            if (showMachineChip && machLabel.isNotEmpty) ...[
              const SizedBox(width: 6),
              Container(
                constraints: const BoxConstraints(maxWidth: 84),
                padding: const EdgeInsets.symmetric(horizontal: 5, vertical: 2),
                decoration: BoxDecoration(
                  color: remote ? p.accent.withValues(alpha: 0.16) : p.raised,
                  borderRadius: BorderRadius.circular(4),
                ),
                child: Text(machLabel, maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(color: remote ? p.accent : p.muted, fontSize: 9.5, fontWeight: FontWeight.w700)),
              ),
            ],
            if (s.children.isNotEmpty)
              Container(
                margin: const EdgeInsets.only(left: 5),
                padding: const EdgeInsets.symmetric(horizontal: 5, vertical: 1),
                decoration: BoxDecoration(color: p.raised, borderRadius: BorderRadius.circular(4)),
                child: Text('↳${s.children.length}', style: TextStyle(color: p.muted, fontSize: 10.5)),
              ),
          ],
        ),
      ),
    );
  }
}
