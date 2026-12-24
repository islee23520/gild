import 'package:flutter/material.dart';
import '../app_controller.dart';
import '../theme.dart';

class GitInspectorTab extends StatefulWidget {
  const GitInspectorTab({super.key, required this.controller, required this.onCloseDrawer});
  final HerdrAppController controller;
  final VoidCallback onCloseDrawer;

  @override
  State<GitInspectorTab> createState() => _GitInspectorTabState();
}

class _GitInspectorTabState extends State<GitInspectorTab> {
  String _subTab = 'graph';

  @override
  Widget build(BuildContext context) {
    final p = HerdrPalette.of(context);
    final g = widget.controller.gitState;
    if (!g.isRepo) {
      return Center(child: Text('Git 저장소가 아닙니다.', style: TextStyle(color: p.dim, fontSize: 13)));
    }
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Padding(
          padding: const EdgeInsets.fromLTRB(12, 8, 12, 6),
          child: Wrap(
            spacing: 6,
            runSpacing: 6,
            children: [
              ChoiceChip(label: Text('그래프 (${g.commits.length})', style: const TextStyle(fontSize: 11.5)), selected: _subTab == 'graph', onSelected: (_) => setState(() => _subTab = 'graph')),
              ChoiceChip(label: Text('워크트리 (${g.worktrees.length})', style: const TextStyle(fontSize: 11.5)), selected: _subTab == 'wt', onSelected: (_) => setState(() => _subTab = 'wt')),
              ChoiceChip(label: Text('PR (${g.prs.length})', style: const TextStyle(fontSize: 11.5)), selected: _subTab == 'prs', onSelected: (_) => setState(() => _subTab = 'prs')),
              ChoiceChip(label: Text('이슈 (${g.issues.length})', style: const TextStyle(fontSize: 11.5)), selected: _subTab == 'issues', onSelected: (_) => setState(() => _subTab = 'issues')),
            ],
          ),
        ),
        Expanded(
          child: ListView(
            padding: const EdgeInsets.all(12),
            children: [
              if (_subTab == 'graph')
                for (final cm in g.commits)
                  Container(
                    margin: const EdgeInsets.only(bottom: 6),
                    padding: const EdgeInsets.all(9),
                    decoration: BoxDecoration(color: p.raised, borderRadius: BorderRadius.circular(8), border: Border.all(color: p.border)),
                    child: Row(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Text('${cm['graph'] ?? '●'} ', style: TextStyle(color: p.accent, fontFamily: 'monospace', fontWeight: FontWeight.w700)),
                        Expanded(
                          child: Column(
                            crossAxisAlignment: CrossAxisAlignment.start,
                            children: [
                              Text('${cm['subject'] ?? ''}', style: TextStyle(color: p.fg, fontSize: 12.5, fontWeight: FontWeight.w600)),
                              const SizedBox(height: 2),
                              Text('${cm['hash'] ?? ''} · ${cm['author'] ?? ''} · ${cm['relTime'] ?? ''}', style: TextStyle(color: p.muted, fontSize: 11, fontFamily: 'monospace')),
                            ],
                          ),
                        ),
                        TextButton(
                          onPressed: () {
                            widget.controller.quoteIntoComposer('commit ${cm['hash']}: ${cm['subject']}');
                            widget.onCloseDrawer();
                          },
                          child: const Text('↩ 인용', style: TextStyle(fontSize: 11)),
                        ),
                      ],
                    ),
                  ),
              if (_subTab == 'wt')
                for (final wt in g.worktrees)
                  ListTile(
                    dense: true,
                    tileColor: p.raised,
                    shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(8)),
                    title: Text('${wt['branch'] ?? 'detached'}', style: TextStyle(color: p.accent, fontWeight: FontWeight.w700)),
                    subtitle: Text('${wt['path'] ?? ''}', style: TextStyle(color: p.muted, fontSize: 11.5, fontFamily: 'monospace')),
                    trailing: FilledButton.tonal(
                      onPressed: () => widget.controller.launchSession(machine: widget.controller.activeSession?.machine, cwd: '${wt['path'] ?? ''}'),
                      child: const Text('열기', style: TextStyle(fontSize: 11)),
                    ),
                  ),
              if (_subTab == 'prs')
                for (final pr in g.prs)
                  _prIssueTile(p, '#${pr['number']} ${pr['title']}', '${pr['state']} · ${pr['headRefName'] ?? ''}', 'PR #${pr['number']} (${pr['title']})'),
              if (_subTab == 'issues')
                for (final iss in g.issues)
                  _prIssueTile(p, '#${iss['number']} ${iss['title']}', '${iss['state']} · ${iss['author'] ?? ''}', 'Issue #${iss['number']} (${iss['title']})'),
            ],
          ),
        ),
      ],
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
    if (fields.isEmpty) {
      return Center(child: Text('불러온 TUI 설정 항목이 없습니다.', style: TextStyle(color: p.dim, fontSize: 13)));
    }
    return ListView.builder(
      padding: const EdgeInsets.all(12),
      itemCount: fields.length,
      itemBuilder: (_, idx) {
        final f = fields[idx];
        final key = '${f['key'] ?? ''}';
        final val = f['value'];
        final opts = (f['options'] is List) ? (f['options'] as List).map((e) => '$e').toList() : const <String>[];
        return Container(
          margin: const EdgeInsets.only(bottom: 10),
          padding: const EdgeInsets.all(10),
          decoration: BoxDecoration(color: p.raised, borderRadius: BorderRadius.circular(8), border: Border.all(color: p.border)),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Text('${f['label'] ?? key}', style: TextStyle(color: p.fg, fontSize: 13, fontWeight: FontWeight.w700)),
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
                  decoration: const InputDecoration(border: OutlineInputBorder()),
                  items: [for (final o in opts) DropdownMenuItem(value: o, child: Text(o, style: const TextStyle(fontSize: 12.5)))],
                  onChanged: (next) {
                    if (next != null) controller.updateConfigField(key, next);
                  },
                )
              else
                Text('$val', style: TextStyle(color: p.accent, fontSize: 12.5, fontFamily: 'monospace')),
            ],
          ),
        );
      },
    );
  }
}
