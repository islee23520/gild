import 'package:flutter/material.dart';
import '../app_controller.dart';
import '../theme.dart';
import 'orchestration_graph_card.dart';
import 'git_graph_painter.dart';

class GitInspectorTab extends StatefulWidget {
  const GitInspectorTab({super.key, required this.controller, required this.onCloseDrawer, this.initialSubTab = 'graph'});
  final HerdrAppController controller;
  final VoidCallback onCloseDrawer;
  final String initialSubTab;

  @override
  State<GitInspectorTab> createState() => _GitInspectorTabState();
}

class _GitInspectorTabState extends State<GitInspectorTab> {
  late String _subTab = widget.initialSubTab == 'diff' ? 'graph' : widget.initialSubTab;

  @override
  Widget build(BuildContext context) {
    final p = HerdrPalette.of(context);
    final ctrl = widget.controller;
    final g = ctrl.gitState;
    final submodules = ctrl.selectedGitSubmodule.isEmpty ? g.submodules : ctrl.rootGitSubmodules;
    final hasSubmodules = submodules.isNotEmpty || ctrl.selectedGitSubmodule.isNotEmpty;
    if (!g.isRepo && !hasSubmodules) {
      return Center(child: Text('Git 저장소가 아닙니다.', style: TextStyle(color: p.dim, fontSize: 13)));
    }
    final rootLabel = ctrl.rootGitRepoName.isNotEmpty
        ? ctrl.rootGitRepoName
        : (g.repoName.isNotEmpty ? g.repoName : '루트 저장소');
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        if (hasSubmodules)
          Padding(
            padding: const EdgeInsets.fromLTRB(12, 8, 12, 0),
            child: SingleChildScrollView(
              key: const Key('git-submodules-switcher'),
              scrollDirection: Axis.horizontal,
              child: Row(
                children: [
                  ChoiceChip(
                    key: const Key('git-repo-root-chip'),
                    avatar: Icon(Icons.folder_outlined, size: 14, color: ctrl.selectedGitSubmodule.isEmpty ? p.accent : p.muted),
                    label: Text(rootLabel, style: const TextStyle(fontSize: 11.5, fontWeight: FontWeight.w600)),
                    selected: ctrl.selectedGitSubmodule.isEmpty,
                    onSelected: (_) => ctrl.selectGitSubmodule(''),
                  ),
                  for (final sm in submodules) ...[
                    const SizedBox(width: 6),
                    _submoduleQuickChip(p, ctrl, sm),
                  ],
                ],
              ),
            ),
          ),
        Padding(
          padding: const EdgeInsets.fromLTRB(12, 8, 12, 6),
          child: Wrap(
            spacing: 6,
            runSpacing: 6,
            children: [
              ChoiceChip(label: Text('그래프 (${g.commits.length})', style: const TextStyle(fontSize: 11.5)), selected: _subTab == 'graph', onSelected: (_) => setState(() => _subTab = 'graph')),
              if (hasSubmodules)
                ChoiceChip(label: Text('서브모듈 (${submodules.length})', style: const TextStyle(fontSize: 11.5)), selected: _subTab == 'submodules', onSelected: (_) => setState(() => _subTab = 'submodules')),
              ChoiceChip(label: Text('워크트리 (${g.worktrees.length})', style: const TextStyle(fontSize: 11.5)), selected: _subTab == 'wt', onSelected: (_) => setState(() => _subTab = 'wt')),
              ChoiceChip(label: Text('PR (${g.prs.length})', style: const TextStyle(fontSize: 11.5)), selected: _subTab == 'prs', onSelected: (_) => setState(() => _subTab = 'prs')),
              ChoiceChip(label: Text('이슈 (${g.issues.length})', style: const TextStyle(fontSize: 11.5)), selected: _subTab == 'issues', onSelected: (_) => setState(() => _subTab = 'issues')),
            ],
          ),
        ),
        Expanded(
          child: _subTab == 'graph'
              ? VectorGitGraphView(controller: ctrl, onCloseDrawer: widget.onCloseDrawer)
              : ListView(
                  padding: const EdgeInsets.all(12),
                  children: [
                    if (_subTab == 'submodules')
                      for (final sm in submodules) _submoduleCard(p, ctrl, sm),
                    if (_subTab == 'wt')
                      for (final wt in g.worktrees)
                        ListTile(
                          dense: true,
                          tileColor: p.raised,
                          shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(8)),
                          title: Text('${wt['branch'] ?? 'detached'}', style: TextStyle(color: p.accent, fontWeight: FontWeight.w700)),
                          subtitle: Text('${wt['path'] ?? ''}', style: TextStyle(color: p.muted, fontSize: 11.5, fontFamily: 'monospace')),
                          trailing: FilledButton.tonal(
                            onPressed: () => ctrl.launchSession(machine: ctrl.activeSession?.machine, cwd: '${wt['path'] ?? ''}'),
                            child: const Text('열기', style: TextStyle(fontSize: 11)),
                          ),
                        ),
                    if (_subTab == 'prs')
                      for (final pr in g.prs)
                        _prIssueTile(p, '#${pr['number']} ${pr['title']}', '${pr['state']} · ${pr['headRefName'] ?? pr['headRef'] ?? ''}', 'PR #${pr['number']} (${pr['title']})'),
                    if (_subTab == 'issues')
                      for (final iss in g.issues)
                        _prIssueTile(p, '#${iss['number']} ${iss['title']}', '${iss['state']} · ${iss['author'] ?? ''}', 'Issue #${iss['number']} (${iss['title']})'),
                  ],
                ),
        ),
      ],
    );
  }

  Widget _submoduleQuickChip(HerdrPalette p, HerdrAppController ctrl, Map<String, dynamic> sm) {
    final rel = '${sm['relPath'] ?? sm['name'] ?? ''}'.trim();
    final status = '${sm['status'] ?? 'clean'}';
    final dirty = sm['dirty'] is num ? (sm['dirty'] as num).toInt() : 0;
    final selected = ctrl.selectedGitSubmodule == rel;
    final uninit = status == 'uninitialized';
    final tone = status == 'conflict'
        ? p.red
        : (uninit ? p.dim : (dirty > 0 || status == 'modified' ? p.yellow : p.accent));
    final badge = uninit ? ' 미초기화' : (dirty > 0 ? ' *$dirty' : (status == 'modified' ? ' +' : ''));
    return ChoiceChip(
      key: ValueKey('git-sm-chip-$rel'),
      avatar: Container(width: 7, height: 7, decoration: BoxDecoration(color: tone, shape: BoxShape.circle)),
      label: Text('$rel$badge', style: const TextStyle(fontSize: 11.5)),
      selected: selected,
      onSelected: uninit
          ? null
          : (_) {
              ctrl.selectGitSubmodule(rel);
              if (_subTab == 'submodules') setState(() => _subTab = 'graph');
            },
    );
  }

  Widget _submoduleCard(HerdrPalette p, HerdrAppController ctrl, Map<String, dynamic> sm) {
    final rel = '${sm['relPath'] ?? sm['name'] ?? ''}'.trim();
    final branch = '${sm['branch'] ?? ''}'.trim();
    final head = '${sm['head'] ?? ''}'.trim();
    final status = '${sm['status'] ?? 'clean'}';
    final dirty = sm['dirty'] is num ? (sm['dirty'] as num).toInt() : 0;
    final selected = ctrl.selectedGitSubmodule == rel;
    final uninit = status == 'uninitialized';
    final (Color tone, String statusText) = switch (status) {
      'uninitialized' => (p.dim, '미초기화'),
      'conflict' => (p.red, '충돌'),
      'modified' => (p.yellow, dirty > 0 ? '수정됨 · 변경 $dirty' : '커밋 포인터 변경'),
      _ => (dirty > 0 ? p.yellow : p.green, dirty > 0 ? '변경 $dirty' : '정상'),
    };
    return Container(
      key: ValueKey('git-sm-card-$rel'),
      margin: const EdgeInsets.only(bottom: 8),
      padding: const EdgeInsets.all(10),
      decoration: BoxDecoration(
        color: selected ? p.accent.withValues(alpha: 0.10) : p.raised,
        borderRadius: BorderRadius.circular(8),
        border: Border.all(color: selected ? p.accent : p.border),
      ),
      child: Row(
        children: [
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Row(
                  children: [
                    Icon(Icons.subdirectory_arrow_right_rounded, size: 14, color: tone),
                    const SizedBox(width: 4),
                    Expanded(
                      child: Text(rel, maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(color: p.fg, fontSize: 12.5, fontFamily: 'monospace', fontWeight: FontWeight.w700)),
                    ),
                  ],
                ),
                const SizedBox(height: 4),
                Wrap(
                  spacing: 6,
                  runSpacing: 4,
                  children: [
                    if (branch.isNotEmpty) Text(branch, style: TextStyle(color: p.accent, fontSize: 11, fontWeight: FontWeight.w600)),
                    if (head.isNotEmpty) Text(head, style: TextStyle(color: p.dim, fontSize: 11, fontFamily: 'monospace')),
                    Text(statusText, style: TextStyle(color: tone, fontSize: 11, fontWeight: FontWeight.w600)),
                  ],
                ),
              ],
            ),
          ),
          if (!uninit)
            FilledButton.tonal(
              onPressed: () {
                ctrl.selectGitSubmodule(rel);
                setState(() => _subTab = 'graph');
              },
              child: Text(selected ? '보는 중' : '보기', style: const TextStyle(fontSize: 11)),
            ),
        ],
      ),
    );
  }

  Widget _prIssueTile(HerdrPalette p, String title, String sub, String quote) => Container(
        margin: const EdgeInsets.only(bottom: 8),
        padding: const EdgeInsets.all(10),
        decoration: BoxDecoration(color: p.raised, borderRadius: BorderRadius.circular(8), border: Border.all(color: p.border)),
        child: Row(
          children: [
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(title, style: TextStyle(color: p.fg, fontSize: 12.5, fontWeight: FontWeight.w600)),
                  Text(sub, style: TextStyle(color: p.muted, fontSize: 11)),
                ],
              ),
            ),
            TextButton(
              onPressed: () {
                widget.controller.quoteIntoComposer(quote);
                widget.onCloseDrawer();
              },
              child: const Text('↩ 인용', style: TextStyle(fontSize: 11)),
            ),
          ],
        ),
      );
}

