import { div } from 'gpui-kit';
import { h_flex, v_flex } from 'gpui-base';
import { filterDagBoardTail, filterDagLibrary } from '../lib/dag-layout.js';
import { alpha } from '../lib/format.js';
import { renderNoodlePipelineView } from './noodle-pipeline-view.js';
import { personaAvatar } from './persona-avatar.js';
import { badge, miniBtn, quoteToChat, uiIcon } from './primitives.js';

const sectionBar = (id, iconName, title, countText, open, t, onToggle, extra = null) =>
  h_flex().id(id).w_full().min_w(0).px(8).py(5).gap(5).items_center().cursor_pointer().rounded(6)
    .bg(alpha(t.surface, 0.7)).border(1).border_color(alpha(t.border, 0.75))
    .hover((s) => s.bg(t.hover))
    .on_click(onToggle)
    .child(uiIcon(open ? 'chevron-down' : 'chevron-right', 11, t.dim))
    .child(uiIcon(iconName, 11, t.accent))
    .child(div().text_size(10.5).font_semibold().text_color(t.foreground).child(title))
    .when(Boolean(countText), (e) => e.child(badge(countText, t, false)))
    .child(div().flex_1())
    .when(Boolean(extra), (e) => e.child(extra));

export const renderUnifiedLiveBoardAndThreads = ({ view, insp, curRun, t, sem, query = '', onOpenWorker = null }) => {
  const sw = insp?.swarm || null;
  const threads = Array.isArray(sw?.threads) ? sw.threads : [];
  const rawBoard = Array.isArray(sw?.recentBoard) && sw.recentBoard.length > 0
    ? sw.recentBoard
    : (Array.isArray(curRun?.boardTail) ? curRun.boardTail : []);
  const q = String(query || '').trim().toLowerCase();
  const board = q ? filterDagBoardTail(rawBoard, q) : rawBoard;
  const totalBoard = sw?.boardTotal || board.length;
  if (!threads.length && !board.length) return null;

  const open = view.factoryBoardOpen !== false;
  const showAll = Boolean(view.factoryBoardAll || q);
  const visibleBoard = [...board].reverse().slice(0, showAll ? 30 : 5);
  const expandedSet = view.swarmExpandedBoard || (view.swarmExpandedBoard = new Set());
  const memberByName = new Map((sw?.allMembers || sw?.members || []).map((m) => [String(m.name || '').toLowerCase(), m]));

  return v_flex().id('fac-board-sec').w_full().min_w(0).gap(5)
    .child(sectionBar(
      'fac-board-hdr', 'message', '라이브 보드 · 스레드',
      [totalBoard > 0 ? `보드 ${totalBoard}` : '', threads.length > 0 ? `스레드 ${threads.length}` : ''].filter(Boolean).join(' · '),
      open, t,
      (_ev, ncx) => { view.factoryBoardOpen = !open; ncx.notify(); },
      board.length > 5 && open
        ? miniBtn('fac-board-more', showAll ? '접기' : `전체 ${board.length}`, false, t, (ev, ncx) => { ev.stop_propagation?.(); view.factoryBoardAll = !showAll; ncx.notify(); })
        : null,
    ))
    .when(open && threads.length > 0, (e) => e.child(
      h_flex().w_full().min_w(0).gap(4).items_center().flex_wrap()
        .children(threads.slice(0, 8).map((th, idx) =>
          h_flex().id(`fac-th-${idx}`).px(7).py(3).gap(4).items_center().rounded(6)
            .bg(t.surface).border(1).border_color(alpha(t.border, 0.8))
            .tooltip(th.goal || th.title)
            .child(uiIcon('git-branch', 10, t.accent))
            .child(div().max_w(160).truncate().text_size(9.5).font_semibold().text_color(t.foreground).child(th.title || th.id))
            .when((th.tasks?.length || 0) > 0, (x) => x.child(div().text_size(8.5).text_color(sem.subtleText).child(`${th.tasks.length}`)))
        ))
    ))
    .when(open && visibleBoard.length > 0, (e) => e.child(
      v_flex().w_full().min_w(0).gap(4)
        .children(visibleBoard.map((b, idx) => {
          const sender = String(b?.agent || b?.sender || b?.channel || 'worker');
          const seq = b?.seq ?? idx;
          const isExp = expandedSet.has(seq);
          const mem = memberByName.get(sender.toLowerCase()) || null;
          const bodyTxt = isExp ? String(b?.text || b?.preview || '') : String(b?.preview || b?.text || '');
          const ts = String(b?.time || b?.ts || '');
          const hhmm = ts.includes('T') ? ts.slice(11, 16) : ts.slice(0, 8);
          return v_flex().id(`fac-b-${seq}-${idx}`).w_full().min_w(0).px(8).py(5).gap(3).rounded(6).cursor_pointer()
            .bg(t.surface).border(1).border_color(alpha(t.border, 0.75)).hover((s) => s.border_color(t.accent))
            .on_click((_ev, ncx) => { if (isExp) expandedSet.delete(seq); else expandedSet.add(seq); ncx.notify(); })
            .child(h_flex().w_full().min_w(0).gap(5).items_center()
              .child(personaAvatar({ address: mem?.conversationId || sender, name: sender, role: mem?.role || 'worker' }, mem?.phase === 'working' ? 'working' : 'idle', t, { size: 18, showTool: false, bgCutout: t.surface }))
              .child(div().text_size(9.5).font_semibold().text_color(t.foreground).truncate().child(sender))
              .when(Boolean(b?.seq != null), (x) => x.child(div().text_size(8.5).text_color(sem.subtleText).child(`#${b.seq}`)))
              .child(div().flex_1())
              .when(Boolean(mem?.conversationId && onOpenWorker), (x) => x.child(
                miniBtn(`fac-b-open-${seq}`, '기록', false, t, (ev, ncx) => { ev.stop_propagation?.(); onOpenWorker(mem, ncx); })
              ))
              .when(Boolean(hhmm), (x) => x.child(div().text_size(8.5).text_color(sem.subtleText).child(hhmm))))
            .child(div().w_full().min_w(0).text_size(10).text_color(t.muted).child(bodyTxt));
        }))
    ));
};

