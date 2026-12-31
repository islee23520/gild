import { div } from 'gpui-kit';
import { h_flex, v_flex } from 'gpui-base';
import { checking, clipboard, closeOverlay, exec, notify, props, run } from 'herdr';
import { alpha, semanticTokens } from '../lib/format.js';
import {
  ALLOWED_HARNESS_TOOLS, formatQuotaPaceLabel, launchHarnessLogin,
  loadHarnessesStatus, runHarnessAction, sanitizeSemverVersion,
} from '../lib/harnesses-client.js';
import { badge, dot, reloadBtn, uiIcon, withChild } from './primitives.js';

const resolveStatusMeta = (entry, t, sem) => {
  if (!entry || entry.installed === false) return { label: '미설치', color: t.dim, dot: 'idle', needInstall: true };
  if (entry.disabled === true || entry.enabled === false) return { label: '비활성', color: t.dim, dot: 'idle', disabled: true };
  const auth = String(entry.authStatus || entry.status || '').toLowerCase();
  if (entry.authReady === true || entry.authenticated === true || entry.loggedIn === true || auth === 'ok' || auth === 'authenticated' || auth === 'logged_in') {
    return { label: '로그인됨', color: sem.done, dot: 'done', authed: true };
  }
  return { label: '로그인 필요', color: sem.working, dot: 'working', needLogin: true };
};

const paceToneColor = (status, sem) =>
  status === 'critical' ? sem.blocked : (status === 'warn' ? sem.working : sem.done);

const actionBtn = (id, label, iconName, color, busy, t, onClick) =>
  h_flex().id(id).h(22).px(7).gap(3).flex_shrink(0).items_center().rounded(5).cursor_pointer()
    .bg(alpha(color, busy ? 0.08 : 0.14)).border(1).border_color(alpha(color, 0.45))
    .text_size(9.5).font_semibold().text_color(busy ? t.dim : color)
    .when(!busy, (e) => e.hover((s) => s.bg(alpha(color, 0.24)).border_color(color)).on_click(onClick))
    .when(Boolean(iconName), (e) => e.child(uiIcon(iconName, 10, busy ? t.dim : color)))
    .child(busy ? '처리 중…' : label);

const renderPaceChip = (label, pace, t, sem) => {
  const txt = formatQuotaPaceLabel(label, pace);
  if (!txt) return null;
  const tone = paceToneColor(pace.paceStatus, sem);
  return h_flex().h(18).px(6).rounded(99).flex_shrink(0).items_center()
    .bg(alpha(tone, 0.13)).border(1).border_color(alpha(tone, 0.38))
    .text_size(9).font_semibold().text_color(tone)
    .child(txt);
};

