import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import '../app_controller.dart';
import '../models.dart';
import '../theme.dart';
import 'artifact_preview_sheet.dart';
import 'browser_panel.dart';
import 'dag_inspector_tab.dart';
import 'dori_slack_hub.dart';
import 'factory_audit_card.dart';
import 'git_diff_config_tabs.dart';
import 'html_artifact_viewer.dart';
import 'media_studio_viewer.dart';
import 'pad_panel_resize.dart';
import 'remote_view_page.dart';

/// Parses `mtime` (epoch seconds or ms) or ISO `updatedAt` into epoch milliseconds for sorting.
int artifactTimestampMs(Map<String, dynamic> a) {
  final raw = a['mtime'] ?? a['updatedAt'] ?? a['ts'];
  if (raw is num && raw.isFinite && raw > 0) return raw < 1e12 ? (raw * 1000).round() : raw.round();
  if (raw is String && raw.trim().isNotEmpty) {
    final n = num.tryParse(raw.trim());
    if (n != null && n > 0) return n < 1e12 ? (n * 1000).round() : n.round();
    final dt = DateTime.tryParse(raw.trim());
    if (dt != null) return dt.millisecondsSinceEpoch;
  }
  return 0;
}

/// Formats an artifact timestamp concisely (`방금`, `5분 전`, `2시간 전`, or `MM/DD HH:mm`).
String formatArtifactTimestamp(int ms, {DateTime? now}) {
  if (ms <= 0) return '';
  final dt = DateTime.fromMillisecondsSinceEpoch(ms).toLocal();
  final ref = (now ?? DateTime.now()).toLocal();
  final diff = ref.difference(dt);
  if (!diff.isNegative) {
    if (diff.inSeconds < 60) return '방금';
    if (diff.inMinutes < 60) return '${diff.inMinutes}분 전';
    if (diff.inHours < 24 && dt.day == ref.day) {
      return '${dt.hour.toString().padLeft(2, '0')}:${dt.minute.toString().padLeft(2, '0')}';
    }
  }
  return '${dt.month.toString().padLeft(2, '0')}/${dt.day.toString().padLeft(2, '0')} ${dt.hour.toString().padLeft(2, '0')}:${dt.minute.toString().padLeft(2, '0')}';
}

/// Returns artifacts sorted newest-first (`mtime` / `updatedAt` descending).
List<Map<String, dynamic>> sortArtifactsNewestFirst(List<Map<String, dynamic>> raw) {
  final list = [...raw];
  list.sort((a, b) => artifactTimestampMs(b).compareTo(artifactTimestampMs(a)));
  return list;
}

class RightInspectorDrawer extends StatefulWidget {
  const RightInspectorDrawer({
    super.key,
    required this.controller,
    this.isPermanent = false,
    this.widthNotifier,
    this.screenWidth,
    this.onWidthCommitted,
    this.onAutoHide,
    this.browserInMainPanel = false,
    this.onOpenBrowserInMain,
    this.onDockBrowserToSide,
    this.onOpenRemoteViewInMain,
  });
  final HerdrAppController controller;
  final bool isPermanent;
  final ValueNotifier<double>? widthNotifier;
  final double? screenWidth;
  final ValueChanged<double>? onWidthCommitted;
  final VoidCallback? onAutoHide;
  final bool browserInMainPanel;
  final VoidCallback? onOpenBrowserInMain;
  final VoidCallback? onDockBrowserToSide;
  final void Function(String? machine, String label)? onOpenRemoteViewInMain;

  @override
  State<RightInspectorDrawer> createState() => _RightInspectorDrawerState();
}

const List<InspectorTab> kToolsSwipeTabOrder = [
  InspectorTab.overview,
  InspectorTab.artifacts,
  InspectorTab.dag,
  InspectorTab.git,
  InspectorTab.todos,
  InspectorTab.subagents,
  InspectorTab.config,
  InspectorTab.browser,
];

InspectorTab? resolveAdjacentToolsTab(InspectorTab current, int delta) {
  if (delta == 0) return null;
  final norm = current == InspectorTab.diff ? InspectorTab.git : current;
  final idx = kToolsSwipeTabOrder.indexOf(norm);
  if (idx < 0) return null;
  final nextIdx = idx + (delta > 0 ? 1 : -1);
  if (nextIdx < 0 || nextIdx >= kToolsSwipeTabOrder.length) return null;
  return kToolsSwipeTabOrder[nextIdx];
}

class _RightInspectorDrawerState extends State<RightInspectorDrawer> {
  final Set<String> _collapsed = <String>{};

