import { div } from 'gpui-kit';
import { h_flex, v_flex } from 'gpui-base';
import { filterDagBoardTail, filterDagLibrary } from '../lib/dag-layout.js';
import { alpha } from '../lib/format.js';
import { renderNoodlePipelineView } from './noodle-pipeline-view.js';
import { personaAvatar } from './persona-avatar.js';
import { badge, miniBtn, quoteToChat, uiIcon } from './primitives.js';

export const renderUnifiedLiveBoardAndThreads = ({ view, insp, curRun, t, sem, query = '', onOpenWorker = null }) => {
  const sw = insp?.swarm || null;
  const threads = Array.isArray(sw?.threads) ? sw.threads : [];
  const rawBoard = Array.isArray(sw?.recentBoard) && sw.recentBoard.length > 0
    ? sw.recentBoard
    : (Array.isArray(curRun?.boardTail) ? curRun.boardTail : []);
  const q = String(query || '').trim().toLowerCase();
  const board = q ? filterDagBoardTail(rawBoard, q) : rawBoard;
  if (!threads.length && !board.length) return null;

  const showAll = Boolean(view.factoryBoardAll || q);
  const visibleBoard = [...board].reverse().slice(0, showAll ? 30 : 8);
  const expandedSet = view.swarmExpandedBoard || (view.swarmExpandedBoard = new Set());
  const memberByName = new Map((sw?.allMembers || sw?.members || []).map((m) => [String(m.name || '').toLowerCase(), m]));

  return v_flex().id('fac-board-sec').w_full().min_w(0).gap(4)
    .when(threads.length > 0, (e) => e.child(
      h_flex().w_full().min_w(0).gap(4).pb(4).items_center().flex_wrap().border_b(1).border_color(alpha(t.border, 0.45))
        .children(threads.slice(0, 8).map((th, idx) =>
          h_flex().id(`fac-th-${idx}`).px(6).py(2).gap(4).items_center().rounded(5)
            .bg(alpha(t.surface, 0.7)).border(1).border_color(alpha(t.border, 0.6))
            .tooltip(th.goal || th.title)
            .child(uiIcon('git-branch', 9.5, t.accent))
            .child(div().max_w(150).truncate().text_size(9.5).font_medium().text_color(t.foreground).child(th.title || th.id))
            .when((th.tasks?.length || 0) > 0, (x) => x.child(div().text_size(8.5).text_color(sem.subtleText).child(`${th.tasks.length}`)))
        ))
    ))
    .when(visibleBoard.length > 0, (e) => e.child(
      v_flex().w_full().min_w(0)
        .children(visibleBoard.map((b, idx) => {
          const sender = String(b?.agent || b?.sender || b?.channel || 'worker');
          const seq = b?.seq ?? idx;
          const isExp = expandedSet.has(seq);
          const mem = memberByName.get(sender.toLowerCase()) || null;
          const bodyTxt = isExp ? String(b?.text || b?.preview || '') : String(b?.preview || b?.text || '');
          const ts = String(b?.time || b?.ts || '');
          const hhmm = ts.includes('T') ? ts.slice(11, 16) : ts.slice(0, 8);
          return v_flex().id(`fac-b-${seq}-${idx}`).w_full().min_w(0).px(4).py(6).gap(3).cursor_pointer()
            .border_b(1).border_color(alpha(t.border, 0.45)).hover((s) => s.bg(alpha(t.foreground, 0.04)))
            .on_click((_ev, ncx) => { if (isExp) expandedSet.delete(seq); else expandedSet.add(seq); ncx.notify(); })
            .child(h_flex().w_full().min_w(0).gap(5).items_center()
              .child(personaAvatar({ address: mem?.conversationId || sender, name: sender, role: mem?.role || 'worker' }, mem?.phase === 'working' ? 'working' : 'idle', t, { size: 18, showTool: false, bgCutout: t.background }))
              .child(div().text_size(9.5).font_semibold().text_color(t.foreground).truncate().child(sender))
              .when(Boolean(b?.seq != null), (x) => x.child(div().text_size(8.5).text_color(sem.subtleText).child(`#${b.seq}`)))
              .child(div().flex_1())
              .when(Boolean(mem?.conversationId && onOpenWorker), (x) => x.child(
                miniBtn(`fac-b-open-${seq}`, '기록', false, t, (ev, ncx) => { ev.stop_propagation?.(); onOpenWorker(mem, ncx); })
              ))
              .when(Boolean(hhmm), (x) => x.child(div().text_size(8.5).text_color(sem.subtleText).child(hhmm))))
            .child(div().w_full().min_w(0).text_size(10).text_color(t.muted).child(bodyTxt));
        }))
        .when(board.length > 8, (x) => x.child(
          h_flex().pt(5).justify_end().child(
            miniBtn('fac-board-more', showAll ? '접기' : `전체 ${board.length}`, false, t, (_ev, ncx) => { view.factoryBoardAll = !showAll; ncx.notify(); })
          )
        ))
    ));
};

export const renderUnifiedPipelineSection = ({ view, insp, noodleModel, baseRuns, t, query = '', cx = null, onOpenWorker = null, onJumpGraph = null }) => {
  const realOrders = (noodleModel?.orders || []).filter((o) => o?.sourceKind === 'noodle' || o?.sourceKind === 'factory' || o?.sourceKind === 'ulw');
  const reviews = noodleModel?.reviews || [];
  if (!realOrders.length && !reviews.length) return null;
  return v_flex().id('fac-pipe-sec').w_full().min_w(0).py(4)
    .child(renderNoodlePipelineView({ view, insp, t, query, dagRuns: baseRuns, cx, onOpenWorker, onJumpGraph }));
};

export const renderUnifiedLibrarySection = ({ insp, library = [], t, query = '' }) => {
  const filtered = filterDagLibrary(library, query);
  if (!filtered.length) return null;
  return v_flex().id('fac-lib-sec').w_full().min_w(0).py(4)
    .children(filtered.map((item, idx) =>
      v_flex().id(`dag-lib-${idx}`).w_full().px(4).py(6).gap(3).border_b(1).border_color(alpha(t.border, 0.45))
        .child(h_flex().gap(6).items_center()
          .child(div().flex_1().min_w(0).truncate().text_size(10.5).font_semibold().text_color(t.foreground).child(item.name))
          .when(item.nodeCount > 0, (x) => x.child(badge(`${item.nodeCount} nodes`, t, false)))
          .child(miniBtn(`dag-lib-run-${idx}`, h_flex().gap(3).items_center().child(uiIcon('corner-up-right', 10, t.accent)).child('인용'), true, t, (_ev, ncx) => {
            quoteToChat(insp, item.scriptPath ? `run_workflow로 ${item.name} (${item.scriptPath}) 실행해줘` : `gild dag로 ${item.name} 워크플로 실행해줘`);
            ncx.notify();
          })))
        .when(Boolean(item.description), (x) => x.child(div().text_size(9.5).text_color(t.muted).child(item.description)))
    ));
};