export const renderUnifiedPipelineSection = ({ view, insp, noodleModel, baseRuns, t, query = '', cx = null, onOpenWorker = null, onJumpGraph = null }) => {
  const realOrders = (noodleModel?.orders || []).filter((o) => o?.sourceKind === 'noodle' || o?.sourceKind === 'factory' || o?.sourceKind === 'ulw');
  const reviews = noodleModel?.reviews || [];
  if (!realOrders.length && !reviews.length) return null;
  const open = view.factoryPipeOpen !== false;
  return v_flex().id('fac-pipe-sec').w_full().min_w(0).gap(5)
    .child(sectionBar(
      'fac-pipe-hdr', 'list-checks', '파이프라인 · 워크플로 오더',
      `${realOrders.length}${reviews.length ? ` · 리뷰 ${reviews.length}` : ''}`,
      open, t,
      (_ev, ncx) => { view.factoryPipeOpen = !open; ncx.notify(); },
    ))
    .when(open, (e) => e.child(
      renderNoodlePipelineView({ view, insp, t, query, dagRuns: baseRuns, cx, onOpenWorker, onJumpGraph })
    ));
};

export const renderUnifiedLibrarySection = ({ view, insp, library = [], t, query = '' }) => {
  const filtered = filterDagLibrary(library, query);
  if (!filtered.length) return null;
  const open = Boolean(query || view.factoryLibOpen);
  return v_flex().id('fac-lib-sec').w_full().min_w(0).gap(5)
    .child(sectionBar(
      'fac-lib-hdr', 'file-text', 'DAG 라이브러리', `${filtered.length}`, open, t,
      (_ev, ncx) => { view.factoryLibOpen = !open; ncx.notify(); },
    ))
    .when(open, (e) => e.child(
      v_flex().w_full().min_w(0).gap(4)
        .children(filtered.map((item, idx) =>
          v_flex().id(`dag-lib-${idx}`).w_full().p(8).gap(4).rounded(7).bg(t.surface).border(1).border_color(t.border)
            .child(h_flex().gap(6).items_center()
              .child(div().flex_1().min_w(0).truncate().text_size(10.5).font_semibold().text_color(t.foreground).child(item.name))
              .when(item.nodeCount > 0, (x) => x.child(badge(`${item.nodeCount} nodes`, t, false)))
              .child(miniBtn(`dag-lib-run-${idx}`, h_flex().gap(3).items_center().child(uiIcon('corner-up-right', 10, t.accent)).child('실행 인용'), true, t, (_ev, ncx) => {
                quoteToChat(insp, item.scriptPath ? `run_workflow로 ${item.name} (${item.scriptPath}) 실행해줘` : `gild dag로 ${item.name} 워크플로 실행해줘`);
                ncx.notify();
              })))
            .when(Boolean(item.description), (x) => x.child(div().text_size(9.5).text_color(t.muted).child(item.description)))
        ))
    ));
};
