import { div } from 'gpui-kit';
import { Scrollbar, h_flex, v_flex } from 'gpui-base';
import { shared } from 'herdr';
import { WORKSPACE_SYNC_KEY } from '../lib/channels.js';
import { diffLineWidth, filterDiffFiles, parseDiffLines, summarizeDiffStats } from '../lib/diff-parse.js';
import { alpha, semanticTokens } from '../lib/format.js';
import { probeWorkspaceDiff } from '../providers/tui-probes.js';
import { claimSync, quoteDiffFileText, quoteDiffSummaryText } from '../lib/workspace-sync.js';
import { badge, miniBtn, quoteToChat, reloadBtn, uiIcon } from './primitives.js';

const loadDiff = (view, insp, filePath, cx, force = false) => {
  const cwd = String(insp?.cwd || insp?.folder || '').trim();
  const machine = insp?.machine || null;
  const key = `${machine || ''}|${cwd}`;
  const st = view.diffState || (view.diffState = { key: '', loading: false, data: null, error: null, selected: '' });
  if (!cwd) {
    st.key = key; st.loading = false; st.data = null; st.error = '작업 디렉터리 정보가 없습니다.'; st.selected = '';
    return st;
  }
  const sameCtx = st.key === key;
  const targetFile = filePath !== undefined ? filePath : (sameCtx ? st.selected : '');
  if (!force && sameCtx && (st.loading || (st.data && st.selected === (targetFile || st.data.selectedPath)))) return st;
  st.key = key;
  st.loading = true;
  st.refreshing = false;
  st.error = null;
  st.syncRev = shared(WORKSPACE_SYNC_KEY)?.rev || 0;
  const seq = st.seq = (st.seq || 0) + 1;
  if (targetFile) st.selected = targetFile;
  cx.spawn(async (nextCx) => {
    try {
      const data = await probeWorkspaceDiff(cwd, machine, targetFile);
      if (view.diffState?.key !== key || st.seq !== seq) return;
      view.diffState.loading = false;
      view.diffState.data = data;
      view.diffState.selected = data?.selectedPath || '';
      view.diffState.error = data ? null : 'git diff 정보를 불러오지 못했습니다.';
    } catch (err) {
      if (view.diffState?.key !== key || st.seq !== seq) return;
      view.diffState.loading = false;
      view.diffState.error = String(err?.message || err);
    } finally {
      nextCx.notify();
    }
  });
  return st;
};

// Background reload: the current data stays on screen until the fresh result arrives.
const refreshDiff = (view, insp, cx) => {
  const st = view.diffState;
  const seq = st.seq = (st.seq || 0) + 1;
  st.refreshing = true;
  cx.spawn(async (nextCx) => {
    const data = await probeWorkspaceDiff(String(insp?.cwd || insp?.folder || '').trim(), insp?.machine || null, st.selected).catch(() => null);
    if (view.diffState !== st || st.seq !== seq) return;
    st.refreshing = false;
    if (data) { st.data = data; st.selected = data.selectedPath || ''; st.error = null; }
    nextCx.notify();
  });
};

const quoteDiffToChat = (insp, text, cx) => { quoteToChat(insp, text); cx.notify(); };

const diffStatusColor = (status, sem) => {
  if (status === 'D') return sem.blocked;
  if (status === 'A' || status === '??') return sem.done;
  return sem.working;
};

