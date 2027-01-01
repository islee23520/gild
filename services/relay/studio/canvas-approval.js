import { avatarUrlFor, resolveCharacterForNode } from './canvas-avatars.js';
import { demoOverlay } from './canvas-demo.js';

const ERR_KO = {
  INVALID_SIGNATURE: '서명 검증에 실패했습니다 (401).', INVALID_CHALLENGE: '챌린지가 유효하지 않습니다 (401).',
  INVALID_CLIENT_DATA: 'WebAuthn clientData 검증 실패 (401).', INVALID_AUTHENTICATOR_DATA: 'WebAuthn authenticatorData 검증 실패 (401).',
  APPROVAL_AUTH_REQUIRED: '로그인이 필요합니다 (403).', APPROVAL_OWNER_REQUIRED: '오너 권한 계정이 필요합니다 (403).', SELF_REVIEW_FORBIDDEN: '자신이 시작한 요청은 승인할 수 없습니다 (403).',
  BIOMETRIC_HARDWARE_REQUIRED: 'BIOMETRIC ONLY: 생체 하드웨어 키가 필요합니다 (403).', ASSURANCE_INSUFFICIENT: '사용자 검증(UV)이 확인되지 않았습니다 (403).',
  CREDENTIAL_NOT_FOUND: '등록된 승인 키를 찾을 수 없습니다 (403).', CREDENTIAL_REVOKED: '폐기된 승인 키입니다 (403).', CREDENTIAL_OWNER_MISMATCH: '다른 사용자의 승인 키입니다 (403).',
  INVALID_ORIGIN: '허용되지 않은 Origin입니다 (403).', INVALID_RP_ID: 'WebAuthn RP ID가 일치하지 않습니다 (403).',
  ALREADY_RESOLVED: '이미 처리된 승인 챌린지입니다 (409).', CREDENTIAL_EXISTS: '이미 등록된 승인 키입니다 (409).',
  LOCK_TIMEOUT: '잠시 후 다시 시도하세요 (409).', CHALLENGE_EXPIRED: '승인 챌린지가 만료되었습니다 (410).',
  WEBAUTHN_UNAVAILABLE: 'WebAuthn 생체 인증을 지원하지 않습니다.', NO_CREDENTIAL: "등록된 키가 없습니다. '키 등록'으로 등록하세요.",
  OFFLINE_UNSUPPORTED: '오프라인 프리뷰에서는 서명 승인을 실행할 수 없습니다.', GET_PUBLIC_KEY_MISSING: 'WebAuthn L2 getPublicKey() 지원이 필요합니다.',
  MISSING_PAYLOAD: '서명할 챌린지 페이로드가 없습니다.', BRIDGE_TIMEOUT: '생체 인증 응답 시간이 초과되었습니다.',
};

const makeErr = (code, msg, status = 0) => Object.assign(new Error(msg || code), { code, status });
export const formatApprovalError = (err) => {
  const code = String(err?.code || '').trim().toUpperCase(), st = Number(err?.status || 0);
  if (ERR_KO[code]) return ERR_KO[code];
  const bySt = { 401: '서명 검증 실패 (401).', 403: '승인 권한/정책 거부 (403).', 409: '이미 처리되었거나 충돌 (409).', 410: '챌린지 만료 (410).' };
  return bySt[st] || String(err?.message || '승인 처리 오류.');
};

export function bytesToBase64(input) {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input || 0);
  let bin = ''; for (let i = 0; i < bytes.length; i += 1) bin += String.fromCharCode(bytes[i]);
  return typeof btoa === 'function' ? btoa(bin) : Buffer.from(bytes).toString('base64');
}
export const bytesToBase64Url = (input) => bytesToBase64(input).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
export function base64UrlToBytes(b64u) {
  const norm = String(b64u || '').replace(/-/g, '+').replace(/_/g, '/'), padded = norm + '='.repeat((4 - (norm.length % 4)) % 4);
  return typeof atob === 'function' ? Uint8Array.from(atob(padded), (c) => c.charCodeAt(0)) : new Uint8Array(Buffer.from(padded, 'base64'));
}
export const spkiDerToPem = (der) => `-----BEGIN PUBLIC KEY-----\n${(bytesToBase64(der).match(/.{1,64}/g) || []).join('\n')}\n-----END PUBLIC KEY-----`;