  HerdrAppController get controller => widget.controller;
  bool get isPermanent => widget.isPermanent;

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
                  padding: const EdgeInsets.symmetric(horizontal: 8),
                  decoration: BoxDecoration(border: Border(bottom: BorderSide(color: p.hairline))),
                  child: Row(
                    children: [
                      Expanded(
                        child: SingleChildScrollView(
                          scrollDirection: Axis.horizontal,
                          child: Row(
                            children: [
                              _tabBtn(p, InspectorTab.dag, controller.dagState.activeCount > 0 ? 'Factory ${controller.dagState.activeCount}' : 'Factory', Icons.memory_rounded),
                              _tabBtn(p, InspectorTab.git, 'Git', Icons.account_tree_outlined),
                              _tabBtn(p, InspectorTab.artifacts, '파일 ${controller.inspector?.artifacts.length ?? 0}', Icons.description_outlined),
                              _tabBtn(p, InspectorTab.overview, '홈', Icons.dashboard_outlined),
                            ],
                          ),
                        ),
                      ),
                      Container(width: 1, height: 16, margin: const EdgeInsets.symmetric(horizontal: 4), color: p.hairline),
                      _utilIconTab(p, InspectorTab.todos, Icons.checklist_rounded, 'TODO (${controller.inspector?.todoDone ?? 0}/${controller.inspector?.todoTotal ?? 0})', badgeDot: (controller.inspector?.todoTotal ?? 0) > (controller.inspector?.todoDone ?? 0)),
                      _utilIconTab(p, InspectorTab.subagents, Icons.memory_rounded, '서브에이전트 (${controller.inspector?.subagents.length ?? 0})', badgeDot: (controller.inspector?.subagents.length ?? 0) > 0),
                      _utilIconTab(p, InspectorTab.browser, Icons.public_rounded, '브라우저'),
                      _utilIconTab(p, InspectorTab.config, Icons.tune_rounded, '설정'),
                    ],
                  ),
                ),
                Expanded(
                  child: KeyedSubtree(
                    key: const Key('tools-tab-content'),
                    child: _buildTabContent(context, p, closeIfOverlay),
                  ),
                ),
              ],
            ),
    );

    if (isPermanent) {
      return Container(
        key: const Key('pad-right-inspector'),
        width: double.infinity,
        decoration: BoxDecoration(
          color: p.chrome,
          border: Border(left: BorderSide(color: p.hairline)),
        ),
        child: body,
      );
    }

    final widthNotifier = widget.widthNotifier;
    if (widthNotifier == null) {
      return Drawer(
        key: const Key('pad-right-inspector-drawer'),
        width: kPadInspectorDefaultWidth,
        child: body,
      );
    }

    return ValueListenableBuilder<double>(
      valueListenable: widthNotifier,
      child: body,
      builder: (context, preferred, cachedBody) {
        final screenW = widget.screenWidth ?? MediaQuery.sizeOf(context).width;
        final effectiveWidth = computeEffectivePadInspectorWidth(
          preferredWidth: preferred,
          screenWidth: screenW,
          isOverlayDrawer: true,
        );
        return Drawer(
          key: const Key('pad-right-inspector-drawer'),
          width: effectiveWidth,
          child: Stack(
            children: [
              cachedBody!,
              Positioned(
                left: 0,
                top: 0,
                bottom: 0,
                width: kPadInspectorResizeHandleWidth,
                child: PadRightInspectorResizeHandle(
                  widthNotifier: widthNotifier,
                  screenWidth: screenW,
                  isOverlayDrawer: true,
                  onWidthCommitted: widget.onWidthCommitted ?? (_) {},
                  onAutoHide: widget.onAutoHide ?? closeIfOverlay,
                ),
              ),
            ],
          ),
        );
      },
    );
  }

  Widget _utilIconTab(HerdrPalette p, InspectorTab tab, IconData icon, String tip, {bool badgeDot = false}) {
    final active = controller.inspectorTab == tab;
    return Tooltip(
      message: tip,
      child: InkWell(
        onTap: () { controller.setInspectorTab(tab); controller.refreshSidePanels(); },
        borderRadius: BorderRadius.circular(6),
        child: Container(
          width: 28,
          height: 28,
          margin: const EdgeInsets.only(left: 2),
          alignment: Alignment.center,
          decoration: BoxDecoration(
            color: active ? p.accent.withValues(alpha: 0.14) : Colors.transparent,
            borderRadius: BorderRadius.circular(6),
          ),
          child: Stack(
            clipBehavior: Clip.none,
            children: [
              Icon(icon, size: 15, color: active ? p.accent : p.dim),
              if (badgeDot)
                Positioned(
                  right: -2,
                  top: -2,
                  child: Container(width: 5, height: 5, decoration: BoxDecoration(color: p.accent, shape: BoxShape.circle)),
                ),
            ],
          ),
        ),
      ),
    );
  }

  Widget _tabBtn(HerdrPalette p, InspectorTab tab, String label, [IconData? icon]) {
    final active = controller.inspectorTab == tab || (tab == InspectorTab.git && controller.inspectorTab == InspectorTab.diff);
    return Padding(
      padding: const EdgeInsets.only(right: 4),
      child: InkWell(
        onTap: () { controller.setInspectorTab(tab); controller.refreshSidePanels(); },
        child: Container(
          padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 10),
          decoration: BoxDecoration(
            border: Border(bottom: BorderSide(color: active ? p.fg : Colors.transparent, width: 2)),
          ),
          child: Row(
            mainAxisSize: MainAxisSize.min,
            children: [
              if (icon != null) Icon(icon, size: 13, color: active ? p.fg : p.dim),
              if (icon != null && label.isNotEmpty) const SizedBox(width: 4),
              if (label.isNotEmpty) Text(label, style: TextStyle(color: active ? p.fg : p.dim, fontSize: 11.5, fontWeight: active ? FontWeight.w600 : FontWeight.w500)),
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
      case InspectorTab.tools:
        final visibleQuotas = st?.visibleQuotas ?? const [];
        return ListView(
          padding: const EdgeInsets.all(12),
          children: [
            _quotaOverviewCard(p, st, visibleQuotas),
            if (st != null && (st.activeModeBadge.isNotEmpty || st.trustAlertBadge.isNotEmpty || st.capabilitiesMemory.isNotEmpty || st.failedTurnBadge.isNotEmpty || st.pendingApprovalCount > 0 || st.memoryOversizedCount > 0 || st.monitorBadge.isNotEmpty))
              _capabilitiesMemoryCard(p, st),
            if (controller.machines.isNotEmpty)
              _remoteViewQuickCard(context, p, closeIfOverlay),
            _overviewCard(p, '아티팩트 & 이미지 (${st?.artifacts.length ?? 0})', st != null && st.artifacts.isNotEmpty ? sortArtifactsNewestFirst(st.artifacts).take(3).map((a) => '${a['name']}').join(', ') : '저장된 아티팩트 없음', InspectorTab.artifacts, Icons.description_outlined),
            _overviewCard(p, 'SWARM × DAG 다이나믹 워크플로', [controller.dagState.headline, if (st?.swarmSummary.isNotEmpty == true) st!.swarmSummary].join(' · '), InspectorTab.dag, Icons.auto_awesome_outlined),
            _overviewCard(p, 'GIT · 워크트리 · PR · 이슈', controller.gitState.isRepo ? '${controller.gitState.branch} · 커밋 ${controller.gitState.commits.length} · 워크트리 ${controller.gitState.worktrees.length} · PR ${controller.gitState.prs.length}' : 'Git 저장소 정보 없음', InspectorTab.git, Icons.account_tree_outlined),
            _overviewCard(p, '목표 · TODO (${st?.todoDone ?? 0}/${st?.todoTotal ?? 0})', st?.activeTodoPreview.isNotEmpty == true ? '▸ ${st!.activeTodoPreview}' : '활성 Todo 항목 없음', InspectorTab.todos, Icons.checklist_rounded),
            _overviewCard(p, '서브에이전트 & HC 레인 (${st?.subagents.length ?? 0})', st != null && st.subagents.isNotEmpty ? st.subagents.map((s) => '${s['name']}').join(', ') : '활성 서브에이전트 없음', InspectorTab.subagents, Icons.memory_rounded),
            const SizedBox(height: 8),
            FactoryAuditCard(
              key: ValueKey('factory-audit-${controller.activeSession?.address ?? ''}|${controller.activeSession?.cwd ?? ''}'),
              loadAudit: () => controller.fetchFactoryAudit(),
            ),
          ],
        );
      case InspectorTab.dag: return DagInspectorTab(controller: controller, onCloseDrawer: closeIfOverlay);
      case InspectorTab.browser:
        return BrowserInspectorPanel(
          controller: controller,
          browserInMainPanel: widget.browserInMainPanel,
          onDockToSide: widget.onDockBrowserToSide,
          onOpenInMain: widget.onOpenBrowserInMain == null
              ? null
              : () {
                  closeIfOverlay();
                  widget.onOpenBrowserInMain!();
                },
        );
      case InspectorTab.git:
      case InspectorTab.diff:
        return GitInspectorTab(controller: controller, onCloseDrawer: closeIfOverlay);
      case InspectorTab.config: return ConfigInspectorTab(controller: controller);
      case InspectorTab.todos:
        final todos = st?.todos ?? const [];
        return ListView(
          padding: const EdgeInsets.all(12),
          children: [
            if (todos.isEmpty) Text('등록된 update_steps 체크리스트가 없습니다.', style: TextStyle(color: p.dim)),
            for (final td in todos)
              ListTile(
                dense: true,
                leading: Icon(td['status'] == 'done' ? Icons.check_circle_rounded : (td['status'] == 'in_progress' ? Icons.play_circle_fill_rounded : Icons.radio_button_unchecked), color: td['status'] == 'done' ? p.green : (td['status'] == 'in_progress' ? p.yellow : p.dim), size: 18),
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
              ListTile(dense: true, tileColor: p.raised, title: Text('${sb['name'] ?? sb['role'] ?? 'Subagent'}', style: TextStyle(color: p.fg, fontWeight: FontWeight.w600)), subtitle: Text('${sb['model'] ?? ''} · ${sb['status'] ?? ''}', style: TextStyle(color: p.muted, fontSize: 11.5))),
          ],
        );
      case InspectorTab.artifacts:
        final arts = sortArtifactsNewestFirst(st?.artifacts ?? const []);
        void copyAddr(String path) {
          if (path.trim().isEmpty) return;
          Clipboard.setData(ClipboardData(text: path.trim()));
          ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text('아티팩트 주소 복사됨: ${path.trim()}'), duration: const Duration(seconds: 2)));
        }
        return ListView(
          key: const Key('inspector-artifact-list'),
          padding: const EdgeInsets.all(12),
          children: [
            if (arts.isEmpty)
              Padding(padding: const EdgeInsets.all(16), child: Text('저장된 아티팩트나 이미지가 없습니다.', style: TextStyle(color: p.dim, fontSize: 13))),
            for (var i = 0; i < arts.length; i++)
              _artifactRow(context, p, arts[i], i, copyAddr),
          ],
        );
    }
  }

  Widget _artifactRow(BuildContext context, HerdrPalette p, Map<String, dynamic> a, int idx, void Function(String) copyAddr) {
    final name = '${a['name'] ?? ''}', path = '${a['path'] ?? ''}', kind = '${a['kind'] ?? 'file'}';
    final mKind = mediaArtifactKind(a);
    final isRich = mKind.isNotEmpty;
    final isImg = !isRich && (kind == 'image' || RegExp(r'\.(png|jpe?g|gif|webp|bmp|svg)$', caseSensitive: false).hasMatch(path));
    final isHtml = !isImg && !isRich && (isHtmlArtifactMap(a) || isHtmlArtifactPath(path));
    final badgeTxt = isHtml ? 'HTML' : mediaArtifactBadge(mKind);
    final ts = formatArtifactTimestamp(artifactTimestampMs(a));
    final machine = (a['machine'] as String?)?.trim().isNotEmpty == true
        ? (a['machine'] as String).trim()
        : controller.activeSession?.machine;
    return Container(
      decoration: BoxDecoration(
        border: Border(bottom: BorderSide(color: p.hairline)),
      ),
      child: ListTile(
        key: ValueKey('inspector-art-$idx-$path'),
        dense: true,
        visualDensity: VisualDensity.compact,
        contentPadding: const EdgeInsets.symmetric(horizontal: 6),
        horizontalTitleGap: 8,
        minLeadingWidth: 20,
        leading: Icon(
          isRich ? mediaArtifactIcon(mKind) : (isImg ? Icons.image_outlined : (isHtml ? Icons.language_rounded : Icons.description_outlined)),
          color: isRich ? p.accent : p.muted,
          size: 17,
        ),
        title: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          mainAxisSize: MainAxisSize.min,
          children: [
            Text(name, maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(color: p.fg, fontSize: 12.5, fontWeight: FontWeight.w600)),
            if (badgeTxt.isNotEmpty || ts.isNotEmpty) ...[
              const SizedBox(height: 2),
              Wrap(
                spacing: 6,
                runSpacing: 2,
                crossAxisAlignment: WrapCrossAlignment.center,
                children: [
                  if (badgeTxt.isNotEmpty)
                    Container(
                      key: ValueKey(isHtml ? 'inspector-art-html-$idx' : 'inspector-art-media-$idx'),
                      padding: const EdgeInsets.symmetric(horizontal: 5, vertical: 1),
                      decoration: BoxDecoration(
                        color: p.tonalWash,
                        borderRadius: BorderRadius.circular(4),
                        border: Border.all(color: p.hairline),
                      ),
                      child: Text(
                        badgeTxt,
                        style: TextStyle(color: p.fg, fontSize: 9.5, fontFamily: 'monospace', fontWeight: FontWeight.w700),
                      ),
                    ),
                  if (ts.isNotEmpty)
                    Text(ts, key: ValueKey('inspector-art-ts-$idx'), style: TextStyle(color: p.dim, fontSize: 10.5, fontFamily: 'monospace')),
                ],
              ),
            ],
          ],
        ),
        subtitle: path.isNotEmpty ? Text(path, maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(color: p.dim, fontSize: 10)) : null,
        trailing: path.isNotEmpty
            ? IconButton(
                visualDensity: VisualDensity.compact,
                constraints: const BoxConstraints(minWidth: 28, minHeight: 28),
                padding: EdgeInsets.zero,
                icon: Icon(Icons.content_copy_rounded, size: 15, color: p.muted),
                tooltip: '주소 복사',
                onPressed: () => copyAddr(path),
              )
            : null,
        onTap: () {
          if (path.isEmpty) return;
          if (isImg) {
            showImagePreviewDialog(context, controller, path: path, title: name, machine: machine);
          } else {
            showArtifactPreviewSheet(context, controller, p, name, path, machine);
          }
        },
      ),
    );
  }

  Widget _quotaOverviewCard(HerdrPalette p, NativeInspectorState? st, List<QuotaBadge> quotas) {
    final collapsed = _collapsed.contains('config');
    final modelName = st?.cleanModel ?? '';
    final mode = st?.cycleMode ?? '';
    final ctxPct = st?.ctxPct;
    return Container(
      key: const Key('inspector-quota-card'),
      padding: const EdgeInsets.symmetric(vertical: 10, horizontal: 2),
      decoration: BoxDecoration(
        border: Border(bottom: BorderSide(color: p.hairline)),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          InkWell(
            key: const ValueKey('overview-sec-config'),
            onTap: () => setState(() => collapsed ? _collapsed.remove('config') : _collapsed.add('config')),
            child: Row(children: [
              Icon(collapsed ? Icons.chevron_right_rounded : Icons.keyboard_arrow_down_rounded, size: 16, color: p.dim),
              const SizedBox(width: 2),
              Icon(Icons.speed_rounded, size: 14, color: p.muted),
              const SizedBox(width: 6),
              Expanded(child: Text('모델 · 컨텍스트 · 쿼타', style: TextStyle(color: p.fg, fontSize: 12.5, fontWeight: FontWeight.w600))),
              InkWell(
                onTap: () { controller.setInspectorTab(InspectorTab.config); controller.refreshSidePanels(); },
                child: Text('설정 →', style: TextStyle(color: p.muted, fontSize: 11.5, fontWeight: FontWeight.w500)),
              ),
            ]),
          ),
          if (!collapsed) ...[
            const SizedBox(height: 8),
            if (modelName.isNotEmpty || mode.isNotEmpty)
              Wrap(
                spacing: 6,
                runSpacing: 4,
                children: [
                  if (modelName.isNotEmpty)
                    Container(
                      padding: const EdgeInsets.symmetric(horizontal: 7, vertical: 3),
                      decoration: BoxDecoration(color: p.tonalWash, borderRadius: BorderRadius.circular(6)),
                      child: Text(modelName, style: TextStyle(color: p.fg, fontSize: 11, fontWeight: FontWeight.w600)),
                    ),
                  if (mode.isNotEmpty)
                    Container(
                      padding: const EdgeInsets.symmetric(horizontal: 7, vertical: 3),
                      decoration: BoxDecoration(color: p.quietWash, borderRadius: BorderRadius.circular(6)),
                      child: Text(mode, style: TextStyle(color: p.muted, fontSize: 11, fontWeight: FontWeight.w500)),
                    ),
                ],
              ),
            if (ctxPct != null) ...[
              const SizedBox(height: 8),
              _meterRow(p, 'Context', '${ctxPct.round()}%', ctxPct / 100.0, p.ctxColor(ctxPct)),
            ],
            if (quotas.isNotEmpty) ...[
              const SizedBox(height: 8),
              for (final q in quotas)
                Padding(
                  padding: const EdgeInsets.only(bottom: 6),
                  child: _meterRow(p, q.label, '${q.pct}%', q.pct / 100.0, p.quotaColor(q.pct), trailing: q.reset),
                ),
            ] else if (modelName.isEmpty && ctxPct == null) ...[
              Text('설정 탭에서 모델/모드 변경 및 쿼타 확인', style: TextStyle(color: p.muted, fontSize: 12)),
            ],
          ],
        ],
      ),
    );
  }

  Widget _meterRow(HerdrPalette p, String label, String value, double ratio, Color color, {String trailing = ''}) {
    final clamped = ratio.clamp(0.0, 1.0);
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Row(
          children: [
            Flexible(child: Text(label, maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(color: p.muted, fontSize: 11, fontWeight: FontWeight.w600))),
            const SizedBox(width: 6),
            Text(value, style: TextStyle(color: color, fontSize: 11.5, fontWeight: FontWeight.w800)),
            const Spacer(),
            if (trailing.isNotEmpty) Flexible(child: Text(trailing, maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(color: p.dim, fontSize: 10.5))),
          ],
        ),
        const SizedBox(height: 3),
        ClipRRect(
          borderRadius: BorderRadius.circular(3),
          child: LinearProgressIndicator(
            value: clamped,
            minHeight: 5,
            backgroundColor: p.border.withValues(alpha: 0.65),
            valueColor: AlwaysStoppedAnimation<Color>(color),
          ),
        ),
      ],
    );
  }

  Widget _remoteViewQuickCard(BuildContext context, HerdrPalette p, VoidCallback closeIfOverlay) {
    final connected = controller.machines
        .where((m) => m.name == null || m.status.toLowerCase() != 'unavailable')
        .take(6)
        .toList(growable: false);
    if (connected.isEmpty) return const SizedBox.shrink();
    return Container(
      key: const Key('inspector-remote-view-quick'),
      padding: const EdgeInsets.symmetric(vertical: 10, horizontal: 2),
      decoration: BoxDecoration(
        border: Border(bottom: BorderSide(color: p.hairline)),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              Icon(Icons.desktop_windows_outlined, size: 14, color: p.accent),
              const SizedBox(width: 6),
              Expanded(
                child: Text(
                  '원격 화면 · 메인 패널 보기 (${connected.length})',
                  style: TextStyle(color: p.fg, fontSize: 12.5, fontWeight: FontWeight.w600),
                ),
              ),
            ],
          ),
          const SizedBox(height: 8),
          Wrap(
            spacing: 6,
            runSpacing: 6,
            children: [
              for (final m in connected)
                InkWell(
                  key: ValueKey('inspector-rv-${m.name ?? 'local'}'),
                  borderRadius: BorderRadius.circular(6),
                  onTap: () {
                    final targetMachine = m.name;
                    final label = m.label.trim().isNotEmpty ? m.label.trim() : (m.name ?? 'This machine');
                    closeIfOverlay();
                    if (widget.onOpenRemoteViewInMain != null) {
                      widget.onOpenRemoteViewInMain!(targetMachine, label);
                    } else {
                      openRemoteViewPage(context, controller, machine: targetMachine, label: label);
                    }
                  },
                  child: Container(
                    padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 5),
                    decoration: BoxDecoration(
                      color: p.surface,
                      borderRadius: BorderRadius.circular(6),
                      border: Border.all(color: p.hairline),
                    ),
                    child: Row(
                      mainAxisSize: MainAxisSize.min,
                      children: [
                        Icon(Icons.visibility_outlined, size: 12, color: p.accent),
                        const SizedBox(width: 4),
                        Flexible(
                          child: Text(
                            m.label.trim().isNotEmpty ? m.label.trim() : (m.name ?? 'This machine'),
                            maxLines: 1,
                            overflow: TextOverflow.ellipsis,
                            style: TextStyle(color: p.fg, fontSize: 11, fontWeight: FontWeight.w600),
                          ),
                        ),
                      ],
                    ),
                  ),
                ),
            ],
          ),
        ],
      ),
    );
  }

  Widget _capabilitiesMemoryCard(HerdrPalette p, NativeInspectorState st) {
    const roleLabels = {
      'skill_catalog': 'Skills',
      'knowledge_base': 'AutoRAG KB',
      'external_memory': 'Ext Memory',
      'design_audit': 'Design Audit',
      'secrets_vault': 'Vault',
      'image_gen': 'Image Gen',
    };
    final cm = st.capabilitiesMemory;
    final byRole = asMapVal(asMapVal(cm['capabilities'])['byRole']);
    final mf = asMapVal(cm['memfs']);
    final modeBadge = st.activeModeBadge;
    final trustBadge = st.trustAlertBadge;
    final chips = <Widget>[];
    if (modeBadge.isNotEmpty) {
      chips.add(Container(
        padding: const EdgeInsets.symmetric(horizontal: 7, vertical: 3),
        decoration: BoxDecoration(color: p.yellow.withValues(alpha: 0.16), borderRadius: BorderRadius.circular(6), border: Border.all(color: p.yellow.withValues(alpha: 0.45))),
        child: Text('⚡ $modeBadge', style: TextStyle(color: p.yellow, fontSize: 10.5, fontWeight: FontWeight.w700)),
      ));
    }
    if (trustBadge.isNotEmpty) {
      chips.add(Container(
        key: const Key('overview-trust-alert-badge'),
        padding: const EdgeInsets.symmetric(horizontal: 7, vertical: 3),
        decoration: BoxDecoration(color: p.red.withValues(alpha: 0.16), borderRadius: BorderRadius.circular(6), border: Border.all(color: p.red.withValues(alpha: 0.45))),
        child: Text(trustBadge, style: TextStyle(color: p.red, fontSize: 10.5, fontWeight: FontWeight.w700)),
      ));
    }
    if (st.failedTurnBadge.isNotEmpty) {
      chips.add(Container(
        key: const Key('overview-failed-turn-pill'),
        padding: const EdgeInsets.symmetric(horizontal: 7, vertical: 3),
        decoration: BoxDecoration(color: p.red.withValues(alpha: 0.16), borderRadius: BorderRadius.circular(6), border: Border.all(color: p.red.withValues(alpha: 0.45))),
        child: Text(st.failedTurnBadge, style: TextStyle(color: p.red, fontSize: 10.5, fontWeight: FontWeight.w700)),
      ));
    }
    if (st.pendingApprovalCount > 0) {
      chips.add(Container(
        key: const Key('overview-hotl-pending-pill'),
        padding: const EdgeInsets.symmetric(horizontal: 7, vertical: 3),
        decoration: BoxDecoration(color: p.yellow.withValues(alpha: 0.16), borderRadius: BorderRadius.circular(6), border: Border.all(color: p.yellow.withValues(alpha: 0.45))),
        child: Text('HotL ${st.pendingApprovalCount}', style: TextStyle(color: p.yellow, fontSize: 10.5, fontWeight: FontWeight.w700)),
      ));
    }
    if (st.memoryOversizedCount > 0) {
      chips.add(Container(
        key: const Key('overview-mem-oversized-pill'),
        padding: const EdgeInsets.symmetric(horizontal: 7, vertical: 3),
        decoration: BoxDecoration(color: p.yellow.withValues(alpha: 0.16), borderRadius: BorderRadius.circular(6), border: Border.all(color: p.yellow.withValues(alpha: 0.45))),
        child: Text('debloat ${st.memoryOversizedCount}', style: TextStyle(color: p.yellow, fontSize: 10.5, fontWeight: FontWeight.w700)),
      ));
    }
    if (st.monitorBadge.isNotEmpty) {
      chips.add(Container(
        key: const Key('overview-monitor-pill'),
        padding: const EdgeInsets.symmetric(horizontal: 7, vertical: 3),
        decoration: BoxDecoration(color: p.tonalWash, borderRadius: BorderRadius.circular(6), border: Border.all(color: p.hairline)),
        child: Text(st.monitorBadge, style: TextStyle(color: p.fg, fontSize: 10.5, fontWeight: FontWeight.w600)),
      ));
    }
    for (final e in byRole.entries.take(6)) {
      final info = asMapVal(e.value);
      final conn = info['connected'] == true;
      final calls = asIntVal(info['calls']);
      final rec = asIntVal(info['recallCount']);
      final ret = asIntVal(info['retainCount']);
      if (!conn && calls == 0 && rec == 0 && ret == 0) continue;
      final lbl = roleLabels[e.key] ?? e.key;
      final cnt = e.key == 'external_memory' ? (rec + ret > 0 ? ' R$rec/W$ret' : '') : (calls > 0 ? ' $calls' : '');
      final col = conn ? (info['lastOk'] == false ? p.red : p.green) : p.dim;
      chips.add(Container(
        padding: const EdgeInsets.symmetric(horizontal: 7, vertical: 3),
        decoration: BoxDecoration(color: col.withValues(alpha: 0.12), borderRadius: BorderRadius.circular(6), border: Border.all(color: col.withValues(alpha: 0.35))),
        child: Text('● $lbl$cnt', style: TextStyle(color: p.fg, fontSize: 10.5, fontWeight: FontWeight.w600)),
      ));
    }
    final tokEst = asIntVal(mf['systemTokensEst']);
    final tokCap = asIntVal(mf['systemTokenCap'], 4000).clamp(1, 100000);
    final kibitz = asIntVal(mf['kibitzCount']);
    final headSha = '${mf['headSha'] ?? ''}'.trim();
    final reflectionDue = mf['reflectionDue'] == true;
    final dreamOverdue = mf['dreamOverdue'] == true;
    final kibitzPaths = st.kibitzPaths;
    final loadedSkills = st.loadedSkills;
    final hasMem = mf['enabled'] == true || headSha.isNotEmpty || tokEst > 0 || kibitz > 0 || reflectionDue || dreamOverdue || kibitzPaths.isNotEmpty;
    if (chips.isEmpty && !hasMem && loadedSkills.isEmpty) return const SizedBox.shrink();
    return Container(
      key: const Key('overview-capabilities-memory-card'),
      margin: const EdgeInsets.only(bottom: 10),
      padding: const EdgeInsets.all(12),
      decoration: BoxDecoration(color: p.surface, borderRadius: BorderRadius.circular(12), border: Border.all(color: p.hairline)),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(children: [
            Icon(Icons.hub_outlined, size: 15, color: p.accent),
            const SizedBox(width: 6),
            Expanded(
              child: Text(
                '런타임 CAPABILITY · 메모리',
                maxLines: 1,
                overflow: TextOverflow.ellipsis,
                style: TextStyle(color: p.muted, fontSize: 11, fontWeight: FontWeight.w700),
              ),
            ),
          ]),
          if (chips.isNotEmpty) ...[
            const SizedBox(height: 8),
            Wrap(spacing: 6, runSpacing: 6, children: chips),
          ],
          if (hasMem) ...[
            const SizedBox(height: 8),
            Row(children: [
              Flexible(
                child: Text(
                  'memfs${headSha.isNotEmpty ? ' ${headSha.substring(0, headSha.length > 7 ? 7 : headSha.length)}' : ''}',
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: TextStyle(color: p.muted, fontSize: 11, fontWeight: FontWeight.w600),
                ),
              ),
              if (tokEst > 0) ...[
                const SizedBox(width: 8),
                Expanded(child: ClipRRect(
                  borderRadius: BorderRadius.circular(3),
                  child: LinearProgressIndicator(value: (tokEst / tokCap).clamp(0.0, 1.0), minHeight: 4, backgroundColor: p.hairline, color: (tokEst / tokCap) >= 0.85 ? p.red : p.accent),
                )),
                const SizedBox(width: 6),
                Text('$tokEst/${tokCap}t', style: TextStyle(color: p.dim, fontSize: 10)),
              ],
              if (kibitz > 0) ...[
                const SizedBox(width: 6),
                Text('kibitz $kibitz', style: TextStyle(color: p.accent, fontSize: 10.5, fontWeight: FontWeight.w700)),
              ],
            ]),
            if (reflectionDue || dreamOverdue) ...[
              const SizedBox(height: 6),
              Wrap(spacing: 6, runSpacing: 6, children: [
                if (reflectionDue)
                  Container(
                    key: const Key('overview-reflect-due-pill'),
                    padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 2),
                    decoration: BoxDecoration(color: p.yellow.withValues(alpha: 0.14), borderRadius: BorderRadius.circular(5), border: Border.all(color: p.yellow.withValues(alpha: 0.4))),
                    child: Text('reflect!', style: TextStyle(color: p.yellow, fontSize: 10, fontWeight: FontWeight.w700)),
                  ),
                if (dreamOverdue)
                  Container(
                    key: const Key('overview-dream-due-pill'),
                    padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 2),
                    decoration: BoxDecoration(color: p.red.withValues(alpha: 0.14), borderRadius: BorderRadius.circular(5), border: Border.all(color: p.red.withValues(alpha: 0.4))),
                    child: Text('dream!', style: TextStyle(color: p.red, fontSize: 10, fontWeight: FontWeight.w700)),
                  ),
              ]),
            ],
            if (kibitzPaths.isNotEmpty) ...[
              const SizedBox(height: 6),
              Wrap(spacing: 5, runSpacing: 5, children: [
                for (var i = 0; i < kibitzPaths.length; i++)
                  Container(
                    key: ValueKey('overview-kibitz-path-$i'),
                    constraints: const BoxConstraints(maxWidth: 190),
                    padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 2),
                    decoration: BoxDecoration(color: p.quietWash, borderRadius: BorderRadius.circular(5), border: Border.all(color: p.hairline)),
                    child: Text(kibitzPaths[i], maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(color: p.muted, fontSize: 9.5, fontFamily: 'monospace')),
                  ),
              ]),
            ],
          ],
          if (loadedSkills.isNotEmpty) ...[
            const SizedBox(height: 6),
            Wrap(spacing: 5, runSpacing: 5, children: [
              for (var i = 0; i < loadedSkills.length; i++)
                Container(
                  key: ValueKey('overview-loaded-skill-$i'),
                  padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 2),
                  decoration: BoxDecoration(color: p.tonalWash, borderRadius: BorderRadius.circular(5), border: Border.all(color: p.hairline)),
                  child: Text(loadedSkills[i], maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(color: p.fg, fontSize: 9.5, fontWeight: FontWeight.w600)),
                ),
            ]),
          ],
        ],
      ),
    );
  }

  Widget _overviewCard(HerdrPalette p, String title, String summary, InspectorTab target, [IconData? icon]) {
    final key = target.name;
    final collapsed = _collapsed.contains(key);
    return Container(
      padding: const EdgeInsets.symmetric(vertical: 10, horizontal: 2),
      decoration: BoxDecoration(
        border: Border(bottom: BorderSide(color: p.hairline)),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          InkWell(
            key: ValueKey('overview-sec-$key'),
            onTap: () => setState(() => collapsed ? _collapsed.remove(key) : _collapsed.add(key)),
            child: Row(children: [
              Icon(collapsed ? Icons.chevron_right_rounded : Icons.keyboard_arrow_down_rounded, size: 16, color: p.dim),
              const SizedBox(width: 2),
              if (icon != null) ...[Icon(icon, size: 14, color: p.muted), const SizedBox(width: 6)],
              Expanded(child: Text(title, style: TextStyle(color: p.fg, fontSize: 12.5, fontWeight: FontWeight.w600))),
              InkWell(onTap: () { controller.setInspectorTab(target); controller.refreshSidePanels(); }, child: Text('열기 →', style: TextStyle(color: p.muted, fontSize: 11.5, fontWeight: FontWeight.w500))),
            ]),
          ),
          if (!collapsed) ...[
            const SizedBox(height: 5),
            Text(summary, style: TextStyle(color: p.dim, fontSize: 12)),
          ],
        ],
      ),
    );
  }
}
