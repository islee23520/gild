import * as fs from 'fs/promises';
import { appHome, checking, exec, readTextFile } from 'herdr';
import { captureRemoteFrameToDisk, cleanupRemoteFiles, sendRemoteInput } from './remote-view.js';
import { queryTargetIme, toggleTargetIme } from './remote-stream.js';
import { clearRemoteFrameState, pushRemoteFrameState, sendMainStreamMsg } from './remote-main-stream.js';

export const runTargetIme = (view, cx, toggle) => {
  if (checking() || view.rvClosed || view._rvImeBusy) return;
  if (toggle && view.rvStreamMode && sendMainStreamMsg(view, { t: 'ime', action: 'toggle' })) return;
  view._rvImeBusy = true;
  cx.spawn(async (nextCx) => {
    try {
      const fn = toggle ? toggleTargetIme : queryTargetIme;
      const res = await fn({ exec, readTextFile, appHomePath: appHome(), machine: view.rvMachine });
      if (!view.rvClosed && res?.ok) view.rvIme = res;
      else if (toggle && !view.rvClosed && res?.error) view.rvInputStatus = String(res.error);
    } finally { view._rvImeBusy = false; nextCx.notify(); }
  });
};

export const captureNextRemoteFrame = (view, cx, { force = false, fromRender = false } = {}) => {
  if (checking() || view.rvClosed || view.rvBusy) return;
  view.rvBusy = true;
  if (force) view.rvError = '';
  if (!fromRender) cx?.notify?.();
  const seq = (view.rvSeq = (view.rvSeq || 0) + 1);
  cx.spawn(async (nextCx) => {
    try {
      const res = await captureRemoteFrameToDisk({
        exec, fs, readTextFile, appHomePath: appHome(),
        machine: view.rvMachine, displayId: view.rvDisplayId,
        maxWidth: view.rvMaxWidth, quality: view.rvQuality,
        sinceHash: force ? '' : view.rvHash, seq,
      });
      if (view.rvClosed) return;
      if (res.displays?.length) view.rvDisplays = res.displays;
      if (res.displayId) view.rvDisplayId = res.displayId;
      if (res.platform) view.rvPlatform = res.platform;
      if (res.captureBackend) view.rvCapBackend = res.captureBackend;
      if (res.inputBackend) view.rvInpBackend = res.inputBackend;
      if (typeof res.inputAvailable === 'boolean') view.rvInputAvail = res.inputAvailable;
      if (res.consent) view.rvConsent = res.consent;
      if (res.permissions) view.rvPerms = res.permissions;
      if (res.setupHint) view.rvSetupHint = res.setupHint;
      if (res.setupCmd) view.rvSetupCmd = res.setupCmd;
      view.rvCode = String(res.code || (res.ok ? 'ready' : 'error'));
      if (!res.ok) {
        view.rvError = String(res.error || '화면을 캡처하지 못했습니다.');
        if (view.rvCode === 'consent_required') clearRemoteFrameState(view);
      } else {
        view.rvError = ''; view.rvLatencyMs = Number(res.latencyMs || 0);
        if (res.width) view.rvImgW = res.width;
        if (res.height) view.rvImgH = res.height;
        if (res.hash) view.rvHash = res.hash;
        if (!view.rvClosed && res.consent?.screenShareEnabled && !view.rvIme) runTargetIme(view, nextCx, false);
        if (!view.rvClosed && !view.rvControlOn && !view._rvManualCtrlOff && res.consent?.remoteControlEnabled && !(Number(res.consent?.pausedUntilMs || 0) > Date.now())) {
          view.rvControlOn = true; view.rvFocus?.focus?.();
        }
        if (res.changed && res.rel) {
          pushRemoteFrameState(view, res.rel);
          view.rvFiles.push(res.absOut);
          if (view.rvFiles.length > 8) cleanupRemoteFiles(fs, view.rvFiles.splice(0, view.rvFiles.length - 8)).catch(() => {});
        }
      }
    } catch (err) { view.rvError = String(err?.message || err).slice(0, 180); }
    finally { view.rvBusy = false; view.rvLastAt = Date.now(); nextCx.notify(); }
  });
};

export const dispatchFallbackInput = (view, cx, payload) => {
  if (checking() || view.rvClosed || !view.rvControlOn) return;
  if (payload?.kind === 'ime-toggle') { runTargetIme(view, cx, true); return; }
  cx.spawn(async (nextCx) => {
    const res = await sendRemoteInput({ exec, readTextFile, appHomePath: appHome(), machine: view.rvMachine, payload: { ...payload, displayId: view.rvDisplayId || '' } });
    if (view.rvClosed) return;
    if (res?.code === 'user_intervened' || res?.code === 'control_disabled') view.rvControlOn = false;
    view.rvInputStatus = res?.ok ? '' : String(res?.error || '입력 전달 실패');
    if (/accessib|손쉬운|권한|permission/i.test(view.rvInputStatus)) view.rvPermMissing = true;
    nextCx.notify();
    nextCx.timer.after(180, (c2) => { if (!view.rvStreamMode) captureNextRemoteFrame(view, c2, { force: false }); });
  });
};

export const startSnapshotFallback = (view, cx, tok) => {
  if (view.rvClosed || view._rvToken !== tok) return;
  captureNextRemoteFrame(view, cx, { force: true });
  view._rvTimer?.cancel?.();
  view._rvTimer = cx.timer.every(250, (tickCx) => {
    if (view.rvClosed || view._rvToken !== tok || !view.rvLive || view.rvBusy || view.rvStreamMode) return;
    if ((Date.now() - (view.rvLastAt || 0)) >= (view.rvIntervalMs || 700)) captureNextRemoteFrame(view, tickCx, { force: false });
  });
};
