import { div } from 'gpui-kit';
import { h_flex, v_flex } from 'gpui-base';
import { appHome, checking, exec, notify, readTextFile } from 'herdr';
import { alpha, semanticTokens } from '../lib/format.js';
import { resolveMacOsPermProfile } from '../lib/macos-perm-profile.js';
import { triggerRemoteViewSetup } from '../lib/remote-view.js';
import { badge, uiIcon, uiSpinner } from './primitives.js';

export const runRemoteSetupAction = (view, cx, opts, onDone) => {
  if (checking() || view.rvClosed || view.rvSetupBusy) return;
  view.rvSetupBusy = true;
  view.rvSetupMsg = '';
  cx?.notify?.();
  cx.spawn(async (nextCx) => {
    try {
      const res = await triggerRemoteViewSetup({
        exec, readTextFile, appHomePath: appHome(), machine: view.rvMachine, ...opts,
      });
      if (view.rvClosed) return;
      if (res?.consent) view.rvConsent = res.consent;
      if (res?.permissions) view.rvPerms = res.permissions;
      if (res?.platform) view.rvPlatform = res.platform;
      view.rvSetupMsg = String(res?.message || (res?.ok ? '설정이 적용되었습니다.' : (res?.error || '권한 설정 실패')));
      if (res?.ok) {
        notify?.({ title: `Remote View · ${view.rvLabel}`, body: view.rvSetupMsg, level: 'info' });
        if (opts.enableControl || opts.action === 'enable-control') view.rvControlOn = true;
      } else {
        notify?.({ title: '권한 설정 실패', body: view.rvSetupMsg, level: 'error' });
      }
      if (typeof onDone === 'function') onDone(res, nextCx);
    } finally {
      view.rvSetupBusy = false;
      nextCx.notify();
    }
  });
};

const gateBtn = (id, label, iconName, accent, primary, disabled, t, onClick) =>
  h_flex().id(id).h(28).px(11).gap(5).rounded(6).cursor_pointer().items_center().flex_shrink(0)
    .bg(primary ? alpha(accent, 0.2) : t.raised)
    .border(1).border_color(primary ? accent : t.border)
    .text_size(11).font_semibold().text_color(primary ? accent : t.foreground)
    .hover((st) => st.bg(primary ? alpha(accent, 0.3) : t.hover).border_color(accent))
    .on_click((ev, cx) => { if (!disabled) onClick(ev, cx); })
    .child(uiIcon(iconName, 11, primary ? accent : t.muted))
    .child(label);

const permChip = (label, ok, t, sem) => {
  const tone = ok ? sem.done : sem.working;
  return h_flex().h(20).px(7).gap(4).rounded(99).items_center()
    .bg(alpha(tone, 0.14)).border(1).border_color(alpha(tone, 0.4))
    .text_size(9.5).font_semibold().text_color(tone)
    .child(uiIcon(ok ? 'check' : 'alert', 9.5, tone))
    .child(`${label}: ${ok ? '허용됨' : '필요'}`);
};

