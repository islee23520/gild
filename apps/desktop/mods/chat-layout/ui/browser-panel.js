import * as fs from 'fs/promises';
import { div, image } from 'gpui-kit';
import { Input, h_flex, v_flex } from 'gpui-base';
import { appHome, checking, exec, notify, setShared, settings, shared, window as appWindow } from 'herdr';
import {
  BROWSER_VIEWPORT_H, BROWSER_VIEWPORT_W, cleanupBrowserFrames, computeContainRect,
  ensureSharedBrowserState, filterBookmarks, formatBrowserContextForAgent, mapCanvasPointToNorm,
  normalizeBrowserUrl, publishSharedBrowserState, resolveBrowserScope, runBrowserBridge,
} from '../lib/browser-state.js';
import { BROWSER_STATE_KEY, FEED_MAIN_VIEW_KEY } from '../lib/channels.js';
import { emitComposerInsert } from '../lib/composer-insert.js';
import { alpha, semanticTokens } from '../lib/format.js';
import { tStr } from '../lib/settings-store.js';
import { eventLocalPoint } from '../lib/image-zoom.js';
import { closeMainPanelView, openMainBrowserView } from './feed-main-panel.js';
import { uiIcon, uiSpinner } from './primitives.js';

let _brZoom = 1, _brZoomAt = 0;
const uiScale = () => { const now = Date.now(); if (now - _brZoomAt >= 3000) { const z = Number(settings()?.zoom); _brZoom = z > 0 && Number.isFinite(z) ? z : 1; _brZoomAt = now; } return _brZoom; };

export const initBrowserInputs = (view, InputState) => {
  if (!view || !InputState) return;
  if (!view.browserUrlInput) {
    const inp = InputState.new({ placeholder: 'URL 입력 후 Enter (예: https://localhost:3000)' });
    inp.on('submit', (_e, cx) => {
      const targetUrl = normalizeBrowserUrl(inp.value());
      if (targetUrl) triggerBrowserAction(view, view._brLastInsp, cx, { action: 'open', url: targetUrl });
    });
    view.browserUrlInput = inp;
  }
  if (!view.browserTypeInput) {
    const tInp = InputState.new({ placeholder: '페이지에 텍스트 입력 후 Enter…' });
    tInp.on('submit', (_e, cx) => {
      const txt = String(tInp.value() || '');
      if (!txt) return;
      tInp.set_value?.('');
      triggerBrowserAction(view, view._brLastInsp, cx, { action: 'type', text: txt });
    });
    view.browserTypeInput = tInp;
  }
};

const ensureState = (view, insp) => ensureSharedBrowserState(view, insp, { shared, key: BROWSER_STATE_KEY });
const publishState = (view, st) => publishSharedBrowserState(view, st, { setShared, key: BROWSER_STATE_KEY });

const applyResult = (view, st, res) => {
  if (!res) return;
  if (res.sessionName) st.sessionName = res.sessionName;
  if (res.registryPath) st.registryPath = res.registryPath;
  if (typeof res.readOnly === 'boolean') st.readOnly = res.readOnly;
  if (res.cdpUrl) st.cdpUrl = res.cdpUrl;
  if (res.url) {
    st.url = res.url;
    if (view.browserUrlInput && view.browserUrlInput.value?.() !== res.url) view.browserUrlInput.set_value?.(res.url);
  }
  if (res.title) st.title = res.title;
  if (typeof res.snapshot === 'string') st.snapshot = res.snapshot;
  if (Array.isArray(res.pinned)) st.pinned = res.pinned;
  if (!res.ok) { st.error = String(res.error || '브라우저 동작 실패').slice(0, 180); return; }
  st.error = '';
  if (res.width) st.width = res.width;
  if (res.height) st.height = res.height;
  if (res.rel && res.absOut) {
    st.frameRel = res.rel;
    st.hash = res.hash || '';
    st.frameFiles.push(res.absOut);
    if (st.frameFiles.length > 2) cleanupBrowserFrames(fs, st.frameFiles.splice(0, st.frameFiles.length - 2)).catch(() => {});
  }
  publishState(view, st);
};

export const triggerBrowserAction = (view, insp, cx, payload = {}, onDone = null, opts = {}) => {
  if (checking()) return;
  const st = ensureState(view, insp);
  if (st.busy && payload.action !== 'bookmarks') return;
  const sc = resolveBrowserScope(insp, st.scopeMode);
  st.busy = true;
  st.lastScope = sc.scope;
  publishState(view, st);
  if (!opts?.fromRender) cx?.notify?.();
  const seq = (st.seq += 1);
  cx?.spawn?.(async (nextCx) => {
    try {
      const res = await runBrowserBridge({
        exec, fs, appHomePath: appHome(), seq,
        isWin: appWindow()?.platform === 'windows',
        payload: { scope: sc.scope, actor: 'human', ...payload },
      });
      applyResult(view, st, res);
      if (payload.action === 'bookmarks') st.bmLoaded = true;
      if (typeof onDone === 'function') onDone(res, nextCx);
    } catch (err) {
      st.error = String(err?.message || err).slice(0, 180);
    } finally {
      st.busy = false;
      publishState(view, st);
      nextCx?.notify?.();
    }
  });
};

