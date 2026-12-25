import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import '../app_controller.dart';
import '../theme.dart';
import 'dag_inspector_tab.dart';
import 'dori_slack_hub.dart';
import 'git_diff_config_tabs.dart';
import 'markdown_view.dart';

class RightInspectorDrawer extends StatelessWidget {
  const RightInspectorDrawer({super.key, required this.controller, this.isPermanent = false});
  final HerdrAppController controller;
  final bool isPermanent;

  @override
  Widget build(BuildContext context) {
    final p = HerdrPalette.of(context);
    final session = controller.activeSession;
    void closeIfOverlay() {
      if (!isPermanent && Navigator.of(context).canPop()) Navigator.of(context).pop();
    }

    final body = SafeArea(
      child: session?.isDori == true
          ? DoriSlackHubView(controller: controller, onCloseDrawer: closeIfOverlay)
          : Column(
              children: [
                Container(
                  padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 8),
                  decoration: BoxDecoration(border: Border(bottom: BorderSide(color: p.border))),
                  child: SingleChildScrollView(
                    scrollDirection: Axis.horizontal,
                    child: Row(
                      children: [
                        _tabBtn(p, InspectorTab.overview, '홈', Icons.dashboard_outlined),
                        _tabBtn(p, InspectorTab.dag, controller.dagState.activeCount > 0 ? 'DAG ${controller.dagState.activeCount}' : (controller.inspector?.swarmMembers.isNotEmpty == true ? 'DAG·Sw' : 'DAG'), Icons.auto_awesome_outlined),
                        _tabBtn(p, InspectorTab.git, 'Git', Icons.account_tree_outlined),
                        _tabBtn(p, InspectorTab.diff, 'Diff ${controller.diffFiles.length}', Icons.difference_outlined),
                        _tabBtn(p, InspectorTab.todos, 'Todo ${controller.inspector?.todoDone ?? 0}/${controller.inspector?.todoTotal ?? 0}', Icons.checklist_rounded),
                        _tabBtn(p, InspectorTab.subagents, 'Sub ${controller.inspector?.subagents.length ?? 0}', Icons.memory_rounded),
                        _tabBtn(p, InspectorTab.artifacts, 'Art ${controller.inspector?.artifacts.length ?? 0}', Icons.description_outlined),
                        _tabBtn(p, InspectorTab.config, '설정', Icons.tune_rounded),
                      ],
                    ),
                  ),
                ),
                Expanded(child: _buildTabContent(context, p, closeIfOverlay)),
              ],
            ),
    );

