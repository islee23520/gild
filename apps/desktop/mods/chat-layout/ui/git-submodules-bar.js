import { div } from 'gpui-kit';
import { h_flex, v_flex } from 'gpui-base';
import { alpha, semanticTokens } from '../lib/format.js';
import { chipBtn, uiIcon } from './primitives.js';

const subStatusColor = (sm, sem, t) => {
  if (sm.status === 'conflict') return sem.blocked;
  if (sm.status === 'uninitialized') return sem.subtleText;
  if (Number(sm.dirty) > 0 || sm.status === 'modified') return sem.working;
  return t.accent;
};

export const syncRootSubmodules = (st, data) => {
  if (!st || !data) return;
  if (!st.openedSubRepo) {
    st.rootRepoName = data.repoName || '';
    st.rootSubmodules = Array.isArray(data.submodules) ? data.submodules : [];
  }
};

export const renderGitSubmodulesBar = (view, insp, data, t, reloadFn) => {
  const st = view.gitState;
  if (!st) return null;
  syncRootSubmodules(st, data);
  const subs = Array.isArray(st.rootSubmodules) ? st.rootSubmodules : [];
  if (!subs.length && !st.openedSubRepo) return null;
  const sem = semanticTokens(t);
  const rootLabel = st.rootRepoName || data?.repoName || 'Root';
  const activePath = st.openedSubRepo || '';

  return v_flex().w_full().min_w(0).flex_shrink(0).gap(4).px(6).py(5).rounded(6)
    .bg(t.surface).border(1).border_color(t.border)
    .child(h_flex().gap(5).items_center()
      .child(uiIcon('folder', 10.5, t.muted))
      .child(div().text_size(9.5).font_semibold().text_color(t.muted).child(`REPOSITORIES · 서브모듈 ${subs.length}`)))
    .child(h_flex().w_full().min_w(0).gap(4).items_center().flex_wrap()
      .child(chipBtn('git-sm-root', rootLabel, !activePath, t, (_e, nextCx) => {
        if (!st.openedSubRepo) return;
        st.openedSubRepo = '';
        reloadFn(nextCx);
      }))
      .children(subs.map((sm, idx) => {
        const isSel = activePath === sm.path;
        const tone = subStatusColor(sm, sem, t);
        const tag = sm.status === 'uninitialized'
          ? 'uninit'
          : (sm.status === 'conflict' ? '!' : (Number(sm.dirty) > 0 ? `*${sm.dirty}` : (sm.status === 'modified' ? '+' : '')));
        const lbl = `${sm.relPath || sm.name}${sm.branch ? ` (${sm.branch})` : ''}${tag ? ` ${tag}` : ''}`;
        return h_flex().id(`git-sm-${idx}`).h(22).px(7).gap(4).rounded(5).cursor_pointer().items_center()
          .bg(isSel ? alpha(t.accent, 0.2) : alpha(t.foreground, 0.05))
          .border(1).border_color(isSel ? t.accent : alpha(tone, 0.3))
          .hover((s) => s.bg(t.hover))
          .on_click((_e, nextCx) => {
            if (sm.status === 'uninitialized' || !sm.path || isSel) return;
            st.openedSubRepo = sm.path;
            reloadFn(nextCx);
          })
          .child(div().size(6).rounded(3).bg(tone))
          .child(div().text_size(10).font_medium().text_color(isSel ? t.foreground : t.muted).child(lbl));
      })));
};