class DiffInspectorTab extends StatelessWidget {
  const DiffInspectorTab({super.key, required this.controller});
  final HerdrAppController controller;

  @override
  Widget build(BuildContext context) {
    final p = HerdrPalette.of(context);
    final files = controller.diffFiles;
    if (files.isEmpty) {
      return Center(child: Text('변경된 Diff 파일이 없습니다.', style: TextStyle(color: p.dim, fontSize: 13)));
    }
    return ListView.builder(
      padding: const EdgeInsets.all(12),
      itemCount: files.length,
      itemBuilder: (_, idx) {
        final f = files[idx];
        final patchLines = '${f['patch'] ?? ''}'.split('\n').take(40).toList();
        return Container(
          margin: const EdgeInsets.only(bottom: 10),
          decoration: BoxDecoration(color: p.raised, borderRadius: BorderRadius.circular(8), border: Border.all(color: p.border)),
          child: ExpansionTile(
            initiallyExpanded: idx == 0,
            title: Text('${f['status'] ?? 'M'}  ${f['path'] ?? ''}', style: TextStyle(color: p.fg, fontSize: 12.5, fontFamily: 'monospace', fontWeight: FontWeight.w600)),
            subtitle: Text('+${f['additions'] ?? 0}  -${f['deletions'] ?? 0}', style: TextStyle(color: p.green, fontSize: 11, fontFamily: 'monospace')),
            children: [
              Container(
                width: double.infinity,
                padding: const EdgeInsets.all(8),
                color: p.chrome,
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    for (final ln in patchLines)
                      Text(
                        ln,
                        style: TextStyle(
                          fontFamily: 'monospace',
                          fontSize: 11.5,
                          color: ln.startsWith('+') ? p.green : (ln.startsWith('-') ? p.red : (ln.startsWith('@@') ? p.accent : p.muted)),
                        ),
                      ),
                  ],
                ),
              ),
            ],
          ),
        );
      },
    );
  }
}