    return isPermanent
        ? Container(width: 340, decoration: BoxDecoration(color: p.chrome, border: Border(left: BorderSide(color: p.border))), child: body)
        : Drawer(width: 340, child: body);
  }

  Widget _tabBtn(HerdrPalette p, InspectorTab tab, String label, [IconData? icon]) {
    final active = controller.inspectorTab == tab;
    return Padding(
      padding: const EdgeInsets.only(right: 5),
      child: InkWell(
        onTap: () {
          controller.setInspectorTab(tab);
          controller.refreshSidePanels();
        },
        borderRadius: BorderRadius.circular(6),
        child: Container(
          padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 5),
          decoration: BoxDecoration(
            color: active ? p.accent.withValues(alpha: 0.2) : p.raised,
            borderRadius: BorderRadius.circular(6),
            border: Border.all(color: active ? p.accent : p.border),
          ),
          child: Row(
            mainAxisSize: MainAxisSize.min,
            children: [
              if (icon != null) Icon(icon, size: 13, color: active ? p.accent : p.muted),
              if (icon != null && label.isNotEmpty) const SizedBox(width: 4),
              if (label.isNotEmpty) Text(label, style: TextStyle(color: active ? p.accent : p.fg, fontSize: 11.5, fontWeight: FontWeight.w700)),
            ],
          ),
        ),
      ),
    );
  }

  Widget _buildTabContent(BuildContext context, HerdrPalette p, VoidCallback closeIfOverlay) {
    final st = controller.inspector;
    switch (controller.inspectorTab) {
      case InspectorTab.overview:
        return ListView(
          padding: const EdgeInsets.all(12),
          children: [
            _overviewCard(p, '모델 & TUI 설정', st?.model.isNotEmpty == true ? '${st!.model} · ${st.cycleMode}' : '설정 탭에서 모델/모드 변경', InspectorTab.config, Icons.tune_rounded),
            _overviewCard(p, '목표 · 플랜 · TODO (${st?.todoDone ?? 0}/${st?.todoTotal ?? 0})', st?.activeTodoPreview.isNotEmpty == true ? '▸ ${st!.activeTodoPreview}' : '활성 Todo 항목 없음', InspectorTab.todos, Icons.checklist_rounded),
            _overviewCard(p, '서브에이전트 & HC 레인 (${st?.subagents.length ?? 0})', st != null && st.subagents.isNotEmpty ? st.subagents.map((s) => '${s['name']}').join(', ') : '활성 서브에이전트 없음', InspectorTab.subagents, Icons.memory_rounded),
            _overviewCard(
              p,
              'SWARM × DAG 다이나믹 워크플로',
              [controller.dagState.headline, if (st?.swarmSummary.isNotEmpty == true) st!.swarmSummary].join(' · '),
              InspectorTab.dag,
              Icons.auto_awesome_outlined,
            ),
            _overviewCard(
              p,
              'GIT · 워크트리 · PR · 이슈',
              controller.gitState.isRepo
                  ? '${controller.gitState.branch} · 커밋 ${controller.gitState.commits.length} · 워크트리 ${controller.gitState.worktrees.length} · PR ${controller.gitState.prs.length} · 이슈 ${controller.gitState.issues.length}'
                  : 'Git 저장소 정보 없음',
              InspectorTab.git,
              Icons.account_tree_outlined,
            ),
            _overviewCard(p, '아티팩트 & 이미지 (${st?.artifacts.length ?? 0})', st != null && st.artifacts.isNotEmpty ? st.artifacts.take(3).map((a) => '${a['name']}').join(', ') : '저장된 아티팩트 없음', InspectorTab.artifacts, Icons.description_outlined),
          ],
        );
      case InspectorTab.dag:
        return DagInspectorTab(controller: controller, onCloseDrawer: closeIfOverlay);
      case InspectorTab.git:
        return GitInspectorTab(controller: controller, onCloseDrawer: closeIfOverlay);
      case InspectorTab.diff:
        return DiffInspectorTab(controller: controller);
      case InspectorTab.config:
        return ConfigInspectorTab(controller: controller);
      case InspectorTab.todos:
        final todos = st?.todos ?? const [];
        return ListView(
          padding: const EdgeInsets.all(12),
          children: [
            if (todos.isEmpty) Text('등록된 update_steps 체크리스트가 없습니다.', style: TextStyle(color: p.dim)),
            for (final td in todos)
              ListTile(
                dense: true,
                leading: Icon(
                  td['status'] == 'done' ? Icons.check_circle_rounded : (td['status'] == 'in_progress' ? Icons.play_circle_fill_rounded : Icons.radio_button_unchecked),
                  color: td['status'] == 'done' ? p.green : (td['status'] == 'in_progress' ? p.yellow : p.dim),
                  size: 18,
                ),
                title: Text('${td['title'] ?? ''}', style: TextStyle(color: p.fg, fontSize: 13)),
              ),
          ],
        );
      case InspectorTab.subagents:
        final subs = st?.subagents ?? const [];
        return ListView(
          padding: const EdgeInsets.all(12),
          children: [
            if (subs.isEmpty) Text('활성 서브에이전트나 hc 보조 레인이 없습니다.', style: TextStyle(color: p.dim)),
            for (final sb in subs)
              ListTile(
                dense: true,
                tileColor: p.raised,
                title: Text('${sb['name'] ?? sb['role'] ?? 'Subagent'}', style: TextStyle(color: p.fg, fontWeight: FontWeight.w600)),
                subtitle: Text('${sb['model'] ?? ''} · ${sb['status'] ?? ''}', style: TextStyle(color: p.muted, fontSize: 11.5)),
              ),
          ],
        );
      case InspectorTab.artifacts:
        final arts = st?.artifacts ?? const [];
        void copyAddr(String path) {
          if (path.trim().isEmpty) return;
          Clipboard.setData(ClipboardData(text: path.trim()));
          ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text('아티팩트 주소 복사됨: ${path.trim()}'), duration: const Duration(seconds: 2)));
        }
        return ListView(
          padding: const EdgeInsets.all(12),
          children: [
            if (controller.selectedArtifactContent.isNotEmpty) ...[
              Row(
                children: [
                  Expanded(
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Text(controller.selectedArtifactTitle, style: TextStyle(color: p.accent, fontWeight: FontWeight.w700)),
                        if (controller.selectedArtifactPath.isNotEmpty)
                          Text(controller.selectedArtifactPath, maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(color: p.dim, fontSize: 10.5)),
                      ],
                    ),
                  ),
                  if (controller.selectedArtifactTitle.isNotEmpty)
                    InkWell(
                      onTap: () {
                        controller.sendMessage('[Approved] ${controller.selectedArtifactTitle}');
                        ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text('아티팩트 승인 전송: [Approved] ${controller.selectedArtifactTitle}'), duration: const Duration(seconds: 2)));
                      },
                      child: Padding(padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 4), child: Text('✓ 승인', style: TextStyle(color: p.green, fontSize: 11, fontWeight: FontWeight.w700))),
                    ),
                  if (controller.selectedArtifactPath.isNotEmpty)
                    InkWell(
                      onTap: () => copyAddr(controller.selectedArtifactPath),
                      child: Padding(padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 4), child: Text('주소 복사', style: TextStyle(color: p.accent, fontSize: 11, fontWeight: FontWeight.w700))),
                    ),
                ],
              ),
              const SizedBox(height: 6),
              Container(padding: const EdgeInsets.all(10), decoration: BoxDecoration(color: p.raised, borderRadius: BorderRadius.circular(8)), child: MarkdownBlockView(text: controller.selectedArtifactContent)),
              const Divider(height: 20),
            ],
            for (final a in arts)
              ListTile(
                dense: true,
                leading: Icon(a['kind'] == 'image' ? Icons.image_outlined : Icons.description_outlined, color: p.accent, size: 18),
                title: Text('${a['name'] ?? ''}', style: TextStyle(color: p.fg, fontSize: 12.5)),
                subtitle: '${a['path'] ?? ''}'.isNotEmpty ? Text('${a['path']}', maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(color: p.dim, fontSize: 10)) : null,
                trailing: '${a['path'] ?? ''}'.isNotEmpty
                    ? IconButton(icon: Icon(Icons.content_copy_rounded, size: 15, color: p.muted), tooltip: '주소 복사', onPressed: () => copyAddr('${a['path']}'))
                    : null,
                onTap: () => controller.loadArtifact('${a['name'] ?? ''}', '${a['path'] ?? ''}'),
              ),
          ],
        );
    }
  }

  Widget _overviewCard(HerdrPalette p, String title, String summary, InspectorTab target, [IconData? icon]) => Container(
        margin: const EdgeInsets.only(bottom: 10),
        padding: const EdgeInsets.all(11),
        decoration: BoxDecoration(color: p.raised, borderRadius: BorderRadius.circular(10), border: Border.all(color: p.border)),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Row(
              children: [
                if (icon != null) ...[Icon(icon, size: 14, color: p.accent), const SizedBox(width: 6)],
                Expanded(child: Text(title, style: TextStyle(color: p.fg, fontSize: 12.5, fontWeight: FontWeight.w700))),
                InkWell(
                  onTap: () {
                    controller.setInspectorTab(target);
                    controller.refreshSidePanels();
                  },
                  child: Text('열기 →', style: TextStyle(color: p.accent, fontSize: 11.5, fontWeight: FontWeight.w600)),
                ),
              ],
            ),
            const SizedBox(height: 5),
            Text(summary, style: TextStyle(color: p.muted, fontSize: 12)),
          ],
        ),
      );
}
