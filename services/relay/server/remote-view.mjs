const VALID_INPUT_KINDS = new Set(['click', 'move', 'scroll', 'text', 'key']);
const VALID_BUTTONS = new Set(['left', 'right', 'middle']);
const VALID_MODIFIERS = new Set(['ctrl', 'cmd', 'meta', 'alt', 'shift', 'super']);

const clampNum = (raw, min, max, fallback) => {
  const n = Number(raw);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
};

export const normalizeMachineTarget = (raw) => {
  const s = String(raw || '').trim();
  if (!s || s === '__local__' || s === 'local') return null;
  return s;
};

export const sanitizeRemoteInput = (body) => {
  if (!body || typeof body !== 'object') return { ok: false, error: 'input payload required' };
  const kind = String(body.kind || '').trim().toLowerCase();
  if (!VALID_INPUT_KINDS.has(kind)) {
    return { ok: false, error: `unsupported input kind: ${kind || 'empty'}` };
  }
  const machine = normalizeMachineTarget(body.machine);
  const displayId = String(body.displayId || '').trim().slice(0, 64);
  const payload = { kind, displayId };
  if (kind === 'click' || kind === 'move' || kind === 'scroll') {
    payload.x = clampNum(body.x, 0, 1, 0.5);
    payload.y = clampNum(body.y, 0, 1, 0.5);
  }
  if (kind === 'click') {
    const btn = String(body.button || 'left').trim().toLowerCase();
    payload.button = VALID_BUTTONS.has(btn) ? btn : 'left';
    payload.count = Math.round(clampNum(body.count, 1, 3, 1));
  }
  if (kind === 'scroll') {
    payload.dx = Math.round(clampNum(body.dx, -20, 20, 0));
    payload.dy = Math.round(clampNum(body.dy, -20, 20, 0));
  }
  if (kind === 'text') {
    const text = String(body.text ?? '').slice(0, 400);
    if (!text) return { ok: false, error: 'text required' };
    payload.text = text;
  }
  if (kind === 'key') {
    const key = String(body.key || '').trim().slice(0, 32);
    if (!key) return { ok: false, error: 'key required' };
    payload.key = key;
    const mods = Array.isArray(body.modifiers)
      ? [...new Set(body.modifiers.map((m) => String(m || '').trim().toLowerCase()).filter((m) => VALID_MODIFIERS.has(m)))]
      : [];
    if (mods.length) payload.modifiers = mods;
  }
  return { ok: true, machine, payload };
};

const statusForRemoteResult = (parsed) => {
  if (!parsed || typeof parsed !== 'object') return 502;
  if (parsed.ok) return 200;
  if (parsed.code === 'consent_required' || parsed.code === 'control_disabled' || parsed.code === 'permission_missing') return 403;
  if (parsed.code === 'user_intervened') return 423;
  return 502;
};

export const createRemoteViewHelper = ({ runPy, loadProbe, cache }) => {
  const inflightFrames = new Map();

  const parseJson = (out, fallback) => {
    if (!out) return fallback;
    try {
      const parsed = JSON.parse(out);
      return parsed && typeof parsed === 'object' ? parsed : fallback;
    } catch {
      return fallback;
    }
  };

  const probeRemoteViewInfo = ({ machine = null, force = false } = {}) => {
    const target = normalizeMachineTarget(machine);
    return cache.getOrLoad(`rv:info:${target || '__local__'}`, 10000, async () => {
      const src = await loadProbe('remote_view_probe');
      const out = await runPy(target, src, ['info'], 12000);
      const parsed = parseJson(out, null);
      if (!parsed) return { ok: false, machine: target, error: '머신 화면 정보를 조회하지 못했습니다.' };
      return { ...parsed, machine: target };
    }, { force });
  };

  const captureRemoteViewFrame = async ({ machine = null, displayId = '', maxWidth = 1280, quality = 70, sinceHash = '' } = {}) => {
    const target = normalizeMachineTarget(machine);
    const mw = Math.round(clampNum(maxWidth, 360, 1920, 1280));
    const ql = Math.round(clampNum(quality, 30, 95, 70));
    const did = String(displayId || '').trim().slice(0, 64);
    const sh = String(sinceHash || '').trim().slice(0, 32);
    const key = `${target || '__local__'}|${did}|${mw}|${ql}`;
    const existing = inflightFrames.get(key);
    if (existing && !sh) return existing;
    const job = (async () => {
      const src = await loadProbe('remote_view_probe');
      const out = await runPy(target, src, ['frame', did, String(mw), String(ql), sh], 16000);
      const parsed = parseJson(out, null);
      if (!parsed) return { ok: false, status: 502, machine: target, error: '화면 프레임을 캡처하지 못했습니다.' };
      return { ...parsed, status: statusForRemoteResult(parsed), machine: target };
    })();
    if (!sh) {
      inflightFrames.set(key, job);
      job.finally(() => {
        if (inflightFrames.get(key) === job) inflightFrames.delete(key);
      });
    }
    return job;
  };

  const sendRemoteViewInput = async (body) => {
    const check = sanitizeRemoteInput(body);
    if (!check.ok) return { ok: false, status: 400, error: check.error };
    const src = await loadProbe('remote_view_probe');
    const out = await runPy(check.machine, src, ['input', JSON.stringify(check.payload)], 10000);
    const parsed = parseJson(out, null);
    if (!parsed) return { ok: false, status: 502, error: '원격 입력 전달에 실패했습니다.' };
    return { ...parsed, status: statusForRemoteResult(parsed), machine: check.machine };
  };

  const pauseRemoteView = async (body) => {
    const target = normalizeMachineTarget(body?.machine);
    const payload = {
      resume: Boolean(body?.resume),
      seconds: Math.round(clampNum(body?.seconds, 0, 3600, 30)),
      reason: String(body?.reason || 'human_takeover').slice(0, 64),
    };
    const src = await loadProbe('remote_view_probe');
    const out = await runPy(target, src, ['pause', JSON.stringify(payload)], 8000);
    const parsed = parseJson(out, null);
    if (!parsed) return { ok: false, status: 502, error: '일시중단 상태 변경 실패' };
    return { ...parsed, status: parsed.ok ? 200 : 502, machine: target };
  };

  const setupRemoteView = async (body) => {
    const target = normalizeMachineTarget(body?.machine);
    const payload = {
      action: String(body?.action || 'enable-share').trim().toLowerCase().slice(0, 32),
      scope: String(body?.scope || 'all').trim().toLowerCase().slice(0, 32),
      enableControl: Boolean(body?.enableControl),
      triggerOs: Boolean(body?.triggerOs),
    };
    const src = await loadProbe('remote_view_probe');
    const out = await runPy(target, src, ['setup', JSON.stringify(payload)], 12000);
    const parsed = parseJson(out, null);
    if (!parsed) return { ok: false, status: 502, error: '원격 권한 설정 요청 실패' };
    cache.invalidatePrefix?.(`rv:info:${target || '__local__'}`);
    return { ...parsed, status: parsed.ok ? 200 : 400, machine: target };
  };

  return { probeRemoteViewInfo, captureRemoteViewFrame, sendRemoteViewInput, pauseRemoteView, setupRemoteView };
};
