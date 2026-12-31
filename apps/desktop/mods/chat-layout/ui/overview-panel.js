import { div } from 'gpui-kit';
import { h_flex, v_flex } from 'gpui-base';
import { notify, run, setShared } from 'herdr';
import { buildOverviewSummary, isSectionCollapsed, toggleSectionCollapsed } from '../lib/overview-state.js';
import { ARTIFACT_KEY, SIDEBAR_PANEL_KEY } from '../lib/channels.js';
import { alpha, baseName, semanticTokens, todoGlyph } from '../lib/format.js';
import { isImgArt } from '../lib/media.js';
import { copyArtifactAddress } from '../lib/message-copy.js';
import { probeWorkspaceDags } from '../providers/tui-probes.js';
import { ensureAgentConfigLoaded } from './config-panel.js';
import { ensureWorkspaceDagsLoaded, renderOverviewDagCard } from './dag-panel.js';
import { renderOverviewFactoryCard } from './factory-audit-panel.js';
import { ensureWorkspaceGitLoaded, renderOverviewGitCard } from './git-panel.js';
import { personaAvatar } from './persona-avatar.js';
import { badge, dot, miniBtn, uiIcon } from './primitives.js';
import { ensureWorkerLoaded } from './swarm-worker-view.js';

const jumpBtn = (id, label, tab, t) =>
  h_flex().id(id).h(22).px(6).gap(3).rounded(5).flex_shrink(0).items_center().cursor_pointer()
    .text_size(10).font_medium().text_color(t.muted)
    .hover((s) => s.bg(t.hover).text_color(t.foreground))
    .on_click((_ev, nextCx) => { nextCx.stop_propagation?.(); setShared(SIDEBAR_PANEL_KEY, tab); nextCx.notify(); })
    .child(label).child(uiIcon('chevron-right', 10, t.dim));

const secHeader = (view, secKey, collapsed, id, title, countLabel, jumpTab, jumpLabel, t, iconName = '') =>
  h_flex().id(`ov-sec-${secKey}`).w_full().min_w(0).pb(4).gap(5).items_center().cursor_pointer()
    .on_click((_ev, nextCx) => { toggleSectionCollapsed(view, secKey); nextCx.notify(); })
    .child(uiIcon(collapsed ? 'chevron-right' : 'chevron-down', 11, t.dim))
    .when(Boolean(iconName), (e) => e.child(uiIcon(iconName, 11.5, t.muted)))
    .child(div().text_size(10.5).font_semibold().text_color(t.muted).child(title))
    .when(Boolean(countLabel), (e) => e.child(div().text_size(10).font_medium().text_color(t.dim).child(countLabel)))
    .child(div().flex_1())
    .when(Boolean(jumpTab), (e) => e.child(jumpBtn(id, jumpLabel || '전체', jumpTab, t)));

const slimEmptyRow = (id, title, hint, jumpTab, jumpLabel, iconName, t, sem) =>
  h_flex().w_full().min_w(0).px(12).py(8).gap(6).items_center().border_b(1).border_color(alpha(t.border, 0.45))
    .when(Boolean(iconName), (e) => e.child(uiIcon(iconName, 11.5, sem.subtleText)))
    .child(div().text_size(10.5).font_semibold().text_color(t.muted).child(title))
    .child(div().flex_1().min_w(0).truncate().text_size(10).text_color(sem.subtleText).child(hint))
    .when(Boolean(jumpTab), (e) => e.child(jumpBtn(id, jumpLabel, jumpTab, t)));