export const renderDiffPanel = (view, insp, t, query = '', cx = null) => {
  const sem = semanticTokens(t);
  const cwd = String(insp?.cwd || insp?.folder || '').trim();
  const machine = insp?.machine || null;
  const key = `${machine || ''}|${cwd}`;
  if (cx && (!view.diffState || view.diffState.key !== key)) {
    loadDiff(view, insp, '', cx, false);
  } else if (cx && claimSync(view.diffState, shared(WORKSPACE_SYNC_KEY), insp) === true) {
    refreshDiff(view, insp, cx);
  }
  const st = view.diffState || { loading: false, data: null, error: null, selected: '' };
  const data = st.data;
  const allFiles = Array.isArray(data?.files) ? data.files : [];
  const files = filterDiffFiles(allFiles, query);
  const stats = summarizeDiffStats(allFiles);
  const rawDiff = data?.diffText || '', dm = view._diffLinesMemo;
  let parsed, lineW;
  if (dm && dm.raw === rawDiff) {
    ({ parsed, lineW } = dm);
  } else {
    parsed = parseDiffLines(rawDiff);
    lineW = diffLineWidth(parsed.lines);
    view.diffLineLimit = 180;
    view._diffLinesMemo = { raw: rawDiff, parsed, lineW };
  }
  const fileCap = Math.max(40, Number(view.diffFileLimit) || 50);
  const visibleFiles = files.slice(0, fileCap);
  const lineCap = Math.max(120, Number(view.diffLineLimit) || 180);
  const visibleLines = parsed.lines.slice(0, lineCap);
  const scrollId = 'rs-diff-hscroll';

  return v_flex().w_full().min_w(0).overflow_hidden().p(10).gap(7)
    .child(h_flex().w_full().min_w(0).gap(5).items_center().flex_wrap()
      .when(Boolean(data?.branch), (e) => e.child(badge(data.branch, t, true)))
      .child(badge(`${stats.count} files`, t, false))
      .when(stats.additions > 0, (e) => e.child(div().text_size(10).font_semibold().text_color(sem.done).child(`+${stats.additions}`)))
      .when(stats.deletions > 0, (e) => e.child(div().text_size(10).font_semibold().text_color(sem.blocked).child(`-${stats.deletions}`)))
      .child(div().flex_1())
      .when(allFiles.length > 0, (e) => e.child(miniBtn('rs-diff-quote', h_flex().gap(3).items_center().child(uiIcon('corner-up-right', 10, t.accent)).child('인용'), true, t,
        (_e, nextCx) => quoteDiffToChat(insp, quoteDiffSummaryText(data, stats, st.selected || data?.selectedPath), nextCx))))
      .child(reloadBtn('rs-diff-reload', st.loading, t, (_e, nextCx) => { loadDiff(view, insp, st.selected, nextCx, true); nextCx.notify(); })))
    .when(st.loading && !data, (e) => e.child(
      div().p(10).rounded(7).bg(t.surface).border(1).border_color(t.border).text_size(11).text_color(t.muted).child('변경 사항을 확인하는 중…')
    ))
    .when(Boolean(st.error), (e) => e.child(
      div().p(10).rounded(7).bg(alpha(sem.blocked, 0.14)).border(1).border_color(sem.blocked).text_size(11).text_color(sem.blocked).child(st.error)
    ))
    .when(data && !data.isRepo, (e) => e.child(
      div().p(10).rounded(7).bg(t.surface).border(1).border_color(t.border).text_size(11).text_color(sem.subtleText).child('Git 저장소가 아닌 작업 디렉터리입니다.')
    ))
    .when(data?.isRepo && allFiles.length === 0, (e) => e.child(
      div().p(10).rounded(7).bg(t.surface).border(1).border_color(t.border).text_size(11).text_color(sem.subtleText).child('커밋되지 않은 변경 사항이 없습니다.')
    ))
    .when(files.length > 0, (e) => e.child(
      v_flex().id('rs-diff-files').w_full().min_w(0).max_h(168).overflow_y_scrollbar().gap(1).py(4)
        .border_t(1).border_b(1).border_color(alpha(t.border, 0.5))
        .children(visibleFiles.map((f, i) => {
          const active = f.path === (st.selected || data?.selectedPath);
          const sc = diffStatusColor(f.status, sem);
          return h_flex().id(`rs-df-${i}`).w_full().min_w(0).px(6).py(4).gap(6).items_center().rounded(5).cursor_pointer()
            .bg(active ? alpha(t.foreground, 0.07) : '#00000000')
            .border_l(2).border_color(active ? t.accent : '#00000000')
            .hover((s) => s.bg(active ? alpha(t.foreground, 0.07) : t.hover))
            .on_click((_ev, nextCx) => { loadDiff(view, insp, f.path, nextCx, true); nextCx.notify(); })
            .child(div().w(16).flex_shrink(0).text_size(9.5).font_semibold().text_color(sc).child(f.status))
            .child(div().flex_1().min_w(0).truncate().text_size(10.5).text_color(active ? t.foreground : t.muted).child(f.path))
            .when(f.staged, (x) => x.child(div().flex_shrink(0).text_size(8.5).text_color(sem.info).child('S')))
            .when(f.additions > 0, (x) => x.child(div().flex_shrink(0).text_size(9.5).text_color(sem.done).child(`+${f.additions}`)))
            .when(f.deletions > 0, (x) => x.child(div().flex_shrink(0).text_size(9.5).text_color(sem.blocked).child(`-${f.deletions}`)))
            .child(h_flex().id(`rs-df-q-${i}`).size(18).flex_shrink(0).rounded(4).items_center().justify_center().cursor_pointer().hover((s) => s.bg(t.selected))
              .on_click((_ev, nextCx) => { nextCx.stop_propagation(); quoteDiffToChat(insp, quoteDiffFileText(f), nextCx); })
              .child(uiIcon('corner-up-right', 10, t.dim)));
        }))
        .when(files.length > visibleFiles.length, (x) => x.child(
          h_flex().id('rs-df-more').mx(4).mt(3).h(22).px(8).rounded(5).items_center().justify_center().cursor_pointer()
            .bg(t.surface).text_size(9.5).text_color(t.muted).hover((s) => s.bg(t.hover).text_color(t.foreground))
            .on_click((_ev, nextCx) => { view.diffFileLimit = fileCap + 50; nextCx.notify(); })
            .child(`파일 더 보기 (${visibleFiles.length}/${files.length})`)
        ))
    ))
    .when(parsed.lines.length > 0, (e) => e.child(
      v_flex().relative().w_full().min_w(0).overflow_hidden().rounded(8).border(1).border_color(alpha(t.border, 0.65)).bg(t.background)
        .child(h_flex().w_full().min_w(0).px(10).py(5).gap(5).items_center().bg(t.chrome).border_b(1).border_color(alpha(t.border, 0.55))
          .child(div().flex_1().min_w(0).truncate().text_size(10.5).font_semibold().text_color(t.foreground).child(st.selected || data?.selectedPath || 'diff'))
          .when(Boolean(data?.truncated || parsed.truncated), (x) => x.child(div().text_size(9.5).text_color(t.dim).child('truncated'))))
        .child(v_flex().id(scrollId).w_full().min_w(0).items_start().overflow_x_scroll().px(6).pt(6).pb(14)
          .child(v_flex().w(lineW).min_w_full().flex_shrink(0).gap(1)
            .children(visibleLines.map((ln) => {
              const bg = ln.kind === 'add' ? alpha(sem.done, sem.dark ? 0.14 : 0.12)
                : ln.kind === 'del' ? alpha(sem.blocked, sem.dark ? 0.14 : 0.12)
                : ln.kind === 'hunk' ? alpha(sem.info, sem.dark ? 0.14 : 0.10)
                : '#00000000';
              const fg = ln.kind === 'add' ? sem.done
                : ln.kind === 'del' ? sem.blocked
                : ln.kind === 'hunk' ? sem.info
                : ln.kind === 'meta' ? sem.subtleText
                : t.foreground;
              return div().w_full().px(4).whitespace_nowrap().bg(bg).text_size(10.5).text_color(fg).child(ln.text || ' ');
            }))
            .when(parsed.lines.length > visibleLines.length, (x) => x.child(
              h_flex().id('rs-diff-more').mt(6).h(24).px(10).rounded(5).items_center().justify_center().cursor_pointer()
                .bg(t.surface).border(1).border_color(t.border).text_size(9.5).text_color(t.muted).hover((s) => s.bg(t.hover).text_color(t.foreground))
                .on_click((_ev, nextCx) => { view.diffLineLimit = lineCap + 200; nextCx.notify(); })
                .child(`줄 더 보기 (${visibleLines.length}/${parsed.lines.length})`)
            ))))
        .child(div().absolute().left(0).right(0).bottom(0).h(10).child(Scrollbar.horizontal(scrollId).mode('always')))
    ));
};
