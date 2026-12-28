import 'package:flutter/material.dart';
import '../app_controller.dart';
import '../models.dart';
import '../theme.dart';
import '../ui_regions.dart';
import 'terminal_view.dart';

String _normToolCwd(String raw) => raw.trim().replaceAll('\\', '/').replaceAll(RegExp(r'/+$'), '').toLowerCase();
bool _isHomeToolPath(String p) => RegExp(r'^(/home/[^/]+|/users/[^/]+|[a-z]:/users/[^/]+|~)$').hasMatch(p);

/// Returns non-agent terminal tools strictly scoped to the active workspace
/// (same machine + matching workspace name, parent session, or workspace cwd).
List<TerminalSession> workspaceToolSessionsFor(HerdrAppController c) {
  final active = c.activeSession;
  final all = c.terminals
      .where((s) => !s.isAgent && !s.isDori && !s.isDoriInternal && s.address.isNotEmpty)
      .toList();
  if (active == null || active.isDori) {
    all.sort((a, b) => a.effectiveName.toLowerCase().compareTo(b.effectiveName.toLowerCase()));
    return all;
  }
  final activeMach = (active.machine ?? '').trim().toLowerCase();
  final activeWs = cleanSpaceName(active.workspace).toLowerCase();
  final activeCwd = _normToolCwd(active.cwd);
  final hasScope = activeWs.isNotEmpty || (activeCwd.isNotEmpty && !_isHomeToolPath(activeCwd));

  final scoped = !hasScope
      ? all
      : all.where((s) {
          final m = (s.machine ?? '').trim().toLowerCase();
          if (m != activeMach) return false;
          if ((s.parent ?? '').trim() == active.address) return true;
          final ws = cleanSpaceName(s.workspace).toLowerCase();
          if (activeWs.isNotEmpty && ws == activeWs) return true;
          final cwd = _normToolCwd(s.cwd);
          if (activeCwd.isNotEmpty && cwd.isNotEmpty && !_isHomeToolPath(activeCwd) && !_isHomeToolPath(cwd)) {
            if (cwd == activeCwd || cwd.startsWith('$activeCwd/')) return true;
          }
          return false;
        }).toList();

  scoped.sort((a, b) => a.effectiveName.toLowerCase().compareTo(b.effectiveName.toLowerCase()));
  return scoped;
}

class MobileToolsInspectorTab extends StatefulWidget {
  const MobileToolsInspectorTab({
    super.key,
    required this.controller,
    required this.onCloseDrawer,
  });

  final HerdrAppController controller;
  final VoidCallback onCloseDrawer;

  @override
  State<MobileToolsInspectorTab> createState() => _MobileToolsInspectorTabState();
}

class _MobileToolsInspectorTabState extends State<MobileToolsInspectorTab> {
  String _selectedAddr = '';

  Future<void> _openFullTerminal(TerminalSession target) async {
    final c = widget.controller;
    await c.selectSession(target.address);
    c.setViewMode(ChatViewMode.terminal);
    widget.onCloseDrawer();
  }

  @override
  Widget build(BuildContext context) {
    final p = HerdrPalette.of(context);
    final c = widget.controller;
    final tools = workspaceToolSessionsFor(c);
    final activeWsLabel = cleanSpaceName(c.activeSession?.workspace ?? '');

    if (tools.isEmpty) {
      return Padding(
        key: const Key('inspector-tools-empty'),
        padding: const EdgeInsets.all(16),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Row(
              children: [
                Icon(Icons.terminal_rounded, size: 16, color: p.dim),
                const SizedBox(width: 8),
                Expanded(
                  child: Text(
                    activeWsLabel.isNotEmpty ? '#$activeWsLabel 에 열린 도구 없음' : '현재 워크스페이스에 열린 도구 없음',
                    style: TextStyle(color: p.muted, fontSize: 13, fontWeight: FontWeight.w600),
                  ),
                ),
              ],
            ),
            const SizedBox(height: 6),
            Text(
              '현재 워크스페이스 소속 비에이전트 터미널(mo, zsh 등)만 여기에 표시되며 메인 터미널과 동일한 네이티브 xterm 엔진으로 바로 렌더됩니다.',
              style: TextStyle(color: p.dim, fontSize: 12, height: 1.45),
            ),
          ],
        ),
      );
    }

    final selected = tools.where((s) => s.address == _selectedAddr).firstOrNull ?? tools.first;
    _selectedAddr = selected.address;

    return Column(
      key: const Key('inspector-tools-list'),
      children: [
        Container(
          padding: const EdgeInsets.fromLTRB(10, 8, 8, 8),
          decoration: BoxDecoration(
            color: p.chrome,
            border: Border(bottom: BorderSide(color: p.hairline)),
          ),
          child: Row(
            children: [
              Expanded(
                child: SingleChildScrollView(
                  scrollDirection: Axis.horizontal,
                  child: Row(
                    children: [
                      for (final it in tools) ...[
                        Builder(builder: (_) {
                          final on = it.address == selected.address;
                          final ws = cleanSpaceName(it.workspace);
                          return Padding(
                            padding: const EdgeInsets.only(right: 6),
                            child: InkWell(
                              key: ValueKey('inspector-tool-row-${it.address}'),
                              borderRadius: BorderRadius.circular(8),
                              onTap: () => setState(() => _selectedAddr = it.address),
                              child: Container(
                                padding: const EdgeInsets.symmetric(horizontal: 9, vertical: 5),
                                decoration: BoxDecoration(
                                  color: on ? p.tonalWash : p.surface,
                                  borderRadius: BorderRadius.circular(8),
                                  border: Border.all(color: on ? p.accent : p.hairline),
                                ),
                                child: Row(
                                  mainAxisSize: MainAxisSize.min,
                                  children: [
                                    Icon(Icons.terminal_rounded, size: 13, color: on ? p.accent : p.muted),
                                    const SizedBox(width: 5),
                                    Text(
                                      it.effectiveName,
                                      style: TextStyle(
                                        color: on ? p.fg : p.muted,
                                        fontSize: 12,
                                        fontWeight: FontWeight.w600,
                                      ),
                                    ),
                                    if (ws.isNotEmpty) ...[
                                      const SizedBox(width: 5),
                                      Text('#$ws', style: TextStyle(color: on ? p.accent : p.dim, fontSize: 10.5)),
                                    ],
                                  ],
                                ),
                              ),
                            ),
                          );
                        }),
                      ],
                    ],
                  ),
                ),
              ),
              const SizedBox(width: 4),
              TextButton.icon(
                key: const Key('inspector-tool-expand-btn'),
                onPressed: () => _openFullTerminal(selected),
                icon: Icon(Icons.open_in_full_rounded, size: 13, color: p.fg),
                label: Text('크게', style: TextStyle(color: p.fg, fontSize: 11.5, fontWeight: FontWeight.w600)),
                style: TextButton.styleFrom(
                  visualDensity: VisualDensity.compact,
                  padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 4),
                  minimumSize: const Size(0, 28),
                  backgroundColor: p.tonalWash,
                ),
              ),
            ],
          ),
        ),
        Expanded(
          child: NativeTerminalView(
            key: ValueKey('inspector-tool-native-term-${selected.address}'),
            controller: c,
            overrideAddress: selected.address,
            embedded: true,
          ),
        ),
      ],
    );
  }
}