export const renderRemoteViewGateCard = ({ view, t, onRetry }) => {
  const sem = semanticTokens(t);
  const code = String(view.rvCode || '');
  const isPerm = code === 'permission_missing';
  const isTakeover = code === 'user_intervened';
  const isMac = view.rvPlatform === 'darwin';
  const isWin = view.rvPlatform === 'win32';
  const busy = Boolean(view.rvSetupBusy);
  const title = isTakeover
    ? '호스트 사용자가 직접 조작 중입니다 (Human Takeover)'
    : (isPerm ? '대상 머신의 OS 화면 기록 권한이 필요합니다' : '이 머신의 화면 공유 허락이 필요합니다');
  const perms = view.rvPerms || {};
  const consent = view.rvConsent || {};
  const macProf = isMac ? resolveMacOsPermProfile(perms) : null;
  const platLabel = isMac ? macProf.headerLabel : (isWin ? 'Windows' : 'Omarchy / Linux');
  const cmd = view.rvSetupCmd || 'gildd remote-view enable';

  const trigger = (opts, retryAfter = true) => (_ev, cx) =>
    runRemoteSetupAction(view, cx, opts, (res, nCx) => {
      if (retryAfter && res?.ok && onRetry) onRetry(null, nCx);
    });

  return v_flex().id('rv-gate-card').w(520).max_w(560).p(18).gap(10).rounded(10)
    .bg(t.surface).border(1).border_color(alpha(isTakeover ? sem.working : t.accent, 0.45))
    .child(h_flex().gap(8).items_center()
      .child(uiIcon(isTakeover ? 'alert' : 'lock', 16, isTakeover ? sem.working : t.accent))
      .child(div().flex_1().min_w(0).text_size(13).font_semibold().text_color(t.foreground).child(title))
      .child(badge(platLabel, t, false)))
    .child(h_flex().gap(6).flex_wrap()
      .child(permChip('화면 공유 동의', Boolean(consent.screenShareEnabled), t, sem))
      .child(permChip('원격 제어 동의', Boolean(consent.remoteControlEnabled), t, sem))
      .when(isMac, (e) => e.children(
        macProf.items.map((it) => (typeof it.status === 'boolean'
          ? permChip(it.shortLabel, it.status, t, sem)
          : badge(`${it.shortLabel} 확인`, t, false)))
      )))
    .child(div().text_size(11.5).text_color(t.muted).child(
      view.rvSetupMsg || (isMac ? macProf.guideText : (view.rvSetupHint || view.rvError || '아래 버튼으로 대상 머신의 화면 공유 허용 및 OS 권한 창을 바로 트리거할 수 있습니다.'))
    ))
    .when(Boolean(isMac && macProf.recoveryNote && macProf.missingItems.length > 0), (e) => e.child(
      div().px(8).py(5).rounded(6).bg(alpha(sem.working, 0.1)).border(1).border_color(alpha(sem.working, 0.35))
        .text_size(10.5).text_color(t.muted).child(macProf.recoveryNote)
    ))
    .when(!isTakeover, (e) => e.child(
      h_flex().gap(6).flex_wrap().items_center()
        .when(!consent.screenShareEnabled, (x) => x
          .child(gateBtn('rv-en-share', '화면 공유 바로 허용', 'check', sem.done, true, busy, t, trigger({ action: 'enable-share', triggerOs: isMac }, true)))
          .child(gateBtn('rv-en-ctrl', '공유 + 제어 함께 허용', 'wrench', t.accent, false, busy, t, trigger({ action: 'enable-control', triggerOs: isMac }, true))))
        .when(isMac, (x) => x
          .child(gateBtn('rv-os-next', macProf.nextLabel, 'lock', sem.done, isPerm || macProf.missingItems.length > 0, busy, t, trigger({ action: 'trigger-os-permissions', scope: macProf.nextScope }, false)))
          .children(macProf.items.map((it) =>
            gateBtn(`rv-os-${it.id}`, it.shortLabel, it.icon, t.accent, false, busy, t, trigger({ action: 'trigger-os-permissions', scope: it.scope }, false))
          )))
        .when(isWin, (x) => x
          .child(gateBtn('rv-os-svc', 'Windows 상시 서비스 설치 (RDP 불필요)', 'wrench', sem.done, true, busy, t, trigger({ action: 'install-win-service', scope: 'service' }, true)))
          .child(gateBtn('rv-os-attach', '세션 콘솔 복구 시도', 'plug', t.accent, false, busy, t, trigger({ action: 'attach-win-console', scope: 'console' }, true))))
        .when(!isMac && !isWin, (x) => x
          .child(gateBtn('rv-os-lnx', '원격 입력 서비스 시작', 'wrench', t.accent, false, busy, t, trigger({ action: 'trigger-os-permissions', scope: 'all' }, true))))
    ))
    .when(Boolean(cmd && !isTakeover), (e) => e.child(
      h_flex().px(9).py(5).gap(6).rounded(6).bg(t.background).border(1).border_color(alpha(t.border, 0.7)).items_center()
        .child(div().text_size(9.5).text_color(t.dim).child('CLI'))
        .child(div().flex_1().min_w(0).truncate().text_size(10.5).font_medium().text_color(t.muted).child(cmd))
    ))
    .child(h_flex().gap(8).items_center().justify_end()
      .when(busy, (e) => e.child(uiSpinner(12, t.accent)))
      .when(isTakeover, (e) => e.child(gateBtn('rv-resume-tk', '지금 바로 재개', 'check', sem.done, true, busy, t, trigger({ action: 'resume-takeover' }, true))))
      .child(gateBtn('rv-gate-retry', '다시 확인', 'rotate', t.accent, false, busy, t, onRetry)));
};
