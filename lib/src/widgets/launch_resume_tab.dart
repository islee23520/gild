import 'package:flutter/material.dart';
import '../app_controller.dart';
import '../theme.dart';
import '../workspace_folder_memory.dart';

class LaunchResumeTab extends StatelessWidget {
  const LaunchResumeTab({
    super.key,
    required this.controller,
    required this.providerFilter,
    required this.allFolders,
    this.currentCwd = '',
    required this.loading,
    required this.busy,
    required this.error,
    required this.items,
    required this.searchCtrl,
    required this.onFilterChanged,
    required this.onToggleAllFolders,
    required this.onSearchChanged,
    required this.onRefresh,
    required this.onResume,
  });

  final HerdrAppController controller;
  final String providerFilter;
  final bool allFolders, loading, busy;
  final String currentCwd;
  final String error;
  final List<Map<String, dynamic>> items;
  final TextEditingController searchCtrl;
  final ValueChanged<String> onFilterChanged;
  final VoidCallback onToggleAllFolders, onSearchChanged, onRefresh;
  final ValueChanged<Map<String, dynamic>> onResume;

  String _fmtTime(dynamic raw) {
    final ms = raw is num ? raw.toInt() : 0;
    if (ms <= 0) return '';
    final d = DateTime.fromMillisecondsSinceEpoch(ms);
    String pad(int n) => n.toString().padLeft(2, '0');
    return '${pad(d.month)}/${pad(d.day)} ${pad(d.hour)}:${pad(d.minute)}';
  }

  @override
  Widget build(BuildContext context) {
    final p = HerdrPalette.of(context);
    final act = controller.activeSession;
    final canInPlace = act != null && !act.isDori && const {'agy', 'codex', 'claude'}.contains(act.provider);
    final q = searchCtrl.text.trim().toLowerCase();
    final filtered = items.where((it) {
      if (q.isEmpty) return true;
      return '${it['title'] ?? ''} ${it['cwd'] ?? ''} ${it['id'] ?? ''} ${it['provider'] ?? ''}'.toLowerCase().contains(q);
    }).toList();

    return Column(
      mainAxisSize: MainAxisSize.min,
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Wrap(
          spacing: 6,
          runSpacing: 4,
          crossAxisAlignment: WrapCrossAlignment.center,
          children: [
            for (final entry in const [('all', '전체'), ('agy', 'AGY'), ('codex', 'Codex'), ('claude', 'Claude')])
              ChoiceChip(
                key: Key('resume-filter-${entry.$1}'),
                label: Text(entry.$2, style: const TextStyle(fontSize: 11.5)),
                selected: providerFilter == entry.$1,
                onSelected: (_) => onFilterChanged(entry.$1),
                visualDensity: VisualDensity.compact,
              ),
            FilterChip(
              key: const Key('resume-folder-scope'),
              label: ConstrainedBox(
                constraints: const BoxConstraints(maxWidth: 140),
                child: Text(
                  allFolders
                      ? '전체 폴더'
                      : (currentCwd.isNotEmpty ? '폴더: ${shortFolderLabel(currentCwd)}' : '현재 폴더'),
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: const TextStyle(fontSize: 11),
                ),
              ),
              selected: !allFolders && currentCwd.isNotEmpty,
              onSelected: (_) => onToggleAllFolders(),
              visualDensity: VisualDensity.compact,
            ),
          ],
        ),
        const SizedBox(height: 8),
        TextField(
          controller: searchCtrl,
          onChanged: (_) => onSearchChanged(),
          decoration: InputDecoration(
            hintText: '세션 제목 · 경로 · ID 검색',
            isDense: true,
            prefixIcon: const Icon(Icons.search_rounded, size: 18),
            suffixIcon: IconButton(onPressed: onRefresh, icon: const Icon(Icons.refresh_rounded, size: 18)),
            border: const OutlineInputBorder(),
          ),
        ),
        if (canInPlace) ...[
          const SizedBox(height: 8),
          InkWell(
            onTap: () {
              Navigator.of(context).pop();
              controller.setViewMode(ChatViewMode.terminal);
              controller.sendMessage('/resume');
            },
            borderRadius: BorderRadius.circular(10),
            child: Container(
              padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 8),
              decoration: BoxDecoration(color: p.accent.withValues(alpha: 0.12), borderRadius: BorderRadius.circular(10), border: Border.all(color: p.accent.withValues(alpha: 0.45))),
              child: Row(
                children: [
                  Icon(Icons.terminal_rounded, size: 16, color: p.accent),
                  const SizedBox(width: 8),
                  Expanded(child: Text('현재 세션(${act.address}) 터미널에서 /resume 직접 열기', style: TextStyle(color: p.fg, fontSize: 12, fontWeight: FontWeight.w600), maxLines: 1, overflow: TextOverflow.ellipsis)),
                ],
              ),
            ),
          ),
        ],
        if (error.isNotEmpty)
          Padding(padding: const EdgeInsets.only(top: 6), child: Text(error, style: TextStyle(color: p.red, fontSize: 12))),
        const SizedBox(height: 8),
        Flexible(
          child: loading
              ? const Center(child: Padding(padding: EdgeInsets.all(24), child: CircularProgressIndicator(strokeWidth: 2)))
              : filtered.isEmpty
                  ? Center(child: Padding(padding: const EdgeInsets.all(20), child: Text(allFolders ? '기록된 이전 세션이 없습니다.' : '선택한 폴더(${currentCwd.isNotEmpty ? currentCwd : '미지정'})의 이전 세션이 없습니다.\n우측 폴더 필터를 끄면 전체 폴더를 조회합니다.', textAlign: TextAlign.center, style: TextStyle(color: p.muted, fontSize: 12.5))))
                  : ListView.separated(
                      shrinkWrap: true,
                      itemCount: filtered.length,
                      separatorBuilder: (_, _) => Divider(height: 1, color: p.border),
                      itemBuilder: (_, idx) {
                        final it = filtered[idx];
                        final prov = '${it['provider'] ?? 'agy'}'.toUpperCase();
                        final id = '${it['id'] ?? ''}';
                        final title = '${it['title'] ?? ''}'.trim();
                        final cwd = '${it['cwd'] ?? ''}'.trim();
                        return ListTile(
                          key: Key('resume-item-$idx'),
                          dense: true,
                          contentPadding: const EdgeInsets.symmetric(horizontal: 6, vertical: 2),
                          leading: Container(
                            padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 3),
                            decoration: BoxDecoration(color: p.accent.withValues(alpha: 0.16), borderRadius: BorderRadius.circular(6)),
                            child: Text(prov, style: TextStyle(color: p.accent, fontSize: 10, fontWeight: FontWeight.w800)),
                          ),
                          title: Text(title.isNotEmpty ? title : '$prov · ${id.length >= 8 ? id.substring(0, 8) : id}', maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(color: p.fg, fontSize: 13, fontWeight: FontWeight.w600)),
                          subtitle: Text('${_fmtTime(it['time'])}  ·  ${id.length >= 8 ? id.substring(0, 8) : id}${cwd.isNotEmpty ? '  ·  $cwd' : ''}', maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(color: p.dim, fontSize: 11)),
                          trailing: FilledButton.tonal(
                            onPressed: busy ? null : () => onResume(it),
                            style: FilledButton.styleFrom(visualDensity: VisualDensity.compact, padding: const EdgeInsets.symmetric(horizontal: 10)),
                            child: const Text('이어가기', style: TextStyle(fontSize: 11.5)),
                          ),
                          onTap: busy ? null : () => onResume(it),
                        );
                      },
                    ),
        ),
      ],
    );
  }
}