export const renderHarnessesPanel = ({ view, t, cx }) => {
  const sem = semanticTokens(t);
  if (!view.harnessesData && !view.harnessesLoading && !view.harnessesError && cx) {
    loadHarnessesStatus(view, cx, { exec, checking }, false);
  }
  const data = view.harnessesData;
  const machines = Array.isArray(data?.machines) ? data.machines : [];
  const busyKey = view.harnessesBusyKey || '';

  const runToolAction = (key, fn, nextCx) => {
    if (view.harnessesBusyKey) return;
    view.harnessesBusyKey = key;
    nextCx?.notify?.();
    nextCx.spawn(async (spCx) => {
      try {
        const out = await fn();
        if (out?.ok) loadHarnessesStatus(view, spCx, { exec, checking }, true);
      } finally {
        view.harnessesBusyKey = '';
        spCx?.notify?.();
      }
    });
  };

  return v_flex().id('harnesses-panel').w_full().min_w(0).gap(8)
    .child(
      h_flex().w_full().items_center().gap(6)
        .child(uiIcon('plug', 12, t.accent))
        .child(div().text_size(11.5).font_semibold().text_color(t.foreground).child('CLI 계정 & 쿼터'))
        .when(Boolean(data?.partial), (e) => e.child(badge('부분 결과', t, true)))
        .child(div().flex_1())
        .child(reloadBtn('harnesses-refresh', Boolean(view.harnessesLoading), t, (_ev, nextCx) => {
          loadHarnessesStatus(view, nextCx, { exec, checking }, true);
        }, 'CLI 계정 및 쿼터 새로고침'))
    )
    .when(Boolean(view.harnessesError), (e) => e.child(
      h_flex().px(8).py(5).gap(5).rounded(6).items_center().bg(alpha(sem.working, 0.12)).border(1).border_color(alpha(sem.working, 0.4))
        .child(uiIcon('alert', 11, sem.working))
        .child(div().flex_1().min_w(0).truncate().text_size(10).text_color(sem.working).child(view.harnessesError))
    ))
    .when(machines.length === 0 && !view.harnessesLoading, (e) => e.child(
      div().px(10).py(8).rounded(7).bg(t.surface).border(1).border_color(t.border).text_size(10.5).text_color(t.dim)
        .child('표시할 CLI 머신 정보가 없습니다.')
    ))
    .children(machines.map((m) => {
      const mName = String(m?.machine || m?.name || 'local').trim() || 'local';
      const hMap = m?.harnesses && typeof m.harnesses === 'object' ? m.harnesses : {};
      const tools = ALLOWED_HARNESS_TOOLS.filter((tool) => tool in hMap);
      const list = tools.length > 0 ? tools : ALLOWED_HARNESS_TOOLS;
      return v_flex().id(`hrn-m-${mName}`).p(8).gap(6).rounded(8).bg(t.surface).border(1).border_color(t.border)
        .child(h_flex().gap(6).items_center()
          .child(dot((m?.state === 'error' || m?.online === false) ? 'blocked' : 'done', t, 6))
          .child(div().text_size(11).font_semibold().text_color(t.foreground).child(mName))
          .when(Boolean(m?.error), (e) => e.child(div().flex_1().truncate().text_size(9.5).text_color(sem.blocked).child(String(m.error)))))
        .children(list.map((tool) => {
          const entry = hMap[tool] || { installed: false };
          const st = resolveStatusMeta(entry, t, sem);
          const ver = sanitizeSemverVersion(entry.version);
          const latest = sanitizeSemverVersion(entry.latest);
          const hasUpdate = Boolean(entry.updateAvailable || (ver && latest && ver !== latest));
          const pace5 = entry.pace?.window5h || null;
          const pace7 = entry.pace?.window7d || null;
          const kLogin = `${mName}|${tool}|login`;
          const kAct = `${mName}|${tool}|${st.needInstall ? 'install' : 'update'}`;
          return h_flex().id(`hrn-row-${mName}-${tool}`).px(7).py(5).gap(6).items_center().flex_wrap().rounded(6)
            .bg(t.raised).border(1).border_color(alpha(t.border, 0.7))
            .child(div().w(48).text_size(10.5).font_semibold().text_color(t.foreground).child(tool))
            .child(h_flex().h(18).px(6).gap(4).rounded(99).items_center().bg(alpha(st.color, 0.14)).border(1).border_color(alpha(st.color, 0.35))
              .child(dot(st.dot, t, 5)).child(div().text_size(9).font_semibold().text_color(st.color).child(st.label)))
            .when(Boolean(ver), (e) => e.child(div().text_size(9.5).text_color(t.muted).child(hasUpdate && latest ? `${ver} → ${latest}` : ver)))
            .when(Boolean(pace5), (e) => withChild(e, renderPaceChip('5h', pace5, t, sem)))
            .when(Boolean(pace7), (e) => withChild(e, renderPaceChip('7d', pace7, t, sem)))
            .child(div().flex_1())
            .when(Boolean(st.needInstall), (e) => e.child(
              actionBtn(`hrn-inst-${mName}-${tool}`, '설치', 'plus', t.accent, busyKey === kAct, t, (_ev, nextCx) => {
                runToolAction(kAct, () => runHarnessAction('install', tool, mName, { exec, notify }), nextCx);
              })
            ))
            .when(!st.needInstall && !st.disabled && hasUpdate, (e) => e.child(
              actionBtn(`hrn-upd-${mName}-${tool}`, '업데이트', 'arrow-up', sem.working, busyKey === kAct, t, (_ev, nextCx) => {
                runToolAction(kAct, () => runHarnessAction('update', tool, mName, { exec, notify }), nextCx);
              })
            ))
            .when(!st.needInstall && !st.disabled, (e) => e.child(
              actionBtn(`hrn-lgn-${mName}-${tool}`, st.authed ? '재로그인' : '계정 로그인', 'terminal', st.needLogin ? sem.working : t.accent, busyKey === kLogin, t, (_ev, nextCx) => {
                runToolAction(kLogin, async () => {
                  const res = await launchHarnessLogin(tool, mName, entry, {
                    exec, notify, copyText: (txt) => clipboard?.write?.(txt),
                  });
                  if (res?.ok && res.address && !res.browserOpened) {
                    const ov = props()?.overlay;
                    if (ov) closeOverlay(ov);
                    run('terminal.peek', { terminal: res.address });
                  }
                }, nextCx);
              })
            ));
        }));
    }));
};
