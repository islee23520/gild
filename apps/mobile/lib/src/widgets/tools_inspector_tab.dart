import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import '../app_controller.dart';
import '../models.dart';
import '../theme.dart';
import '../ui_regions.dart';

const List<(String, List<String>)> kMobileToolQuickKeys = [
  ('↑', ['up']),
  ('↓', ['down']),
  ('←', ['left']),
  ('→', ['right']),
  ('Enter', ['enter']),
  ('Space', ['space']),
  ('Esc', ['esc']),
  ('q', ['q']),
  ('Ctrl+C', ['ctrl-c']),
];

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
  final TextEditingController _cmdCtrl = TextEditingController();

  @override
  void dispose() {
    _cmdCtrl.dispose();
    super.dispose();
  }

  List<TerminalSession> _toolSessions(HerdrAppController c) {
    final activeSpace = cleanSpaceName(c.activeSession?.workspace ?? '').toLowerCase();
    final list = c.terminals
        .where((s) => !s.isAgent && !s.isDori && !s.isDoriInternal && s.address.isNotEmpty)
        .toList();
    list.sort((a, b) {
      final aCur = activeSpace.isNotEmpty && cleanSpaceName(a.workspace).toLowerCase() == activeSpace ? 0 : 1;
      final bCur = activeSpace.isNotEmpty && cleanSpaceName(b.workspace).toLowerCase() == activeSpace ? 0 : 1;
      if (aCur != bCur) return aCur - bCur;
      return a.effectiveName.toLowerCase().compareTo(b.effectiveName.toLowerCase());
    });
    return list;
  }

  Future<void> _sendKey(TerminalSession target, List<String> keys) async {
    HapticFeedback.selectionClick();
    final c = widget.controller;
    if (c.demoMode) return;
    try {
      await c.sendKeysTo(target.address, keys);
    } catch (_) {}
  }

  Future<void> _sendCmd(TerminalSession target) async {
    final text = _cmdCtrl.text.trim();
    if (text.isEmpty) return;
    _cmdCtrl.clear();
    HapticFeedback.lightImpact();
    final c = widget.controller;
    if (c.demoMode) return;
    try {
      await c.sendCommandTo(target.address, text);
    } catch (_) {}
  }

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
    final tools = _toolSessions(c);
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
                Text('열려 있는 비에이전트 도구 없음', style: TextStyle(color: p.muted, fontSize: 13, fontWeight: FontWeight.w600)),
              ],
            ),
            const SizedBox(height: 6),
            Text(
              'mo, zsh, bash 같은 일반 TUI·셸 터미널은 에이전트 목록에서 분리되어 여기에서 워크스페이스 소속과 함께 바로 제어할 수 있습니다.',
              style: TextStyle(color: p.dim, fontSize: 12, height: 1.45),
            ),
          ],
        ),
      );
    }

    final selected = tools.where((s) => s.address == _selectedAddr).firstOrNull ?? tools.first;
    _selectedAddr = selected.address;
    final activeSpace = cleanSpaceName(c.activeSession?.workspace ?? '').toLowerCase();

    return ListView(
      key: const Key('inspector-tools-list'),
      padding: const EdgeInsets.symmetric(vertical: 8),
      children: [
        Padding(
          padding: const EdgeInsets.fromLTRB(14, 4, 14, 6),
          child: Row(
            children: [
              Text('워크스페이스 도구 · 터미널 (${tools.length})', style: TextStyle(color: p.muted, fontSize: 11.5, fontWeight: FontWeight.w600)),
              const Spacer(),
              Text('에이전트와 분리됨', style: TextStyle(color: p.dim, fontSize: 10.5)),
            ],
          ),
        ),
        for (final it in tools) ...[
          Builder(builder: (_) {
            final on = it.address == selected.address;
            final ws = cleanSpaceName(it.workspace);
            final isCurWs = activeSpace.isNotEmpty && ws.toLowerCase() == activeSpace;
            final mach = (it.machine ?? '').trim().isNotEmpty ? it.machine!.trim() : 'local';
            return InkWell(
              key: ValueKey('inspector-tool-row-${it.address}'),
              onTap: () => setState(() => _selectedAddr = it.address),
              child: Container(
                padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 8),
                decoration: BoxDecoration(
                  color: on ? p.tonalWash : Colors.transparent,
                  border: Border(
                    left: BorderSide(color: on ? p.accent : Colors.transparent, width: 2),
                    bottom: BorderSide(color: p.hairline.withValues(alpha: 0.5)),
                  ),
                ),
                child: Row(
                  children: [
                    Icon(Icons.terminal_rounded, size: 15, color: on ? p.accent : p.muted),
                    const SizedBox(width: 9),
                    Expanded(
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Row(
                            children: [
                              Flexible(
                                child: Text(
                                  it.effectiveName,
                                  maxLines: 1,
                                  overflow: TextOverflow.ellipsis,
                                  style: TextStyle(color: p.fg, fontSize: 12.5, fontWeight: FontWeight.w600),
                                ),
                              ),
                              if (ws.isNotEmpty) ...[
                                const SizedBox(width: 6),
                                Text(
                                  '#$ws',
                                  style: TextStyle(
                                    color: isCurWs ? p.accent : p.dim,
                                    fontSize: 11,
                                    fontWeight: FontWeight.w500,
                                  ),
                                ),
                              ],
                            ],
                          ),
                          const SizedBox(height: 2),
                          Text(
                            '$mach · ${bareAddress(it.address)}${it.effectiveTitle.isNotEmpty && it.effectiveTitle != it.effectiveName ? ' · ${it.effectiveTitle}' : ''}',
                            maxLines: 1,
                            overflow: TextOverflow.ellipsis,
                            style: TextStyle(color: p.dim, fontSize: 11),
                          ),
                        ],
                      ),
                    ),
                    IconButton(
                      tooltip: '전체 터미널로 크게 보기',
                      visualDensity: VisualDensity.compact,
                      constraints: const BoxConstraints(minWidth: 32, minHeight: 32),
                      icon: Icon(Icons.open_in_full_rounded, size: 15, color: p.muted),
                      onPressed: () => _openFullTerminal(it),
                    ),
                  ],
                ),
              ),
            );
          }),
        ],
        const SizedBox(height: 10),
        Padding(
          padding: const EdgeInsets.symmetric(horizontal: 14),
          child: Container(
            padding: const EdgeInsets.all(11),
            decoration: BoxDecoration(
              color: p.surface,
              borderRadius: BorderRadius.circular(10),
              border: Border.all(color: p.hairline),
            ),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Row(
                  children: [
                    Icon(Icons.terminal_rounded, size: 14, color: p.accent),
                    const SizedBox(width: 6),
                    Expanded(
                      child: Text(
                        '${selected.effectiveName}${cleanSpaceName(selected.workspace).isNotEmpty ? ' · #${cleanSpaceName(selected.workspace)}' : ''}',
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                        style: TextStyle(color: p.fg, fontSize: 12.5, fontWeight: FontWeight.w600),
                      ),
                    ),
                    TextButton.icon(
                      key: const Key('inspector-tool-expand-btn'),
                      onPressed: () => _openFullTerminal(selected),
                      icon: Icon(Icons.open_in_full_rounded, size: 13, color: p.fg),
                      label: Text('크게 보기', style: TextStyle(color: p.fg, fontSize: 11.5, fontWeight: FontWeight.w600)),
                      style: TextButton.styleFrom(
                        visualDensity: VisualDensity.compact,
                        padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 4),
                        backgroundColor: p.tonalWash,
                      ),
                    ),
                  ],
                ),
                const SizedBox(height: 8),
                Wrap(
                  spacing: 6,
                  runSpacing: 6,
                  children: [
                    for (final (label, keys) in kMobileToolQuickKeys)
                      InkWell(
                        onTap: () => _sendKey(selected, keys),
                        borderRadius: BorderRadius.circular(6),
                        child: Container(
                          padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 5),
                          decoration: BoxDecoration(
                            color: p.bg,
                            borderRadius: BorderRadius.circular(6),
                            border: Border.all(color: p.hairline),
                          ),
                          child: Text(
                            label,
                            style: TextStyle(
                              color: label == 'Ctrl+C' ? p.red : p.fg,
                              fontSize: 11,
                              fontFamily: 'monospace',
                              fontWeight: FontWeight.w600,
                            ),
                          ),
                        ),
                      ),
                  ],
                ),
                const SizedBox(height: 10),
                Row(
                  children: [
                    Expanded(
                      child: TextField(
                        controller: _cmdCtrl,
                        style: TextStyle(color: p.fg, fontSize: 12, fontFamily: 'monospace'),
                        decoration: InputDecoration(
                          isDense: true,
                          hintText: '명령 입력 후 전송…',
                          hintStyle: TextStyle(color: p.dim, fontSize: 11.5),
                          filled: true,
                          fillColor: p.bg,
                          contentPadding: const EdgeInsets.symmetric(horizontal: 10, vertical: 8),
                          border: OutlineInputBorder(borderRadius: BorderRadius.circular(8), borderSide: BorderSide(color: p.hairline)),
                          enabledBorder: OutlineInputBorder(borderRadius: BorderRadius.circular(8), borderSide: BorderSide(color: p.hairline)),
                        ),
                        onSubmitted: (_) => _sendCmd(selected),
                      ),
                    ),
                    const SizedBox(width: 6),
                    InkWell(
                      onTap: () => _sendCmd(selected),
                      borderRadius: BorderRadius.circular(8),
                      child: Container(
                        padding: const EdgeInsets.symmetric(horizontal: 11, vertical: 8),
                        decoration: BoxDecoration(
                          color: p.monoPrimaryBg,
                          borderRadius: BorderRadius.circular(8),
                        ),
                        child: Text('전송', style: TextStyle(color: p.monoPrimaryFg, fontSize: 11.5, fontWeight: FontWeight.w700)),
                      ),
                    ),
                  ],
                ),
              ],
            ),
          ),
        ),
      ],
    );
  }
}