const sendContextToAgent = (view, insp, cx) => {
  triggerBrowserAction(view, insp, cx, { action: 'snapshot' }, (res) => {
    const st = view.browserState;
    const text = formatBrowserContextForAgent({ ...st, ...(res || {}) });
    if (!emitComposerInsert(setShared, insp?.address, text, { sharedFn: shared })) return;
    notify?.({ title: tStr('br.ctxTitle'), body: tStr('br.ctxBody', { name: st.title || st.url || st.sessionName }), level: 'info' });
  });
};

export const renderBrowserPanel = (view, insp, t, query = '', cx = null, opts = {}) => {
  const isMain = Boolean(opts?.mainPanel);
  view._brLastInsp = insp;
  const st = ensureState(view, insp);
  const sem = semanticTokens(t);
  if (!isMain && shared(FEED_MAIN_VIEW_KEY)?.kind === 'browser') {
    return v_flex().id('br-panel-in-main-banner').w_full().p(14).gap(8).items_center().justify_center()
      .child(uiIcon('globe', 22, t.accent))
      .child(div().text_size(12).font_semibold().text_color(t.foreground).child('메인 패널에서 브라우저 실행 중'))
      .child(div().w_full().truncate().text_size(10.5).text_color(t.muted).child(st.title || st.url || st.sessionName || 'gild-global'))
      .child(h_flex().id('br-return-side').h(26).px(10).gap(5).rounded(6).items_center().cursor_pointer()
        .bg(alpha(t.accent, 0.16)).border(1).border_color(t.accent).text_size(10.5).font_semibold().text_color(t.accent)
        .hover((s) => s.bg(alpha(t.accent, 0.25)))
        .on_click((_e, nCx) => closeMainPanelView(view, nCx, null))
        .child(uiIcon('panel-right', 11, t.accent)).child('사이드바로 가져오기'));
  }
  const isDori = Boolean(insp?.isDori || String(insp?.address || '').startsWith('dori://'));
  if (isDori && st.scopeMode !== 'global') st.scopeMode = 'global';
  const sc = resolveBrowserScope(insp, st.scopeMode);
  if (cx && st.lastScope !== sc.scope && !st.busy) {
    triggerBrowserAction(view, insp, cx, { action: 'status' }, null, { fromRender: true });
  }
  if (cx && st.bmOpen && !st.bmLoaded && !st.busy) {
    triggerBrowserAction(view, insp, cx, { action: 'bookmarks' }, null, { fromRender: true });
  }

  const pill = (id, label, on, onClick, iconName = '', tone = null) => {
    const c = tone || t.accent;
    return h_flex().id(id).h(24).px(7).gap(4).flex_shrink(0).items_center().justify_center().rounded(6).cursor_pointer()
      .bg(on ? alpha(c, 0.16) : t.surface).border(1).border_color(on ? c : alpha(t.border, 0.7))
      .text_size(10).font_semibold().text_color(on ? c : t.muted)
      .hover((s) => s.bg(t.hover).text_color(t.foreground))
      .on_click(onClick)
      .when(Boolean(iconName), (e) => e.child(uiIcon(iconName, 11, on ? c : t.muted)))
      .when(Boolean(label), (e) => e.child(label));
  };

  const iconBtn = (id, tip, iconName, onClick) =>
    h_flex().id(id).tooltip(tip).size(24).flex_shrink(0).rounded(5).items_center().justify_center().cursor_pointer()
      .hover((s) => s.bg(t.hover)).on_click(onClick).child(uiIcon(iconName, 11.5, t.muted));

  const isPinned = Boolean(st.url && st.pinned.some((b) => b.url === st.url));
  const bmList = filterBookmarks(st.pinned, query).slice(0, 40);

  const scopeRow = h_flex().w_full().min_w(0).px(10).py(6).gap(4).items_center().border_b(1).border_color(alpha(t.border, 0.55))
    .child(pill('br-scope-global', tStr('br.global'), st.scopeMode === 'global', (_e, nCx) => {
      st.scopeMode = 'global'; st.frameRel = ''; triggerBrowserAction(view, insp, nCx, { action: 'status' });
    }, 'globe'))
    .when(!isDori, (e) => e.child(pill('br-scope-ws', tStr('br.shared'), st.scopeMode !== 'global', (_e, nCx) => {
      st.scopeMode = 'workspace'; st.frameRel = ''; triggerBrowserAction(view, insp, nCx, { action: 'status' });
    }, 'folder')))
    .child(div().flex_1())
    .child(pill('br-ro-toggle', tStr(st.readOnly ? 'br.readOnly' : 'br.control'), st.readOnly, (_e, nCx) => {
      triggerBrowserAction(view, insp, nCx, { action: 'set-readonly', readOnly: !st.readOnly });
    }, st.readOnly ? 'lock' : 'bot', st.readOnly ? sem.blocked : sem.done))
    .child(pill('br-bm-toggle', tStr('br.bookmarks'), st.bmOpen, (_e, nCx) => {
      st.bmOpen = !st.bmOpen;
      if (st.bmOpen && !st.bmLoaded) triggerBrowserAction(view, insp, nCx, { action: 'bookmarks' });
      else nCx.notify();
    }, 'star'))
    .child(pill('br-send-ctx', tStr('br.context'), false, (_e, nCx) => sendContextToAgent(view, insp, nCx), 'send', t.accent))
    .when(!isMain, (e) => e.child(pill('br-open-main', '메인 보기', false, (_e, nCx) => { openMainBrowserView({ scopeMode: st.scopeMode }); nCx.notify(); }, 'corner-up-right', t.accent)));

  const navRow = h_flex().w_full().min_w(0).px(10).py(6).gap(4).items_center().border_b(1).border_color(alpha(t.border, 0.55))
    .child(iconBtn('br-back', tStr('br.back'), 'arrow-left', (_e, nCx) => triggerBrowserAction(view, insp, nCx, { action: 'back' })))
    .child(iconBtn('br-fwd', tStr('br.forward'), 'arrow-right', (_e, nCx) => triggerBrowserAction(view, insp, nCx, { action: 'forward' })))
    .child(iconBtn('br-reload', tStr('br.reload'), 'rotate', (_e, nCx) => triggerBrowserAction(view, insp, nCx, { action: st.url ? 'reload' : 'frame' })))
    .child(h_flex().flex_1().min_w(0).h(26).px(7).items_center().rounded(6).bg(t.surface).border(1).border_color(alpha(t.border, 0.7))
      .when(Boolean(view.browserUrlInput), (e) => e.child(Input.new(view.browserUrlInput).flex_1().min_w(0).text_size(10.5).text_color(t.foreground).bg('#00000000'))))
    .child(iconBtn('br-go', tStr('br.go'), 'corner-up-right', (_e, nCx) => {
      const targetUrl = normalizeBrowserUrl(view.browserUrlInput?.value?.());
      if (targetUrl) triggerBrowserAction(view, insp, nCx, { action: 'open', url: targetUrl });
    }))
    .child(iconBtn('br-pin', tStr(isPinned ? 'br.unpin' : 'br.pin'), 'star', (_e, nCx) => {
      if (!st.url) return;
      triggerBrowserAction(view, insp, nCx, { action: isPinned ? 'unpin-bookmark' : 'pin-bookmark', url: st.url, title: st.title || st.url });
    }));

  const bmPanel = st.bmOpen
    ? v_flex().w_full().min_w(0).max_h(190).overflow_y_scrollbar().px(10).py(6).gap(2).bg(t.chrome).border_b(1).border_color(alpha(t.border, 0.6))
        .child(h_flex().w_full().items_center().gap(6).pb(3)
          .child(div().text_size(10).font_semibold().text_color(t.muted).child(tStr('br.bmTitle', { n: bmList.length })))
          .child(div().flex_1())
          .child(div().text_size(9.5).text_color(t.dim).child(tStr('br.bmIso'))))
        .when(bmList.length === 0, (e) => e.child(div().py(4).text_size(10.5).text_color(t.dim).child(tStr('br.bmEmpty'))))
        .children(bmList.map((b, i) =>
          h_flex().id(`br-bm-${i}`).h(24).px(6).gap(6).items_center().rounded(5).cursor_pointer().hover((s) => s.bg(t.hover))
            .on_click((_e, nCx) => { st.bmOpen = false; triggerBrowserAction(view, insp, nCx, { action: 'open', url: b.url }); })
            .child(uiIcon('star', 10, t.accent))
            .child(div().flex_1().min_w(0).truncate().text_size(10.5).text_color(t.foreground).child(b.title || b.url))
        ))
    : null;

  const viewportH = isMain ? Math.max(360, st.canvasH || 540) : Math.max(190, Math.min(340, Math.round((st.canvasW || 380) * (st.height / Math.max(1, st.width)))));
  const canvasBox = h_flex().id(isMain ? 'br-canvas-main' : 'br-canvas').w_full().when(isMain, (e) => e.flex_1().min_h(320)).when(!isMain, (e) => e.h(viewportH).flex_shrink(0)).items_center().justify_center().overflow_hidden().bg('#090A0D')
    .border_b(1).border_color(alpha(t.border, 0.6)).cursor_pointer()
    .on_size_change((sz) => {
      const z = uiScale(), w = Math.round((Number(sz?.width) || 0) / z), h = Math.round((Number(sz?.height) || 0) / z);
      if (w > 40) st.canvasW = w;
      if (h > 40) st.canvasH = h;
    })
    .on_mouse_down('left', (ev, nCx) => {
      if (!st.frameRel || st.busy) return;
      const pt = eventLocalPoint(ev, uiScale());
      if (!pt) return;
      const rect = computeContainRect(st.canvasW, viewportH, st.width, st.height);
      const norm = mapCanvasPointToNorm(pt.x, pt.y, rect);
      if (norm) triggerBrowserAction(view, insp, nCx, { action: 'click', x: norm.x, y: norm.y });
    })
    .on_scroll_wheel((ev, nCx) => {
      if (!st.frameRel || st.busy) return;
      const dy = Math.round(-(ev?.delta?.y || 0) * 6);
      if (dy !== 0) triggerBrowserAction(view, insp, nCx, { action: 'scroll', dy });
    })
    .when(Boolean(st.frameRel), (e) => e.child(image(st.frameRel).size_full()))
    .when(!st.frameRel, (e) => e.child(
      v_flex().items_center().justify_center().gap(6).px(16)
        .child(uiIcon('globe', 22, t.dim))
        .child(div().text_size(11.5).font_semibold().text_color(t.muted).child(tStr('br.emptyTitle', { scope: sc.mode === 'global' ? tStr('br.global') : sc.label })))
        .child(div().text_size(10).text_color(t.dim).child(tStr('br.emptyDesc')))
    ));

  const keyBar = h_flex().w_full().min_w(0).px(10).py(6).gap(4).items_center().border_b(1).border_color(alpha(t.border, 0.55))
    .child(h_flex().flex_1().min_w(0).h(24).px(6).items_center().rounded(5).bg(t.surface).border(1).border_color(alpha(t.border, 0.65))
      .when(Boolean(view.browserTypeInput), (e) => e.child(Input.new(view.browserTypeInput).flex_1().min_w(0).text_size(10).text_color(t.foreground).bg('#00000000'))))
    .child(pill('br-k-enter', 'Enter', false, (_e, nCx) => triggerBrowserAction(view, insp, nCx, { action: 'press', key: 'Enter' })))
    .child(pill('br-k-tab', 'Tab', false, (_e, nCx) => triggerBrowserAction(view, insp, nCx, { action: 'press', key: 'Tab' })))
    .child(pill('br-k-esc', 'Esc', false, (_e, nCx) => triggerBrowserAction(view, insp, nCx, { action: 'press', key: 'Escape' })));

  const statusFoot = v_flex().w_full().min_w(0).px(10).py(6).gap(4)
    .child(h_flex().w_full().gap(6).items_center()
      .when(st.busy, (e) => e.child(uiSpinner(10.5, t.accent)))
      .child(div().flex_1().min_w(0).truncate().text_size(10).text_color(t.dim).child(`${tStr('br.session', { name: st.sessionName || sc.sessionName })}${st.title ? ` · ${st.title}` : ''}`))
      .child(pill('br-snap-toggle', tStr(st.snapOpen ? 'br.ariaHide' : 'br.ariaShow'), st.snapOpen, (_e, nCx) => {
        st.snapOpen = !st.snapOpen;
        if (st.snapOpen) triggerBrowserAction(view, insp, nCx, { action: 'snapshot' });
        else nCx.notify();
      }, 'code')))
    .when(Boolean(st.error), (e) => e.child(div().px(8).py(5).rounded(6).bg(alpha(sem.blocked, 0.14)).text_size(10).text_color(sem.blocked).child(st.error)))
    .when(st.snapOpen && Boolean(st.snapshot), (e) => e.child(
      div().w_full().max_h(160).overflow_y_scrollbar().p(8).rounded(6).bg(t.surface).border(1).border_color(alpha(t.border, 0.6))
        .text_size(9.5).text_color(t.muted).child(st.snapshot)
    ));

  return v_flex().id(isMain ? 'br-panel-main-root' : 'br-panel-root').w_full().min_w(0).when(isMain, (e) => e.flex_1().min_h(0))
    .child(scopeRow).child(navRow)
    .when(Boolean(bmPanel), (e) => e.child(bmPanel))
    .child(canvasBox).child(keyBar).child(statusFoot);
};