class ConfigInspectorTab extends StatelessWidget {
  const ConfigInspectorTab({super.key, required this.controller});
  final HerdrAppController controller;

  @override
  Widget build(BuildContext context) {
    final p = HerdrPalette.of(context);
    final fields = controller.configFields;
    final graph = controller.configOrchestrationGraph;
    if (fields.isEmpty && graph == null) {
      return Center(child: Text('불러온 TUI 설정 항목이 없습니다.', style: TextStyle(color: p.dim, fontSize: 13)));
    }
    return ListView(
      padding: const EdgeInsets.all(12),
      children: [
        if (graph != null)
          OrchestrationGraphCard(
            graph: graph,
            provider: controller.activeSession?.provider ?? 'agy',
            configPath: controller.configPath,
            extraPaths: controller.configExtraPaths,
          ),
        for (final f in fields) _buildFieldCard(f, p),
      ],
    );
  }

  Widget _buildFieldCard(Map<String, dynamic> f, HerdrPalette p) {
    final key = '${f['key'] ?? ''}';
    final section = '${f['section'] ?? ''}'.trim();
    final val = f['value'];
    final opts = (f['options'] is List) ? (f['options'] as List).map((e) => '$e').toList() : const <String>[];
    return Container(
      margin: const EdgeInsets.only(bottom: 10),
      padding: const EdgeInsets.all(10),
      decoration: BoxDecoration(color: p.raised, borderRadius: BorderRadius.circular(8), border: Border.all(color: p.border)),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              Expanded(child: Text('${f['label'] ?? key}', style: TextStyle(color: p.fg, fontSize: 13, fontWeight: FontWeight.w700))),
              if (section.isNotEmpty)
                Container(
                  padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 2),
                  decoration: BoxDecoration(color: p.chrome, borderRadius: BorderRadius.circular(4), border: Border.all(color: p.border)),
                  child: Text(section, style: TextStyle(color: p.dim, fontSize: 10)),
                ),
            ],
          ),
          const SizedBox(height: 6),
          if (val is bool)
            SwitchListTile(
              dense: true,
              contentPadding: EdgeInsets.zero,
              title: Text(key, style: TextStyle(color: p.muted, fontSize: 11.5, fontFamily: 'monospace')),
              value: val,
              onChanged: (next) => controller.updateConfigField(key, next),
            )
          else if (opts.isNotEmpty)
            DropdownButtonFormField<String>(
              initialValue: opts.contains('$val') ? '$val' : opts.first,
              isDense: true,
              isExpanded: true,
              decoration: const InputDecoration(border: OutlineInputBorder()),
              items: [for (final o in opts) DropdownMenuItem(value: o, child: Text(o, maxLines: 1, overflow: TextOverflow.ellipsis, style: const TextStyle(fontSize: 12.5)))],
              onChanged: (next) {
                if (next != null) controller.updateConfigField(key, next);
              },
            )
          else
            Text('$val', style: TextStyle(color: p.accent, fontSize: 12.5, fontFamily: 'monospace')),
        ],
      ),
    );
  }
}