const buildApiUrl = (apiBase, apiPath, query = {}) => {
  const root = String(apiBase || '').trim().replace(/\/+$/, '').replace(/\/api(?:\/canvas)?$/, '');
  const qs = Object.entries(query).filter(([, v]) => v).map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`).join('&');
  return `${root}${apiPath}${qs ? `?${qs}` : ''}`;
};

export const normalizeApprovals = (items = []) => (Array.isArray(items) ? items : [])
  .filter((a) => a && typeof a === 'object' && (!a.status || a.status === 'pending') && a.challengeId)
  .map((ap) => ({
    ...ap, challengeId: String(ap.challengeId), workflowKey: String(ap.workflowKey || ''), nodeId: String(ap.nodeId || 'gate'),
    title: String(ap.title || ap.nodeId || ap.challengeId), preview: String(ap.preview || ap.subtitle || ap.pauseReason || 'awaiting_approval'),
    requireBiometricOnly: ap.requireBiometricOnly === true, preventSelfReview: ap.preventSelfReview !== false,
  }));

export const buildWebAuthnCreateOptions = (opts = {}) => ({
  challenge: base64UrlToBytes(opts.challenge), rp: { id: opts.rp?.id || 'localhost', name: opts.rp?.name || 'Gild Canvas' },
  user: { id: base64UrlToBytes(opts.user?.id), name: opts.user?.name || 'owner', displayName: opts.user?.name || 'owner' },
  pubKeyCredParams: Array.isArray(opts.pubKeyCredParams) && opts.pubKeyCredParams.length ? opts.pubKeyCredParams : [{ type: 'public-key', alg: -7 }, { type: 'public-key', alg: -8 }],
  authenticatorSelection: { ...(opts.authenticatorSelection || {}), userVerification: 'required' }, timeout: 60000,
});

export function buildWebAuthnGetOptions(ch, { decision = 'approve', rpId = '', allowCredentialIds = [] } = {}) {
  const raw = decision === 'deny' ? ch?.denyChallengeB64u : ch?.challengeB64u;
  if (!raw) throw makeErr('MISSING_PAYLOAD', ERR_KO.MISSING_PAYLOAD);
  const pk = { challenge: base64UrlToBytes(raw), userVerification: 'required', timeout: 60000 };
  if (rpId) pk.rpId = rpId;
  if (allowCredentialIds.length) pk.allowCredentials = allowCredentialIds.map((id) => ({ type: 'public-key', id: base64UrlToBytes(id) }));
  return pk;
}

export function createBridgeClient(envWin, { timeoutMs = 30000 } = {}) {
  const bridge = envWin?.GildCanvasBridge && typeof envWin.GildCanvasBridge.postMessage === 'function' ? envWin.GildCanvasBridge : null;
  if (!bridge) return null;
  const pending = new Map();
  let seq = 0;
  const ensureHook = () => {
    const cur = envWin.__gildCanvasReceive;
    if (cur && cur._gildApprovalPending === pending) return;
    const prev = typeof cur === 'function' ? cur : null;
    const hooked = (raw) => {
      let msg = raw; try { msg = typeof raw === 'string' ? JSON.parse(raw) : raw; } catch {}
      const key = msg?.id || msg?.reqId;
      if (key && pending.has(key)) {
        const entry = pending.get(key); pending.delete(key); clearTimeout(entry.timer);
        if (msg.ok === false) entry.reject(makeErr(msg.code || 'RPC_ERROR', msg.error || 'Bridge error', msg.status || 500));
        else entry.resolve(msg.data ?? msg);
        return;
      }
      prev?.(raw);
    };
    hooked._gildApprovalPending = pending; envWin.__gildCanvasReceive = hooked;
  };
  const send = (payload) => new Promise((resolve, reject) => {
    ensureHook();
    const key = payload.reqId || payload.id, timer = setTimeout(() => { pending.delete(key); reject(makeErr('BRIDGE_TIMEOUT', ERR_KO.BRIDGE_TIMEOUT, 504)); }, timeoutMs);
    pending.set(key, { resolve, reject, timer }); bridge.postMessage(JSON.stringify(payload));
  });
  return { sendAction: (type, fields = {}) => send({ id: `ap-${++seq}`, type, ...fields }), rpc: (method, path, body = null) => send({ reqId: `apr-${++seq}`, type: 'canvas.rpc', method, path, body }) };
}

export async function enrollApprovalKey({ bridgeClient = null, rpc, envWin = null, cwd = '', label = '', touchIdAvailable = false } = {}) {
  const extra = { ...(label ? { label } : {}), ...(cwd ? { cwd } : {}) };
  if (bridgeClient) {
    const opts = await rpc('POST', '/api/canvas/approvers/enroll/options', {});
    const e = await bridgeClient.sendAction('enroll_approval_key', { challenge: opts.challenge, principalId: opts.user?.name || opts.user?.id || '' });
    return rpc('POST', '/api/canvas/approvers/enroll/verify', { challenge: opts.challenge, credentialId: e.credentialId, platform: e.platform, publicKeySpkiPem: e.publicKeySpkiPem, ...(e.enrollmentSignature ? { enrollmentSignature: e.enrollmentSignature } : {}), ...(e.attestation ? { attestation: e.attestation } : {}), ...extra });
  }
  if (touchIdAvailable) return rpc('POST', '/api/canvas/approvers/touchid/enroll', extra);
  const nav = envWin?.navigator;
  if (!nav?.credentials?.create) throw makeErr('WEBAUTHN_UNAVAILABLE', ERR_KO.WEBAUTHN_UNAVAILABLE);
  const opts = await rpc('POST', '/api/canvas/approvers/enroll/options', {});
  const cred = await nav.credentials.create({ publicKey: buildWebAuthnCreateOptions(opts) });
  const spki = typeof cred?.response?.getPublicKey === 'function' ? cred.response.getPublicKey() : null;
  if (!spki) throw makeErr('GET_PUBLIC_KEY_MISSING', ERR_KO.GET_PUBLIC_KEY_MISSING);
  const authBuf = typeof cred.response.getAuthenticatorData === 'function' ? cred.response.getAuthenticatorData() : null;
  return rpc('POST', '/api/canvas/approvers/enroll/verify', { platform: 'webauthn', challenge: opts.challenge, rpId: opts.rp?.id || 'localhost', origin: envWin?.location?.origin || '', credentialId: cred.id || bytesToBase64Url(cred.rawId), publicKeySpkiPem: spkiDerToPem(spki), clientDataJSON: bytesToBase64(cred.response.clientDataJSON), attestationObject: bytesToBase64(cred.response.attestationObject), ...(authBuf ? { authenticatorData: bytesToBase64(authBuf) } : {}), ...extra });
}

const RE_CANCEL = /CANCEL|USER_CANCEL|ABORT|취소/i, RE_MISSING_KEY = /KEY_NOT_FOUND|NOT_FOUND|UNAVAILABLE|NO_KEY|MISSING_KEY|MISSING_CREDENTIAL|unavailable locally|키를 찾을 수 없|키가 없/i;
const bridgePlatform = (bc, win) => {
  const raw = String(bc?.platform || win?.GildCanvasBridge?.platform || '').toLowerCase(), ua = String(win?.navigator?.userAgent || '');
  return raw.includes('android') ? 'android_keystore' : ((raw.includes('apple') || raw.includes('ios') || raw.includes('mac')) ? 'apple_secure_enclave' : (raw || (/android/i.test(ua) ? 'android_keystore' : (/iphone|ipad|ipod|mac os/i.test(ua) ? 'apple_secure_enclave' : ''))));
};

export async function resolveApprovalChallenge({ challenge, decision = 'approve', reason = '', credentialId = '', approvers = [], bridgeClient = null, rpc, envWin = null, cwd = '', rpId = '', touchIdAvailable = false } = {}) {
  if (!challenge?.challengeId) throw makeErr('MISSING_PAYLOAD', ERR_KO.MISSING_PAYLOAD);
  const isDeny = decision === 'deny', bioOnly = challenge.requireBiometricOnly === true, active = (Array.isArray(approvers) ? approvers : []).filter((a) => a?.status === 'active');
  const basePath = `/api/canvas/approvals/${encodeURIComponent(challenge.challengeId)}`, tail = { workflowKey: challenge.workflowKey || '', ...(reason ? { reason } : {}), ...(cwd ? { cwd } : {}) };
  if (bridgeClient) {
    const payloadCanonical = isDeny ? challenge.denyCanonicalPayload : challenge.canonicalPayload;
    if (!payloadCanonical) throw makeErr('MISSING_PAYLOAD', ERR_KO.MISSING_PAYLOAD);
    const native = active.filter((a) => a.platform !== 'webauthn'), pool = native.length ? native : (bioOnly ? [] : active);
    const curPlat = bridgePlatform(bridgeClient, envWin), eligible = bioOnly ? pool.filter((a) => a.biometryOnly === true) : pool;
    const rank = (a) => (curPlat && a.platform === curPlat ? 0 : 2) + (a.biometryOnly === true ? 0 : 1);
    const ids = credentialId ? [credentialId] : [...new Set([...eligible].sort((a, b) => rank(a) - rank(b)).map((a) => a.credentialId).filter(Boolean))];
    if (!ids.length) { const code = bioOnly ? 'BIOMETRIC_HARDWARE_REQUIRED' : 'NO_CREDENTIAL'; throw makeErr(code, ERR_KO[code], 403); }
    let signed = null, chosenId = '', lastErr = null;
    for (const cid of ids) {
      try { signed = await bridgeClient.sendAction('sign_approval_challenge', { credentialId: cid, payloadCanonical, reason: reason || `${decision}: ${challenge.nodeId}` }); chosenId = cid; break; }
      catch (err) { const txt = `${err?.code || ''} ${err?.message || ''}`; if (credentialId || RE_CANCEL.test(txt) || !RE_MISSING_KEY.test(txt)) throw err; lastErr = err; }
    }
    if (!signed) throw lastErr || makeErr('NO_CREDENTIAL', ERR_KO.NO_CREDENTIAL, 403);
    if (typeof signed?.signatureB64 !== 'string' || !signed.signatureB64.trim()) throw makeErr('INVALID_SIGNATURE', ERR_KO.INVALID_SIGNATURE, 401);
    return rpc('POST', `${basePath}/resolve`, { decision, credentialId: chosenId, signature: signed.signatureB64, ...tail });
  }
  if (touchIdAvailable) {
    const explicit = credentialId ? active.find((a) => a.credentialId === credentialId) : null, se = active.filter((a) => a.platform === 'apple_secure_enclave');
    const seId = explicit ? (explicit.platform === 'apple_secure_enclave' ? explicit.credentialId : '') : (se.find((a) => a.biometryOnly === true)?.credentialId || (bioOnly ? se.find((a) => a.biometryOnly !== false) : se[0])?.credentialId || '');
    if (seId) return rpc('POST', `${basePath}/touchid-resolve`, { decision, credentialId: seId, ...tail });
    if (bioOnly) { const code = se.length && !explicit ? 'BIOMETRIC_HARDWARE_REQUIRED' : 'NO_CREDENTIAL'; throw makeErr(code, ERR_KO[code], 403); }
  }
  if (bioOnly) throw makeErr('BIOMETRIC_HARDWARE_REQUIRED', ERR_KO.BIOMETRIC_HARDWARE_REQUIRED, 403);
  if (!envWin?.navigator?.credentials?.get) throw makeErr('WEBAUTHN_UNAVAILABLE', ERR_KO.WEBAUTHN_UNAVAILABLE);
  const webIds = credentialId ? [credentialId] : active.filter((a) => a.platform === 'webauthn').map((a) => a.credentialId);
  if (!webIds.length) throw makeErr('NO_CREDENTIAL', ERR_KO.NO_CREDENTIAL, 403);
  const effRpId = rpId || active.find((a) => a.platform === 'webauthn' && a.rpId)?.rpId || envWin?.location?.hostname || '';
  const a = await envWin.navigator.credentials.get({ publicKey: buildWebAuthnGetOptions(challenge, { decision, rpId: effRpId, allowCredentialIds: webIds }) });
  if (!a?.response) throw makeErr('INVALID_SIGNATURE', ERR_KO.INVALID_SIGNATURE, 401);
  return rpc('POST', `${basePath}/resolve`, { decision, credentialId: a.id || bytesToBase64Url(a.rawId), signature: bytesToBase64(a.response.signature), authenticatorData: bytesToBase64(a.response.authenticatorData), clientDataJSON: bytesToBase64(a.response.clientDataJSON), ...tail });
}

const mkEl = (doc, tag, cls = '', text) => { const el = doc.createElement(tag); if (cls) el.className = cls; if (text !== undefined) el.textContent = text; return el; };
const mkBtn = (doc, lbl, cls, aria, disabled, fn) => { const b = mkEl(doc, 'button', cls, lbl); b.type = 'button'; b.disabled = disabled; b.setAttribute?.('aria-label', aria); b.onclick = fn; return b; };

export function renderApprovalHeader(doc, state = {}, handlers = {}) {
  const header = doc.getElementById('approval-header'), badge = doc.getElementById('approval-badge'), grid = doc.getElementById('approval-grid');
  if (!header || !badge || !grid) return;
  const aps = normalizeApprovals(state.approvals), activeCount = (state.approvers || []).filter((a) => a?.status === 'active').length;
  const dockHead = header.querySelector?.('.dock-head'), titleSpan = dockHead?.querySelector?.('h2 span');
  if (titleSpan) titleSpan.textContent = aps.length ? `${aps.length}건의 결정이 필요합니다` : 'ALL CLEAR';
  badge.textContent = aps.length ? `${aps.length} PENDING` : 'ALL CLEAR'; badge.className = aps.length ? 'chip' : 'chip em';
  let enrollBtn = doc.getElementById('btn-enroll-approver');
  if (!enrollBtn && dockHead) {
    const actions = mkEl(doc, 'div', 'approval-head-actions');
    enrollBtn = mkBtn(doc, '키 등록', 'btn btn-enroll', '생체 승인 키 등록', false, () => handlers.onEnroll?.());
    enrollBtn.id = 'btn-enroll-approver'; actions.append(enrollBtn); dockHead.append(actions);
  }
  if (enrollBtn) { enrollBtn.textContent = activeCount ? `키 등록 (${activeCount})` : '키 등록'; enrollBtn.className = activeCount ? 'btn btn-enroll' : 'btn btn-primary btn-enroll'; enrollBtn.disabled = state.busyId === 'enroll'; enrollBtn.onclick = () => handlers.onEnroll?.(); }
  let statusEl = doc.getElementById('approval-status');
  if (!statusEl) { statusEl = mkEl(doc, 'div', 'approval-status'); statusEl.id = 'approval-status'; statusEl.setAttribute?.('role', 'status'); statusEl.setAttribute?.('aria-live', 'polite'); if (statusEl.style) statusEl.style.wordBreak = 'keep-all'; header.insertBefore ? header.insertBefore(statusEl, grid) : header.append(statusEl); }
  statusEl.hidden = !state.status?.text; statusEl.textContent = state.status?.text || ''; statusEl.className = `approval-status${state.status?.kind ? ` ${state.status.kind}` : ''}`;
  grid.textContent = '';
  if (!aps.length) return void grid.appendChild(mkEl(doc, 'div', 'approval-empty', '대기 중인 승인 게이트가 없습니다.'));
  for (const ap of aps) {
    const ch = resolveCharacterForNode({ teammateId: ap.teammateId || 'owner', id: ap.nodeId }), card = mkEl(doc, 'article', 'approval-item'), av = mkEl(doc, 'div', 'portrait-sm');
    const img = mkEl(doc, 'img'); img.width = 34; img.height = 34; img.alt = `${ch.koName} 아바타`; img.src = avatarUrlFor(ch.id, state.avatarBaseUrl || ''); if ('onerror' in img) img.onerror = () => { img.style.display = 'none'; };
    av.append(mkEl(doc, 'span', '', ch.initial), img);
    const copy = mkEl(doc, 'div', 'approval-copy'), top = mkEl(doc, 'div', 'approval-title-row'), busy = state.busyId === ap.challengeId;
    if (copy.style) copy.style.wordBreak = 'keep-all';
    top.append(mkEl(doc, 'strong', '', ap.title), mkEl(doc, 'span', `policy-badge ${ap.requireBiometricOnly ? 'bio' : 'webauthn'}`, ap.requireBiometricOnly ? 'BIOMETRIC ONLY' : 'WEBAUTHN UV'));
    copy.append(top, mkEl(doc, 'span', 'approval-node mono', `${ap.nodeId} · ${ap.challengeId}`), mkEl(doc, 'span', 'approval-preview', ap.preview));
    const btns = mkEl(doc, 'div', 'approval-btns');
    btns.append(mkBtn(doc, 'Inspect', 'btn', `${ap.nodeId} 노드 보기`, busy, () => handlers.onInspect?.(ap.nodeId, ap)), mkBtn(doc, 'Approve (Biometric)', 'btn btn-primary', `${ap.nodeId} 생체 승인`, busy, () => handlers.onApprove?.(ap)), mkBtn(doc, 'Deny', 'btn btn-deny', `${ap.nodeId} 서명 거부`, busy, () => handlers.onDeny?.(ap)));
    card.append(av, copy, btns); grid.appendChild(card);
  }
}

export function bootCanvasApproval(envWin = typeof window !== 'undefined' ? window : null) {
  const doc = envWin?.document;
  if (!doc?.getElementById('approval-header')) return null;
  let cfg = {}; try { const raw = (doc.getElementById('studio-config')?.textContent || '').trim(); if (raw && raw !== '__STUDIO_CONFIG__') cfg = JSON.parse(raw) || {}; } catch {}
  const bridgeClient = createBridgeClient(envWin), online = () => Boolean(bridgeClient || cfg.apiBase);
  const state = { approvals: online() ? [] : normalizeApprovals(demoOverlay().pendingApprovals), approvers: [], busyId: '', status: null, avatarBaseUrl: cfg.avatarBaseUrl || '' };
  const rpc = async (method, apiPath, body = null) => {
    if (bridgeClient) return bridgeClient.rpc(method, apiPath, body);
    const url = buildApiUrl(cfg.apiBase, apiPath, method === 'GET' ? { cwd: cfg.cwd || '', ...(apiPath === '/api/canvas/approvals' && cfg.canvasId ? { workflowKey: cfg.canvasId } : {}) } : {});
    const res = await fetch(url, { method, headers: { 'Content-Type': 'application/json', ...(cfg.token ? { Authorization: `Bearer ${cfg.token}` } : {}) }, body: body ? JSON.stringify(body) : undefined });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw makeErr(data.code || 'HTTP_ERROR', data.error || `HTTP ${res.status}`, res.status);
    return data;
  };
  let obs = null, painting = false, inFlight = null, queued = false, lastRunEv = null;
  const paint = () => { if (painting) return; painting = true; obs?.disconnect(); try { renderApprovalHeader(doc, state, handlers); } finally { painting = false; const g = doc.getElementById('approval-grid'); if (g) obs?.observe(g, { childList: true }); } };
  const setStatus = (text, kind = 'info') => { state.status = text ? { text, kind } : null; paint(); };
  const refresh = () => {
    if (!online()) return paint(), Promise.resolve();
    if (inFlight) return (queued = true), inFlight;
    return (inFlight = (async () => { do { queued = false; try { const [ap, kr] = await Promise.all([rpc('GET', '/api/canvas/approvals'), rpc('GET', '/api/canvas/approvers').catch(() => ({ approvers: [] }))]); state.approvals = normalizeApprovals(ap?.approvals); state.approvers = Array.isArray(kr?.approvers) ? kr.approvers : []; paint(); } catch {} } while (queued); inFlight = null; })());
  };
  const onRunEv = (ev) => { if (ev && ev === lastRunEv) return; lastRunEv = ev || null; refresh(); };
  const runAction = async (busyId, fn, okMsg) => { if (!online()) return setStatus(ERR_KO.OFFLINE_UNSUPPORTED, 'warn'); state.busyId = busyId; setStatus(''); try { await fn(); state.busyId = ''; setStatus(okMsg, 'ok'); await refresh(); } catch (err) { state.busyId = ''; setStatus(formatApprovalError(err), 'error'); } };
  const handlers = {
    onInspect: (nodeId) => { const c = doc.querySelector(`.node-card[data-node-id="${envWin.CSS?.escape ? envWin.CSS.escape(nodeId) : nodeId}"]`); if (c) { c.focus?.(); c.dispatchEvent?.(new envWin.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); c.scrollIntoView?.({ block: 'nearest', inline: 'nearest' }); } },
    onEnroll: () => runAction('enroll', () => enrollApprovalKey({ bridgeClient, rpc, envWin, cwd: cfg.cwd || '', touchIdAvailable: Boolean(cfg.touchIdAvailable) }), '승인 키가 등록되었습니다.'),
    onApprove: (ap) => runAction(ap.challengeId, () => resolveApprovalChallenge({ challenge: ap, decision: 'approve', approvers: state.approvers, bridgeClient, rpc, envWin, cwd: cfg.cwd || '', touchIdAvailable: Boolean(cfg.touchIdAvailable) }), '생체 서명 승인이 완료되었습니다.'),
    onDeny: (ap) => runAction(ap.challengeId, () => resolveApprovalChallenge({ challenge: ap, decision: 'deny', approvers: state.approvers, bridgeClient, rpc, envWin, cwd: cfg.cwd || '', touchIdAvailable: Boolean(cfg.touchIdAvailable) }), '서명 거부가 기록되었습니다.'),
  };
  const prevOnRun = typeof envWin.__gildCanvasOnRunUpdate === 'function' ? envWin.__gildCanvasOnRunUpdate : null;
  envWin.__gildCanvasOnRunUpdate = (ev) => { prevOnRun?.(ev); onRunEv(ev); }; envWin.addEventListener?.('gild:canvas-run-updated', (e) => onRunEv(e?.detail));
  if (typeof envWin.MutationObserver === 'function') obs = new envWin.MutationObserver(() => { if (!painting) paint(); });
  paint(); refresh();
  queueMicrotask(() => { const prev = envWin.__gildCanvasApplyConfig; envWin.__gildCanvasApplyConfig = (next) => { prev?.(next); if (next && typeof next === 'object') { cfg = { ...cfg, ...next }; state.avatarBaseUrl = cfg.avatarBaseUrl || state.avatarBaseUrl; } refresh(); }; });
  return (envWin.__gildCanvasApproval = { refresh, getState: () => state, handlers });
}

if (typeof window !== 'undefined' && typeof document !== 'undefined' && document.getElementById('approval-header')) bootCanvasApproval(window);