export const renderOverviewPanel = (view, insp, artItems, artFilter, t, query = '', cx = null) => {
  const sem = semanticTokens(t);
  const provider = String(insp?.provider || 'generic');
  const cfgKey = `${insp?.machine || 'local'}|${provider}|${insp?.address || ''}`;
  if (cx && provider !== 'generic' && (!view.configState || view.configState.key !== cfgKey)) {
    ensureAgentConfigLoaded(view, insp, cx, false);
  }
  if (cx && (insp?.cwd || insp?.folder)) {
    ensureWorkspaceGitLoaded(view, insp, cx, false);
  }
  if (cx && (insp?.cwd || insp?.folder || insp?.convId)) {
    ensureWorkspaceDagsLoaded(view, insp, probeWorkspaceDags, cx, false);
  }
  const now = Date.now();
  const ovSig = `${insp?.address || ''}|${artItems?.length || 0}|${artFilter}|${query}|${insp?.todoDone || 0}/${insp?.todoTotal || 0}|${insp?.liveSubagents?.length || 0}|${view.gitState?.at || 0}|${view.dagState?.at || 0}|${view.configState?.at || 0}`;
  const summary = (view._ovSumMemo?.sig === ovSig && (now - view._ovSumMemo.at) < 500)
    ? view._ovSumMemo.val
    : (view._ovSumMemo = {
        sig: ovSig,
        at: now,
        val: buildOverviewSummary({
          artItems, insp, query, artFilter,
          configFields: view.configState?.data?.fields || [],
          gitData: view.gitState?.data || null,
          dagData: view.dagState?.data || null,
        }),
      }).val;
  const openWorkerInOverview = (w, nextCx) => {
    if (!w?.conversationId) return;
    view.subSelectedWorker = { ...w, _from: 'overview' };
    ensureWorkerLoaded(view, w, insp?.machine || null, nextCx, false);
    nextCx.notify();
  };

  const todosActive = Boolean(summary.todos.goal || summary.todos.plan || summary.todos.items.length > 0);
  const subsActive = summary.subagents.live.length > 0 || summary.subagents.recent.length > 0;
  const dagActive = Boolean(summary.dag.hasActivity || summary.swarm.state);
  const gitActive = Boolean(summary.git.isRepo);
  const artsActive = summary.artifacts.items.length > 0;

  const todosCollapsed = isSectionCollapsed(view, 'todos', summary.searching);
  const subsCollapsed = isSectionCollapsed(view, 'subs', summary.searching);
  const artsCollapsed = isSectionCollapsed(view, 'arts', summary.searching);

  const todosCard = summary.todos.visible
    ? (todosActive
      ? v_flex().w_full().min_w(0).overflow_hidden().px(12).py(10).gap(3).border_b(1).border_color(alpha(t.border, 0.5))
          .child(secHeader(view, 'todos', todosCollapsed, 'ov-jump-todos', '목표 · 플랜 · TODO', summary.todos.allTotal > 0 ? `${summary.todos.done}/${summary.todos.allTotal}` : '', 'todos', 'Todo', t, 'list-checks'))
          .when(!todosCollapsed && Boolean(summary.todos.goal), (x) => x.child(
            h_flex().px(8).py(5).rounded(6).bg(alpha(t.accent, 0.08)).border_l(2).border_color(t.accent).gap(6).items_center()
              .child(div().flex_shrink(0).text_size(10).font_semibold().text_color(t.accent).child(`GOAL ${summary.todos.goal.id}`))
              .child(div().flex_1().min_w(0).truncate().text_size(11).font_medium().text_color(t.foreground).child(summary.todos.goal.title))
              .child(div().text_size(10).text_color(t.muted).child(`${summary.todos.goal.done}/${summary.todos.goal.total}`))
          ))
          .when(!todosCollapsed && Boolean(summary.todos.plan), (x) => x.child(
            h_flex().px(8).py(4).rounded(6).bg(alpha(t.foreground, 0.03)).gap(6).items_center()
              .child(div().flex_shrink(0).text_size(10).font_semibold().text_color(t.dim).child('Plan'))
              .child(div().flex_1().min_w(0).truncate().text_size(10.5).text_color(t.foreground).child(summary.todos.plan.name))
              .child(div().text_size(10).text_color(t.dim).child(`${summary.todos.plan.done}/${summary.todos.plan.total}`))
          ))
          .when(!todosCollapsed, (x) => x.children(summary.todos.items.map((it) => {
            const norm = it.status === 'completed' ? 'done' : it.status;
            const g = todoGlyph(norm, t);
            return h_flex().gap(7).items_start().px(6).py(4).rounded(5)
              .bg(norm === 'in_progress' ? alpha(sem.working, 0.09) : '#00000000')
              .when(norm === 'in_progress', (e) => e.border_l(2).border_color(sem.working))
              .child(div().pt(1).flex_shrink(0).child(uiIcon(g.icon, 11, g.color)))
              .child(div().flex_1().min_w(0).text_size(11).text_color(norm === 'done' ? t.dim : t.foreground).child(it.title));
          })))
          .when(!todosCollapsed && summary.todos.total > summary.todos.items.length, (x) => x.child(
            jumpBtn('ov-more-todos', `+${summary.todos.total - summary.todos.items.length}개 더 보기`, 'todos', t).self_start()
          ))
      : slimEmptyRow('ov-jump-todos', '목표 · 플랜 · TODO', insp?.loading ? '불러오는 중…' : '항목 없음', 'todos', 'Todo', 'list-checks', t, sem))
    : null;

  const subsCard = summary.subagents.visible
    ? (subsActive
      ? v_flex().w_full().min_w(0).overflow_hidden().px(12).py(10).gap(3).border_b(1).border_color(alpha(t.border, 0.5))
          .child(secHeader(view, 'subs', subsCollapsed, 'ov-jump-subs', '서브에이전트 & HC 레인', summary.subagents.allLiveTotal > 0 ? `${summary.subagents.allLiveTotal} live` : '', 'subagents', 'Sub', t, 'cpu'))
          .when(!subsCollapsed, (x) => x
            .children(summary.subagents.live.map((sub, i) => {
              const killKey = sub.address ? `ov-sub-${sub.address}` : '';
              const killing = killKey ? view.isConfirming(killKey) : false;
              const stDot = sub.status === 'working' ? 'working' : (sub.status === 'blocked' ? 'blocked' : (sub.status === 'done' ? 'done' : 'idle'));
              return h_flex().id(`ov-sub-${i}`).px(6).py(5).gap(6).items_center().rounded(6).bg('#00000000').hover((s) => s.bg(t.hover))
                .child(personaAvatar({ address: sub.address || sub.name, name: sub.name, colorIdx: i }, stDot, t, { size: 20, showTool: false, bgCutout: t.background }))
                .child(div().flex_shrink(0).text_size(9.5).font_semibold().text_color(sub.kind === 'swarm' ? t.accent : t.dim).child(sub.kind === 'swarm' ? 'SWARM' : (sub.kind === 'hc' ? 'HC' : 'AGENT')))
                .child(div().flex_1().min_w(0).truncate().text_size(11).font_medium().text_color(t.foreground).child(sub.name))
                .when(Boolean(sub.address), (el) => el
                  .child(div().flex_shrink(0).text_size(9.5).text_color(t.dim).child(sub.address))
                  .child(h_flex().id(`ov-peek-${sub.address}`).size(20).rounded(4).cursor_pointer().items_center().justify_center()
                    .hover((s) => s.bg(t.selected)).on_click(() => run('terminal.peek', { terminal: sub.address }))
                    .child(uiIcon('corner-up-right', 11, t.muted)))
                  .child(h_flex().id(`ov-kill-${sub.address}`).h(20).px(4).rounded(4).cursor_pointer().items_center().justify_center().text_size(9.5)
                    .text_color(killing ? sem.blocked : t.muted).hover((s) => s.bg(alpha(sem.blocked, 0.2)).text_color(sem.blocked))
                    .on_click((_ev, nextCx) => { nextCx.stop_propagation(); view.requestClose(killKey, () => run('terminal.kill', { terminal: sub.address }), nextCx); })
                    .child(killing ? '종료?' : uiIcon('x', 11, t.muted))));
            }))
            .children(summary.subagents.recent.map((h, i) =>
              h_flex().id(`ov-hist-${i}`).px(6).py(4).gap(5).items_center().rounded(5).bg('#00000000')
                .when(Boolean(h.conversationId), (el) => el.cursor_pointer().hover((s) => s.bg(t.hover)).on_click((_ev, nextCx) => openWorkerInOverview(h, nextCx)))
                .child(div().flex_shrink(0).text_size(9.5).text_color(t.dim).child(h.role || 'sub'))
                .child(div().flex_1().min_w(0).truncate().text_size(10.5).text_color(t.muted).child(h.name))
                .when(Boolean(h.conversationId), (el) => el.child(
                  h_flex().gap(2).items_center().text_size(9.5).text_color(t.accent).child(uiIcon('corner-up-right', 10, t.accent)).child('기록')
                ))
            ))
            .when(summary.subagents.liveTotal > summary.subagents.live.length || summary.subagents.recentTotal > summary.subagents.recent.length, (el) => el.child(
              jumpBtn('ov-more-subs', '전체 서브에이전트 보기', 'subagents', t).self_start()
            )))
      : slimEmptyRow('ov-jump-subs', '서브에이전트 & HC 레인', '활성 없음', 'subagents', 'Sub', 'cpu', t, sem))
    : null;

  const dagCard = (summary.dag.visible || summary.swarm.visible)
    ? (dagActive
      ? renderOverviewDagCard(view, summary.dag, summary.swarm, insp, t, openWorkerInOverview, summary.searching)
      : slimEmptyRow('ov-jump-dag', 'SWARM × DAG', '활성 없음', 'dag', 'DAG', 'sparkles', t, sem))
    : null;

  const gitCard = summary.git.visible
    ? (gitActive
      ? renderOverviewGitCard(view, summary.git, t, summary.searching)
      : slimEmptyRow('ov-jump-git', 'GIT', view.gitState?.loading ? '불러오는 중…' : '저장소 아님', 'git', 'Git', 'git-branch', t, sem))
    : null;

  const artsCard = summary.artifacts.visible
    ? (artsActive
      ? v_flex().w_full().min_w(0).overflow_hidden().px(12).py(10).gap(2).border_b(1).border_color(alpha(t.border, 0.5))
          .child(secHeader(view, 'arts', artsCollapsed, 'ov-jump-arts', '아티팩트 & 이미지', `${summary.artifacts.total}`, 'artifacts', 'Art', t, 'file-text'))
          .when(!artsCollapsed, (x) => x
            .children(summary.artifacts.items.map((item, idx) => {
              const img = isImgArt(item);
              const copied = view.copiedId === `ov-art-cp-${idx}`;
              return h_flex().id(`ov-art-${idx}`).px(6).py(5).gap(6).items_center().rounded(6).cursor_pointer()
                .bg('#00000000').hover((s) => s.bg(t.hover))
                .on_click((_ev, nextCx) => {
                  view.viewerZoom = 1;
                  if (insp?.address) view.selectedBySession?.set(insp.address, item.path);
                  const cached = img ? view.imgCache?.get?.(`${insp?.machine ? 'remote' : 'local'}|${insp?.machine || ''}|${item.path}`) : null;
                  view.openArtifactViewer({
                    path: item.path, name: item.name, kind: item.kind || (img ? 'image' : ''),
                    session: insp?.address || '', machine: insp?.machine || null,
                    rel: cached?.status === 'ready' ? cached.rel : '',
                  });
                  nextCx.notify();
                })
                .child(uiIcon(img ? 'image' : 'file-text', 12, img ? t.accent : t.dim))
                .child(div().flex_1().min_w(0).truncate().text_size(11).font_medium().text_color(t.foreground).child(item.name || baseName(item.path)))
                .child(h_flex().id(`ov-art-cp-${idx}`).size(20).rounded(4).items_center().justify_center()
                  .hover((s) => s.bg(t.selected))
                  .on_click((_ev, nextCx) => { nextCx.stop_propagation(); copyArtifactAddress(view, `ov-art-cp-${idx}`, item.path, nextCx, notify); })
                  .child(uiIcon(copied ? 'check' : 'copy', 11, copied ? sem.done : t.dim)))
                .child(h_flex().id(`ov-art-pop-${idx}`).size(20).rounded(4).items_center().justify_center()
                  .hover((s) => s.bg(t.selected))
                  .on_click((_ev, nextCx) => {
                    nextCx.stop_propagation();
                    const cached = img ? view.imgCache?.get?.(`${insp?.machine ? 'remote' : 'local'}|${insp?.machine || ''}|${item.path}`) : null;
                    view.openArtifactViewer({
                      path: item.path, name: item.name, kind: item.kind || (img ? 'image' : ''),
                      session: insp?.address || '', machine: insp?.machine || null,
                      rel: cached?.status === 'ready' ? cached.rel : '',
                    });
                    nextCx.notify();
                  }).child(uiIcon('maximize', 11, t.dim)));
            }))
            .when(summary.artifacts.total > summary.artifacts.items.length, (el) => el.child(
              jumpBtn('ov-more-arts', `전체 아티팩트 ${summary.artifacts.total}개 보기`, 'artifacts', t).self_start()
            )))
      : slimEmptyRow('ov-jump-arts', '아티팩트 & 이미지', '항목 없음', 'artifacts', 'Art', 'file-text', t, sem))
    : null;

  const factoryCard = (insp?.cwd || insp?.folder) ? renderOverviewFactoryCard(view, insp, t, cx, summary.searching) : null;
  const sections = [
    { active: subsActive, el: subsCard },
    { active: dagActive, el: dagCard },
    { active: todosActive, el: todosCard },
    { active: Boolean(view.factoryAuditState?.data?.factory?.present), el: factoryCard },
    { active: gitActive, el: gitCard },
    { active: artsActive, el: artsCard },
  ].filter((s) => Boolean(s.el));
  const ordered = [...sections.filter((s) => s.active), ...sections.filter((s) => !s.active)].map((s) => s.el);

  const rawCtx = insp?.ctxPct != null && Number.isFinite(Number(insp.ctxPct)) ? Math.max(0, Math.min(100, Math.round(Number(insp.ctxPct)))) : null;
  const ctxPct = rawCtx != null && rawCtx > 0 ? rawCtx : null;
  const ctxTone = ctxPct != null ? (ctxPct >= 85 ? sem.blocked : (ctxPct >= 65 ? sem.working : sem.done)) : t.dim;
  const statusStrip = (insp?.model || ctxPct != null || summary.git?.branch)
    ? h_flex().id('ov-telemetry-strip').w_full().min_w(0).px(12).py(8).gap(6).items_center().bg(t.chrome).border_b(1).border_color(alpha(t.border, 0.55))
        .when(Boolean(insp?.model), (e) => e.child(div().min_w(0).truncate().text_size(10.5).font_semibold().text_color(t.foreground).child(String(insp.model).replace(/^Gemini\s+/i, ''))))
        .when(Boolean(summary.git?.branch), (e) => e.child(div().flex_shrink(0).px(6).py(1).rounded(99).bg(alpha(t.accent, 0.12)).text_size(9.5).font_semibold().text_color(t.accent).child(summary.git.branch)))
        .child(div().flex_1())
        .when(ctxPct != null, (e) => e.child(
          h_flex().flex_shrink(0).gap(5).items_center()
            .child(div().w(40).h(4).rounded(99).overflow_hidden().bg(alpha(t.foreground, 0.08)).child(div().w(Math.max(2, Math.round((ctxPct / 100) * 40))).h(4).rounded(99).bg(ctxTone)))
            .child(div().text_size(9.5).font_semibold().text_color(ctxTone).child(`${ctxPct}%`))
        ))
    : null;
  return v_flex().w_full().min_w(0).pb(4)
    .when(Boolean(statusStrip), (e) => e.child(statusStrip))
    .when(!summary.hasAnyMatch, (e) => e.child(
      div().m(10).p(10).rounded(7).bg(t.surface).text_size(11).text_color(sem.subtleText)
        .child('검색 결과가 없습니다. (Diff는 Git 탭, 모델·권한은 설정 탭에서 확인하세요)')
    ))
    .children(ordered);
};
